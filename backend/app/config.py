"""FleetPulse backend configuration."""

from functools import lru_cache
from pathlib import Path
from typing import List

from pydantic_settings import BaseSettings, SettingsConfigDict

BACKEND_ROOT = Path(__file__).resolve().parent.parent


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=str(BACKEND_ROOT / ".env"),
        env_file_encoding="utf-8",
        extra="ignore",
    )

    database_url: str = f"sqlite:///{(BACKEND_ROOT / 'data' / 'fleetpulse.db').as_posix()}"
    osrm_base_url: str = "https://router.project-osrm.org"
    osrm_timeout_seconds: float = 3.5
    enable_osrm_live: bool = False  # Opt-in live calls; deterministic simulated fallback when unavailable
    cors_origins: str = "http://localhost:3000,http://127.0.0.1:3000"
    api_host: str = "127.0.0.1"
    api_port: int = 18000
    data_dir: str = str(BACKEND_ROOT / "data")
    models_dir: str = str(BACKEND_ROOT / "trained_models")

    # Fleet & optimization defaults
    default_fleet_size: int = 20
    default_bus_capacity: int = 55
    default_cost_per_km: float = 48.0
    synthetic_days: int = 96
    synthetic_seed: int = 20261222

    @property
    def cors_origin_list(self) -> List[str]:
        return [o.strip() for o in self.cors_origins.split(",") if o.strip()]

    @property
    def data_path(self) -> Path:
        p = Path(self.data_dir)
        return p if p.is_absolute() else (BACKEND_ROOT / p).resolve()

    @property
    def models_path(self) -> Path:
        p = Path(self.models_dir)
        return p if p.is_absolute() else (BACKEND_ROOT / p).resolve()


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    settings = Settings()
    for sub in ("raw", "processed", "synthetic"):
        (settings.data_path / sub).mkdir(parents=True, exist_ok=True)
    settings.models_path.mkdir(parents=True, exist_ok=True)
    return settings
