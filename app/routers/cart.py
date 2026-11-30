"""Shopping cart and cart quote API."""

from fastapi import APIRouter, Depends, HTTPException, Request
from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from app.database import begin_write, get_db
from app.models.order import CartLine
from app.models.user import User
from app.routers.auth import optional_user
from app.routers.orders import cart_data, cart_owner, quote_cart
from app.routers.products import public_dish
from app.schemas.order import CartAdd, CartQuantity, CartRead, QuoteInput, QuoteRead

router = APIRouter(tags=["Предзаказы"])


def line_for(db, dish_id, key, user_id):
    return db.scalar(select(CartLine).where(cart_owner(key, user_id), CartLine.dish_id == dish_id))


def orderable_dish(db, dish_id):
    dish = public_dish(db, dish_id)
    if not dish.available:
        raise HTTPException(409, "Блюдо временно недоступно")
    return dish


@router.get("/api/cart", response_model=CartRead)
def get_cart(request: Request, db: Session = Depends(get_db), user: User | None = Depends(optional_user)):
    return cart_data(db, request.state.cart_key, user.id if user else None)


@router.post("/api/cart/items", response_model=CartRead)
def add_to_cart(request: Request, values: CartAdd, db: Session = Depends(get_db), user: User | None = Depends(optional_user)):
    begin_write(db)
    key, uid = request.state.cart_key, user.id if user else None
    orderable_dish(db, values.dish_id)
    line = line_for(db, values.dish_id, key, uid)
    if line:
        if line.quantity + values.quantity > 99:
            raise HTTPException(422, "Можно заказать до 99 порций каждого блюда")
        line.quantity += values.quantity
    else:
        db.add(CartLine(dish_id=values.dish_id, user_id=uid, guest_key=key if uid is None else None, quantity=values.quantity))
    db.commit()
    return cart_data(db, key, uid)


@router.patch("/api/cart/items/{dish_id}", response_model=CartRead)
def change_quantity(dish_id: int, request: Request, values: CartQuantity, db: Session = Depends(get_db), user: User | None = Depends(optional_user)):
    begin_write(db)
    key, uid = request.state.cart_key, user.id if user else None
    line = line_for(db, dish_id, key, uid)
    if line is None:
        raise HTTPException(404, "Позиция отсутствует в корзине")
    orderable_dish(db, dish_id)
    line.quantity = values.quantity
    db.commit()
    return cart_data(db, key, uid)


@router.delete("/api/cart/items/{dish_id}", response_model=CartRead)
def remove_item(dish_id: int, request: Request, db: Session = Depends(get_db), user: User | None = Depends(optional_user)):
    begin_write(db)
    key, uid = request.state.cart_key, user.id if user else None
    db.execute(delete(CartLine).where(cart_owner(key, uid), CartLine.dish_id == dish_id))
    db.commit()
    return cart_data(db, key, uid)


@router.post("/api/cart/quote", response_model=QuoteRead)
def quote(request: Request, values: QuoteInput, db: Session = Depends(get_db), user: User | None = Depends(optional_user)):
    return quote_cart(db, cart_data(db, request.state.cart_key, user.id if user else None), values.promo_code)
