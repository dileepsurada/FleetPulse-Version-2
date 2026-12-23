"""CSV passenger-demand importer and APSRTC GTFS ZIP parser."""

from __future__ import annotations

import csv
import io
import zipfile
from datetime import datetime
from typing import Dict, List, Optional, Tuple

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models.transit import (
    BusSchedule,
    DatasetSource,
    PassengerDemand,
    Route,
    RouteStop,
    Stop,
)
from app.services.seed_data import TIME_WINDOW_MAP, assign_chronological_splits, build_corridor_label, estimate_route_distance_km


def _normalize_window(raw: Optional[str]) -> str:
    if not raw:
        return "morning"
    val = str(raw).strip().lower()
    if val in ("morning", "am", "peak_am", "morning peak"):
        return "morning"
    if val in ("afternoon", "midday", "noon", "afternoon midday"):
        return "afternoon"
    if val in ("evening", "pm", "peak_pm", "evening peak"):
        return "evening"
    if val in ("night", "offpeak", "off-peak", "late"):
        return "night"
    # Try parsing HH:MM hour
    if ":" in val:
        try:
            hr = int(val.split(":")[0])
            if 5 <= hr < 11:
                return "morning"
            if 11 <= hr < 15:
                return "afternoon"
            if 15 <= hr < 20:
                return "evening"
            return "night"
        except ValueError:
            pass
    return "morning"


def _parse_date(raw: str) -> Tuple[Optional[datetime], Optional[str]]:
    """Parse a date or ISO datetime string, returning (datetime, optional_time_str)."""
    s = str(raw).strip()
    if not s:
        return None, None
    # Strip trailing timezone Z or offset if present for simple parsing
    clean = s.rstrip("Z")
    for sep in ("+",):
        if "T" in clean and sep in clean.split("T", 1)[1]:
            clean = clean.split(sep, 1)[0]
    for fmt in (
        "%Y-%m-%dT%H:%M:%S.%f",
        "%Y-%m-%dT%H:%M:%S",
        "%Y-%m-%dT%H:%M",
        "%Y-%m-%d %H:%M:%S",
        "%Y-%m-%d %H:%M",
        "%d-%m-%Y %H:%M",
        "%d/%m/%Y %H:%M",
    ):
        try:
            dt = datetime.strptime(clean, fmt)
            return dt, dt.strftime("%H:%M")
        except ValueError:
            continue
    for fmt in ("%Y-%m-%d", "%d-%m-%Y", "%d/%m/%Y", "%Y/%m/%d", "%m/%d/%Y"):
        try:
            return datetime.strptime(clean, fmt), None
        except ValueError:
            continue
    return None, None


def _resolve_route_id(raw: str, known_routes: Dict[str, str], known_codes: Dict[str, str]) -> Optional[str]:
    key = raw.strip().upper()
    if key in known_routes:
        return known_routes[key]
    if key in known_codes:
        return known_codes[key]
    # Handle zero-padded route codes like R01 -> R1, R02 -> R2
    if key.startswith("R") and key[1:].isdigit():
        norm = f"R{int(key[1:])}"
        if norm in known_routes:
            return known_routes[norm]
        if norm in known_codes:
            return known_codes[norm]
    return None


def import_passenger_demand_csv(
    db: Session,
    file_name: str,
    content_bytes: bytes,
    source_label: str = "User Uploaded CSV",
    city_scope: str = "Imported Dataset (verify source provenance)",
    license_label: str = "User-supplied",
    replace_existing: bool = True,
) -> Dict:
    """
    Parse and validate a passenger demand CSV (route-level OR stop-level with timestamps).
    Aggregates stop-level rows to (date, route_id, time_window).
    Safely merges single-day snapshot CSVs instead of wiping historical training data.
    """
    text = content_bytes.decode("utf-8-sig", errors="replace")
    reader = csv.DictReader(io.StringIO(text))
    if not reader.fieldnames:
        raise ValueError("CSV file has no header row.")

    headers = {h.strip().lower(): h for h in reader.fieldnames if h}

    def pick(row: dict, candidates: List[str]) -> Optional[str]:
        for c in candidates:
            orig = headers.get(c)
            if orig is not None and row.get(orig) not in (None, ""):
                return str(row[orig]).strip()
        return None

    known_routes = {r.id.upper(): r.id for r in db.execute(select(Route)).scalars().all()}
    known_codes = {r.code.upper(): r.id for r in db.execute(select(Route)).scalars().all()}

    has_wait_col = "waiting_passengers" in headers
    has_board_col = "boarding_passengers" in headers
    used_stop_formula = False

    # Aggregate by (date, route_id, time_window) so stop-level rows combine cleanly
    aggregated: Dict[Tuple[str, str, str], Dict] = {}
    warnings: List[str] = []
    unknown_routes: List[str] = []
    detected_sources: set[str] = set()
    skipped = 0
    valid_raw_rows = 0
    total_rows = 0

    for row_idx, row in enumerate(reader, start=2):
        total_rows += 1
        d_raw = pick(row, ["date", "timestamp", "datetime", "trip_date", "service_date", "recorded_at", "created_at"])
        r_raw = pick(row, ["route_id", "route", "routeid", "line", "corridor"])
        p_raw = pick(row, ["passenger_count", "passengers", "passengercount", "demand", "boardings", "ridership", "count"])
        w_raw = pick(row, ["time_window", "timewindow", "window", "period", "time_slot", "time", "hour"])
        src_raw = pick(row, ["data_source", "source"])
        if src_raw:
            detected_sources.add(src_raw.lower())

        # Support stop-level CSVs with waiting_passengers / boarding_passengers
        count: Optional[int] = None
        if p_raw is not None:
            try:
                count = int(round(float(p_raw)))
            except ValueError:
                skipped += 1
                if len(warnings) < 6:
                    warnings.append(f"Row {row_idx}: invalid passenger_count '{p_raw}'.")
                continue
        elif has_wait_col or has_board_col:
            wait_raw = pick(row, ["waiting_passengers"]) or "0"
            board_raw = pick(row, ["boarding_passengers"]) or "0"
            try:
                wait_val = float(wait_raw)
                board_val = float(board_raw)
                count = int(round(wait_val + board_val))
                used_stop_formula = True
            except ValueError:
                skipped += 1
                if len(warnings) < 6:
                    warnings.append(f"Row {row_idx}: invalid waiting_passengers/boarding_passengers values.")
                continue

        if not d_raw or not r_raw or count is None:
            skipped += 1
            if len(warnings) < 6:
                warnings.append(
                    f"Row {row_idx}: missing required date/timestamp, route_id, or passenger demand column."
                )
            continue

        if count < 0:
            skipped += 1
            continue

        dt, extracted_time = _parse_date(d_raw)
        if not dt:
            skipped += 1
            if len(warnings) < 6:
                warnings.append(f"Row {row_idx}: unrecognized date/timestamp '{d_raw}'.")
            continue

        route_id = _resolve_route_id(r_raw, known_routes, known_codes)
        if not route_id:
            skipped += 1
            if r_raw.upper() not in unknown_routes:
                unknown_routes.append(r_raw.upper())
            continue

        tw_id = _normalize_window(w_raw or extracted_time)
        tw_meta = TIME_WINDOW_MAP[tw_id]
        py_dow = dt.weekday()
        js_dow = (py_dow + 1) % 7
        is_weekend = py_dow >= 5
        hol_raw = pick(row, ["is_holiday", "holiday"])
        is_holiday = str(hol_raw).lower() in ("1", "true", "yes") if hol_raw is not None else False
        weather = pick(row, ["weather", "condition"]) or "Clear"
        buses_raw = pick(row, ["available_buses", "buses"])
        cap_raw = pick(row, ["bus_capacity", "capacity"])
        avail_buses = int(float(buses_raw)) if buses_raw and buses_raw.replace(".", "", 1).isdigit() else 4
        bus_cap = int(float(cap_raw)) if cap_raw and cap_raw.replace(".", "", 1).isdigit() else 55

        iso_date = dt.strftime("%Y-%m-%d")
        agg_key = (iso_date, route_id, tw_id)
        if agg_key in aggregated:
            aggregated[agg_key]["passenger_count"] += count
        else:
            aggregated[agg_key] = {
                "date": iso_date,
                "time_slot": tw_meta["slot"],
                "time_window": tw_id,
                "route_id": route_id,
                "day_of_week": js_dow,
                "is_weekend": is_weekend,
                "is_holiday": is_holiday,
                "weather": weather[:32],
                "is_peak": bool(tw_meta["is_peak"]),
                "passenger_count": count,
                "available_buses": max(0, avail_buses),
                "bus_capacity": max(15, bus_cap),
            }
        valid_raw_rows += 1

    if unknown_routes:
        warnings.insert(
            0,
            f"Skipped rows for unknown route(s): {', '.join(sorted(unknown_routes)[:10])}. Add them in Manage Routes to include them.",
        )
    if used_stop_formula:
        warnings.insert(
            0,
            "Stop-level CSV detected: aggregated waiting_passengers + boarding_passengers per (date, route, time window).",
        )

    agg_rows = list(aggregated.values())
    if len(agg_rows) == 0:
        raise ValueError(
            f"No valid passenger rows matched active routes (skipped {skipped}). "
            "Supported columns: date or timestamp, route_id (e.g. R1–R5 or R01–R05), optional time_window, and passenger_count or waiting_passengers + boarding_passengers."
        )

    unique_dates = sorted({r["date"] for r in agg_rows})
    unique_routes = sorted({r["route_id"] for r in agg_rows})
    is_snapshot = len(agg_rows) < 16 or len(unique_dates) < 2
    do_replace = replace_existing and not is_snapshot

    looks_synthetic = any(("synthetic" in s or "test" in s or "demo" in s or "mock" in s) for s in detected_sources)
    is_real = not looks_synthetic

    if do_replace:
        db.query(DatasetSource).filter(
            DatasetSource.category.in_(["demand_synthetic", "demand_real"])
        ).update({"is_active": False})
        db.query(PassengerDemand).delete()
        db.flush()
        split_map = assign_chronological_splits(unique_dates)
    else:
        if is_snapshot:
            warnings.insert(
                0,
                f"Snapshot CSV detected ({len(agg_rows)} route-window aggregate(s) across {len(unique_dates)} date). "
                "Merged into existing history without wiping training data; upload >= 16 multi-day rows to retrain and replace.",
            )
        # Upsert snapshot rows into PassengerDemand on existing date/route/window keys
        for item in agg_rows:
            db.query(PassengerDemand).filter(
                PassengerDemand.date == item["date"],
                PassengerDemand.route_id == item["route_id"],
                PassengerDemand.time_window == item["time_window"],
            ).delete()
        db.flush()
        split_map = {d: "test" for d in unique_dates}

    source_key = f"csv_import_{int(datetime.utcnow().timestamp())}"
    ds = DatasetSource(
        key=source_key,
        name=f"Imported CSV: {file_name}",
        category="demand_real" if is_real else "demand_synthetic",
        source_name=source_label if not detected_sources else f"{source_label} ({', '.join(sorted(detected_sources))})",
        source_url=None,
        license=license_label,
        is_real_data=is_real,
        is_downloaded=True,
        is_active=do_replace,
        city_scope=city_scope,
        record_count=len(agg_rows),
        route_count=len(unique_routes),
        date_range_start=unique_dates[0],
        date_range_end=unique_dates[-1],
        columns_json=list(reader.fieldnames),
        has_passenger_demand=True,
        verification_status="uploaded_synthetic_test_csv" if looks_synthetic else ("user_uploaded_snapshot_csv" if is_snapshot else "user_uploaded_csv"),
        limitations=(
            "Stop-level synthetic test snapshot merged with existing history."
            if (is_snapshot and looks_synthetic)
            else "User-supplied passenger demand CSV. Verify data origin, collection method, and license before publishing."
        ),
    )
    db.add(ds)
    db.flush()

    objects = [
        PassengerDemand(
            **item,
            split=split_map[item["date"]],
            source_type="csv",
            dataset_source_id=ds.id,
        )
        for item in agg_rows
    ]
    db.bulk_save_objects(objects)
    db.commit()

    return {
        "fileName": file_name,
        "datasetSourceId": ds.id,
        "totalRows": total_rows,
        "validRows": valid_raw_rows,
        "aggregatedRows": len(agg_rows),
        "skippedRows": skipped,
        "uniqueRoutes": unique_routes,
        "dateRange": f"{unique_dates[0]} to {unique_dates[-1]}",
        "warnings": warnings,
        "isSnapshot": is_snapshot,
        "retrainRecommended": do_replace,
        "classification": "csv_synthetic_test" if looks_synthetic else ("csv_snapshot" if is_snapshot else "csv_user_supplied"),
    }


def parse_gtfs_zip(db: Session, file_name: str, zip_bytes: bytes, max_routes: int = 12) -> Dict:
    """
    Parse an APSRTC / standard GTFS ZIP file extracting ONLY network & schedule metadata.
    Never treats scheduled trips as passenger demand!
    """
    with zipfile.ZipFile(io.BytesIO(zip_bytes), "r") as zf:
        names = {n.split("/")[-1]: n for n in zf.namelist()}
        required = {"routes.txt", "stops.txt"}
        missing = required - set(names.keys())
        if missing:
            raise ValueError(f"Invalid GTFS archive; missing required files: {', '.join(sorted(missing))}")

        def read_table(fname: str) -> List[Dict[str, str]]:
            if fname not in names:
                return []
            with zf.open(names[fname]) as f:
                text = f.read().decode("utf-8-sig", errors="replace")
                return list(csv.DictReader(io.StringIO(text)))

        routes_tbl = read_table("routes.txt")
        stops_tbl = read_table("stops.txt")
        trips_tbl = read_table("trips.txt")
        stop_times_tbl = read_table("stop_times.txt")
        calendar_tbl = read_table("calendar.txt")

    stops_by_id: Dict[str, Stop] = {}
    new_stops = 0
    for s in stops_tbl[:400]:
        sid = (s.get("stop_id") or "").strip()[:32]
        sname = (s.get("stop_name") or "").strip()[:160]
        try:
            lat = float(s.get("stop_lat", ""))
            lng = float(s.get("stop_lon", ""))
        except ValueError:
            continue
        if not sid or not sname:
            continue
        existing = db.get(Stop, sid)
        if not existing:
            existing = Stop(id=sid, name=sname, lat=lat, lng=lng, zone="GTFS Imported", stop_type="stop", is_hub=False)
            db.add(existing)
            new_stops += 1
        stops_by_id[sid] = existing
    db.flush()

    # Build representative stop sequence per route from first trip found
    trip_to_route = {(t.get("trip_id") or "").strip(): (t.get("route_id") or "").strip() for t in trips_tbl}
    route_first_trip: Dict[str, str] = {}
    for tid, rid in trip_to_route.items():
        if rid and rid not in route_first_trip:
            route_first_trip[rid] = tid

    first_trip_stops: Dict[str, List[Tuple[int, str]]] = {}
    for st in stop_times_tbl:
        tid = (st.get("trip_id") or "").strip()
        rid = trip_to_route.get(tid)
        if not rid or route_first_trip.get(rid) != tid:
            continue
        sid = (st.get("stop_id") or "").strip()[:32]
        if sid not in stops_by_id:
            continue
        try:
            seq = int(st.get("stop_sequence", 0))
        except ValueError:
            seq = len(first_trip_stops.get(rid, [])) + 1
        first_trip_stops.setdefault(rid, []).append((seq, sid))

    new_routes = 0
    colors = ["#2563EB", "#0D9488", "#EA580C", "#7C3AED", "#0891B2", "#DB2777"]
    for idx, r in enumerate(routes_tbl[:max_routes]):
        rid = (r.get("route_id") or "").strip()[:32]
        code = ((r.get("route_short_name") or rid).strip())[:32]
        name = ((r.get("route_long_name") or r.get("route_short_name") or rid).strip())[:180]
        if not rid or db.get(Route, rid):
            continue
        seq_list = [sid for _, sid in sorted(first_trip_stops.get(rid, []), key=lambda x: x[0])]
        if len(seq_list) < 2:
            continue
        dist_km = estimate_route_distance_km(seq_list, stops_by_id)
        one_way_min = max(10, int(round(dist_km * 1.45)))
        route_obj = Route(
            id=rid,
            code=code,
            name=name,
            corridor=build_corridor_label(seq_list, stops_by_id),
            color=colors[idx % len(colors)],
            distance_km=dist_km,
            travel_duration_min=one_way_min,
            round_trip_duration_min=one_way_min * 2 + 4,
            min_buses=1,
            max_buses=12,
            baseline_buses=2,
            importance="Medium",
            repositioning_min=15,
            description="Imported from GTFS static feed (schedule metadata only — no passenger counts).",
            is_active=True,
        )
        db.add(route_obj)
        db.flush()
        for seq, sid in enumerate(seq_list, start=1):
            db.add(RouteStop(route_id=rid, stop_id=sid, sequence=seq))
        new_routes += 1

    # Import sample BusSchedule entries from GTFS stop_times
    new_schedules = 0
    for r_id, tid in list(route_first_trip.items())[:max_routes]:
        if not db.get(Route, r_id):
            continue
        times = [st for st in stop_times_tbl if (st.get("trip_id") or "").strip() == tid]
        if len(times) < 2:
            continue
        dep = (times[0].get("departure_time") or "08:00")[:5]
        arr = (times[-1].get("arrival_time") or "08:30")[:5]
        sched_id = f"GTFS-{tid}"[:64]
        if not db.execute(select(BusSchedule).where(BusSchedule.trip_id == sched_id)).scalar_one_or_none():
            db.add(
                BusSchedule(
                    route_id=r_id,
                    time_window=_normalize_window(dep),
                    service_day_type="weekday",
                    departure_time=dep,
                    arrival_time=arr,
                    trip_id=sched_id,
                    source="gtfs_schedule",
                )
            )
            new_schedules += 1

    ds = DatasetSource(
        key=f"gtfs_{int(datetime.utcnow().timestamp())}",
        name=f"GTFS Static Feed: {file_name}",
        category="network",
        source_name=file_name,
        license="Verify upstream GTFS agency license",
        is_real_data=True,
        is_downloaded=True,
        is_active=True,
        city_scope="GTFS Archive Region",
        record_count=len(trips_tbl),
        route_count=len(routes_tbl),
        columns_json=list(sorted(names.keys())),
        has_passenger_demand=False,
        verification_status="ingested_gtfs_schedule_only",
        limitations="GTFS contains static routes, stops, trips, and calendars only. Never used as passenger demand counts.",
    )
    db.add(ds)
    db.commit()

    return {
        "fileName": file_name,
        "stopsExtracted": len(stops_tbl),
        "newStopsAdded": new_stops,
        "routesExtracted": len(routes_tbl),
        "newRoutesAdded": new_routes,
        "tripsCount": len(trips_tbl),
        "calendarRows": len(calendar_tbl),
        "schedulesAdded": new_schedules,
        "hasPassengerDemand": False,
        "note": "GTFS schedule metadata ingested. Scheduled trips are NOT treated as passenger demand.",
    }
