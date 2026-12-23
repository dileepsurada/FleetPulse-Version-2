"""NetworkX transport network engine with optional OSRM road travel-time client & simulated fallback."""

from __future__ import annotations

from typing import Any, Dict, List, Optional, Set, Tuple

import httpx
import networkx as nx
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.config import get_settings
from app.models.transit import Bus, Route, Stop
from app.services.seed_data import estimate_road_km

# Urban average deadhead speed (km/h) used for simulated fallback estimates
FALLBACK_SPEED_KMH = 26.0
PEAK_REPOSITION_BUDGET_MIN = 35.0


class TransitNetworkEngine:
    def __init__(
        self,
        stops: List[Stop],
        routes: List[Route],
        travel_time_increase_pct: float = 0.0,
        disabled_route_ids: Optional[Set[str]] = None,
    ):
        self.stops = stops
        self.stop_map: Dict[str, Stop] = {s.id: s for s in stops}
        self.routes = routes
        self.route_map: Dict[str, Route] = {r.id: r for r in routes}
        self.disabled_route_ids: Set[str] = set(disabled_route_ids or [])
        self.travel_factor: float = 1.0 + max(0.0, travel_time_increase_pct) / 100.0
        self.graph: nx.Graph = nx.Graph()
        self._build_graph()
        self._osrm_cache: Dict[Tuple[str, str], Tuple[float, float, str]] = {}

    def _build_graph(self) -> None:
        for s in self.stops:
            self.graph.add_node(
                s.id,
                name=s.name,
                lat=s.lat,
                lng=s.lng,
                zone=s.zone,
                stopType=s.stop_type,
                isHub=s.is_hub,
            )

        for r in self.routes:
            seq_stops = [rs.stop_id for rs in sorted(r.route_stops, key=lambda x: x.sequence)]
            for i in range(len(seq_stops) - 1):
                u, v = seq_stops[i], seq_stops[i + 1]
                if u not in self.stop_map or v not in self.stop_map:
                    continue
                su, sv = self.stop_map[u], self.stop_map[v]
                dist_km = estimate_road_km(su.lat, su.lng, sv.lat, sv.lng)
                base_min = max(2.0, round((dist_km / FALLBACK_SPEED_KMH) * 60.0, 1))
                travel_min = round(base_min * self.travel_factor, 1)
                if self.graph.has_edge(u, v):
                    self.graph[u][v]["routes"].append(r.id)
                    if travel_min < self.graph[u][v]["travel_min"]:
                        self.graph[u][v]["travel_min"] = travel_min
                        self.graph[u][v]["distance_km"] = dist_km
                else:
                    self.graph.add_edge(
                        u,
                        v,
                        distance_km=dist_km,
                        travel_min=travel_min,
                        routes=[r.id],
                        source="simulated_networkx_fallback",
                    )

    def get_connected_route_ids(self, route_id: str) -> List[str]:
        """Routes that share at least one bus stop with route_id."""
        target = self.route_map.get(route_id)
        if not target:
            return []
        target_stops = {rs.stop_id for rs in target.route_stops}
        connected = []
        for r in self.routes:
            if r.id == route_id:
                continue
            r_stops = {rs.stop_id for rs in r.route_stops}
            if target_stops & r_stops:
                connected.append(r.id)
        return connected

    def shortest_path(self, source_stop: str, target_stop: str) -> Dict[str, Any]:
        if source_stop not in self.graph or target_stop not in self.graph:
            return {"reachable": False, "path": [], "distanceKm": None, "travelTimeMin": None, "source": "invalid_stop"}
        try:
            path = nx.shortest_path(self.graph, source_stop, target_stop, weight="distance_km")
            dist = round(nx.path_weight(self.graph, path, weight="distance_km"), 2)
            tmin = round(nx.path_weight(self.graph, path, weight="travel_min"), 1)
            return {
                "reachable": True,
                "path": path,
                "distanceKm": dist,
                "travelTimeMin": tmin,
                "source": "simulated_networkx_fallback",
            }
        except nx.NetworkXNoPath:
            return {"reachable": False, "path": [], "distanceKm": None, "travelTimeMin": None, "source": "disconnected"}

    def fastest_path(self, source_stop: str, target_stop: str) -> Dict[str, Any]:
        if source_stop not in self.graph or target_stop not in self.graph:
            return {"reachable": False, "path": [], "distanceKm": None, "travelTimeMin": None, "source": "invalid_stop"}
        try:
            path = nx.shortest_path(self.graph, source_stop, target_stop, weight="travel_min")
            dist = round(nx.path_weight(self.graph, path, weight="distance_km"), 2)
            tmin = round(nx.path_weight(self.graph, path, weight="travel_min"), 1)
            return {
                "reachable": True,
                "path": path,
                "distanceKm": dist,
                "travelTimeMin": tmin,
                "source": "simulated_networkx_fallback",
            }
        except nx.NetworkXNoPath:
            return {"reachable": False, "path": [], "distanceKm": None, "travelTimeMin": None, "source": "disconnected"}

    def estimate_osrm_travel(self, origin_stop_id: str, dest_stop_id: str) -> Tuple[float, float, str]:
        """Return (travel_time_min, distance_km, source_label). Uses OSRM when enabled & reachable, else simulated fallback."""
        key = (origin_stop_id, dest_stop_id)
        if key in self._osrm_cache:
            return self._osrm_cache[key]

        if origin_stop_id == dest_stop_id:
            res = (0.0, 0.0, "same_stop")
            self._osrm_cache[key] = res
            return res

        origin = self.stop_map.get(origin_stop_id)
        dest = self.stop_map.get(dest_stop_id)
        if not origin or not dest:
            res = (999.0, 999.0, "invalid_stop")
            self._osrm_cache[key] = res
            return res

        settings = get_settings()
        if settings.enable_osrm_live:
            url = (
                f"{settings.osrm_base_url.rstrip('/')}/route/v1/driving/"
                f"{origin.lng},{origin.lat};{dest.lng},{dest.lat}?overview=false"
            )
            try:
                with httpx.Client(timeout=settings.osrm_timeout_seconds) as client:
                    resp = client.get(url)
                if resp.status_code == 200:
                    data = resp.json()
                    routes = data.get("routes") or []
                    if routes:
                        dist_km = round(float(routes[0]["distance"]) / 1000.0, 2)
                        dur_min = round((float(routes[0]["duration"]) / 60.0) * self.travel_factor, 1)
                        res = (dur_min, dist_km, "osrm_live")
                        self._osrm_cache[key] = res
                        return res
            except Exception:
                pass

        # NetworkX shortest path fallback (clearly labeled as simulated)
        nx_res = self.fastest_path(origin_stop_id, dest_stop_id)
        if nx_res["reachable"]:
            res = (float(nx_res["travelTimeMin"]), float(nx_res["distanceKm"]), "simulated_networkx_fallback")
        else:
            dist_km = estimate_road_km(origin.lat, origin.lng, dest.lat, dest.lng)
            dur_min = round((dist_km / FALLBACK_SPEED_KMH) * 60.0 * self.travel_factor, 1)
            res = (dur_min, dist_km, "simulated_haversine_fallback")

        self._osrm_cache[key] = res
        return res

    def estimate_route_reposition_time(self, from_route_id: Optional[str], to_route_id: str) -> Tuple[float, float, str]:
        """Minimum travel time & distance between any shared/closest stop pair from from_route -> to_route."""
        if not from_route_id or from_route_id == to_route_id:
            return (0.0, 0.0, "already_on_route")
        r_from = self.route_map.get(from_route_id)
        r_to = self.route_map.get(to_route_id)
        if not r_from or not r_to:
            return (25.0 * self.travel_factor, 10.0, "simulated_default_fallback")

        stops_from = [rs.stop_id for rs in r_from.route_stops]
        stops_to = [rs.stop_id for rs in r_to.route_stops]
        if not stops_from or not stops_to:
            return (round(r_to.repositioning_min * self.travel_factor, 1), 6.0, "simulated_default_fallback")

        # Shared interchange hub allows fast turn-around deadhead (8-12 min layover/staging)
        shared = set(stops_from) & set(stops_to)
        if shared:
            staging_min = round(min(14.0, max(7.0, r_to.repositioning_min * 0.7)) * self.travel_factor, 1)
            return (staging_min, 1.5, "shared_hub_transfer_simulated")

        # Otherwise compute fastest stop-to-stop pair using NetworkX / OSRM
        best_pair: Optional[Tuple[float, float, str]] = None
        for s_a in stops_from:
            for s_b in stops_to:
                t_min, d_km, src = self.estimate_osrm_travel(s_a, s_b)
                if best_pair is None or t_min < best_pair[0]:
                    best_pair = (t_min, d_km, src)
        return best_pair if best_pair else (round(r_to.repositioning_min * self.travel_factor, 1), 6.0, "simulated_default_fallback")

    def check_bus_reassignment_feasibility(
        self,
        bus: Bus,
        to_route_id: str,
        max_lead_time_min: float = PEAK_REPOSITION_BUDGET_MIN,
    ) -> Dict[str, Any]:
        if not bus.is_available or bus.status != "available":
            return {
                "busId": bus.id,
                "fromRouteId": bus.current_route_id,
                "toRouteId": to_route_id,
                "feasible": False,
                "travelTimeMin": None,
                "distanceKm": None,
                "source": "unavailable",
                "reason": f"Bus {bus.id} status is '{bus.status}' (not available).",
            }
        if to_route_id in self.disabled_route_ids:
            return {
                "busId": bus.id,
                "fromRouteId": bus.current_route_id,
                "toRouteId": to_route_id,
                "feasible": False,
                "travelTimeMin": None,
                "distanceKm": None,
                "source": "route_closed",
                "reason": f"Target route {to_route_id} is closed.",
            }

        travel_min, dist_km, src = self.estimate_route_reposition_time(bus.current_route_id, to_route_id)
        feasible = travel_min <= max_lead_time_min
        return {
            "busId": bus.id,
            "fromRouteId": bus.current_route_id,
            "toRouteId": to_route_id,
            "feasible": feasible,
            "travelTimeMin": travel_min,
            "distanceKm": dist_km,
            "source": src,
            "reason": (
                f"Can arrive in {travel_min:.1f} min (within {max_lead_time_min:.0f}-min peak lead window)."
                if feasible
                else f"Estimated {travel_min:.1f} min exceeds {max_lead_time_min:.0f}-min peak lead window."
            ),
        }

    def nearby_available_buses(
        self,
        buses: List[Bus],
        target_route_id: str,
        limit: int = 8,
    ) -> List[Dict[str, Any]]:
        results = []
        for b in buses:
            if not b.is_available or b.status != "available" or b.current_route_id == target_route_id:
                continue
            check = self.check_bus_reassignment_feasibility(b, target_route_id)
            results.append(check)
        results.sort(key=lambda x: (not x["feasible"], x["travelTimeMin"] if x["travelTimeMin"] is not None else 9999))
        return results[:limit]

    def to_payload(self) -> Dict[str, Any]:
        nodes = [
            {
                "id": nid,
                **attrs,
            }
            for nid, attrs in self.graph.nodes(data=True)
        ]
        edges = [
            {
                "from": u,
                "to": v,
                "distanceKm": attrs["distance_km"],
                "travelTimeMin": attrs["travel_min"],
                "routes": attrs["routes"],
                "source": attrs["source"],
            }
            for u, v, attrs in self.graph.edges(data=True)
        ]
        route_connections = {r.id: self.get_connected_route_ids(r.id) for r in self.routes}
        settings = get_settings()
        return {
            "nodes": nodes,
            "edges": edges,
            "routeConnections": route_connections,
            "stats": {
                "nodeCount": len(nodes),
                "edgeCount": len(edges),
                "connectedComponents": nx.number_connected_components(self.graph) if len(nodes) > 0 else 0,
                "travelTimeFactor": round(self.travel_factor, 2),
                "travelTimeDataSource": "osrm_live_with_fallback" if settings.enable_osrm_live else "simulated_networkx_fallback",
            },
        }


def build_network_engine(
    db: Session,
    travel_time_increase_pct: float = 0.0,
    disabled_route_ids: Optional[List[str]] = None,
) -> TransitNetworkEngine:
    stops = db.execute(select(Stop).order_by(Stop.id)).scalars().all()
    routes = db.execute(select(Route).order_by(Route.id)).scalars().all()
    return TransitNetworkEngine(
        stops=stops,
        routes=routes,
        travel_time_increase_pct=travel_time_increase_pct,
        disabled_route_ids=set(disabled_route_ids or []),
    )
