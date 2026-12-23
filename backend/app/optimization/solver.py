"""Dynamic fleet allocation engine powered by Google OR-Tools CP-SAT + discrete-time queue simulation."""

from __future__ import annotations

import math
import uuid
from typing import Any, Dict, List, Optional, Tuple

from ortools.sat.python import cp_model
from sqlalchemy.orm import Session

from app.models.transit import Bus, BusMovement, FleetAllocation, Route
from app.network.graph import PEAK_REPOSITION_BUDGET_MIN, TransitNetworkEngine
from app.schemas.transit import ScenarioConfigIn
from app.services.seed_data import TIME_WINDOWS, TIME_WINDOW_MAP


def build_effective_demand(
    base_forecasts: Dict[str, Dict[str, int]],
    scenario: ScenarioConfigIn,
    routes: List[Route],
    network: TransitNetworkEngine,
) -> Tuple[Dict[str, Dict[str, int]], Dict[str, Dict[str, int]], Dict[str, Dict[str, int]]]:
    predicted: Dict[str, Dict[str, int]] = {}
    spillover: Dict[str, Dict[str, int]] = {}
    effective: Dict[str, Dict[str, int]] = {}
    disabled = set(scenario.disabledRouteIds)

    for r in routes:
        predicted[r.id] = {tw["id"]: 0 for tw in TIME_WINDOWS}
        spillover[r.id] = {tw["id"]: 0 for tw in TIME_WINDOWS}
        effective[r.id] = {tw["id"]: 0 for tw in TIME_WINDOWS}

    for r in routes:
        r_mult = float(scenario.routeDemandMultipliers.get(r.id, 1.0))
        for tw in TIME_WINDOWS:
            tw_id = tw["id"]
            surge = 1.32 if (scenario.peakSurgeMode and tw["is_peak"]) else 1.0
            val = max(0, int(round(float(base_forecasts.get(r.id, {}).get(tw_id, 200)) * scenario.demandMultiplier * r_mult * surge)))
            predicted[r.id][tw_id] = val
            if r.id not in disabled:
                effective[r.id][tw_id] = val

    # Redistribute 38% of closed corridor demand onto connected corridors via shared NetworkX stops
    for d_id in disabled:
        if d_id not in predicted:
            continue
        neighbors = [nid for nid in network.get_connected_route_ids(d_id) if nid not in disabled]
        if not neighbors:
            continue
        for tw in TIME_WINDOWS:
            tw_id = tw["id"]
            share = int(round((predicted[d_id][tw_id] * 0.38) / len(neighbors)))
            for n_id in neighbors:
                if n_id in spillover:
                    spillover[n_id][tw_id] += share
                    effective[n_id][tw_id] += share

    return effective, predicted, spillover


def simulate_route_window(
    route: Route,
    tw_id: str,
    predicted_demand: int,
    effective_demand: int,
    spillover_added: int,
    buses: int,
    bus_capacity: int,
    cost_per_km: float,
    is_disabled: bool,
    repositioned_in: int,
    travel_time_increase_pct: float = 0.0,
    assigned_bus_ids: Optional[List[str]] = None,
    solver_status: str = "OPTIMAL",
    decision_reason: str = "",
) -> Dict[str, Any]:
    """Transparent 2-minute discrete-time arrival & boarding queue model."""
    tw = TIME_WINDOW_MAP[tw_id]
    duration_min = int(tw["durationMinutes"])
    tf = 1.0 + max(0.0, travel_time_increase_pct) / 100.0
    eff_round_trip = max(12.0, route.round_trip_duration_min * tf)

    if is_disabled:
        return {
            "routeId": route.id,
            "timeWindow": tw_id,
            "predictedDemand": predicted_demand,
            "effectiveDemand": 0,
            "spilloverAdded": 0,
            "isDisabled": True,
            "buses": 0,
            "assignedBusIds": [],
            "trips": 0,
            "headwayMin": None,
            "totalCapacity": 0,
            "loadFactorPct": 0.0,
            "avgWaitMin": 0.0,
            "unmetPassengers": int(round(predicted_demand * 0.62)),
            "passengersServed": 0,
            "vehicleHours": 0.0,
            "vehicleDistanceKm": 0.0,
            "operatingCost": 0.0,
            "repositionedIn": 0,
            "repositionedMin": 0.0,
            "riskLevel": "Disabled",
            "solverStatus": solver_status,
            "decisionReason": decision_reason or f"{route.code} is closed; 38% of demand diverted to connected routes.",
        }

    if buses <= 0:
        return {
            "routeId": route.id,
            "timeWindow": tw_id,
            "predictedDemand": predicted_demand,
            "effectiveDemand": effective_demand,
            "spilloverAdded": spillover_added,
            "isDisabled": False,
            "buses": 0,
            "assignedBusIds": [],
            "trips": 0,
            "headwayMin": None,
            "totalCapacity": 0,
            "loadFactorPct": 100.0 if effective_demand > 0 else 0.0,
            "avgWaitMin": 45.0 if effective_demand > 0 else 0.0,
            "unmetPassengers": effective_demand,
            "passengersServed": 0,
            "vehicleHours": 0.0,
            "vehicleDistanceKm": 0.0,
            "operatingCost": 0.0,
            "repositionedIn": 0,
            "repositionedMin": 0.0,
            "riskLevel": "Overcrowded" if effective_demand > 0 else "Nominal",
            "solverStatus": solver_status,
            "decisionReason": decision_reason or f"No buses assigned to {route.code} during {tw['label']}.",
        }

    headway_min = eff_round_trip / buses
    trips = max(1, int(math.floor((buses * duration_min) / eff_round_trip)))

    step_min = 2
    total_steps = duration_min // step_min
    weights = [0.8 + 0.4 * math.sin(math.pi * s / max(1, total_steps - 1)) for s in range(total_steps)]
    w_sum = sum(weights)

    queue = 0.0
    total_wait_person_min = 0.0
    served = 0.0
    next_bus_time = headway_min * 0.5
    buses_dispatched = 0

    for s in range(total_steps):
        t = (s + 1) * step_min
        arrivals = (effective_demand * weights[s]) / w_sum
        queue += arrivals
        total_wait_person_min += queue * step_min
        while t >= next_bus_time and buses_dispatched < trips:
            boardable = min(queue, float(bus_capacity))
            queue -= boardable
            served += boardable
            buses_dispatched += 1
            next_bus_time += headway_min

    while buses_dispatched < trips:
        boardable = min(queue, float(bus_capacity))
        queue -= boardable
        served += boardable
        buses_dispatched += 1

    total_capacity = trips * bus_capacity
    unmet = max(0, int(round(queue)))
    passengers_served = max(0, min(effective_demand, int(round(served))))
    avg_wait = (
        round(
            min(
                42.0,
                max(headway_min * 0.42, total_wait_person_min / effective_demand + ((unmet / effective_demand) * 14.0 if unmet > 0 else 0.0)),
            ),
            1,
        )
        if effective_demand > 0
        else 0.0
    )

    load_factor = round((effective_demand / total_capacity) * 100.0, 1) if total_capacity > 0 else 0.0
    rep_min = round(repositioned_in * route.repositioning_min * tf, 1)
    deadhead_km = rep_min * 0.42
    veh_dist = round(trips * route.distance_km * 2.0 + deadhead_km, 1)
    veh_hours = round(buses * float(tw["hours"]) + rep_min / 60.0, 1)
    op_cost = round(veh_dist * cost_per_km, 0)

    if load_factor >= 95.0 or unmet > effective_demand * 0.04:
        risk = "Overcrowded"
    elif load_factor >= 80.0 or avg_wait >= 15.0:
        risk = "Elevated"
    else:
        risk = "Nominal"

    return {
        "routeId": route.id,
        "timeWindow": tw_id,
        "predictedDemand": predicted_demand,
        "effectiveDemand": effective_demand,
        "spilloverAdded": spillover_added,
        "isDisabled": False,
        "buses": buses,
        "assignedBusIds": assigned_bus_ids or [],
        "trips": trips,
        "headwayMin": round(headway_min, 1),
        "totalCapacity": total_capacity,
        "loadFactorPct": load_factor,
        "avgWaitMin": avg_wait,
        "unmetPassengers": unmet,
        "passengersServed": passengers_served,
        "vehicleHours": veh_hours,
        "vehicleDistanceKm": veh_dist,
        "operatingCost": op_cost,
        "repositionedIn": repositioned_in,
        "repositionedMin": rep_min,
        "riskLevel": risk,
        "solverStatus": solver_status,
        "decisionReason": decision_reason,
    }


def compute_baseline_counts(scenario: ScenarioConfigIn, routes: List[Route], available_count: int) -> Dict[str, int]:
    """Fixed baseline allocation scaled/capped strictly to available_count."""
    disabled = set(scenario.disabledRouteIds)
    counts = {r.id: (0 if r.id in disabled else r.baseline_buses) for r in routes}
    total = sum(counts.values())
    if total <= available_count:
        return counts
    # Deterministically trim highest baseline / lowest priority routes to respect fleet limit
    active = [r for r in routes if r.id not in disabled]
    imp_rank = {"Standard": 0, "Medium": 1, "High": 2}
    while sum(counts.values()) > available_count and any(counts[r.id] > 0 for r in active):
        cand = max(
            [r for r in active if counts[r.id] > 0],
            key=lambda r: (counts[r.id] - r.min_buses, -imp_rank.get(r.importance, 1)),
        )
        counts[cand.id] -= 1
    return counts


def _prepare_available_fleet(
    buses: List[Bus],
    scenario: ScenarioConfigIn,
    routes: List[Route],
) -> List[Bus]:
    """Build active bus pool honoring scenario.fleetSize and breakdownBusIds without mutating DB."""
    broken = set(scenario.breakdownBusIds)
    usable = [b for b in buses if b.is_available and b.status == "available" and b.id not in broken]

    # Respect scenario fleetSize cap or virtual reserve expansion for what-if simulator
    if scenario.fleetSize < len(usable):
        usable = usable[: scenario.fleetSize]
    elif scenario.fleetSize > len(usable):
        extra = scenario.fleetSize - len(usable)
        depot_id = routes[0].route_stops[0].stop_id if routes and routes[0].route_stops else "S01"
        for idx in range(extra):
            usable.append(
                Bus(
                    id=f"V{idx + 1:02d}",
                    registration_no=f"RESERVE-{idx + 1:02d}",
                    capacity=scenario.busCapacity,
                    status="available",
                    depot_stop_id=depot_id,
                    current_route_id=None,
                    current_stop_id=depot_id,
                    fuel_type="Diesel",
                    is_available=True,
                )
            )
    return usable


def solve_window_cp_sat(
    routes: List[Route],
    fleet: List[Bus],
    effective_demand_win: Dict[str, int],
    tw_id: str,
    scenario: ScenarioConfigIn,
    network: TransitNetworkEngine,
) -> Tuple[str, Dict[str, List[str]], List[Dict[str, Any]], List[str]]:
    """
    Solve integer bus-to-route assignment for a single time window using Google OR-Tools CP-SAT.
    Returns (solver_status, assigned_bus_ids_by_route, movements, notes).
    """
    disabled = set(scenario.disabledRouteIds)
    active_routes = [r for r in routes if r.id not in disabled]
    tw = TIME_WINDOW_MAP[tw_id]
    duration_min = int(tw["durationMinutes"])
    tf = 1.0 + max(0.0, scenario.travelTimeIncreasePct) / 100.0
    notes: List[str] = []

    if not active_routes:
        return "INFEASIBLE", {r.id: [] for r in routes}, [], ["All routes are disabled; no feasible service assignment."]

    total_min_req = sum(r.min_buses for r in active_routes)
    enforce_min = len(fleet) >= total_min_req
    if not enforce_min:
        notes.append(
            f"INFEASIBLE strict minimum service: {len(fleet)} buses available vs {total_min_req} required across "
            f"{len(active_routes)} active routes. Relaxing minimum floor to maximize coverage."
        )

    # Precompute bus->route travel times & feasibility matrix via NetworkX/OSRM
    travel_info: Dict[Tuple[str, str], Tuple[float, float, str, bool]] = {}
    for b in fleet:
        for r in active_routes:
            t_min, d_km, src = network.estimate_route_reposition_time(b.current_route_id, r.id)
            feasible = (t_min <= PEAK_REPOSITION_BUDGET_MIN) or (b.current_route_id == r.id)
            travel_info[(b.id, r.id)] = (t_min, d_km, src, feasible)

    model = cp_model.CpModel()

    # Decision variables x[(bus_id, route_id)] in {0, 1}
    x: Dict[Tuple[str, str], cp_model.IntVar] = {}
    for b in fleet:
        for r in active_routes:
            _, _, _, is_feas = travel_info[(b.id, r.id)]
            var = model.NewBoolVar(f"x_{b.id}_{r.id}")
            if not is_feas:
                model.Add(var == 0)  # Hard constraint: never assign unreachable buses
            x[(b.id, r.id)] = var

    # Hard constraint 1: Each bus assigned to AT MOST ONE route simultaneously
    for b in fleet:
        model.Add(sum(x[(b.id, r.id)] for r in active_routes) <= 1)

    # Hard constraint 2: Route min/max bus requirements
    n_vars: Dict[str, cp_model.IntVar] = {}
    for r in active_routes:
        n_r = model.NewIntVar(0, max(r.max_buses, len(fleet)), f"n_{r.id}")
        model.Add(n_r == sum(x[(b.id, r.id)] for b in fleet))
        if enforce_min:
            model.Add(n_r >= r.min_buses)
        model.Add(n_r <= r.max_buses)
        n_vars[r.id] = n_r

    # Objective terms (integer scaled for CP-SAT precision)
    # 1. Minimize unmet demand & overcrowding (demand - seats_per_bus * n_r)
    # 2. Penalize unnecessary bus movements (weighted by maxRepositionPenalty)
    # 3. Prioritize High importance corridors & shorter headway waiting proxy
    obj_terms = []
    imp_weight = {"High": 125, "Medium": 100, "Standard": 82}
    move_penalty_weight = int(round(140 * scenario.maxRepositionPenalty))

    for r in active_routes:
        dem = max(0, int(effective_demand_win.get(r.id, 0)))
        eff_rt = max(12.0, r.round_trip_duration_min * tf)
        cap_per_bus = max(1, int(round((duration_min / eff_rt) * scenario.busCapacity)))

        # Unmet demand slack >= dem - cap_per_bus * n_r
        unmet_r = model.NewIntVar(0, max(0, dem), f"unmet_{r.id}")
        model.Add(unmet_r >= dem - cap_per_bus * n_vars[r.id])

        # Soft crowding buffer: target <= 88% load factor to minimize standing overcrowding & wait spikes
        target_cap_per_bus = max(1, int(round(cap_per_bus * 0.88)))
        crowd_r = model.NewIntVar(0, max(0, dem), f"crowd_{r.id}")
        model.Add(crowd_r >= dem - target_cap_per_bus * n_vars[r.id])

        w = imp_weight.get(r.importance, 100)
        obj_terms.append(unmet_r * (w * 12))
        obj_terms.append(crowd_r * (w * 2))

        # Slight idle-bus cost penalty to avoid deploying buses unnecessarily during quiet night windows
        idle_pen = 60 if dem < cap_per_bus * 1.5 else 15
        obj_terms.append(n_vars[r.id] * idle_pen)

        # Headway/wait proxy: reward coverage up to demand ratio
        for b in fleet:
            if b.current_route_id != r.id:
                t_min, _, _, _ = travel_info[(b.id, r.id)]
                t_cost = int(round(move_penalty_weight + t_min * 3.0))
                obj_terms.append(x[(b.id, r.id)] * t_cost)

    model.Minimize(sum(obj_terms))

    solver = cp_model.CpSolver()
    solver.parameters.max_time_in_seconds = 3.0
    solver.parameters.num_search_workers = 1
    status_code = solver.Solve(model)

    status_map = {
        cp_model.OPTIMAL: "OPTIMAL",
        cp_model.FEASIBLE: "FEASIBLE",
        cp_model.INFEASIBLE: "INFEASIBLE",
        cp_model.MODEL_INVALID: "INFEASIBLE",
        cp_model.UNKNOWN: "UNKNOWN",
    }
    status_label = status_map.get(status_code, "INFEASIBLE")
    if status_code not in (cp_model.OPTIMAL, cp_model.FEASIBLE):
        notes.append(f"CP-SAT solver returned {status_label}: travel-time or capacity constraints cannot be satisfied simultaneously.")
        return "INFEASIBLE", {r.id: [] for r in routes}, [], notes

    if not enforce_min:
        status_label = "INFEASIBLE_RELAXED"

    assigned: Dict[str, List[str]] = {r.id: [] for r in routes}
    movements: List[Dict[str, Any]] = []
    for b in fleet:
        for r in active_routes:
            if solver.Value(x[(b.id, r.id)]) == 1:
                assigned[r.id].append(b.id)
                if b.current_route_id and b.current_route_id != r.id:
                    t_min, d_km, src, _ = travel_info[(b.id, r.id)]
                    movements.append({
                        "timeWindow": tw_id,
                        "busId": b.id,
                        "fromRouteId": b.current_route_id,
                        "toRouteId": r.id,
                        "travelTimeMin": t_min,
                        "distanceKm": d_km,
                        "travelTimeSource": src,
                        "feasible": True,
                        "reason": (
                            f"Moved {b.id} from {b.current_route_id} to {r.id} "
                            f"({t_min:.1f} min via {src.replace('_', ' ')})."
                        ),
                    })

    return status_label, assigned, movements, notes


def _summarize_allocations(
    label: str,
    allocations: List[Dict[str, Any]],
    fleet_size: int,
    constraints_valid: bool,
    constraint_notes: List[str],
    solver_status: str,
) -> Dict[str, Any]:
    total_demand = sum(a["effectiveDemand"] for a in allocations)
    total_served = sum(a["passengersServed"] for a in allocations)
    total_unmet = sum(a["unmetPassengers"] for a in allocations)
    total_cap = sum(a["totalCapacity"] for a in allocations if not a["isDisabled"])
    total_km = round(sum(a["vehicleDistanceKm"] for a in allocations), 1)
    total_hours = round(sum(a["vehicleHours"] for a in allocations), 1)
    total_cost = round(sum(a["operatingCost"] for a in allocations), 0)
    total_moves = sum(a["repositionedIn"] for a in allocations)
    overcrowded = sum(1 for a in allocations if not a["isDisabled"] and a["riskLevel"] == "Overcrowded")

    active = [a for a in allocations if not a["isDisabled"] and a["effectiveDemand"] > 0]
    avg_wait = round(
        sum(a["avgWaitMin"] * a["effectiveDemand"] for a in active) / sum(a["effectiveDemand"] for a in active),
        1,
    ) if active else 0.0

    max_buses_win = 0
    for tw in TIME_WINDOWS:
        b_win = sum(a["buses"] for a in allocations if a["timeWindow"] == tw["id"])
        max_buses_win = max(max_buses_win, b_win)

    cap_util = round(min(200.0, (total_demand / total_cap) * 100.0), 1) if total_cap > 0 else 0.0
    fleet_util = round(min(100.0, (max_buses_win / fleet_size) * 100.0), 1) if fleet_size > 0 else 0.0

    return {
        "label": label,
        "allocations": allocations,
        "totalBusesAllocatedMax": max_buses_win,
        "totalBusHours": total_hours,
        "totalVehicleKm": total_km,
        "totalOperatingCost": total_cost,
        "totalDemand": total_demand,
        "totalServed": total_served,
        "totalUnmet": total_unmet,
        "avgWaitMin": avg_wait,
        "capacityUtilizationPct": cap_util,
        "fleetUtilizationPct": fleet_util,
        "totalRepositionMoves": total_moves,
        "overcrowdedSlots": overcrowded,
        "constraintsValid": constraints_valid,
        "constraintNotes": constraint_notes,
        "solverStatus": solver_status,
    }


def _pct_delta(new: float, old: float) -> float:
    if old == 0:
        return 0.0 if new == 0 else 100.0
    return round(((new - old) / old) * 100.0, 1)


def run_fleet_optimization(
    db: Session,
    routes: List[Route],
    buses: List[Bus],
    base_forecasts: Dict[str, Dict[str, int]],
    scenario: ScenarioConfigIn,
    network: TransitNetworkEngine,
    persist: bool = False,
) -> Dict[str, Any]:
    """Compare baseline fixed allocation vs OR-Tools CP-SAT optimized allocation across all 4 windows."""
    run_id = f"opt_{uuid.uuid4().hex[:10]}"
    disabled = set(scenario.disabledRouteIds)
    fleet = _prepare_available_fleet(buses, scenario, routes)
    available_count = len(fleet)

    effective, predicted, spillover = build_effective_demand(base_forecasts, scenario, routes, network)
    baseline_counts = compute_baseline_counts(scenario, routes, available_count)

    baseline_allocs: List[Dict[str, Any]] = []
    optimized_allocs: List[Dict[str, Any]] = []
    all_movements: List[Dict[str, Any]] = []
    all_notes: List[str] = []
    window_statuses: List[str] = []

    for tw in TIME_WINDOWS:
        tw_id = tw["id"]
        eff_win = {r.id: effective[r.id][tw_id] for r in routes}

        # Baseline evaluation (same demand, capacity, travel time assumptions!)
        for r in routes:
            b_cnt = baseline_counts.get(r.id, 0)
            baseline_allocs.append(
                simulate_route_window(
                    route=r,
                    tw_id=tw_id,
                    predicted_demand=predicted[r.id][tw_id],
                    effective_demand=effective[r.id][tw_id],
                    spillover_added=spillover[r.id][tw_id],
                    buses=b_cnt,
                    bus_capacity=scenario.busCapacity,
                    cost_per_km=scenario.costPerKm,
                    is_disabled=r.id in disabled,
                    repositioned_in=0,
                    travel_time_increase_pct=scenario.travelTimeIncreasePct,
                    solver_status="BASELINE",
                    decision_reason=f"Fixed baseline assignment ({b_cnt} buses).",
                )
            )

        # CP-SAT optimization
        status, assigned_map, moves, notes = solve_window_cp_sat(
            routes=routes,
            fleet=fleet,
            effective_demand_win=eff_win,
            tw_id=tw_id,
            scenario=scenario,
            network=network,
        )
        window_statuses.append(status)
        all_notes.extend(notes)

        move_counts_in: Dict[str, int] = {}
        for mv in moves:
            move_counts_in[mv["toRouteId"]] = move_counts_in.get(mv["toRouteId"], 0) + 1
            all_movements.append(mv)

        for r in routes:
            bus_ids = assigned_map.get(r.id, [])
            b_cnt = len(bus_ids)
            base_cnt = baseline_counts.get(r.id, 0)
            delta = b_cnt - base_cnt
            if r.id in disabled:
                reason = f"{r.code} closed; passengers redistributed across connected corridors."
            elif delta > 0:
                reason = f"Added +{delta} bus(es) ({', '.join(bus_ids)}) to meet {effective[r.id][tw_id]} riders and reduce crowding."
            elif delta < 0:
                reason = f"Reassigned {abs(delta)} surplus bus(es) while preserving {r.min_buses}-bus minimum service floor."
            else:
                reason = f"Maintained {b_cnt} bus(es) ({', '.join(bus_ids)}); capacity matches predicted demand."

            optimized_allocs.append(
                simulate_route_window(
                    route=r,
                    tw_id=tw_id,
                    predicted_demand=predicted[r.id][tw_id],
                    effective_demand=effective[r.id][tw_id],
                    spillover_added=spillover[r.id][tw_id],
                    buses=b_cnt,
                    bus_capacity=scenario.busCapacity,
                    cost_per_km=scenario.costPerKm,
                    is_disabled=r.id in disabled,
                    repositioned_in=move_counts_in.get(r.id, 0),
                    travel_time_increase_pct=scenario.travelTimeIncreasePct,
                    assigned_bus_ids=bus_ids,
                    solver_status=status,
                    decision_reason=reason,
                )
            )

    # Aggregate overall solver status honestly
    if all(s == "OPTIMAL" for s in window_statuses):
        overall_status = "OPTIMAL"
        constraints_valid = True
    elif any(s == "INFEASIBLE" for s in window_statuses):
        overall_status = "INFEASIBLE"
        constraints_valid = False
    elif any(s == "INFEASIBLE_RELAXED" for s in window_statuses):
        overall_status = "INFEASIBLE_RELAXED"
        constraints_valid = False
    else:
        overall_status = "FEASIBLE"
        constraints_valid = True

    base_summary = _summarize_allocations("Baseline", baseline_allocs, max(1, available_count), True, [], "BASELINE")
    opt_summary = _summarize_allocations("Optimized", optimized_allocs, max(1, available_count), constraints_valid, list(dict.fromkeys(all_notes)), overall_status)

    # Build plain-English recommendations matching frontend Recommendation interface
    recommendations: List[Dict[str, Any]] = []
    if disabled:
        for d_id in disabled:
            recommendations.append({
                "id": f"disruption-{d_id}",
                "timeWindow": "morning",
                "type": "disruption",
                "priority": "high",
                "title": f"Corridor {d_id} closed — spillover rerouted",
                "routeIds": [d_id],
                "reason": "38% of normal demand is rerouted onto connected routes sharing interchange hubs in NetworkX.",
                "limitation": "Remaining 62% of riders may experience unmet trips until service resumes.",
                "impactSummary": "Diversion active",
            })

    for tw in TIME_WINDOWS:
        tw_id = tw["id"]
        tw_moves = [m for m in all_movements if m["timeWindow"] == tw_id]
        if tw_moves:
            grouped: Dict[Tuple[str, str], List[Dict[str, Any]]] = {}
            for m in tw_moves:
                grouped.setdefault((m["fromRouteId"], m["toRouteId"]), []).append(m)
            for (fr, to), items in grouped.items():
                b_list = ", ".join(x["busId"] for x in items)
                avg_t = round(sum(x["travelTimeMin"] for x in items) / len(items), 1)
                recommendations.append({
                    "id": f"move-{tw_id}-{fr}-{to}",
                    "timeWindow": tw_id,
                    "type": "reassign",
                    "priority": "high" if len(items) >= 2 else "medium",
                    "title": f"Move {b_list} from {fr} → {to} ({tw['shortLabel']})",
                    "routeIds": [fr, to],
                    "reason": (
                        f"CP-SAT shifted {len(items)} bus(es) from lower-load {fr} to higher-demand {to} "
                        f"with {avg_t} min repositioning time ({items[0]['travelTimeSource'].replace('_', ' ')})."
                    ),
                    "limitation": "Donor route retains at least its minimum service floor.",
                    "impactSummary": f"+{len(items)} bus{'es' if len(items) > 1 else ''} on {to}",
                })

    if not constraints_valid:
        recommendations.append({
            "id": "constraint-warning",
            "timeWindow": "morning",
            "type": "constraint",
            "priority": "high",
            "title": "Fleet constraint warning",
            "routeIds": [r.id for r in routes if r.id not in disabled],
            "reason": all_notes[0] if all_notes else "Available buses cannot meet all minimum service requirements.",
            "limitation": "Additional reserve vehicles or temporary route consolidation required.",
            "impactSummary": overall_status,
        })

    if not recommendations:
        recommendations.append({
            "id": "optimal-balance",
            "timeWindow": "morning",
            "type": "optimal",
            "priority": "info",
            "title": "Current fleet allocation is well-balanced",
            "routeIds": [],
            "reason": "OR-Tools CP-SAT found no beneficial reassignments under the current demand and constraints.",
            "limitation": "Monitor unexpected surges using PulseGuard.",
            "impactSummary": "Balanced",
        })

    if persist:
        for mode_label, allocs in (("baseline", baseline_allocs), ("optimized", optimized_allocs)):
            for a in allocs:
                db.add(
                    FleetAllocation(
                        run_id=run_id,
                        mode=mode_label,
                        route_id=a["routeId"],
                        time_window=a["timeWindow"],
                        predicted_demand=a["predictedDemand"],
                        effective_demand=a["effectiveDemand"],
                        spillover_added=a["spilloverAdded"],
                        is_disabled=a["isDisabled"],
                        buses_assigned=a["buses"],
                        assigned_bus_ids=a["assignedBusIds"],
                        trips=a["trips"],
                        headway_min=a["headwayMin"],
                        total_capacity=a["totalCapacity"],
                        load_factor_pct=a["loadFactorPct"],
                        avg_wait_min=a["avgWaitMin"],
                        passengers_served=a["passengersServed"],
                        unmet_passengers=a["unmetPassengers"],
                        operating_cost=a["operatingCost"],
                        risk_level=a["riskLevel"],
                        solver_status=a["solverStatus"],
                        decision_reason=a["decisionReason"],
                    )
                )
        for mv in all_movements:
            b_exists = any(b.id == mv["busId"] and not b.id.startswith("V") for b in buses)
            db.add(
                BusMovement(
                    run_id=run_id,
                    time_window=mv["timeWindow"],
                    bus_id=mv["busId"] if b_exists else None,
                    from_route_id=mv["fromRouteId"],
                    to_route_id=mv["toRouteId"],
                    travel_time_min=mv["travelTimeMin"],
                    distance_km=mv["distanceKm"],
                    travel_time_source=mv["travelTimeSource"],
                    feasible=mv["feasible"],
                    reason=mv["reason"],
                    expected_unmet_reduction=max(0, base_summary["totalUnmet"] - opt_summary["totalUnmet"]),
                )
            )
        db.commit()

    return {
        "runId": run_id,
        "solverEngine": "Google OR-Tools CP-SAT",
        "solverStatus": overall_status,
        "availableBuses": available_count,
        "baseline": base_summary,
        "optimized": opt_summary,
        "busMovements": all_movements,
        "recommendations": recommendations,
        "waitTimeDeltaPct": _pct_delta(opt_summary["avgWaitMin"], base_summary["avgWaitMin"]),
        "unmetDeltaPct": _pct_delta(opt_summary["totalUnmet"], base_summary["totalUnmet"]),
        "costDeltaPct": _pct_delta(opt_summary["totalOperatingCost"], base_summary["totalOperatingCost"]),
        "fleetUtilDeltaPts": round(opt_summary["fleetUtilizationPct"] - base_summary["fleetUtilizationPct"], 1),
        "capacityUtilDeltaPts": round(opt_summary["capacityUtilizationPct"] - base_summary["capacityUtilizationPct"], 1),
    }
