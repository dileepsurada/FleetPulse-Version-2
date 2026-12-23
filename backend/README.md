# FleetPulse Backend (FastAPI + scikit-learn + Google OR-Tools + NetworkX)

## Overview

This directory contains the complete Python backend for **FleetPulse**, powering:

- **Relational Persistence (SQLAlchemy)**: 15 relational tables supporting PostgreSQL (`DATABASE_URL`) with automatic SQLite fallback (`backend/data/fleetpulse.db`).
- **Data Ingestion & Provenance**:
  - 96-day deterministic synthetic Visakhapatnam passenger dataset (`vizag_synthetic_demand_96d.csv`) clearly marked as simulated.
  - CSV passenger-demand upload (`POST /api/datasets/import`) with automatic chronological 70/15/15 split and model retraining.
  - APSRTC / standard GTFS ZIP schedule parser (`POST /api/datasets/import-gtfs`) extracting routes, stops, sequences, and schedules only (never treating scheduled trips as passenger demand).
  - Honest public dataset registry (`UrbanBus`, `Ames Transit Agency / CyRide`, `Trondheim Bus Dataset / AtB`, `APSRTC GTFS`) tracking license, source URL, and actual download status.
- **ML Forecasting Engine (`app/ml/engine.py`)**:
  - Chronological **70% train / 15% validation / 15% test** split with strictly causal lag features (`lag_prev_slot`, `lag_prev_day`, `lag_prev_week`, `rolling_mean_7d`).
  - Trains 4 models: **Historical Average**, **Linear Regression**, **Random Forest Regressor** (validation-tuned depth), and **Gradient Boosted Trees**.
  - Selects the best model strictly on **validation RMSE**, evaluates on held-out test data (`MAE`, `RMSE`, `R²`, `MAPE`), and saves artifacts via **Joblib** to `trained_models/`.
- **Transport Network Engine (`app/network/graph.py`)**:
  - **NetworkX** graph connecting stops, hubs, depots, and terminals.
  - Optional live **OSRM** road travel-time lookups (`ENABLE_OSRM_LIVE=true`) with automatic clearly labeled fallback (`simulated_networkx_fallback`).
- **Dynamic Fleet Allocation (`app/optimization/solver.py`)**:
  - **Google OR-Tools CP-SAT** integer optimizer enforcing fleet limits, no duplicate bus assignments, min/max route buses, availability, and travel-time feasibility.
  - Honestly flags infeasible scenarios (`INFEASIBLE_RELAXED` / `INFEASIBLE`).
- **PulseGuard (`app/pulseguard/engine.py`)**:
  - Predictive overcrowding detector matching future capacity shortages with feasible donor routes and buses that can arrive before the peak.
- **Emergency Simulation (`app/simulation/engine.py`)**:
  - Clones scenario state without mutating historical records and runs demand surges, fleet deltas, breakdowns, closures, and travel-time increases.

## Quick Start

```bash
cd backend
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
python scripts/seed_and_train.py
uvicorn app.main:app --host 127.0.0.1 --port 8000 --reload
```

Interactive Swagger docs: `http://127.0.0.1:8000/docs`

## Run Tests

```bash
backend/.venv/bin/pytest backend/tests/test_backend.py -v
```
