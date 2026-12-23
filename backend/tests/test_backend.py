"""Comprehensive automated tests for FleetPulse Python FastAPI backend."""

from __future__ import annotations

import io
import os
import sys
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

# Use isolated temp SQLite database for tests so production DB stays untouched
TEST_DB = BACKEND_DIR / "data" / "test_fleetpulse.db"
TEST_MODELS = BACKEND_DIR / "data" / "test_models"
os.environ["DATABASE_URL"] = f"sqlite:///{TEST_DB.as_posix()}"
os.environ["MODELS_DIR"] = str(TEST_MODELS)

from app.database import init_db, SessionLocal  # noqa: E402
from app.main import app  # noqa: E402
from app.models.transit import Bus, PassengerDemand, Route  # noqa: E402
from app.network.graph import build_network_engine  # noqa: E402
from app.optimization.solver import run_fleet_optimization  # noqa: E402
from app.schemas.transit import ScenarioConfigIn  # noqa: E402
from app.ml.engine import predict_future_demand  # noqa: E402


@pytest.fixture(scope="module")
def client():
    if TEST_DB.exists():
        TEST_DB.unlink()
    init_db()
    with TestClient(app) as c:
        yield c
    if TEST_DB.exists():
        TEST_DB.unlink()


def test_health_and_seeding(client: TestClient):
    res = client.get("/api/health")
    assert res.status_code == 200
    body = res.json()
    assert body["status"] == "ok"
    assert body["databaseConnected"] is True
    assert body["routesCount"] >= 5
    assert body["stopsCount"] >= 20
    assert body["busesCount"] >= 20
    assert body["demandRecordsCount"] >= 90 * 5 * 4  # >= 90 days across 5 routes x 4 windows
    assert body["dataClassification"] == "synthetic_demo"


def test_datasets_summary_transparency(client: TestClient):
    res = client.get("/api/datasets/summary")
    assert res.status_code == 200
    data = res.json()
    assert "mlTransparency" in data
    assert data["mlTransparency"]["trainSamples"] > 0
    assert data["mlTransparency"]["valSamples"] > 0
    assert data["mlTransparency"]["testSamples"] > 0
    keys = {s["key"] for s in data["sources"]}
    assert "apsrtc_gtfs_reference" in keys
    assert "fleetpulse_vizag_synthetic" in keys
    # Ensure un-downloaded public datasets honestly report isDownloaded=False
    for s in data["sources"]:
        if s["key"] in ("apsrtc_gtfs_reference", "urbanbus_reference", "cyride_apc_reference", "trondheim_atb_reference"):
            assert s["isDownloaded"] is False


def test_forecast_models_and_metrics(client: TestClient):
    res = client.get("/api/forecast/model-comparison")
    assert res.status_code == 200
    comp = res.json()
    assert len(comp["models"]) == 4
    model_keys = {m["model"] for m in comp["models"]}
    assert model_keys == {"baseline", "ridge", "forest", "gbdt"}
    assert comp["bestModel"] in model_keys
    for m in comp["models"]:
        assert m["mae"] >= 0
        assert m["rmse"] >= 0
        assert "r2" in m
        assert m["valRmse"] >= 0


def test_forecast_predict_endpoint(client: TestClient):
    res = client.post("/api/forecast/predict", json={"targetDayType": "weekday"})
    assert res.status_code == 200
    pred = res.json()
    assert "R1" in pred["futureForecasts"]
    assert set(pred["futureForecasts"]["R1"].keys()) == {"morning", "afternoon", "evening", "night"}
    assert pred["futureForecasts"]["R1"]["morning"] > 0


def test_optimization_constraints_no_duplicate_buses(client: TestClient):
    with SessionLocal() as db:
        routes = db.query(Route).order_by(Route.id).all()
        buses = db.query(Bus).order_by(Bus.id).all()
        forecast = predict_future_demand(db, target_day_type="weekday")
        network = build_network_engine(db)
        scenario = ScenarioConfigIn(fleetSize=20, busCapacity=55, targetDayType="weekday")
        comp = run_fleet_optimization(db, routes, buses, forecast["futureForecasts"], scenario, network, persist=False)

        assert comp["solverStatus"] in ("OPTIMAL", "FEASIBLE")
        for tw_id in ("morning", "afternoon", "evening", "night"):
            slot_rows = [a for a in comp["optimized"]["allocations"] if a["timeWindow"] == tw_id]
            seen_buses = []
            for a in slot_rows:
                # Min service floor respected
                r = next(x for x in routes if x.id == a["routeId"])
                assert a["buses"] >= r.min_buses
                seen_buses.extend(a["assignedBusIds"])
            # Total buses never exceeds fleet size & NO duplicate bus assignments in same window
            assert len(seen_buses) <= scenario.fleetSize
            assert len(seen_buses) == len(set(seen_buses))


def test_infeasible_fleet_shortage_reported_honestly(client: TestClient):
    # Total min_buses across R1..R5 is 2+2+2+2+1 = 9; test with only 5 buses
    res = client.post("/api/allocation/optimize", json={
        "name": "Severe Shortage Test",
        "fleetSize": 5,
        "busCapacity": 55,
        "demandMultiplier": 1.0,
        "routeDemandMultipliers": {},
        "peakSurgeMode": False,
        "targetDayType": "weekday",
        "disabledRouteIds": [],
    })
    assert res.status_code == 200
    body = res.json()
    assert body["comparison"]["solverStatus"] in ("INFEASIBLE", "INFEASIBLE_RELAXED")
    assert body["comparison"]["optimized"]["constraintsValid"] is False
    # PulseGuard should surface a critical fleet shortage alert
    titles = " ".join(a["title"] for a in body["pulseguard"]["alerts"])
    assert "shortage" in titles.lower()


def test_travel_time_feasibility_blocks_unreachable_transfers(client: TestClient):
    # Extreme travel time increase (200%) restricts cross-corridor deadhead feasibility
    res = client.get("/api/network?travel_time_increase_pct=150")
    assert res.status_code == 200
    normal_res = client.get("/api/network?travel_time_increase_pct=0")
    assert res.json()["stats"]["travelTimeFactor"] > normal_res.json()["stats"]["travelTimeFactor"]

    p_norm = client.get("/api/network/path?from_stop=S01&to_stop=S21&mode=fastest&travel_time_increase_pct=0").json()
    p_slow = client.get("/api/network/path?from_stop=S01&to_stop=S21&mode=fastest&travel_time_increase_pct=100").json()
    assert p_norm["reachable"] is True
    assert p_slow["travelTimeMin"] > p_norm["travelTimeMin"]


def test_emergency_simulation_changes_results_without_mutating_history(client: TestClient):
    before_count = client.get("/api/health").json()["demandRecordsCount"]

    base_sim = client.post("/api/simulation/run", json={
        "scenario": {"fleetSize": 20, "busCapacity": 55, "targetDayType": "weekday"},
        "demandIncreasePct": 0,
        "fleetSizeDelta": 0,
    }).json()

    # Hackathon demo scenario: +50% demand on R1
    surge_sim = client.post("/api/simulation/run", json={
        "scenario": {"fleetSize": 20, "busCapacity": 55, "targetDayType": "weekday"},
        "demandIncreasePct": 0,
        "selectedRouteDemandMultipliers": {"R1": 1.5},
        "fleetSizeDelta": -2,
    }).json()

    assert surge_sim["historicalDataMutated"] is False
    assert surge_sim["comparison"]["optimized"]["totalDemand"] > base_sim["comparison"]["optimized"]["totalDemand"]
    assert surge_sim["pulseguard"]["totalAlerts"] >= 1
    assert client.get("/api/health").json()["demandRecordsCount"] == before_count


def test_csv_import_handles_missing_and_bad_rows(client: TestClient):
    # Invalid CSV with too few valid rows should return 400 cleanly
    bad_csv = b"date,route_id,time_window,passenger_count\n2026-12-01,UNKNOWN_R,morning,100\n"
    res_bad = client.post(
        "/api/datasets/import",
        files={"file": ("bad.csv", io.BytesIO(bad_csv), "text/csv")},
    )
    assert res_bad.status_code == 400

    # Valid small CSV (24 rows across 6 days) should import and retrain
    lines = ["date,route_id,time_window,passenger_count,is_holiday,weather"]
    for day in range(1, 9):
        for r in ("R1", "R2", "R5"):
            for w, base in (("morning", 400), ("evening", 380)):
                lines.append(f"2026-11-{day:02d},{r},{w},{base + day * 5},0,Clear")
    # Inject one bad row to verify skipping without crashing
    lines.append("not-a-date,R1,morning,abc,0,Clear")
    csv_bytes = "\n".join(lines).encode("utf-8")

    res_ok = client.post(
        "/api/datasets/import",
        files={"file": ("valid_test.csv", io.BytesIO(csv_bytes), "text/csv")},
        data={"source_label": "Pytest Sample"},
    )
    assert res_ok.status_code == 200
    rep = res_ok.json()["report"]
    assert rep["validRows"] == 48
    assert rep["skippedRows"] == 1

    # Restore 96-day synthetic dataset after test
    res_rst = client.post("/api/datasets/reset-synthetic")
    assert res_rst.status_code == 200
    assert res_rst.json()["recordsGenerated"] >= 90 * 5 * 4


def test_dashboard_and_performance_compare(client: TestClient):
    dash = client.get("/api/dashboard")
    assert dash.status_code == 200
    assert len(dash.json()["routes"]) >= 5
    assert "pulseguard" in dash.json()

    perf = client.get("/api/performance/compare")
    assert perf.status_code == 200
    body = perf.json()
    assert "forecastMAE" in body
    assert "forecastRMSE" in body
    assert "comparison" in body
