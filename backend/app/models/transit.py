"""SQLAlchemy ORM models for FleetPulse relational schema (15 tables)."""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Optional

from sqlalchemy import (
    Boolean,
    DateTime,
    Float,
    ForeignKey,
    Index,
    Integer,
    JSON,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.database import Base


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


class DatasetSource(Base):
    __tablename__ = "dataset_sources"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    key: Mapped[str] = mapped_column(String(80), unique=True, nullable=False, index=True)
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    category: Mapped[str] = mapped_column(String(50), nullable=False)  # network | demand_real | demand_synthetic | catalog
    source_name: Mapped[str] = mapped_column(String(200), nullable=False)
    source_url: Mapped[Optional[str]] = mapped_column(String(500), nullable=True)
    license: Mapped[str] = mapped_column(String(160), nullable=False)
    is_real_data: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    is_downloaded: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    is_active: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    city_scope: Mapped[str] = mapped_column(String(160), nullable=False, default="Visakhapatnam Metro")
    record_count: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    route_count: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    date_range_start: Mapped[Optional[str]] = mapped_column(String(20), nullable=True)
    date_range_end: Mapped[Optional[str]] = mapped_column(String(20), nullable=True)
    columns_json: Mapped[Optional[list]] = mapped_column(JSON, nullable=True)
    has_passenger_demand: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    limitations: Mapped[str] = mapped_column(Text, default="", nullable=False)
    verification_status: Mapped[str] = mapped_column(String(80), default="documented", nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow, nullable=False)


class Stop(Base):
    __tablename__ = "stops"

    id: Mapped[str] = mapped_column(String(32), primary_key=True)
    name: Mapped[str] = mapped_column(String(160), nullable=False)
    lat: Mapped[float] = mapped_column(Float, nullable=False)
    lng: Mapped[float] = mapped_column(Float, nullable=False)
    zone: Mapped[str] = mapped_column(String(100), nullable=False)
    stop_type: Mapped[str] = mapped_column(String(40), default="stop", nullable=False)  # stop | hub | depot | terminal
    is_hub: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    dataset_source_id: Mapped[Optional[int]] = mapped_column(ForeignKey("dataset_sources.id", ondelete="SET NULL"), nullable=True)

    route_stops: Mapped[list["RouteStop"]] = relationship(back_populates="stop", cascade="all, delete-orphan")


class Route(Base):
    __tablename__ = "routes"

    id: Mapped[str] = mapped_column(String(32), primary_key=True)
    code: Mapped[str] = mapped_column(String(32), unique=True, nullable=False)
    name: Mapped[str] = mapped_column(String(180), nullable=False)
    corridor: Mapped[str] = mapped_column(String(320), nullable=False)
    color: Mapped[str] = mapped_column(String(20), nullable=False, default="#2563EB")
    distance_km: Mapped[float] = mapped_column(Float, nullable=False)
    travel_duration_min: Mapped[int] = mapped_column(Integer, nullable=False)
    round_trip_duration_min: Mapped[int] = mapped_column(Integer, nullable=False)
    min_buses: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    max_buses: Mapped[int] = mapped_column(Integer, nullable=False, default=12)
    baseline_buses: Mapped[int] = mapped_column(Integer, nullable=False, default=4)
    importance: Mapped[str] = mapped_column(String(24), nullable=False, default="Medium")
    repositioning_min: Mapped[int] = mapped_column(Integer, nullable=False, default=12)
    description: Mapped[str] = mapped_column(Text, default="", nullable=False)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    dataset_source_id: Mapped[Optional[int]] = mapped_column(ForeignKey("dataset_sources.id", ondelete="SET NULL"), nullable=True)

    route_stops: Mapped[list["RouteStop"]] = relationship(
        back_populates="route",
        cascade="all, delete-orphan",
        order_by="RouteStop.sequence",
    )
    buses: Mapped[list["Bus"]] = relationship(back_populates="current_route")
    schedules: Mapped[list["BusSchedule"]] = relationship(back_populates="route", cascade="all, delete-orphan")


class RouteStop(Base):
    __tablename__ = "route_stops"
    __table_args__ = (
        UniqueConstraint("route_id", "sequence", name="uq_route_stop_seq"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    route_id: Mapped[str] = mapped_column(ForeignKey("routes.id", ondelete="CASCADE"), nullable=False, index=True)
    stop_id: Mapped[str] = mapped_column(ForeignKey("stops.id", ondelete="CASCADE"), nullable=False, index=True)
    sequence: Mapped[int] = mapped_column(Integer, nullable=False)
    est_travel_min_from_prev: Mapped[float] = mapped_column(Float, default=0.0, nullable=False)
    distance_km_from_prev: Mapped[float] = mapped_column(Float, default=0.0, nullable=False)

    route: Mapped["Route"] = relationship(back_populates="route_stops")
    stop: Mapped["Stop"] = relationship(back_populates="route_stops")


class Bus(Base):
    __tablename__ = "buses"

    id: Mapped[str] = mapped_column(String(32), primary_key=True)  # e.g., B01..B20
    registration_no: Mapped[str] = mapped_column(String(40), unique=True, nullable=False)
    capacity: Mapped[int] = mapped_column(Integer, nullable=False, default=55)
    status: Mapped[str] = mapped_column(String(30), nullable=False, default="available")  # available | maintenance | breakdown
    depot_stop_id: Mapped[Optional[str]] = mapped_column(ForeignKey("stops.id", ondelete="SET NULL"), nullable=True)
    current_route_id: Mapped[Optional[str]] = mapped_column(ForeignKey("routes.id", ondelete="SET NULL"), nullable=True, index=True)
    current_stop_id: Mapped[Optional[str]] = mapped_column(ForeignKey("stops.id", ondelete="SET NULL"), nullable=True)
    fuel_type: Mapped[str] = mapped_column(String(30), default="Diesel", nullable=False)
    is_available: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)

    current_route: Mapped[Optional["Route"]] = relationship(back_populates="buses")


class BusSchedule(Base):
    __tablename__ = "bus_schedules"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    route_id: Mapped[str] = mapped_column(ForeignKey("routes.id", ondelete="CASCADE"), nullable=False, index=True)
    time_window: Mapped[str] = mapped_column(String(24), nullable=False)
    service_day_type: Mapped[str] = mapped_column(String(20), nullable=False, default="weekday")  # weekday | weekend
    departure_time: Mapped[str] = mapped_column(String(10), nullable=False)  # HH:MM
    arrival_time: Mapped[str] = mapped_column(String(10), nullable=False)
    trip_id: Mapped[str] = mapped_column(String(64), nullable=False, unique=True)
    source: Mapped[str] = mapped_column(String(40), default="synthetic_schedule", nullable=False)

    route: Mapped["Route"] = relationship(back_populates="schedules")


class PassengerDemand(Base):
    __tablename__ = "passenger_demand"
    __table_args__ = (
        Index("ix_demand_date_route_win", "date", "route_id", "time_window"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    date: Mapped[str] = mapped_column(String(10), nullable=False, index=True)  # YYYY-MM-DD
    time_slot: Mapped[str] = mapped_column(String(8), nullable=False, default="08:00")  # HH:MM
    time_window: Mapped[str] = mapped_column(String(24), nullable=False, index=True)  # morning|afternoon|evening|night
    route_id: Mapped[str] = mapped_column(ForeignKey("routes.id", ondelete="CASCADE"), nullable=False, index=True)
    stop_id: Mapped[Optional[str]] = mapped_column(ForeignKey("stops.id", ondelete="SET NULL"), nullable=True)
    day_of_week: Mapped[int] = mapped_column(Integer, nullable=False)  # 0=Mon..6=Sun or JS aligned
    is_weekend: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    is_holiday: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    weather: Mapped[str] = mapped_column(String(32), nullable=False, default="Clear")
    is_peak: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    passenger_count: Mapped[int] = mapped_column(Integer, nullable=False)
    available_buses: Mapped[int] = mapped_column(Integer, nullable=False, default=4)
    bus_capacity: Mapped[int] = mapped_column(Integer, nullable=False, default=55)
    split: Mapped[str] = mapped_column(String(16), nullable=False, default="train")  # train | val | test
    source_type: Mapped[str] = mapped_column(String(24), nullable=False, default="synthetic")  # synthetic | csv | real
    dataset_source_id: Mapped[Optional[int]] = mapped_column(ForeignKey("dataset_sources.id", ondelete="SET NULL"), nullable=True)


class HistoricalTrip(Base):
    __tablename__ = "historical_trips"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    trip_date: Mapped[str] = mapped_column(String(10), nullable=False, index=True)
    route_id: Mapped[str] = mapped_column(ForeignKey("routes.id", ondelete="CASCADE"), nullable=False, index=True)
    bus_id: Mapped[Optional[str]] = mapped_column(ForeignKey("buses.id", ondelete="SET NULL"), nullable=True)
    time_window: Mapped[str] = mapped_column(String(24), nullable=False)
    scheduled_duration_min: Mapped[float] = mapped_column(Float, nullable=False)
    actual_duration_min: Mapped[float] = mapped_column(Float, nullable=False)
    boardings: Mapped[int] = mapped_column(Integer, nullable=False)
    source_type: Mapped[str] = mapped_column(String(24), nullable=False, default="synthetic")


class ModelMetric(Base):
    __tablename__ = "model_metrics"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    run_id: Mapped[str] = mapped_column(String(64), nullable=False, index=True)
    model_key: Mapped[str] = mapped_column(String(32), nullable=False)  # baseline|ridge|forest|gbdt
    model_label: Mapped[str] = mapped_column(String(80), nullable=False)
    mae: Mapped[float] = mapped_column(Float, nullable=False)
    rmse: Mapped[float] = mapped_column(Float, nullable=False)
    r2: Mapped[float] = mapped_column(Float, nullable=False)
    mape: Mapped[float] = mapped_column(Float, nullable=False)
    val_mae: Mapped[float] = mapped_column(Float, nullable=False, default=0.0)
    val_rmse: Mapped[float] = mapped_column(Float, nullable=False, default=0.0)
    val_r2: Mapped[float] = mapped_column(Float, nullable=False, default=0.0)
    train_samples: Mapped[int] = mapped_column(Integer, nullable=False)
    val_samples: Mapped[int] = mapped_column(Integer, nullable=False)
    test_samples: Mapped[int] = mapped_column(Integer, nullable=False)
    train_period: Mapped[str] = mapped_column(String(60), nullable=False, default="")
    val_period: Mapped[str] = mapped_column(String(60), nullable=False, default="")
    test_period: Mapped[str] = mapped_column(String(60), nullable=False, default="")
    is_best: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    artifact_path: Mapped[Optional[str]] = mapped_column(String(320), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow, nullable=False)


class ForecastResult(Base):
    __tablename__ = "forecast_results"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    run_id: Mapped[str] = mapped_column(String(64), nullable=False, index=True)
    model_key: Mapped[str] = mapped_column(String(32), nullable=False)
    target_date: Mapped[str] = mapped_column(String(10), nullable=False)
    target_day_type: Mapped[str] = mapped_column(String(16), nullable=False, default="weekday")
    route_id: Mapped[str] = mapped_column(ForeignKey("routes.id", ondelete="CASCADE"), nullable=False, index=True)
    time_window: Mapped[str] = mapped_column(String(24), nullable=False)
    predicted_demand: Mapped[int] = mapped_column(Integer, nullable=False)
    actual_demand: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    split: Mapped[str] = mapped_column(String(16), nullable=False, default="future")  # test | future
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow, nullable=False)


class FleetAllocation(Base):
    __tablename__ = "fleet_allocations"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    run_id: Mapped[str] = mapped_column(String(64), nullable=False, index=True)
    mode: Mapped[str] = mapped_column(String(24), nullable=False)  # baseline | optimized
    route_id: Mapped[str] = mapped_column(ForeignKey("routes.id", ondelete="CASCADE"), nullable=False, index=True)
    time_window: Mapped[str] = mapped_column(String(24), nullable=False)
    predicted_demand: Mapped[int] = mapped_column(Integer, nullable=False)
    effective_demand: Mapped[int] = mapped_column(Integer, nullable=False)
    spillover_added: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    is_disabled: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    buses_assigned: Mapped[int] = mapped_column(Integer, nullable=False)
    assigned_bus_ids: Mapped[Optional[list]] = mapped_column(JSON, nullable=True)
    trips: Mapped[int] = mapped_column(Integer, nullable=False)
    headway_min: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    total_capacity: Mapped[int] = mapped_column(Integer, nullable=False)
    load_factor_pct: Mapped[float] = mapped_column(Float, nullable=False)
    avg_wait_min: Mapped[float] = mapped_column(Float, nullable=False)
    passengers_served: Mapped[int] = mapped_column(Integer, nullable=False)
    unmet_passengers: Mapped[int] = mapped_column(Integer, nullable=False)
    operating_cost: Mapped[float] = mapped_column(Float, nullable=False)
    risk_level: Mapped[str] = mapped_column(String(24), nullable=False)
    solver_status: Mapped[str] = mapped_column(String(32), nullable=False, default="OPTIMAL")
    decision_reason: Mapped[str] = mapped_column(Text, default="", nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow, nullable=False)


class BusMovement(Base):
    __tablename__ = "bus_movements"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    run_id: Mapped[str] = mapped_column(String(64), nullable=False, index=True)
    time_window: Mapped[str] = mapped_column(String(24), nullable=False)
    bus_id: Mapped[Optional[str]] = mapped_column(ForeignKey("buses.id", ondelete="SET NULL"), nullable=True)
    from_route_id: Mapped[str] = mapped_column(ForeignKey("routes.id", ondelete="CASCADE"), nullable=False)
    to_route_id: Mapped[str] = mapped_column(ForeignKey("routes.id", ondelete="CASCADE"), nullable=False)
    travel_time_min: Mapped[float] = mapped_column(Float, nullable=False)
    distance_km: Mapped[float] = mapped_column(Float, nullable=False, default=0.0)
    travel_time_source: Mapped[str] = mapped_column(String(40), nullable=False, default="simulated_networkx")
    feasible: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    reason: Mapped[str] = mapped_column(Text, default="", nullable=False)
    expected_unmet_reduction: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow, nullable=False)


class PulseGuardAlert(Base):
    __tablename__ = "pulseguard_alerts"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    run_id: Mapped[str] = mapped_column(String(64), nullable=False, index=True)
    alert_code: Mapped[str] = mapped_column(String(80), nullable=False)
    severity: Mapped[str] = mapped_column(String(20), nullable=False)  # critical | warning | info
    route_id: Mapped[Optional[str]] = mapped_column(ForeignKey("routes.id", ondelete="SET NULL"), nullable=True)
    donor_route_id: Mapped[Optional[str]] = mapped_column(ForeignKey("routes.id", ondelete="SET NULL"), nullable=True)
    recommended_bus_id: Mapped[Optional[str]] = mapped_column(ForeignKey("buses.id", ondelete="SET NULL"), nullable=True)
    time_window: Mapped[str] = mapped_column(String(24), nullable=False, default="morning")
    predicted_demand: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    current_capacity: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    capacity_shortage: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    travel_time_min: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    arrives_before_peak: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    feasible: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    title: Mapped[str] = mapped_column(String(220), nullable=False)
    message: Mapped[str] = mapped_column(Text, nullable=False)
    recommendation: Mapped[str] = mapped_column(Text, nullable=False, default="")
    reasons_json: Mapped[Optional[list]] = mapped_column(JSON, nullable=True)
    expected_improvement: Mapped[str] = mapped_column(String(260), default="", nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow, nullable=False)


class SimulationScenario(Base):
    __tablename__ = "simulation_scenarios"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    scenario_key: Mapped[str] = mapped_column(String(64), unique=True, nullable=False, index=True)
    name: Mapped[str] = mapped_column(String(160), nullable=False)
    config_json: Mapped[dict] = mapped_column(JSON, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow, nullable=False)


class SimulationResult(Base):
    __tablename__ = "simulation_results"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    run_id: Mapped[str] = mapped_column(String(64), unique=True, nullable=False, index=True)
    scenario_id: Mapped[Optional[int]] = mapped_column(ForeignKey("simulation_scenarios.id", ondelete="SET NULL"), nullable=True)
    scenario_name: Mapped[str] = mapped_column(String(160), nullable=False)
    solver_status: Mapped[str] = mapped_column(String(32), nullable=False)
    input_json: Mapped[dict] = mapped_column(JSON, nullable=False)
    summary_json: Mapped[dict] = mapped_column(JSON, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow, nullable=False)
