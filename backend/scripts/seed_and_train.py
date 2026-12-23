"""CLI utility to initialize the database, seed 96-day synthetic data, and train all ML models."""

from __future__ import annotations

import sys
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.database import DB_BACKEND, SessionLocal, init_db  # noqa: E402
from app.ml.engine import train_and_evaluate_models  # noqa: E402
from app.services.seed_data import seed_initial_database  # noqa: E402


def main() -> None:
    print(f"Initializing FleetPulse database ({DB_BACKEND})...")
    init_db()
    with SessionLocal() as db:
        counts = seed_initial_database(db)
        print(f"Seeded: {counts}")
        print("Training forecasting models (70/15/15 chronological split)...")
        res = train_and_evaluate_models(db)
        print(f"Best model (by validation RMSE): {res['bestModel']}")
        for k, m in res["metricsByModel"].items():
            print(f"  {k:10s} | Test MAE={m['mae']:6.2f} RMSE={m['rmse']:6.2f} R2={m['r2']:6.4f} | Val RMSE={m['valRmse']:6.2f}")


if __name__ == "__main__":
    main()
