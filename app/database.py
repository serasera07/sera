import os
from pathlib import Path

from sqlalchemy import create_engine, event, func
from sqlalchemy.orm import DeclarativeBase, Session, sessionmaker

APP_DIR = Path(__file__).resolve().parent
ROOT = APP_DIR.parent
STATIC_DIR = APP_DIR / "static"
TEMPLATES_DIR = APP_DIR / "templates"
DATA_DIR = Path(os.getenv("ATELIER_DATA_DIR", ROOT / "data")).resolve()
DATA_DIR.mkdir(parents=True, exist_ok=True)
DATABASE_URL = os.getenv("ATELIER_DATABASE_URL", f"sqlite:///{(DATA_DIR / 'atelier.sqlite3').as_posix()}")
engine = create_engine(DATABASE_URL, connect_args={"check_same_thread": False, "timeout": 15})


@event.listens_for(engine, "connect")
def configure_sqlite(connection, _record):
    connection.execute("PRAGMA foreign_keys=ON")
    connection.execute("PRAGMA busy_timeout=15000")


class Base(DeclarativeBase):
    pass


SessionLocal = sessionmaker(bind=engine, expire_on_commit=False)


def get_db():
    with SessionLocal() as db:
        yield db


def begin_write(db: Session):
    """Acquire SQLite's write reservation before checking availability or totals."""
    connection = db.connection()
    if not connection.connection.driver_connection.in_transaction:
        connection.exec_driver_sql("BEGIN IMMEDIATE")


def init_db():
    from app.models import order, product, reservation, user  # register every table
    with engine.connect() as connection:
        connection.exec_driver_sql("PRAGMA journal_mode=WAL")
    Base.metadata.create_all(engine)

    # Only the generated reservations have no owner or access token and a synthetic phone.
    prefix = "Демо · "
    bookings = reservation.Reservation.__table__
    with engine.begin() as connection:
        connection.execute(
            bookings.update()
            .where(
                bookings.c.owner_id.is_(None),
                bookings.c.token_hash.is_(None),
                bookings.c.phone.regexp_match(r"^\+7000[0-9]{7}$"),
                bookings.c.name.startswith(prefix),
            )
            .values(name=func.substr(bookings.c.name, len(prefix) + 1))
        )
