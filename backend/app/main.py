"""FleetPulse FastAPI application exposing all forecasting, optimization, PulseGuard, network, and simulation endpoints."""

from __future__ import annotations

from contextlib import asynccontextmanager
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional

from fastapi import Depends, FastAPI, File, Form, HTTPException, Query, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from sqlalchemy import desc, select, text
from sqlalchemy.orm import Session

from app.config import get_settings
from app.database import DB_BACKEND, SessionLocal, get_db, init_db
from app.ml.engine import get_model_comparison, load_or_train_bundle, predict_future_demand, train_and_evaluate_models
from app.models.transit import (
    Bus,
    DatasetSource,
    FleetAllocation,
    ModelMetric,
    PassengerDemand,
    PulseGuardAlert,
    Route,
    RouteStop,
    SimulationResult,
    Stop,
)
from app.network.graph import build_network_engine
from app.optimization.solver import build_effective_demand, run_fleet_optimization, simulate_route_window
from app.pulseguard.engine import run_pulseguard_analysis
from app.schemas.transit import (
    ApiHealthOut,
    BusOut,
    CustomEvalRequest,
    ForecastPredictRequest,
    ForecastTrainRequest,
    PulseGuardAnalyzeRequest,
    RouteOut,
    RouteWriteRequest,
    ScenarioConfigIn,
    SimulationRunRequest,
    StopOut,
    StopWriteRequest,
)
from app.services.ingestion import import_passenger_demand_csv, parse_gtfs_zip
from app.services.seed_data import (
    TIME_WINDOWS,
    build_corridor_label,
    estimate_road_km,
    generate_synthetic_demand_records,
    seed_initial_database,
)
from app.simulation.engine import run_emergency_simulation


def _serialize_stop(s: Stop) -> Dict[str, Any]:
    return {
        "id": s.id,
        "name": s.name,
        "lat": s.lat,
        "lng": s.lng,
        "zone": s.zone,
        "stopType": s.stop_type,
        "isHub": s.is_hub,
    }


def _serialize_route(r: Route) -> Dict[str, Any]:
    seq_stops = [rs.stop_id for rs in sorted(r.route_stops, key=lambda x: x.sequence)]
    return {
        "id": r.id,
        "code": r.code,
        "name": r.name,
        "corridor": r.corridor,
        "color": r.color,
        "stopIds": seq_stops,
        "distanceKm": r.distance_km,
        "travelDurationMin": r.travel_duration_min,
        "roundTripDurationMin": r.round_trip_duration_min,
        "minBuses": r.min_buses,
        "maxBuses": r.max_buses,
        "baselineBuses": r.baseline_buses,
        "importance": r.importance,
        "repositioningMin": r.repositioning_min,
        "description": r.description,
        "isActive": r.is_active,
    }


def _serialize_bus(b: Bus) -> Dict[str, Any]:
    return {
        "id": b.id,
        "registrationNo": b.registration_no,
        "capacity": b.capacity,
        "status": b.status,
        "depotStopId": b.depot_stop_id,
        "currentRouteId": b.current_route_id,
        "currentStopId": b.current_stop_id,
        "fuelType": b.fuel_type,
        "isAvailable": b.is_available,
    }


def _default_scenario(routes: List[Route]) -> ScenarioConfigIn:
    settings = get_settings()
    return ScenarioConfigIn(
        name="Standard Operations Baseline",
        fleetSize=settings.default_fleet_size,
        busCapacity=settings.default_bus_capacity,
        demandMultiplier=1.0,
        routeDemandMultipliers={r.id: 1.0 for r in routes},
        peakSurgeMode=False,
        targetDayType="weekday",
        disabledRouteIds=[],
        costPerKm=settings.default_cost_per_km,
        maxRepositionPenalty=0.45,
    )


@asynccontextmanager
async def lifespan(_app: FastAPI):
    init_db()
    with SessionLocal() as db:
        seed_initial_database(db)
        load_or_train_bundle(db)
    yield


settings = get_settings()
app = FastAPI(
    title="FleetPulse API",
    description=(
        "Public Transport Demand Forecasting (scikit-learn), Dynamic Fleet Allocation (Google OR-Tools CP-SAT), "
        "Transport Network Analysis (NetworkX + OSRM fallback), and PulseGuard Predictive Overcrowding Prevention."
    ),
    version="1.0.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origin_list,
    allow_credentials=False,
    allow_methods=["GET", "POST", "PUT", "DELETE", "OPTIONS"],
    allow_headers=["Content-Type", "Authorization"],
)


@app.get("/api/health", response_model=ApiHealthOut, tags=["Health"])
def health(db: Session = Depends(get_db)):
    db_ok = True
    try:
        db.execute(text("SELECT 1"))
    except Exception:
        db_ok = False
    active_ds = db.execute(
        select(DatasetSource).where(DatasetSource.is_active.is_(True), DatasetSource.has_passenger_demand.is_(True))
    ).scalars().first()
    classification = "real_or_uploaded" if (active_ds and active_ds.is_real_data) else "synthetic_demo"
    return {
        "status": "ok" if db_ok else "degraded",
        "databaseBackend": DB_BACKEND,
        "databaseConnected": db_ok,
        "routesCount": db.query(Route).count(),
        "stopsCount": db.query(Stop).count(),
        "busesCount": db.query(Bus).count(),
        "demandRecordsCount": db.query(PassengerDemand).count(),
        "trainedModelsCount": db.query(ModelMetric).count(),
        "osrmLiveEnabled": settings.enable_osrm_live,
        "solverEngine": "Google OR-Tools CP-SAT",
        "networkEngine": "NetworkX",
        "dataClassification": classification,
        "timestamp": datetime.now(timezone.utc).isoformat(),
    }


@app.get("/api/dashboard", tags=["Dashboard"])
def get_dashboard(
    target_day_type: str = Query("weekday", pattern="^(weekday|weekend)$"),
    model_key: Optional[str] = Query(None),
    db: Session = Depends(get_db),
):
    routes = db.execute(select(Route).order_by(Route.id)).scalars().all()
    buses = db.execute(select(Bus).order_by(Bus.id)).scalars().all()
    stops = db.execute(select(Stop).order_by(Stop.id)).scalars().all()
    scenario = _default_scenario(routes)
    scenario.targetDayType = target_day_type  # type: ignore[assignment]
    scenario.modelKey = model_key if model_key in ("baseline", "ridge", "forest", "gbdt") else None  # type: ignore[assignment]

    forecast = predict_future_demand(db, model_key=scenario.modelKey, target_day_type=target_day_type)
    network = build_network_engine(db)
    comparison = run_fleet_optimization(db, routes, buses, forecast["futureForecasts"], scenario, network, persist=False)
    pulseguard = run_pulseguard_analysis(db, routes, buses, comparison, network, persist=False)

    active_ds = db.execute(
        select(DatasetSource).where(DatasetSource.is_active.is_(True), DatasetSource.has_passenger_demand.is_(True))
    ).scalars().first()

    return {
        "stops": [_serialize_stop(s) for s in stops],
        "routes": [_serialize_route(r) for r in routes],
        "buses": [_serialize_bus(b) for b in buses],
        "scenario": scenario.model_dump(),
        "forecast": forecast,
        "comparison": comparison,
        "pulseguard": pulseguard,
        "networkStats": network.to_payload()["stats"],
        "dataset": {
            "name": active_ds.name if active_ds else "No active dataset",
            "isRealData": active_ds.is_real_data if active_ds else False,
            "recordCount": active_ds.record_count if active_ds else 0,
            "dateRange": f"{active_ds.date_range_start} to {active_ds.date_range_end}" if active_ds and active_ds.date_range_start else "N/A",
            "sourceName": active_ds.source_name if active_ds else "N/A",
        },
        "databaseBackend": DB_BACKEND,
    }


# --- Routes, Stops, Buses, Network ---
@app.get("/api/routes", response_model=List[RouteOut], tags=["Network"])
def list_routes(db: Session = Depends(get_db)):
    routes = db.execute(select(Route).order_by(Route.id)).scalars().all()
    return [_serialize_route(r) for r in routes]


@app.post("/api/routes", response_model=RouteOut, tags=["Network"])
def create_route(payload: RouteWriteRequest, db: Session = Depends(get_db)):
    stop_map = {s.id: s for s in db.execute(select(Stop)).scalars().all()}
    valid_stops = [sid for sid in payload.stopIds if sid in stop_map]
    if len(valid_stops) < 2:
        raise HTTPException(status_code=400, detail="Route must contain at least 2 valid stop IDs.")

    rid = payload.id.strip() if payload.id else payload.code.strip().upper()
    if db.get(Route, rid):
        raise HTTPException(status_code=409, detail=f"Route ID '{rid}' already exists.")

    corridor = payload.corridor or build_corridor_label(valid_stops, stop_map)
    route = Route(
        id=rid,
        code=payload.code.strip().upper(),
        name=payload.name.strip(),
        corridor=corridor,
        color=payload.color,
        distance_km=payload.distanceKm,
        travel_duration_min=payload.travelDurationMin,
        round_trip_duration_min=payload.roundTripDurationMin,
        min_buses=payload.minBuses,
        max_buses=max(payload.minBuses, payload.maxBuses),
        baseline_buses=payload.baselineBuses,
        importance=payload.importance,
        repositioning_min=payload.repositioningMin,
        description=payload.description.strip(),
        is_active=True,
    )
    db.add(route)
    db.flush()
    for seq, sid in enumerate(valid_stops, start=1):
        prev = valid_stops[seq - 2] if seq > 1 else None
        dist = estimate_road_km(stop_map[prev].lat, stop_map[prev].lng, stop_map[sid].lat, stop_map[sid].lng) if prev else 0.0
        db.add(RouteStop(route_id=rid, stop_id=sid, sequence=seq, distance_km_from_prev=dist, est_travel_min_from_prev=round(dist / 26.0 * 60.0, 1)))
    db.commit()
    db.refresh(route)
    return _serialize_route(route)


@app.put("/api/routes/{route_id}", response_model=RouteOut, tags=["Network"])
def update_route(route_id: str, payload: RouteWriteRequest, db: Session = Depends(get_db)):
    route = db.get(Route, route_id)
    if not route:
        raise HTTPException(status_code=404, detail=f"Route '{route_id}' not found.")
    stop_map = {s.id: s for s in db.execute(select(Stop)).scalars().all()}
    valid_stops = [sid for sid in payload.stopIds if sid in stop_map]
    if len(valid_stops) < 2:
        raise HTTPException(status_code=400, detail="Route must contain at least 2 valid stop IDs.")

    route.code = payload.code.strip().upper()
    route.name = payload.name.strip()
    route.corridor = payload.corridor or build_corridor_label(valid_stops, stop_map)
    route.color = payload.color
    route.distance_km = payload.distanceKm
    route.travel_duration_min = payload.travelDurationMin
    route.round_trip_duration_min = payload.roundTripDurationMin
    route.min_buses = payload.minBuses
    route.max_buses = max(payload.minBuses, payload.maxBuses)
    route.baseline_buses = payload.baselineBuses
    route.importance = payload.importance
    route.repositioning_min = payload.repositioningMin
    route.description = payload.description.strip()

    db.query(RouteStop).filter(RouteStop.route_id == route_id).delete()
    db.flush()
    for seq, sid in enumerate(valid_stops, start=1):
        prev = valid_stops[seq - 2] if seq > 1 else None
        dist = estimate_road_km(stop_map[prev].lat, stop_map[prev].lng, stop_map[sid].lat, stop_map[sid].lng) if prev else 0.0
        db.add(RouteStop(route_id=route_id, stop_id=sid, sequence=seq, distance_km_from_prev=dist, est_travel_min_from_prev=round(dist / 26.0 * 60.0, 1)))
    db.commit()
    db.refresh(route)
    return _serialize_route(route)


@app.delete("/api/routes/{route_id}", tags=["Network"])
def delete_route(route_id: str, db: Session = Depends(get_db)):
    if db.query(Route).count() <= 1:
        raise HTTPException(status_code=400, detail="At least one active bus route must remain.")
    route = db.get(Route, route_id)
    if not route:
        raise HTTPException(status_code=404, detail=f"Route '{route_id}' not found.")
    db.delete(route)
    db.commit()
    return {"deleted": route_id}


@app.post("/api/stops", response_model=StopOut, tags=["Network"])
def create_stop(payload: StopWriteRequest, db: Session = Depends(get_db)):
    sid = payload.id.strip() if payload.id else f"S{db.query(Stop).count() + 1:02d}"
    if db.get(Stop, sid):
        raise HTTPException(status_code=409, detail=f"Stop ID '{sid}' already exists.")
    stop = Stop(
        id=sid,
        name=payload.name.strip(),
        lat=payload.lat,
        lng=payload.lng,
        zone=payload.zone.strip(),
        stop_type=payload.stopType,
        is_hub=payload.isHub,
    )
    db.add(stop)
    db.commit()
    db.refresh(stop)
    return _serialize_stop(stop)


@app.put("/api/stops/{stop_id}", response_model=StopOut, tags=["Network"])
def update_stop(stop_id: str, payload: StopWriteRequest, db: Session = Depends(get_db)):
    stop = db.get(Stop, stop_id)
    if not stop:
        raise HTTPException(status_code=404, detail=f"Stop '{stop_id}' not found.")
    stop.name = payload.name.strip()
    stop.lat = payload.lat
    stop.lng = payload.lng
    stop.zone = payload.zone.strip()
    stop.stop_type = payload.stopType
    stop.is_hub = payload.isHub
    db.commit()
    db.refresh(stop)
    return _serialize_stop(stop)


@app.delete("/api/stops/{stop_id}", tags=["Network"])
def delete_stop(stop_id: str, db: Session = Depends(get_db)):
    stop = db.get(Stop, stop_id)
    if not stop:
        raise HTTPException(status_code=404, detail=f"Stop '{stop_id}' not found.")
    routes = db.execute(select(Route)).scalars().all()
    for r in routes:
        sids = [rs.stop_id for rs in r.route_stops]
        if stop_id in sids and len(sids) <= 2:
            raise HTTPException(status_code=400, detail=f"Cannot delete stop '{stop.name}'; route {r.code} needs at least 2 stops.")
    db.delete(stop)
    db.commit()
    return {"deleted": stop_id}


@app.get("/api/buses", response_model=List[BusOut], tags=["Network"])
def list_buses(db: Session = Depends(get_db)):
    buses = db.execute(select(Bus).order_by(Bus.id)).scalars().all()
    return [_serialize_bus(b) for b in buses]


@app.get("/api/network", tags=["Network"])
def get_network(
    travel_time_increase_pct: float = Query(0.0, ge=0.0, le=200.0),
    db: Session = Depends(get_db),
):
    net = build_network_engine(db, travel_time_increase_pct=travel_time_increase_pct)
    payload = net.to_payload()
    payload["stops"] = [_serialize_stop(s) for s in db.execute(select(Stop).order_by(Stop.id)).scalars().all()]
    payload["routes"] = [_serialize_route(r) for r in db.execute(select(Route).order_by(Route.id)).scalars().all()]
    return payload


@app.get("/api/network/path", tags=["Network"])
def query_network_path(
    from_stop: str = Query(...),
    to_stop: str = Query(...),
    mode: str = Query("fastest", pattern="^(fastest|shortest)$"),
    travel_time_increase_pct: float = Query(0.0, ge=0.0, le=200.0),
    db: Session = Depends(get_db),
):
    net = build_network_engine(db, travel_time_increase_pct=travel_time_increase_pct)
    return net.fastest_path(from_stop, to_stop) if mode == "fastest" else net.shortest_path(from_stop, to_stop)


@app.post("/api/network/reset", tags=["Network"])
def reset_network_defaults(db: Session = Depends(get_db)):
    db.query(RouteStop).delete()
    db.query(Bus).delete()
    db.query(Route).delete()
    db.query(Stop).delete()
    db.commit()
    counts = seed_initial_database(db)
    train_and_evaluate_models(db)
    return {"status": "reset", "counts": counts}


# --- Datasets & Data Transparency ---
@app.get("/api/datasets/summary", tags=["Datasets"])
def datasets_summary(db: Session = Depends(get_db)):
    sources = db.execute(select(DatasetSource).order_by(DatasetSource.is_active.desc(), DatasetSource.id.asc())).scalars().all()
    bundle = load_or_train_bundle(db)
    best_key = bundle["best_model"]
    best_test = bundle["test_scores"][best_key]

    return {
        "databaseBackend": DB_BACKEND,
        "totalDemandRecords": db.query(PassengerDemand).count(),
        "totalRoutes": db.query(Route).count(),
        "totalStops": db.query(Stop).count(),
        "totalBuses": db.query(Bus).count(),
        "mlTransparency": {
            "modelUsed": best_key,
            "trainPeriod": bundle["train_period"],
            "valPeriod": bundle["val_period"],
            "testPeriod": bundle["test_period"],
            "trainSamples": bundle["train_samples"],
            "valSamples": bundle["val_samples"],
            "testSamples": bundle["test_samples"],
            "mae": best_test["mae"],
            "rmse": best_test["rmse"],
            "r2": best_test["r2"],
            "mape": best_test["mape"],
            "selectionCriterion": "Lowest validation RMSE (test split strictly held out)",
        },
        "sources": [
            {
                "id": s.id,
                "key": s.key,
                "name": s.name,
                "category": s.category,
                "sourceName": s.source_name,
                "sourceUrl": s.source_url,
                "license": s.license,
                "isRealData": s.is_real_data,
                "isDownloaded": s.is_downloaded,
                "isActive": s.is_active,
                "cityScope": s.city_scope,
                "recordCount": s.record_count,
                "routeCount": s.route_count,
                "dateRangeStart": s.date_range_start,
                "dateRangeEnd": s.date_range_end,
                "columns": s.columns_json or [],
                "hasPassengerDemand": s.has_passenger_demand,
                "limitations": s.limitations,
                "verificationStatus": s.verification_status,
            }
            for s in sources
        ],
    }


@app.post("/api/datasets/import", tags=["Datasets"])
async def import_csv_dataset(
    file: UploadFile = File(...),
    source_label: str = Form("User Uploaded CSV"),
    city_scope: str = Form("Imported Dataset (verify source provenance)"),
    license_label: str = Form("User-supplied"),
    db: Session = Depends(get_db),
):
    content = await file.read()
    if len(content) > 12 * 1024 * 1024:
        raise HTTPException(status_code=413, detail="CSV file exceeds 12 MB limit.")
    try:
        report = import_passenger_demand_csv(
            db=db,
            file_name=file.filename or "upload.csv",
            content_bytes=content,
            source_label=source_label,
            city_scope=city_scope,
            license_label=license_label,
            replace_existing=True,
        )
        if report.get("retrainRecommended", True):
            forecast = train_and_evaluate_models(db)
        else:
            forecast = predict_future_demand(db)
        return {"report": report, "forecast": forecast}
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@app.post("/api/datasets/import-gtfs", tags=["Datasets"])
async def import_gtfs_dataset(file: UploadFile = File(...), db: Session = Depends(get_db)):
    content = await file.read()
    if len(content) > 25 * 1024 * 1024:
        raise HTTPException(status_code=413, detail="GTFS ZIP exceeds 25 MB limit.")
    try:
        return parse_gtfs_zip(db, file.filename or "gtfs.zip", content)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@app.post("/api/datasets/reset-synthetic", tags=["Datasets"])
def reset_synthetic_dataset(db: Session = Depends(get_db)):
    db.query(DatasetSource).filter(DatasetSource.category == "demand_real").update({"is_active": False})
    db.query(PassengerDemand).delete()
    db.commit()
    count, ds = generate_synthetic_demand_records(db, days=settings.synthetic_days, seed=settings.synthetic_seed)
    forecast = train_and_evaluate_models(db)
    return {"recordsGenerated": count, "datasetName": ds.name, "forecast": forecast}


# --- Machine Learning Forecasting ---
@app.post("/api/forecast/train", tags=["Forecasting"])
def forecast_train(req: ForecastTrainRequest = ForecastTrainRequest(), db: Session = Depends(get_db)):
    try:
        return train_and_evaluate_models(db, target_day_type=req.targetDayType)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@app.post("/api/forecast/predict", tags=["Forecasting"])
def forecast_predict(req: ForecastPredictRequest = ForecastPredictRequest(), db: Session = Depends(get_db)):
    return predict_future_demand(
        db,
        model_key=req.modelKey,
        target_day_type=req.targetDayType,
        route_ids=req.routeIds,
        persist=False,
    )


@app.get("/api/forecast/accuracy", tags=["Forecasting"])
def forecast_accuracy(db: Session = Depends(get_db)):
    comp = get_model_comparison(db)
    best = next((m for m in comp["models"] if m["model"] == comp["bestModel"]), comp["models"][0] if comp["models"] else None)
    return {
        "runId": comp["runId"],
        "bestModel": comp["bestModel"],
        "selectionCriterion": comp["selectionCriterion"],
        "splits": comp["splits"],
        "bestMetrics": best,
    }


@app.get("/api/forecast/model-comparison", tags=["Forecasting"])
def forecast_model_comparison(db: Session = Depends(get_db)):
    return get_model_comparison(db)


# --- Fleet Optimization ---
@app.get("/api/allocation/baseline", tags=["Optimization"])
def allocation_baseline(
    target_day_type: str = Query("weekday", pattern="^(weekday|weekend)$"),
    db: Session = Depends(get_db),
):
    routes = db.execute(select(Route).order_by(Route.id)).scalars().all()
    buses = db.execute(select(Bus).order_by(Bus.id)).scalars().all()
    scenario = _default_scenario(routes)
    scenario.targetDayType = target_day_type  # type: ignore[assignment]
    forecast = predict_future_demand(db, target_day_type=target_day_type)
    network = build_network_engine(db)
    comp = run_fleet_optimization(db, routes, buses, forecast["futureForecasts"], scenario, network, persist=False)
    return comp["baseline"]


@app.post("/api/allocation/optimize", tags=["Optimization"])
def allocation_optimize(scenario: ScenarioConfigIn, db: Session = Depends(get_db)):
    routes = db.execute(select(Route).order_by(Route.id)).scalars().all()
    buses = db.execute(select(Bus).order_by(Bus.id)).scalars().all()
    forecast = predict_future_demand(db, model_key=scenario.modelKey, target_day_type=scenario.targetDayType)
    network = build_network_engine(db, travel_time_increase_pct=scenario.travelTimeIncreasePct, disabled_route_ids=scenario.disabledRouteIds)
    comparison = run_fleet_optimization(db, routes, buses, forecast["futureForecasts"], scenario, network, persist=True)
    pulseguard = run_pulseguard_analysis(
        db,
        routes,
        buses,
        comparison,
        network,
        disabled_route_ids=scenario.disabledRouteIds,
        breakdown_bus_ids=scenario.breakdownBusIds,
        persist=True,
    )
    return {
        "forecast": forecast,
        "comparison": comparison,
        "pulseguard": pulseguard,
    }


@app.get("/api/allocation/results", tags=["Optimization"])
def allocation_results(limit: int = Query(40, ge=1, le=200), db: Session = Depends(get_db)):
    rows = db.execute(select(FleetAllocation).order_by(desc(FleetAllocation.id)).limit(limit)).scalars().all()
    return [
        {
            "runId": r.run_id,
            "mode": r.mode,
            "routeId": r.route_id,
            "timeWindow": r.time_window,
            "predictedDemand": r.predicted_demand,
            "effectiveDemand": r.effective_demand,
            "buses": r.buses_assigned,
            "assignedBusIds": r.assigned_bus_ids or [],
            "loadFactorPct": r.load_factor_pct,
            "avgWaitMin": r.avg_wait_min,
            "passengersServed": r.passengers_served,
            "unmetPassengers": r.unmet_passengers,
            "solverStatus": r.solver_status,
            "decisionReason": r.decision_reason,
        }
        for r in rows
    ]


@app.post("/api/allocation/evaluate-custom", tags=["Optimization"])
def evaluate_custom(req: CustomEvalRequest, db: Session = Depends(get_db)):
    routes = db.execute(select(Route).order_by(Route.id)).scalars().all()
    forecast = predict_future_demand(db, model_key=req.scenario.modelKey, target_day_type=req.scenario.targetDayType)
    network = build_network_engine(db, travel_time_increase_pct=req.scenario.travelTimeIncreasePct, disabled_route_ids=req.scenario.disabledRouteIds)
    eff, pred, spill = build_effective_demand(forecast["futureForecasts"], req.scenario, routes, network)
    disabled = set(req.scenario.disabledRouteIds)

    rows = []
    for r in routes:
        cnt = 0 if r.id in disabled else max(0, int(req.busCounts.get(r.id, 0)))
        rows.append(
            simulate_route_window(
                route=r,
                tw_id=req.timeWindow,
                predicted_demand=pred[r.id][req.timeWindow],
                effective_demand=eff[r.id][req.timeWindow],
                spillover_added=spill[r.id][req.timeWindow],
                buses=cnt,
                bus_capacity=req.scenario.busCapacity,
                cost_per_km=req.scenario.costPerKm,
                is_disabled=r.id in disabled,
                repositioned_in=0,
                travel_time_increase_pct=req.scenario.travelTimeIncreasePct,
                solver_status="CUSTOM",
            )
        )
    active = [x for x in rows if not x["isDisabled"] and x["effectiveDemand"] > 0]
    avg_wait = round(
        sum(x["avgWaitMin"] * x["effectiveDemand"] for x in active) / sum(x["effectiveDemand"] for x in active),
        1,
    ) if active else 0.0
    return {
        "rows": rows,
        "totalBuses": sum(x["buses"] for x in rows),
        "totalUnmet": sum(x["unmetPassengers"] for x in rows),
        "avgWaitMin": avg_wait,
        "totalCost": round(sum(x["operatingCost"] for x in rows), 0),
    }


# --- PulseGuard ---
@app.get("/api/pulseguard/alerts", tags=["PulseGuard"])
def get_pulseguard_alerts(db: Session = Depends(get_db)):
    routes = db.execute(select(Route).order_by(Route.id)).scalars().all()
    buses = db.execute(select(Bus).order_by(Bus.id)).scalars().all()
    scenario = _default_scenario(routes)
    forecast = predict_future_demand(db, target_day_type=scenario.targetDayType)
    network = build_network_engine(db)
    comparison = run_fleet_optimization(db, routes, buses, forecast["futureForecasts"], scenario, network, persist=False)
    return run_pulseguard_analysis(db, routes, buses, comparison, network, persist=False)


@app.post("/api/pulseguard/analyze", tags=["PulseGuard"])
def analyze_pulseguard(req: PulseGuardAnalyzeRequest = PulseGuardAnalyzeRequest(), db: Session = Depends(get_db)):
    routes = db.execute(select(Route).order_by(Route.id)).scalars().all()
    buses = db.execute(select(Bus).order_by(Bus.id)).scalars().all()
    scenario = req.scenario or _default_scenario(routes)
    for rid, pct in req.routeDemandOverridePct.items():
        scenario.routeDemandMultipliers[rid] = round(1.0 + pct / 100.0, 3)

    forecast = predict_future_demand(db, model_key=scenario.modelKey, target_day_type=scenario.targetDayType)
    network = build_network_engine(db, travel_time_increase_pct=scenario.travelTimeIncreasePct, disabled_route_ids=scenario.disabledRouteIds)
    comparison = run_fleet_optimization(db, routes, buses, forecast["futureForecasts"], scenario, network, persist=False)
    pg = run_pulseguard_analysis(
        db,
        routes,
        buses,
        comparison,
        network,
        disabled_route_ids=scenario.disabledRouteIds,
        breakdown_bus_ids=scenario.breakdownBusIds,
        time_window_filter=req.timeWindow,
        persist=True,
    )
    return {"pulseguard": pg, "comparison": comparison}


# --- Emergency Simulation ---
@app.post("/api/simulation/run", tags=["Simulation"])
def simulation_run(req: SimulationRunRequest, db: Session = Depends(get_db)):
    return run_emergency_simulation(db, req)


@app.get("/api/simulation/results", tags=["Simulation"])
def simulation_results(limit: int = Query(20, ge=1, le=100), db: Session = Depends(get_db)):
    rows = db.execute(select(SimulationResult).order_by(desc(SimulationResult.id)).limit(limit)).scalars().all()
    return [
        {
            "runId": r.run_id,
            "scenarioName": r.scenario_name,
            "solverStatus": r.solver_status,
            "inputs": r.input_json,
            "summary": r.summary_json,
            "createdAt": r.created_at.isoformat() if r.created_at else None,
        }
        for r in rows
    ]


# --- Performance Compare ---
@app.get("/api/performance/compare", tags=["Performance"])
def performance_compare(
    target_day_type: str = Query("weekday", pattern="^(weekday|weekend)$"),
    fleet_size: int = Query(20, ge=0, le=100),
    bus_capacity: int = Query(55, ge=15, le=150),
    db: Session = Depends(get_db),
):
    routes = db.execute(select(Route).order_by(Route.id)).scalars().all()
    buses = db.execute(select(Bus).order_by(Bus.id)).scalars().all()
    scenario = _default_scenario(routes)
    scenario.targetDayType = target_day_type  # type: ignore[assignment]
    scenario.fleetSize = fleet_size
    scenario.busCapacity = bus_capacity

    forecast = predict_future_demand(db, target_day_type=target_day_type)
    network = build_network_engine(db)
    comparison = run_fleet_optimization(db, routes, buses, forecast["futureForecasts"], scenario, network, persist=False)
    best_metrics = forecast["metricsByModel"][forecast["bestModel"]]

    return {
        "forecastModel": forecast["bestModel"],
        "forecastMAE": best_metrics["mae"],
        "forecastRMSE": best_metrics["rmse"],
        "forecastR2": best_metrics["r2"],
        "comparison": comparison,
        "timeWindows": TIME_WINDOWS,
    }
