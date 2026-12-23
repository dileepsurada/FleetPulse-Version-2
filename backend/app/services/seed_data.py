"""Seed network topology, bus fleet, schedules, public dataset registry, and 96-day synthetic demand."""

from __future__ import annotations

import csv
import math
from datetime import date, timedelta
from pathlib import Path
from typing import Dict, List, Tuple

import numpy as np
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.config import get_settings
from app.models.transit import (
    Bus,
    BusSchedule,
    DatasetSource,
    HistoricalTrip,
    PassengerDemand,
    Route,
    RouteStop,
    Stop,
)

TIME_WINDOWS: List[Dict] = [
    {"id": "morning", "label": "Morning Peak", "shortLabel": "Morning", "range": "06:00–10:00", "slot": "08:00", "hour": 8, "durationMinutes": 240, "hours": 4, "is_peak": True},
    {"id": "afternoon", "label": "Afternoon Midday", "shortLabel": "Afternoon", "range": "10:00–14:00", "slot": "12:00", "hour": 12, "durationMinutes": 240, "hours": 4, "is_peak": False},
    {"id": "evening", "label": "Evening Peak", "shortLabel": "Evening", "range": "14:00–19:00", "slot": "17:00", "hour": 17, "durationMinutes": 300, "hours": 5, "is_peak": True},
    {"id": "night", "label": "Night Off-Peak", "shortLabel": "Night", "range": "19:00–22:00", "slot": "20:00", "hour": 20, "durationMinutes": 180, "hours": 3, "is_peak": False},
]

TIME_WINDOW_MAP: Dict[str, Dict] = {tw["id"]: tw for tw in TIME_WINDOWS}

DEFAULT_STOPS: List[Dict] = [
    {"id": "S01", "name": "RTC Complex (Dwaraka)", "lat": 17.7237, "lng": 83.3072, "zone": "Central", "is_hub": True, "stop_type": "depot"},
    {"id": "S02", "name": "Maddilapalem", "lat": 17.7382, "lng": 83.3230, "zone": "Central East", "is_hub": True, "stop_type": "hub"},
    {"id": "S03", "name": "Jagadamba Centre", "lat": 17.7124, "lng": 83.3030, "zone": "Old Town", "is_hub": True, "stop_type": "terminal"},
    {"id": "S04", "name": "RK Beach", "lat": 17.7142, "lng": 83.3236, "zone": "Coastal", "is_hub": False, "stop_type": "stop"},
    {"id": "S05", "name": "Siripuram", "lat": 17.7204, "lng": 83.3168, "zone": "Central", "is_hub": False, "stop_type": "stop"},
    {"id": "S06", "name": "Vizag Railway Station", "lat": 17.7221, "lng": 83.2897, "zone": "Central West", "is_hub": True, "stop_type": "hub"},
    {"id": "S07", "name": "Gurudwara Junction", "lat": 17.7275, "lng": 83.2980, "zone": "Central", "is_hub": False, "stop_type": "stop"},
    {"id": "S08", "name": "Kancharapalem", "lat": 17.7300, "lng": 83.2779, "zone": "West", "is_hub": False, "stop_type": "stop"},
    {"id": "S09", "name": "NAD X Road", "lat": 17.7424, "lng": 83.2366, "zone": "West Hub", "is_hub": True, "stop_type": "hub"},
    {"id": "S10", "name": "MVP Colony", "lat": 17.7423, "lng": 83.3357, "zone": "East", "is_hub": False, "stop_type": "stop"},
    {"id": "S11", "name": "Hanumanthuwaka", "lat": 17.7604, "lng": 83.3301, "zone": "North East", "is_hub": False, "stop_type": "stop"},
    {"id": "S12", "name": "Sagarnagar", "lat": 17.7652, "lng": 83.3562, "zone": "Coastal", "is_hub": False, "stop_type": "stop"},
    {"id": "S13", "name": "Rushikonda", "lat": 17.8025, "lng": 83.3853, "zone": "Coastal IT", "is_hub": False, "stop_type": "stop"},
    {"id": "S14", "name": "Madhurawada", "lat": 17.8102, "lng": 83.3540, "zone": "North IT", "is_hub": True, "stop_type": "hub"},
    {"id": "S15", "name": "Bheemili", "lat": 17.8904, "lng": 83.4555, "zone": "Outer Coastal", "is_hub": False, "stop_type": "terminal"},
    {"id": "S16", "name": "Tagarapuvalasa", "lat": 17.9311, "lng": 83.4289, "zone": "Outer North", "is_hub": False, "stop_type": "terminal"},
    {"id": "S17", "name": "Simhachalam", "lat": 17.7726, "lng": 83.2434, "zone": "Northwest", "is_hub": False, "stop_type": "stop"},
    {"id": "S18", "name": "Pendurthi", "lat": 17.8333, "lng": 83.2000, "zone": "Outer NW", "is_hub": False, "stop_type": "stop"},
    {"id": "S19", "name": "Kothavalasa", "lat": 17.8917, "lng": 83.1859, "zone": "Satellite NW", "is_hub": False, "stop_type": "terminal"},
    {"id": "S20", "name": "Vizag Airport (VTZ)", "lat": 17.7212, "lng": 83.2245, "zone": "West", "is_hub": False, "stop_type": "stop"},
    {"id": "S21", "name": "Gajuwaka", "lat": 17.7000, "lng": 83.2167, "zone": "Industrial", "is_hub": True, "stop_type": "depot"},
    {"id": "S22", "name": "Steel Plant", "lat": 17.6128, "lng": 83.1919, "zone": "South Industrial", "is_hub": False, "stop_type": "terminal"},
    {"id": "S23", "name": "Kurmannapalem", "lat": 17.6850, "lng": 83.1675, "zone": "Industrial West", "is_hub": False, "stop_type": "stop"},
    {"id": "S24", "name": "Anakapalle", "lat": 17.6913, "lng": 83.0039, "zone": "Satellite SW", "is_hub": False, "stop_type": "terminal"},
]

DEFAULT_ROUTES: List[Dict] = [
    {
        "id": "R1", "code": "R1", "name": "Anakapalle–RTC Express",
        "corridor": "Anakapalle · Kurmannapalem · Gajuwaka · NAD · RTC Complex",
        "color": "#2563EB",
        "stop_ids": ["S24", "S23", "S21", "S20", "S09", "S08", "S06", "S01"],
        "distance_km": 34.5, "travel_duration_min": 32, "round_trip_duration_min": 64,
        "min_buses": 2, "max_buses": 12, "baseline_buses": 4, "importance": "High", "repositioning_min": 12,
        "description": "High-volume industrial commuter trunk linking Anakapalle, Kurmannapalem, Gajuwaka, and NAD Junction with RTC Complex.",
    },
    {
        "id": "R2", "code": "R2", "name": "RK Beach–Bheemili Coastal",
        "corridor": "Jagadamba · RK Beach · MVP · Rushikonda · Bheemili",
        "color": "#0D9488",
        "stop_ids": ["S03", "S04", "S05", "S01", "S02", "S10", "S12", "S13", "S15"],
        "distance_km": 29.8, "travel_duration_min": 28, "round_trip_duration_min": 56,
        "min_buses": 2, "max_buses": 12, "baseline_buses": 4, "importance": "High", "repositioning_min": 10,
        "description": "Coastal and campus corridor connecting Jagadamba, RK Beach, MVP Colony, Rushikonda IT SEZ, and Bheemili.",
    },
    {
        "id": "R3", "code": "R3", "name": "Madhurawada IT Corridor",
        "corridor": "RTC Complex · Maddilapalem · Hanumanthuwaka · Madhurawada · Tagarapuvalasa",
        "color": "#EA580C",
        "stop_ids": ["S01", "S07", "S02", "S11", "S14", "S16"],
        "distance_km": 28.4, "travel_duration_min": 36, "round_trip_duration_min": 74,
        "min_buses": 2, "max_buses": 12, "baseline_buses": 4, "importance": "Medium", "repositioning_min": 15,
        "description": "NH-16 and BRTS arterial serving residential suburbs, colleges, Madhurawada, and Tagarapuvalasa.",
    },
    {
        "id": "R4", "code": "R4", "name": "Simhachalam–Kothavalasa Line",
        "corridor": "Jagadamba · Railway Stn · NAD · Simhachalam · Pendurthi · Kothavalasa",
        "color": "#7C3AED",
        "stop_ids": ["S03", "S01", "S06", "S09", "S17", "S18", "S19"],
        "distance_km": 27.6, "travel_duration_min": 30, "round_trip_duration_min": 62,
        "min_buses": 2, "max_buses": 12, "baseline_buses": 4, "importance": "Medium", "repositioning_min": 14,
        "description": "Northwest corridor linking central Vizag and the railway junction to Simhachalam, Pendurthi, and Kothavalasa.",
    },
    {
        "id": "R5", "code": "R5", "name": "Steel Plant–Airport Loop",
        "corridor": "Maddilapalem · RTC Complex · Airport · Gajuwaka · Steel Plant",
        "color": "#0891B2",
        "stop_ids": ["S02", "S01", "S07", "S08", "S20", "S21", "S23", "S22"],
        "distance_km": 26.2, "travel_duration_min": 26, "round_trip_duration_min": 54,
        "min_buses": 1, "max_buses": 12, "baseline_buses": 4, "importance": "Standard", "repositioning_min": 12,
        "description": "South industrial shuttle tying Maddilapalem, Vizag Airport, Gajuwaka, and Visakhapatnam Steel Plant.",
    },
]

# Calibrated demand profiles matching Visakhapatnam corridor characteristics (SYNTHETIC)
BASE_DEMAND_TABLE: Dict[str, Dict[str, Dict[str, int]]] = {
    "R1": {
        "morning": {"weekday": 840, "weekend": 290},
        "afternoon": {"weekday": 690, "weekend": 480},
        "evening": {"weekday": 880, "weekend": 340},
        "night": {"weekday": 210, "weekend": 170},
    },
    "R2": {
        "morning": {"weekday": 760, "weekend": 260},
        "afternoon": {"weekday": 740, "weekend": 510},
        "evening": {"weekday": 720, "weekend": 360},
        "night": {"weekday": 240, "weekend": 190},
    },
    "R3": {
        "morning": {"weekday": 410, "weekend": 210},
        "afternoon": {"weekday": 520, "weekend": 440},
        "evening": {"weekday": 540, "weekend": 320},
        "night": {"weekday": 145, "weekend": 120},
    },
    "R4": {
        "morning": {"weekday": 280, "weekend": 270},
        "afternoon": {"weekday": 390, "weekend": 580},
        "evening": {"weekday": 320, "weekend": 410},
        "night": {"weekday": 120, "weekend": 155},
    },
    "R5": {
        "morning": {"weekday": 190, "weekend": 110},
        "afternoon": {"weekday": 210, "weekend": 145},
        "evening": {"weekday": 175, "weekend": 125},
        "night": {"weekday": 80, "weekend": 65},
    },
}

# Verified Indian public holidays overlapping Sep–Dec 2026
HOLIDAY_DATES = {
    "2026-10-02": "Gandhi Jayanti",
    "2026-10-20": "Dussehra (Vijayadashami)",
    "2026-11-08": "Diwali",
    "2026-12-25": "Christmas Day",
}

WEATHER_STATES = ["Clear", "Partly Cloudy", "Humid", "Light Rain", "Heavy Rain"]
WEATHER_PROBS = [0.46, 0.22, 0.16, 0.11, 0.05]
WEATHER_MULTIPLIERS = {
    "Clear": 1.00,
    "Partly Cloudy": 1.02,
    "Humid": 0.98,
    "Light Rain": 0.92,
    "Heavy Rain": 0.78,
}


def haversine_km(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    r = 6371.0
    phi1, phi2 = math.radians(lat1), math.radians(lat2)
    d_phi = math.radians(lat2 - lat1)
    d_lam = math.radians(lng2 - lng1)
    h = math.sin(d_phi / 2) ** 2 + math.cos(phi1) * math.cos(phi2) * math.sin(d_lam / 2) ** 2
    return r * 2 * math.atan2(math.sqrt(h), math.sqrt(max(0.0, 1.0 - h)))


def estimate_road_km(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    # Urban road circuity factor 1.28 (clearly marked as simulated when OSRM is unavailable)
    return max(0.4, round(haversine_km(lat1, lng1, lat2, lng2) * 1.28, 2))


def estimate_route_distance_km(stop_ids: List[str], stop_map: Dict[str, Stop]) -> float:
    total = 0.0
    for i in range(len(stop_ids) - 1):
        a = stop_map.get(stop_ids[i])
        b = stop_map.get(stop_ids[i + 1])
        if a and b:
            total += estimate_road_km(a.lat, a.lng, b.lat, b.lng)
    return max(2.0, round(total, 1))


def build_corridor_label(stop_ids: List[str], stop_map: Dict[str, Stop]) -> str:
    names = []
    for sid in stop_ids:
        st = stop_map.get(sid)
        if st:
            clean = st.name.split("(")[0].strip()
            names.append(clean)
    if len(names) <= 5:
        return " · ".join(names)
    step = (len(names) - 1) / 4.0
    return " · ".join(names[round(i * step)] for i in range(5))


def _default_base_demand(route: Route, tw_id: str, is_weekend: bool) -> int:
    entry = BASE_DEMAND_TABLE.get(route.id, {}).get(tw_id)
    if entry:
        return entry["weekend"] if is_weekend else entry["weekday"]
    imp_scale = 1.25 if route.importance == "High" else 0.95 if route.importance == "Medium" else 0.72
    stop_scale = min(1.4, max(0.75, len(route.route_stops) / 6.0))
    win_profile = {
        "morning": (440, 220),
        "afternoon": (380, 360),
        "evening": (460, 280),
        "night": (140, 120),
    }
    wd, we = win_profile.get(tw_id, (300, 200))
    return round((we if is_weekend else wd) * imp_scale * stop_scale)


def assign_chronological_splits(dates_sorted: List[str]) -> Dict[str, str]:
    """Chronological 70% train / 15% validation / 15% test split with zero leakage."""
    n = len(dates_sorted)
    if n == 0:
        return {}
    if n < 5:
        return {d: "train" for d in dates_sorted}
    train_end = max(1, int(math.floor(n * 0.70)))
    val_end = max(train_end + 1, int(math.floor(n * 0.85)))
    if val_end >= n:
        val_end = n - 1
    out: Dict[str, str] = {}
    for idx, d in enumerate(dates_sorted):
        if idx < train_end:
            out[d] = "train"
        elif idx < val_end:
            out[d] = "val"
        else:
            out[d] = "test"
    return out


def build_public_dataset_catalog(db: Session) -> None:
    """Register verified provenance for public datasets and honestly flag download status."""
    catalog = [
        {
            "key": "apsrtc_gtfs_reference",
            "name": "APSRTC Static GTFS (Network Schedule Reference)",
            "category": "network",
            "source_name": "Mobility Database (mdb-3050) / reclaimchennai/apsrtc community feed",
            "source_url": "https://mobilitydatabase.org/feeds/mdb-3050",
            "license": "Open community transit feed (verify upstream APSRTC redistribution terms)",
            "is_real_data": True,
            "is_downloaded": False,
            "is_active": False,
            "city_scope": "Andhra Pradesh (includes Visakhapatnam)",
            "record_count": 0,
            "route_count": 0,
            "date_range_start": None,
            "date_range_end": None,
            "columns_json": ["agency.txt", "routes.txt", "stops.txt", "trips.txt", "stop_times.txt", "calendar.txt"],
            "has_passenger_demand": False,
            "verification_status": "cataloged_not_downloaded",
            "limitations": (
                "Static GTFS defines scheduled routes, stops, sequences, and calendars only — it does NOT contain "
                "actual passenger counts. Scheduled trips are never treated as passenger demand. Not bundled/downloaded "
                "in this environment; upload a GTFS ZIP via POST /api/datasets/import-gtfs to ingest."
            ),
        },
        {
            "key": "urbanbus_reference",
            "name": "UrbanBus AFC Passenger Demand Dataset",
            "category": "catalog",
            "source_name": "ableyyyx/UrbanBus (Intelligent Transportation Infrastructure)",
            "source_url": "https://github.com/ableyyyx/UrbanBus",
            "license": "CC BY 4.0 (per open-access dataset paper)",
            "is_real_data": True,
            "is_downloaded": False,
            "is_active": False,
            "city_scope": "Anonymized major Asian city (NOT Visakhapatnam / APSRTC)",
            "record_count": 0,
            "route_count": 0,
            "date_range_start": None,
            "date_range_end": None,
            "columns_json": ["smart_card_id", "timestamp", "route_id", "stop_id", "boarding_event"],
            "has_passenger_demand": True,
            "verification_status": "cataloged_not_downloaded",
            "limitations": (
                "Real AFC smart-card records originate from another city and are NOT presented as APSRTC data. "
                "Not downloaded automatically due to dataset size; CSV import supports mapping its aggregated route/time counts."
            ),
        },
        {
            "key": "cyride_apc_reference",
            "name": "Ames Transit Agency (CyRide) APC Dataset",
            "category": "catalog",
            "source_name": "Iowa State / CyRide via Figshare (FTA Grant)",
            "source_url": "https://figshare.com/",
            "license": "CC0 Public Domain (verify exact Figshare record before redistribution)",
            "is_real_data": True,
            "is_downloaded": False,
            "is_active": False,
            "city_scope": "Ames, Iowa, USA (NOT Visakhapatnam / APSRTC)",
            "record_count": 0,
            "route_count": 0,
            "date_range_start": "2021-10",
            "date_range_end": "2023-03",
            "columns_json": ["route", "trip", "stop_id", "timestamp", "boardings", "alightings", "load"],
            "has_passenger_demand": True,
            "verification_status": "cataloged_not_downloaded",
            "limitations": (
                "Per-stop APC passenger counts cover a university transit system in Ames, Iowa (Oct 2021–Mar 2023). "
                "Not downloaded in this workspace and never presented as APSRTC passenger records."
            ),
        },
        {
            "key": "trondheim_atb_reference",
            "name": "Trondheim Bus Dataset (AtB / Entur)",
            "category": "catalog",
            "source_name": "Entur / AtB Open Transit Data (Norway)",
            "source_url": "https://developer.entur.org/",
            "license": "NLOD (Norwegian Licence for Open Government Data; CC BY compatible)",
            "is_real_data": True,
            "is_downloaded": False,
            "is_active": False,
            "city_scope": "Trondheim, Norway (NOT Visakhapatnam / APSRTC)",
            "record_count": 0,
            "route_count": 0,
            "date_range_start": None,
            "date_range_end": None,
            "columns_json": ["line_ref", "stop_point", "scheduled_departure", "observed_departure", "apc_load"],
            "has_passenger_demand": True,
            "verification_status": "cataloged_not_downloaded",
            "limitations": (
                "Official Norwegian NeTEx/GTFS feeds are schedules; APC passenger counts require separate research releases. "
                "Not downloaded in this workspace and never presented as APSRTC passenger records."
            ),
        },
    ]

    for item in catalog:
        existing = db.execute(select(DatasetSource).where(DatasetSource.key == item["key"])).scalar_one_or_none()
        if not existing:
            db.add(DatasetSource(**item))
    db.commit()


def generate_synthetic_demand_records(
    db: Session,
    days: int = 96,
    seed: int = 20261222,
    save_csv: bool = True,
) -> Tuple[int, DatasetSource]:
    """Generate deterministic 96-day synthetic passenger demand across active routes and save CSV."""
    settings = get_settings()
    routes = db.execute(select(Route).order_by(Route.id)).scalars().all()
    if not routes:
        return 0, DatasetSource(key="empty")

    rng = np.random.default_rng(seed)
    end_date = date(2026, 12, 22)
    start_date = end_date - timedelta(days=days - 1)
    all_dates = [(start_date + timedelta(days=d)).isoformat() for d in range(days)]
    split_map = assign_chronological_splits(all_dates)

    # Clear existing synthetic records so reseeding is idempotent
    old_synth_src = db.execute(
        select(DatasetSource).where(DatasetSource.key == "fleetpulse_vizag_synthetic")
    ).scalar_one_or_none()

    db.query(PassengerDemand).filter(PassengerDemand.source_type == "synthetic").delete()
    db.query(HistoricalTrip).filter(HistoricalTrip.source_type == "synthetic").delete()
    db.flush()

    dow_factor = {
        0: 1.03,  # Mon
        1: 1.07,  # Tue
        2: 1.06,  # Wed
        3: 1.04,  # Thu
        4: 0.97,  # Fri
        5: 1.08,  # Sat
        6: 0.92,  # Sun
    }

    if old_synth_src is None:
        old_synth_src = DatasetSource(
            key="fleetpulse_vizag_synthetic",
            name="FleetPulse Visakhapatnam Synthetic Demand (96 Days)",
            category="demand_synthetic",
            source_name="FleetPulse Deterministic Generator (Seed 20261222)",
            source_url=None,
            license="Internal / Apache-2.0 (Synthetic Demo Data)",
            is_real_data=False,
            is_downloaded=True,
            is_active=True,
            city_scope="Visakhapatnam Metro (Simulated Ridership)",
            has_passenger_demand=True,
            verification_status="generated_local_synthetic",
            limitations=(
                "SIMULATED DATA — NOT live APSRTC ridership. Generated deterministically with morning/evening peaks, "
                "lower afternoon demand, weekend/holiday variations, weather effects, and occasional surprise surges "
                "so the ML pipeline and PulseGuard can be evaluated end-to-end. Replace anytime via CSV import."
            ),
        )
        db.add(old_synth_src)
        db.flush()
    else:
        old_synth_src.is_active = True

    demand_rows: List[PassengerDemand] = []
    trip_rows: List[HistoricalTrip] = []
    csv_rows: List[List] = []

    buses_by_route = {}
    for b in db.execute(select(Bus)).scalars().all():
        if b.current_route_id:
            buses_by_route.setdefault(b.current_route_id, []).append(b.id)

    for d_idx, iso_date in enumerate(all_dates):
        dt = date.fromisoformat(iso_date)
        py_dow = dt.weekday()  # 0=Mon .. 6=Sun
        js_dow = (py_dow + 1) % 7  # 0=Sun .. 6=Sat (matches frontend DemandRecord convention)
        is_weekend = py_dow >= 5
        is_holiday = iso_date in HOLIDAY_DATES
        trend_factor = 1.0 + (d_idx / max(1, days)) * 0.08  # +8% ridership trend over 96 days
        weather = str(rng.choice(WEATHER_STATES, p=WEATHER_PROBS))
        weather_mult = WEATHER_MULTIPLIERS[weather]
        daily_shock = float(1.0 + rng.normal(0.0, 0.042))
        holiday_mult = 0.72 if is_holiday else 1.0

        # Occasional unexpected event surge (~6% of days) on a single corridor
        surge_route_id = None
        if rng.random() < 0.06:
            surge_route_id = str(rng.choice([r.id for r in routes]))

        split = split_map[iso_date]

        for route in routes:
            for tw in TIME_WINDOWS:
                base = _default_base_demand(route, tw["id"], is_weekend)
                event_mult = 1.24 if (route.id == surge_route_id and tw["id"] in ("morning", "evening")) else 1.0
                route_noise = float(1.0 + rng.normal(0.0, 0.055))
                count = max(
                    35,
                    int(round(base * dow_factor[py_dow] * trend_factor * weather_mult * holiday_mult * daily_shock * event_mult * route_noise)),
                )
                demand_rows.append(
                    PassengerDemand(
                        date=iso_date,
                        time_slot=tw["slot"],
                        time_window=tw["id"],
                        route_id=route.id,
                        day_of_week=js_dow,
                        is_weekend=is_weekend,
                        is_holiday=is_holiday,
                        weather=weather,
                        is_peak=bool(tw["is_peak"]),
                        passenger_count=count,
                        available_buses=route.baseline_buses,
                        bus_capacity=settings.default_bus_capacity,
                        split=split,
                        source_type="synthetic",
                        dataset_source_id=old_synth_src.id,
                    )
                )
                csv_rows.append([
                    iso_date, tw["slot"], tw["id"], route.id, js_dow,
                    int(is_weekend), int(is_holiday), weather, int(tw["is_peak"]),
                    count, route.baseline_buses, settings.default_bus_capacity, split, "synthetic",
                ])

                # One summary historical trip record per route/window on recent 21 days to keep SQLite snappy
                if d_idx >= days - 21:
                    assigned = buses_by_route.get(route.id, [])
                    sample_bus = assigned[d_idx % len(assigned)] if assigned else None
                    dur_jitter = 1.0 + (0.14 if tw["is_peak"] else 0.02) + float(rng.normal(0.0, 0.05))
                    trip_rows.append(
                        HistoricalTrip(
                            trip_date=iso_date,
                            route_id=route.id,
                            bus_id=sample_bus,
                            time_window=tw["id"],
                            scheduled_duration_min=float(route.travel_duration_min),
                            actual_duration_min=round(max(8.0, route.travel_duration_min * dur_jitter), 1),
                            boardings=count,
                            source_type="synthetic",
                        )
                    )

    db.bulk_save_objects(demand_rows)
    db.bulk_save_objects(trip_rows)

    old_synth_src.record_count = len(demand_rows)
    old_synth_src.route_count = len(routes)
    old_synth_src.date_range_start = all_dates[0]
    old_synth_src.date_range_end = all_dates[-1]
    old_synth_src.columns_json = [
        "date", "time_slot", "time_window", "route_id", "day_of_week",
        "is_weekend", "is_holiday", "weather", "is_peak",
        "passenger_count", "available_buses", "bus_capacity", "split", "source",
    ]
    db.commit()

    if save_csv:
        csv_path = settings.data_path / "synthetic" / "vizag_synthetic_demand_96d.csv"
        with csv_path.open("w", newline="", encoding="utf-8") as f:
            writer = csv.writer(f)
            writer.writerow(old_synth_src.columns_json)
            writer.writerows(csv_rows)

    return len(demand_rows), old_synth_src


def seed_initial_database(db: Session) -> Dict[str, int]:
    """Idempotently populate stops, routes, route_stops, buses, schedules, dataset catalog, and synthetic demand."""
    settings = get_settings()
    build_public_dataset_catalog(db)

    stops_existing = db.execute(select(Stop)).scalars().all()
    if not stops_existing:
        for s in DEFAULT_STOPS:
            db.add(Stop(**s))
        db.commit()

    stop_map = {s.id: s for s in db.execute(select(Stop)).scalars().all()}

    routes_existing = db.execute(select(Route)).scalars().all()
    if not routes_existing:
        for r in DEFAULT_ROUTES:
            route = Route(
                id=r["id"],
                code=r["code"],
                name=r["name"],
                corridor=r["corridor"],
                color=r["color"],
                distance_km=r["distance_km"],
                travel_duration_min=r["travel_duration_min"],
                round_trip_duration_min=r["round_trip_duration_min"],
                min_buses=r["min_buses"],
                max_buses=r["max_buses"],
                baseline_buses=r["baseline_buses"],
                importance=r["importance"],
                repositioning_min=r["repositioning_min"],
                description=r["description"],
                is_active=True,
            )
            db.add(route)
            db.flush()
            for seq, sid in enumerate(r["stop_ids"], start=1):
                prev_id = r["stop_ids"][seq - 2] if seq > 1 else None
                dist = 0.0
                tmin = 0.0
                if prev_id and prev_id in stop_map and sid in stop_map:
                    dist = estimate_road_km(stop_map[prev_id].lat, stop_map[prev_id].lng, stop_map[sid].lat, stop_map[sid].lng)
                    tmin = round(max(1.5, dist / 28.0 * 60.0), 1)
                db.add(
                    RouteStop(
                        route_id=route.id,
                        stop_id=sid,
                        sequence=seq,
                        distance_km_from_prev=dist,
                        est_travel_min_from_prev=tmin,
                    )
                )
        db.commit()

    # Seed 20 physical buses (B01..B20) assigned 4 per default corridor
    buses_existing = db.execute(select(Bus)).scalars().all()
    if not buses_existing:
        routes_sorted = db.execute(select(Route).order_by(Route.id)).scalars().all()
        bus_num = 1
        for r in routes_sorted:
            first_stop = r.route_stops[0].stop_id if r.route_stops else "S01"
            for _ in range(r.baseline_buses):
                bid = f"B{bus_num:02d}"
                depot = "S21" if r.id in ("R1", "R5") else "S01"
                fuel = "Electric" if bus_num % 5 == 0 else "Diesel"
                db.add(
                    Bus(
                        id=bid,
                        registration_no=f"AP39Z{1000 + bus_num}",
                        capacity=settings.default_bus_capacity,
                        status="available",
                        depot_stop_id=depot,
                        current_route_id=r.id,
                        current_stop_id=first_stop,
                        fuel_type=fuel,
                        is_available=True,
                    )
                )
                bus_num += 1
        db.commit()

    # Seed representative bus schedules (clearly labeled synthetic_schedule)
    sched_existing = db.execute(select(BusSchedule)).first()
    if not sched_existing:
        routes_sorted = db.execute(select(Route).order_by(Route.id)).scalars().all()
        for r in routes_sorted:
            for day_type in ("weekday", "weekend"):
                for tw in TIME_WINDOWS:
                    start_h = tw["hour"] - 1
                    for trip_i in range(2):
                        dep_m = start_h * 60 + trip_i * 40
                        arr_m = dep_m + r.travel_duration_min
                        dep_str = f"{dep_m // 60:02d}:{dep_m % 60:02d}"
                        arr_str = f"{(arr_m // 60) % 24:02d}:{arr_m % 60:02d}"
                        day_code = "WD" if day_type == "weekday" else "WE"
                        tid = f"{r.id}-{day_code}-{tw['id'][:2].upper()}-{trip_i + 1}"
                        db.add(
                            BusSchedule(
                                route_id=r.id,
                                time_window=tw["id"],
                                service_day_type=day_type,
                                departure_time=dep_str,
                                arrival_time=arr_str,
                                trip_id=tid,
                                source="synthetic_schedule",
                            )
                        )
        db.commit()

    demand_count = db.query(PassengerDemand).count()
    if demand_count == 0:
        demand_count, _ = generate_synthetic_demand_records(
            db, days=settings.synthetic_days, seed=settings.synthetic_seed, save_csv=True
        )

    return {
        "stops": db.query(Stop).count(),
        "routes": db.query(Route).count(),
        "buses": db.query(Bus).count(),
        "demand_records": demand_count,
    }
