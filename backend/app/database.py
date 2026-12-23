"""SQLAlchemy engine and session management with PostgreSQL + SQLite fallback."""

from __future__ import annotations

import logging
from typing import Generator

from sqlalchemy import create_engine, event, text
from sqlalchemy.engine import Engine
from sqlalchemy.orm import DeclarativeBase, Session, sessionmaker

from app.config import BACKEND_ROOT, get_settings

logger = logging.getLogger(__name__)


class Base(DeclarativeBase):
    pass


def _build_engine() -> tuple[Engine, str]:
    settings = get_settings()
    url = settings.database_url.strip()
    is_sqlite = url.startswith("sqlite")

    if not is_sqlite:
        try:
            eng = create_engine(url, pool_pre_ping=True, future=True)
            with eng.connect() as conn:
                conn.execute(text("SELECT 1"))
            logger.info("Connected to PostgreSQL database.")
            return eng, "postgresql"
        except Exception as exc:
            logger.warning("PostgreSQL unavailable (%s). Falling back to SQLite.", exc)

    sqlite_path = BACKEND_ROOT / "data" / "fleetpulse.db"
    sqlite_path.parent.mkdir(parents=True, exist_ok=True)
    fallback_url = url if is_sqlite else f"sqlite:///{sqlite_path.as_posix()}"
    eng = create_engine(
        fallback_url,
        connect_args={"check_same_thread": False},
        future=True,
    )

    @event.listens_for(eng, "connect")
    def _set_sqlite_pragma(dbapi_connection, _connection_record):
        cursor = dbapi_connection.cursor()
        cursor.execute("PRAGMA foreign_keys=ON")
        cursor.close()

    return eng, "sqlite"


engine, DB_BACKEND = _build_engine()
SessionLocal = sessionmaker(bind=engine, autoflush=False, autocommit=False, future=True)


def get_db() -> Generator[Session, None, None]:
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


def init_db() -> None:
    # Ensure all ORM models are registered before metadata creation
    import app.models.transit  # noqa: F401

    Base.metadata.create_all(bind=engine)
