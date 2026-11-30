"""Persistent carts and atomic, reservation-bound kitchen preorders."""

import logging

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from app.database import begin_write, get_db
from app.models.order import CartLine, Order, OrderItem, Promo
from app.models.product import Dish
from app.models.reservation import Reservation
from app.models.user import User
from app.routers.auth import admin_user, current_user
from app.routers.products import dish_data, rated_dishes
from app.routers.reservations import future, restaurant_now
from app.schemas.order import CheckoutInput, OrderItemRead, OrderRead, PromoInput, PromoPatch, PromoRead

router = APIRouter(tags=["Предзаказы"])
logger = logging.getLogger(__name__)


def cart_owner(key, user_id):
    if user_id is not None:
        return CartLine.user_id == user_id
    if not key:
        raise RuntimeError("Guest cart key is missing")
    return CartLine.guest_key == key


def merge_cart(db, key, user_id):
    """Called by sign-in and sign-up while their write transaction is open."""
    if not key:
        return
    guest_lines = db.scalars(select(CartLine).where(CartLine.guest_key == key)).all()
    if not guest_lines:
        return
    account_lines = {line.dish_id: line for line in db.scalars(select(CartLine).where(CartLine.user_id == user_id))}
    for guest in guest_lines:
        existing = account_lines.get(guest.dish_id)
        if existing is None:
            guest.guest_key = None
            guest.user_id = user_id
        else:
            existing.quantity = min(99, existing.quantity + guest.quantity)
            db.delete(guest)
    db.flush()


def cart_data(db, key, user_id=None):
    statement, _, _ = rated_dishes(user_id, include_archived=True)
    statement = statement.join(CartLine, CartLine.dish_id == Dish.id).add_columns(CartLine.quantity)
    statement = statement.where(cart_owner(key, user_id)).order_by(CartLine.id)
    items = []
    for dish, rating, count, favorite, quantity in db.execute(statement):
        items.append({"dish_id": dish.id, "quantity": quantity, "dish": dish_data(dish, rating, count, favorite),
                      "line_total_tiyn": quantity * dish.price_tiyn})
    return {"items": items, "subtotal_tiyn": sum(item["line_total_tiyn"] for item in items)}


def quote_cart(db, cart, code):
    if not cart["items"]:
        raise HTTPException(409, "Корзина пуста")
    for item in cart["items"]:
        if not item["dish"]["available"]:
            raise HTTPException(409, "Временно недоступно блюдо «" + item["dish"]["name_ru"] + "»")
    subtotal = cart["subtotal_tiyn"]
    discount = 0
    if code:
        today = restaurant_now().date()
        promo = db.scalar(select(Promo).where(Promo.code == code.upper(), Promo.active, Promo.starts_on <= today, Promo.ends_on >= today))
        if promo is None:
            raise HTTPException(422, "Промокод не действует")
        # Half-up rounding once on the order total, down to a single tiyn.
        discount = (subtotal * promo.percent + 50) // 100
    return {"subtotal_tiyn": subtotal, "discount_tiyn": discount, "total_tiyn": subtotal - discount,
            "promo_code": code.upper() if code else None}


def orders_data(db, statement):
    orders = db.scalars(statement).all()
    if not orders:
        return []
    items = db.scalars(select(OrderItem).where(OrderItem.order_id.in_([order.id for order in orders])).order_by(OrderItem.id))
    grouped = {order.id: [] for order in orders}
    for item in items:
        grouped[item.order_id].append({field: getattr(item, field) for field in OrderItemRead.model_fields})
    result = []
    for order in orders:
        fields = {key: getattr(order, key) for key in OrderRead.model_fields if key not in {"items", "created_at"}}
        result.append(dict(fields, items=grouped[order.id], created_at=order.created_at.isoformat() + "Z"))
    return result


def user_orders(db, user_id):
    return orders_data(db, select(Order).where(Order.user_id == user_id).order_by(Order.id.desc()))


def admin_orders(db):
    return orders_data(db, select(Order).order_by(Order.id.desc()))


def reservation_order(db, reservation_id):
    found = orders_data(db, select(Order).where(Order.reservation_id == reservation_id))
    return found[0] if found else None


def cancel_reservation_orders(db, reservation_id, reason=None):
    """The caller owns the same transaction that cancels the reservation."""
    order = db.scalar(select(Order).where(Order.reservation_id == reservation_id))
    if order:
        order.status = "cancelled"


@router.get("/api/orders", response_model=list[OrderRead])
def get_orders(db: Session = Depends(get_db), user: User = Depends(current_user)):
    return user_orders(db, user.id)


@router.get("/api/admin/orders", response_model=list[OrderRead], dependencies=[Depends(admin_user)])
def list_orders(db: Session = Depends(get_db)):
    return admin_orders(db)


@router.post("/api/orders", response_model=OrderRead, status_code=201)
def checkout(request: Request, response: Response, values: CheckoutInput, db: Session = Depends(get_db), user: User = Depends(current_user)):
    from app.mail import send_confirmation

    begin_write(db)
    previous = db.scalar(select(Order).where(Order.user_id == user.id, Order.idempotency_key == values.idempotency_key))
    if previous:
        if previous.reservation_id != values.reservation_id or previous.promo_code != values.promo_code:
            raise HTTPException(409, "Ключ подтверждения уже использован для другого заказа")
        replay = reservation_order(db, previous.reservation_id)
        db.commit()
        response.status_code = 200
        return replay
    reservation = db.scalar(select(Reservation).where(Reservation.id == values.reservation_id, Reservation.owner_id == user.id))
    if reservation is None:
        raise HTTPException(404, "Бронь не найдена")
    if reservation.status != "confirmed" or not future(reservation.date, reservation.time, restaurant_now()):
        raise HTTPException(409, "Для предзаказа нужна предстоящая подтверждённая бронь")
    if db.scalar(select(Order.id).where(Order.reservation_id == reservation.id)):
        raise HTTPException(409, "Для этой брони уже оформлен предзаказ")
    cart = cart_data(db, request.state.cart_key, user.id)
    totals = quote_cart(db, cart, values.promo_code)
    order = Order(user_id=user.id, reservation_id=reservation.id, idempotency_key=values.idempotency_key, **totals)
    db.add(order)
    db.flush()
    for item in cart["items"]:
        dish = item["dish"]
        db.add(OrderItem(order_id=order.id, dish_id=dish["id"], name_ru=dish["name_ru"], name_kk=dish["name_kk"],
                         price_tiyn=dish["price_tiyn"], quantity=item["quantity"], line_total_tiyn=item["line_total_tiyn"]))
    db.execute(delete(CartLine).where(CartLine.user_id == user.id))
    db.flush()
    confirmed = reservation_order(db, reservation.id)
    email = user.email
    kazakh = request.cookies.get("atelier_lang") == "kk"
    if kazakh:
        subject = "Sera · алдын ала тапсырысты растау"
        body = [f"№{order.id} алдын ала тапсырысыңыз расталды. Келу уақыты — {reservation.date:%d.%m.%Y}, {reservation.time}."]
    else:
        subject = "Sera · подтверждение предзаказа"
        body = [f"Предзаказ №{order.id} к визиту {reservation.date:%d.%m.%Y} в {reservation.time} подтверждён."]
    for item in confirmed["items"]:
        name = item["name_kk" if kazakh else "name_ru"]
        body.append(f"{name} × {item['quantity']} — {money(item['line_total_tiyn'])} ₸")
    if totals["discount_tiyn"]:
        discount = money(totals["discount_tiyn"])
        code = totals["promo_code"]
        body.append(f"{code} коды бойынша жеңілдік — {discount} ₸" if kazakh else f"Скидка по коду {code} — {discount} ₸")
    label = "Мейрамханада төленетін сома" if kazakh else "К оплате в ресторане"
    body.append(f"{label} — {money(totals['total_tiyn'])} ₸.")
    db.commit()
    try:
        send_confirmation(email, subject, "\n".join(body))
    except Exception:
        logger.exception("Не удалось отправить подтверждение предзаказа %s", confirmed["id"])
    return confirmed


def money(tiyn):
    return f"{tiyn // 100},{tiyn % 100:02d}"


def promo_data(promo):
    return {key: getattr(promo, key) for key in PromoRead.model_fields}


def promo_list(db):
    return [promo_data(row) for row in db.scalars(select(Promo).order_by(Promo.id.desc()))]


def check_code(db, code, excluding=None):
    query = select(Promo.id).where(Promo.code == code)
    if excluding is not None:
        query = query.where(Promo.id != excluding)
    if db.scalar(query) is not None:
        raise HTTPException(409, "Этот код уже существует")


@router.get("/api/admin/promos", response_model=list[PromoRead], dependencies=[Depends(admin_user)])
def get_promos(db: Session = Depends(get_db)):
    return promo_list(db)


@router.post("/api/admin/promos", response_model=PromoRead, status_code=201, dependencies=[Depends(admin_user)])
def create_promo(values: PromoInput, db: Session = Depends(get_db)):
    begin_write(db)
    check_code(db, values.code)
    promo = Promo(**values.model_dump())
    db.add(promo)
    db.commit()
    return promo_data(promo)


@router.patch("/api/admin/promos/{promo_id}", response_model=PromoRead, dependencies=[Depends(admin_user)])
def update_promo(promo_id: int, values: PromoPatch, db: Session = Depends(get_db)):
    begin_write(db)
    promo = db.get(Promo, promo_id)
    if promo is None:
        raise HTTPException(404, "Промокод не найден")
    updates = values.model_dump(exclude_unset=True)
    if updates.get("ends_on", promo.ends_on) < updates.get("starts_on", promo.starts_on):
        raise HTTPException(422, "Последний день акции раньше первого")
    if values.code is not None:
        check_code(db, values.code, excluding=promo.id)
    for key, value in updates.items():
        setattr(promo, key, value)
    db.commit()
    return promo_data(promo)


@router.delete("/api/admin/promos/{promo_id}", status_code=204, dependencies=[Depends(admin_user)])
def remove_promo(promo_id: int, db: Session = Depends(get_db)):
    begin_write(db)
    promo = db.get(Promo, promo_id)
    if promo is None:
        raise HTTPException(404, "Промокод не найден")
    db.delete(promo)
    db.commit()
