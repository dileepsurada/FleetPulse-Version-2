"""Emergency simulation engine cloning scenario state without mutating original historical data."""

from __future__ import annotations

import uuid
from typing import Any, Dict

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.ml.engine import predict_future_demand
from app.models.transit import Bus, Route, SimulationResult, SimulationScenario
from app.network.graph import build_network_engine
from app.optimization.solver import run_fleet_optimization
from app.pulseguard.engine import run_pulseguard_analysis
from app.schemas.transit import ScenarioConfigIn, SimulationRunRequest


def run_emergency_simulation(db: Session, req: SimulationRunRequest) -> Dict[str, Any]:
    """
    Execute the 9-step emergency simulation workflow:
    1. Copy scenario (never mutating historical passenger rows)
    2. Apply global/per-route demand increases, fleet deltas, breakdowns, closures, travel-time increases
    3. Predict base demand via saved ML bundle
    4. Rebuild NetworkX graph with updated travel times & closures
    5. Run Google OR-Tools CP-SAT fleet optimization
    6. Run PulseGuard overcrowding detection & donor feasibility analysis
    7. Persist simulation result snapshot
    """
    run_id = f"sim_{uuid.uuid4().hex[:10]}"

    # 1. Copy scenario safely
    base_cfg = req.scenario.model_copy(deep=True)
    global_mult = round(base_cfg.demandMultiplier * (1.0 + req.demandIncreasePct / 100.0), 3)
    route_mults = dict(base_cfg.routeDemandMultipliers)
    for rid, mult in req.selectedRouteDemandMultipliers.items():
        route_mults[rid] = round(float(mult), 3)

    merged_disabled = list(dict.fromkeys(list(base_cfg.disabledRouteIds) + list(req.roadClosureRouteIds)))
    merged_breakdowns = list(dict.fromkeys(list(base_cfg.breakdownBusIds) + list(req.breakdownBusIds)))

    # 2. Apply emergency fleet deltas & breakdowns
    effective_fleet_size = max(0, base_cfg.fleetSize + req.fleetSizeDelta)
    if req.breakdownBusIds:
        effective_fleet_size = max(0, effective_fleet_size - len(set(req.breakdownBusIds)))

    sim_scenario = ScenarioConfigIn(
        name=base_cfg.name or "Emergency Simulation",
        fleetSize=effective_fleet_size,
        busCapacity=base_cfg.busCapacity,
        demandMultiplier=min(3.0, global_mult),
        routeDemandMultipliers=route_mults,
        peakSurgeMode=base_cfg.peakSurgeMode,
        targetDayType=base_cfg.targetDayType,
        disabledRouteIds=merged_disabled,
        breakdownBusIds=merged_breakdowns,
        closedStopPairs=base_cfg.closedStopPairs,
        travelTimeIncreasePct=max(base_cfg.travelTimeIncreasePct, req.travelTimeIncreasePct),
        costPerKm=base_cfg.costPerKm,
        maxRepositionPenalty=base_cfg.maxRepositionPenalty,
        modelKey=base_cfg.modelKey,
    )

    routes = db.execute(select(Route).order_by(Route.id)).scalars().all()
    buses = db.execute(select(Bus).order_by(Bus.id)).scalars().all()

    forecast = predict_future_demand(
        db,
        model_key=sim_scenario.modelKey,
        target_day_type=sim_scenario.targetDayType,
        persist=False,
    )
    network = build_network_engine(
        db,
        travel_time_increase_pct=sim_scenario.travelTimeIncreasePct,
        disabled_route_ids=sim_scenario.disabledRouteIds,
    )
    comparison = run_fleet_optimization(
        db=db,
        routes=routes,
        buses=buses,
        base_forecasts=forecast["futureForecasts"],
        scenario=sim_scenario,
        network=network,
        persist=False,
    )
    pulseguard = run_pulseguard_analysis(
        db=db,
        routes=routes,
        buses=buses,
        comparison=comparison,
        network=network,
        disabled_route_ids=sim_scenario.disabledRouteIds,
        breakdown_bus_ids=sim_scenario.breakdownBusIds,
        persist=False,
    )

    scenario_id = None
    if req.saveScenario:
        skey = f"scn_{uuid.uuid4().hex[:8]}"
        scn_obj = SimulationScenario(
            scenario_key=skey,
            name=sim_scenario.name,
            config_json=sim_scenario.model_dump(),
        )
        db.add(scn_obj)
        db.flush()
        scenario_id = scn_obj.id

    summary = {
        "baselineUnmet": comparison["baseline"]["totalUnmet"],
        "optimizedUnmet": comparison["optimized"]["totalUnmet"],
        "baselineAvgWaitMin": comparison["baseline"]["avgWaitMin"],
        "optimizedAvgWaitMin": comparison["optimized"]["avgWaitMin"],
        "totalDemand": comparison["optimized"]["totalDemand"],
        "solverStatus": comparison["solverStatus"],
        "pulseguardAlertCount": pulseguard["totalAlerts"],
        "feasibleRecommendations": pulseguard["feasibleRecommendations"],
    }

    db.add(
        SimulationResult(
            run_id=run_id,
            scenario_id=scenario_id,
            scenario_name=sim_scenario.name,
            solver_status=comparison["solverStatus"],
            input_json=req.model_dump(),
            summary_json=summary,
        )
    )
    db.commit()

    return {
        "runId": run_id,
        "scenarioApplied": sim_scenario.model_dump(),
        "forecast": {
            "targetDateLabel": forecast["targetDateLabel"],
            "selectedModel": forecast["selectedModel"],
            "bestModel": forecast["bestModel"],
        },
        "comparison": comparison,
        "pulseguard": pulseguard,
        "networkStats": network.to_payload()["stats"],
        "historicalDataMutated": False,
    }
