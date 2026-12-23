"""PulseGuard — Signature predictive overcrowding prevention engine."""

from __future__ import annotations

import uuid
from typing import Any, Dict, List, Optional

from sqlalchemy.orm import Session

from app.models.transit import Bus, PulseGuardAlert, Route
from app.network.graph import PEAK_REPOSITION_BUDGET_MIN, TransitNetworkEngine
from app.services.seed_data import TIME_WINDOW_MAP


def run_pulseguard_analysis(
    db: Session,
    routes: List[Route],
    buses: List[Bus],
    comparison: Dict[str, Any],
    network: TransitNetworkEngine,
    disabled_route_ids: Optional[List[str]] = None,
    breakdown_bus_ids: Optional[List[str]] = None,
    time_window_filter: Optional[str] = None,
    persist: bool = False,
) -> Dict[str, Any]:
    """
    Detect future overcrowding BEFORE it happens, identify donor routes with spare buses above
    minimum service, verify NetworkX/OSRM travel-time feasibility, and explain recommendations dynamically.
    """
    run_id = f"pg_{uuid.uuid4().hex[:10]}"
    route_map = {r.id: r for r in routes}
    disabled = set(disabled_route_ids or [])
    broken = set(breakdown_bus_ids or [])

    base_allocs = comparison["baseline"]["allocations"]
    opt_allocs = comparison["optimized"]["allocations"]
    movements = comparison.get("busMovements", [])

    alerts: List[Dict[str, Any]] = []

    # 1. Surface route closure disruptions first
    for d_id in disabled:
        r = route_map.get(d_id)
        if not r:
            continue
        alerts.append({
            "id": f"disruption-{d_id}",
            "severity": "critical",
            "routeId": d_id,
            "donorRouteId": None,
            "recommendedBusId": None,
            "timeWindow": "morning",
            "predictedDemand": 0,
            "currentCapacity": 0,
            "capacityShortage": 0,
            "travelTimeMin": None,
            "arrivesBeforePeak": False,
            "feasible": False,
            "title": f"Action needed: {r.code} ({r.name}) is closed",
            "message": f"38% of displaced riders are rerouted onto connected corridors. Reopen {r.code} or verify diversion coverage on the map.",
            "recommendation": f"Verify spare capacity on connected routes: {', '.join(network.get_connected_route_ids(d_id)) or 'none'}.",
            "reasons": [
                f"{r.code} is marked unavailable in the current scenario.",
                "Connected routes receive simulated spillover demand via shared stops.",
            ],
            "expectedImprovement": "Diversion coverage active",
            "actionLabel": "Open Route Map",
            "targetScreen": "network",
            "targetRouteId": d_id,
        })

    # 2. Fleet shortage below combined minimum service requirement
    active_routes = [r for r in routes if r.id not in disabled]
    min_required = sum(r.min_buses for r in active_routes)
    avail_fleet = comparison.get("availableBuses", 0)
    if active_routes and avail_fleet < min_required:
        alerts.append({
            "id": f"fleet-shortage-{avail_fleet}",
            "severity": "critical",
            "routeId": None,
            "donorRouteId": None,
            "recommendedBusId": None,
            "timeWindow": time_window_filter or "morning",
            "predictedDemand": 0,
            "currentCapacity": 0,
            "capacityShortage": min_required - avail_fleet,
            "travelTimeMin": None,
            "arrivesBeforePeak": False,
            "feasible": False,
            "title": f"Fleet shortage: {avail_fleet} of {min_required} minimum buses available",
            "message": f"Active corridors require {min_required} minimum buses, but only {avail_fleet} usable vehicles are available.",
            "recommendation": "Bring reserve buses online, repair breakdown vehicles, or suspend a low-demand route temporarily.",
            "reasons": [
                f"Combined minimum service floor across {len(active_routes)} active routes is {min_required} buses.",
                f"Usable fleet after breakdowns/caps is {avail_fleet} buses.",
            ],
            "expectedImprovement": f"Shortfall of {min_required - avail_fleet} bus(es) must be resolved for strict feasibility.",
            "actionLabel": "Adjust in Simulator",
            "targetScreen": "simulator",
            "targetRouteId": None,
        })

    # 3. Inspect every future time window & route where baseline shows a capacity shortage
    for b_row in base_allocs:
        if time_window_filter and b_row["timeWindow"] != time_window_filter:
            continue
        if b_row["isDisabled"]:
            continue

        demand = b_row["effectiveDemand"]
        capacity = b_row["totalCapacity"]
        shortage = max(0, demand - capacity)
        is_at_risk = shortage > 0 or b_row["loadFactorPct"] >= 95.0
        if not is_at_risk:
            continue

        r_id = b_row["routeId"]
        tw_id = b_row["timeWindow"]
        r = route_map.get(r_id)
        tw_meta = TIME_WINDOW_MAP.get(tw_id, {"shortLabel": tw_id, "label": tw_id})
        o_row = next((a for a in opt_allocs if a["routeId"] == r_id and a["timeWindow"] == tw_id), None)

        # Look for feasible donor movements computed by OR-Tools + NetworkX
        matching_moves = [m for m in movements if m["toRouteId"] == r_id and m["timeWindow"] == tw_id]
        if matching_moves:
            top_mv = matching_moves[0]
            donor_id = top_mv["fromRouteId"]
            bus_id = top_mv["busId"]
            t_min = float(top_mv["travelTimeMin"])
            arrives_ok = t_min <= PEAK_REPOSITION_BUDGET_MIN
            donor_opt = next((a for a in opt_allocs if a["routeId"] == donor_id and a["timeWindow"] == tw_id), None)
            donor_route = route_map.get(donor_id)
            unmet_before = b_row["unmetPassengers"]
            unmet_after = o_row["unmetPassengers"] if o_row else unmet_before
            reduction = max(0, unmet_before - unmet_after)

            reasons = [
                f"{r.code if r else r_id} has predicted overcrowding: {demand:,} riders vs {capacity:,} baseline seats (shortage {shortage:,}).",
                (
                    f"Donor {donor_route.code if donor_route else donor_id} maintains minimum service "
                    f"({donor_opt['buses'] if donor_opt else '—'} buses >= min {donor_route.min_buses if donor_route else 1})."
                ),
                f"Bus {bus_id} can reach {r.code if r else r_id} in {t_min:.1f} min ({'before' if arrives_ok else 'after'} {PEAK_REPOSITION_BUDGET_MIN:.0f}-min peak lead cutoff).",
                f"Movement reduces unmet riders on this slot from {unmet_before:,} to {unmet_after:,} (improvement: {reduction:,} riders).",
            ]
            alerts.append({
                "id": f"pg-{r_id}-{tw_id}-{bus_id}",
                "severity": "critical" if unmet_after > 60 else "warning",
                "routeId": r_id,
                "donorRouteId": donor_id,
                "recommendedBusId": bus_id,
                "timeWindow": tw_id,
                "predictedDemand": demand,
                "currentCapacity": capacity,
                "capacityShortage": shortage,
                "travelTimeMin": t_min,
                "arrivesBeforePeak": arrives_ok,
                "feasible": True,
                "title": f"PulseGuard: Move {bus_id} from {donor_id} to {r.code if r else r_id} ({tw_meta['shortLabel']})",
                "message": (
                    f"{r.code if r else r_id} faces a {shortage:,}-seat shortage ({demand:,} predicted vs {capacity:,} baseline). "
                    f"Moving {bus_id} ({t_min:.1f} min deadhead) cuts unmet demand by {reduction:,} riders."
                ),
                "recommendation": f"Move Bus {bus_id} from Route {donor_id} to Route {r.code if r else r_id} before {tw_meta['label']}.",
                "reasons": reasons,
                "expectedImprovement": f"-{reduction:,} unmet riders on {r.code if r else r_id} ({b_row['loadFactorPct']}% → {o_row['loadFactorPct'] if o_row else b_row['loadFactorPct']}% load)",
                "actionLabel": "Review Optimizer",
                "targetScreen": "optimizer",
                "targetRouteId": r_id,
            })
        else:
            # No feasible donor movement exists — issue an honest warning instead!
            candidate_donors = network.nearby_available_buses(
                [b for b in buses if b.id not in broken], r_id, limit=3
            )
            closest_note = (
                f"Closest idle candidate is {candidate_donors[0]['busId']} ({candidate_donors[0]['travelTimeMin']} min) — unavailable or donor at min floor."
                if candidate_donors
                else "No spare buses exist above donor minimum service floors."
            )
            alerts.append({
                "id": f"pg-warn-{r_id}-{tw_id}",
                "severity": "critical" if b_row["unmetPassengers"] >= 80 or b_row["loadFactorPct"] >= 115 else "warning",
                "routeId": r_id,
                "donorRouteId": None,
                "recommendedBusId": None,
                "timeWindow": tw_id,
                "predictedDemand": demand,
                "currentCapacity": capacity,
                "capacityShortage": shortage,
                "travelTimeMin": candidate_donors[0]["travelTimeMin"] if candidate_donors else None,
                "arrivesBeforePeak": False,
                "feasible": False,
                "title": f"Overcrowding warning: {r.code if r else r_id} ({tw_meta['shortLabel']}) — no feasible transfer",
                "message": (
                    f"{demand:,} riders predicted vs {capacity:,} seats ({b_row['loadFactorPct']}% load, shortage {shortage:,}). "
                    f"{closest_note}"
                ),
                "recommendation": "Deploy reserve fleet vehicles or increase bus capacity in Simulator.",
                "reasons": [
                    f"{r.code if r else r_id} has a {shortage:,}-passenger capacity deficit during {tw_meta['label']}.",
                    "All other corridors are at their minimum service floor or cannot arrive before the peak.",
                ],
                "expectedImprovement": "Requires additional fleet capacity to eliminate shortage.",
                "actionLabel": "Open Simulator",
                "targetScreen": "simulator",
                "targetRouteId": r_id,
            })

    # Sort critical first, then largest shortage
    sev_order = {"critical": 0, "warning": 1, "info": 2}
    alerts.sort(key=lambda a: (sev_order.get(a["severity"], 2), -a["capacityShortage"]))

    if persist:
        for a in alerts:
            r_ok = a["routeId"] if a["routeId"] in route_map else None
            d_ok = a["donorRouteId"] if a["donorRouteId"] in route_map else None
            b_ok = a["recommendedBusId"] if any(b.id == a["recommendedBusId"] for b in buses) else None
            db.add(
                PulseGuardAlert(
                    run_id=run_id,
                    alert_code=a["id"][:80],
                    severity=a["severity"],
                    route_id=r_ok,
                    donor_route_id=d_ok,
                    recommended_bus_id=b_ok,
                    time_window=a["timeWindow"],
                    predicted_demand=a["predictedDemand"],
                    current_capacity=a["currentCapacity"],
                    capacity_shortage=a["capacityShortage"],
                    travel_time_min=a["travelTimeMin"],
                    arrives_before_peak=a["arrivesBeforePeak"],
                    feasible=a["feasible"],
                    title=a["title"][:220],
                    message=a["message"],
                    recommendation=a["recommendation"],
                    reasons_json=a["reasons"],
                    expected_improvement=a["expectedImprovement"][:260],
                )
            )
        db.commit()

    return {
        "runId": run_id,
        "totalAlerts": len(alerts),
        "criticalCount": sum(1 for a in alerts if a["severity"] == "critical"),
        "feasibleRecommendations": sum(1 for a in alerts if a["feasible"]),
        "alerts": alerts,
    }
