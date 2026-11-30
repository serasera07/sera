"""Reservation calendar, guest receipts and the hostess journal."""
import hashlib
import secrets
from datetime import date as Date, datetime, timedelta
from random import Random

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.database import begin_write, get_db
from app.models.reservation import DemoCalendarDay, Reservation
from app.models.user import User
from app.routers.auth import admin_user, current_user, optional_user
from app.schemas.reservation import Cancellation, Receipt, ReservationCreate, ReservationRead, Reschedule, Status, StatusChange, Zone
from app.seating import SLOTS, TABLES, TZ


router = APIRouter(tags=["Бронирование"])
ACTIVE = ("confirmed", "arrived")
DEMO_DAYS = 8
DEMO_SLOT_WEIGHTS = (1, 1, 2, 4, 5, 5, 4, 2)
DEMO_OCCUPANCY_LIMITS = {
    "main": (2, 2, 3, 4, 5, 6, 5, 4),
    "terrace": (1, 1, 2, 3, 3, 4, 3, 2),
}
DEMO_NAMES = (
    "Алия", "Айгерим", "Данияр", "Аружан", "Марат", "Сауле", "Руслан", "Камила",
    "Асель", "Тимур", "Динара", "Елена", "Виктор", "Жанна", "Самат", "Ботагоз",
)


def restaurant_now():
    return datetime.now(TZ)


def future(day, slot, now):
    return day > now.date() or (day == now.date() and slot > now.strftime("%H:%M"))


def overlapping_slots(slot):
    index = SLOTS.index(slot)
    return SLOTS[max(0, index - 2):index + 3]


def active_slots(db, start, end, exclude_id=None):
    query = select(Reservation.date, Reservation.table_id, Reservation.time).where(
        Reservation.date.between(start, end), Reservation.status.in_(ACTIVE)
    )
    if exclude_id is not None:
        query = query.where(Reservation.id != exclude_id)
    busy = set()
    for day, table_id, slot in db.execute(query):
        busy.update((day, table_id, time) for time in overlapping_slots(slot))
    return busy


def nearest(date, time, guests, zone, busy, now, end):
    tables = sorted(TABLES.values(), key=lambda t: (t["zone"] != zone, t["capacity"], t["id"]))
    candidates = []
    for ordinal in range(date.toordinal(), end.toordinal() + 1):
        day = Date.fromordinal(ordinal)
        for i, slot in enumerate(SLOTS):
            if future(day, slot, now):
                distance = abs((day - date).days * 48 + i - SLOTS.index(time))
                candidates.append((distance, day, slot))
    results = []
    for _, day, slot in sorted(candidates):
        table = next((t for t in tables if t["capacity"] >= guests and (day, t["id"], slot) not in busy), None)
        if table:
            results.append({"date": day.isoformat(), "time": slot, "table_id": table["id"], "zone": table["zone"]})
            if len(results) == 2:
                break
    return results


def check_visit(db, visit, exclude_id=None):
    if not future(visit.date, visit.time, restaurant_now()):
        raise HTTPException(409, "Это время уже прошло")
    if TABLES[visit.table_id]["capacity"] < visit.guests:
        raise HTTPException(422, "У столика недостаточно мест")
    if (visit.date, visit.table_id, visit.time) in active_slots(db, visit.date, visit.date, exclude_id):
        end = Date.fromordinal(min(Date.max.toordinal(), visit.date.toordinal() + 7))
        busy = active_slots(db, visit.date, end, exclude_id)
        options = nearest(visit.date, visit.time, visit.guests, TABLES[visit.table_id]["zone"], busy, restaurant_now(), end)
        raise HTTPException(409, {"message": "Этот столик уже занят. Выберите другой столик или время.", "alternatives": options})


@router.get("/api/availability")
def availability(date: Date, time: str, guests: int = Query(2, ge=1, le=8), zone: Zone = "main", db: Session = Depends(get_db)):
    if time not in SLOTS:
        raise HTTPException(422, "Выберите время посадки с 17:00 до 20:30")
    now = restaurant_now()
    end = Date.fromordinal(min(Date.max.toordinal(), date.toordinal() + 7))
    busy = active_slots(db, date, end)

    def state(day, slot, table):
        if not future(day, slot, now):
            return "unavailable"
        if (day, table["id"], slot) in busy:
            return "reserved"
        return "available" if guests <= table["capacity"] else "unavailable"

    statuses = {key: state(date, time, table) for key, table in TABLES.items()}
    results = []
    if not any(statuses[t["id"]] == "available" for t in TABLES.values() if t["zone"] == zone):
        results = nearest(date, time, guests, zone, busy, now, end)
    return {"now": now.isoformat(), "statuses": statuses, "alternatives": results}


def token_digest(value):
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def insert_reservation(db, payload, owner_id):
    begin_write(db)
    check_visit(db, payload)
    token = secrets.token_urlsafe(32) if owner_id is None else None
    item = Reservation(**payload.model_dump(), owner_id=owner_id, token_hash=token_digest(token) if token else None)
    db.add(item)
    db.commit()
    url = f"/#receipt/{token}" if token else f"/#reservation/{item.id}"
    return Receipt(**ReservationRead.model_validate(item).model_dump(), manage_url=url)


@router.post("/api/reservations", response_model=Receipt, status_code=201)
def create(payload: ReservationCreate, user: User | None = Depends(optional_user), db: Session = Depends(get_db)):
    return insert_reservation(db, payload, user.id if user else None)


@router.post("/api/admin/reservations", response_model=Receipt, status_code=201)
def hostess_create(payload: ReservationCreate, user: User = Depends(admin_user), db: Session = Depends(get_db)):
    return insert_reservation(db, payload, None)


@router.get("/api/reservations/mine", response_model=list[ReservationRead])
def mine(user: User = Depends(current_user), db: Session = Depends(get_db)):
    return db.scalars(select(Reservation).where(Reservation.owner_id == user.id).order_by(
        Reservation.date.desc(), Reservation.time.desc(), Reservation.id.desc())).all()


def private_record(db, token):
    item = db.scalar(select(Reservation).where(Reservation.token_hash == token_digest(token), Reservation.owner_id.is_(None)))
    if item is None:
        raise HTTPException(404, "Закрытая ссылка недействительна")
    return item


def by_id(db, id, owner=None):
    item = db.get(Reservation, id)
    if item is None or (owner is not None and item.owner_id != owner.id):
        raise HTTPException(404, "Бронь не найдена")
    return item


def cancellation(db, item, reason):
    if item.status not in ACTIVE:
        raise HTTPException(409, "Эту бронь уже нельзя отменить")
    from app.routers.orders import cancel_reservation_orders
    item.status = "cancelled"
    item.change_reason = reason
    cancel_reservation_orders(db, item.id, reason)
    db.commit()
    return item


@router.get("/api/reservations/receipt/{token}", response_model=ReservationRead)
def guest_receipt(token: str, response: Response, db: Session = Depends(get_db)):
    response.headers["Cache-Control"] = "no-store"
    return private_record(db, token)


@router.post("/api/reservations/receipt/{token}/claim", response_model=ReservationRead)
def claim(token: str, user: User = Depends(current_user), db: Session = Depends(get_db)):
    begin_write(db)
    record = private_record(db, token)
    record.owner_id = user.id
    record.token_hash = None
    db.commit()
    return record


@router.post("/api/reservations/receipt/{token}/cancel", response_model=ReservationRead)
def cancel_receipt(token: str, payload: Cancellation, db: Session = Depends(get_db)):
    begin_write(db)
    return cancellation(db, private_record(db, token), payload.reason)


@router.get("/api/reservations/{id}", response_model=ReservationRead)
def owner_detail(id: int, user: User = Depends(current_user), db: Session = Depends(get_db)):
    return by_id(db, id, user)


@router.post("/api/reservations/{id}/cancel", response_model=ReservationRead)
def owner_cancel(id: int, payload: Cancellation, user: User = Depends(current_user), db: Session = Depends(get_db)):
    begin_write(db)
    return cancellation(db, by_id(db, id, user), payload.reason)


@router.get("/api/admin/reservations", response_model=list[ReservationRead])
def journal(date: Date | None = None, status: Status | None = None, zone: Zone | None = None,
            search: str = Query("", max_length=100), user: User = Depends(admin_user), db: Session = Depends(get_db)):
    query = select(Reservation)
    if date:
        query = query.where(Reservation.date == date)
    if status:
        query = query.where(Reservation.status == status)
    if zone:
        query = query.where(Reservation.table_id.in_([key for key, t in TABLES.items() if t["zone"] == zone]))
    rows = db.scalars(query.order_by(Reservation.date, Reservation.time, Reservation.table_id)).all()
    needle = search.casefold().strip()
    return [row for row in rows if not needle or any(needle in str(v).casefold()
            for v in (row.id, row.name, row.phone, row.table_id))]


@router.get("/api/admin/reservations/{id}")
def admin_detail(id: int, user: User = Depends(admin_user), db: Session = Depends(get_db)):
    from app.routers.orders import reservation_order
    item = by_id(db, id)
    return {**ReservationRead.model_validate(item).model_dump(), "order": reservation_order(db, item.id)}


@router.patch("/api/admin/reservations/{id}", response_model=ReservationRead)
def reschedule(id: int, payload: Reschedule, user: User = Depends(admin_user), db: Session = Depends(get_db)):
    begin_write(db)
    item = by_id(db, id)
    if item.status != "confirmed":
        raise HTTPException(409, "Можно перенести только подтверждённую бронь")
    check_visit(db, payload, exclude_id=item.id)
    for key in ("date", "time", "guests", "table_id"):
        setattr(item, key, getattr(payload, key))
    item.change_reason = payload.reason
    db.commit()
    return item


@router.post("/api/admin/reservations/{id}/cancel", response_model=ReservationRead)
def admin_cancel(id: int, payload: Cancellation, user: User = Depends(admin_user), db: Session = Depends(get_db)):
    begin_write(db)
    return cancellation(db, by_id(db, id), payload.reason)


@router.post("/api/admin/reservations/{id}/status", response_model=ReservationRead)
def change_status(id: int, payload: StatusChange, user: User = Depends(admin_user), db: Session = Depends(get_db)):
    begin_write(db)
    item = by_id(db, id)
    allowed = {"confirmed": {"arrived", "no_show"}, "arrived": {"completed"}}
    if payload.status not in allowed.get(item.status, set()):
        raise HTTPException(409, "Недопустимый переход статуса")
    item.status = payload.status
    if payload.status == "no_show":
        from app.routers.orders import cancel_reservation_orders
        cancel_reservation_orders(db, item.id, "Гость не пришёл")
    db.commit()
    return item


def demo_visits(day, slots, busy, released):
    rng = Random(f"atelier-demo:{day.isoformat()}")
    weights = dict(zip(SLOTS, DEMO_SLOT_WEIGHTS))
    occupied = {slot: {key for key in TABLES if (day, key, slot) in busy} for slot in slots}
    index = 0
    for zone, limits in DEMO_OCCUPANCY_LIMITS.items():
        limit_by_slot = dict(zip(SLOTS, limits))
        tables = {key for key, table in TABLES.items() if table["zone"] == zone}
        tables_for_four = {key for key in tables if TABLES[key]["capacity"] >= 4}
        candidates = [(key, slot) for key in sorted(tables) for slot in slots]
        candidates.sort(key=lambda visit: rng.random() * weights[visit[1]], reverse=True)
        for table_id, slot in candidates:
            if table_id in occupied[slot] or (day, table_id, slot) in released:
                continue
            affected = tuple(time for time in overlapping_slots(slot) if time in occupied)
            if any(len(tables & occupied[time]) >= limit_by_slot[time] for time in affected):
                continue
            if table_id in tables_for_four and any(len(tables_for_four - occupied[time]) <= 1 for time in affected):
                continue
            capacity = TABLES[table_id]["capacity"]
            # Keep two booking times for the largest parties on each eligible table.
            if capacity >= 8 and sum(time not in affected and table_id not in occupied[time] for time in slots) < 2:
                continue
            for time in affected:
                occupied[time].add(table_id)
            index += 1
            yield Reservation(
                date=day, time=slot, table_id=table_id, guests=rng.randint(max(1, capacity - 2), capacity),
                name=rng.choice(DEMO_NAMES), phone=f"+7000{day.toordinal() % 10000:04d}{index:03d}",
                status="confirmed",
            )


def seed_reservations(db):
    """Add an initial demo schedule to each new day under the booking write lock."""
    begin_write(db)
    now = restaurant_now()
    start = now.date()
    end = start + timedelta(days=DEMO_DAYS - 1)
    seeded = set(db.scalars(select(DemoCalendarDay.date).where(DemoCalendarDay.date.between(start, end))))
    busy = active_slots(db, start, end)
    inactive_rows = select(Reservation.date, Reservation.table_id, Reservation.time).where(
        Reservation.date.between(start, end), Reservation.status.not_in(ACTIVE),
    )
    # Keep places already released by the hostess, even on dates with the old demo schedule.
    released = {
        (day, table_id, time) for day, table_id, slot in db.execute(inactive_rows) for time in overlapping_slots(slot)
    }
    for offset in range(DEMO_DAYS):
        day = start + timedelta(days=offset)
        slots = tuple(slot for slot in SLOTS if future(day, slot, now))
        if day in seeded or not slots:
            continue
        db.add_all(demo_visits(day, slots, busy, released))
        # Mark the date even when existing reservations leave no room for examples.
        db.add(DemoCalendarDay(date=day))
