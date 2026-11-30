"""Seasonal menu, guest reviews, favorites and hostess catalog management."""

import io
import os
import uuid
from datetime import timezone
from pathlib import Path

from fastapi import APIRouter, Depends, File, HTTPException, Query, UploadFile
from PIL import Image, ImageOps, UnidentifiedImageError
from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from app.database import DATA_DIR, begin_write, get_db
from app.models.product import Category, Dish, Favorite, Review, search_text
from app.models.user import User
from app.routers.auth import admin_user, current_user, optional_user
from app.schemas.product import (
    CategoryInput,
    CategoryPatch,
    CategoryRead,
    Direction,
    DishDetail,
    DishInput,
    DishPage,
    DishPatch,
    DishRead,
    FavoriteRead,
    Input,
    Language,
    PatchInput,
    ReviewInput,
    ReviewRead,
    Sort,
)

router = APIRouter(tags=["Меню"])
UPLOAD_DIR = Path(os.environ.get("ATELIER_UPLOAD_DIR") or DATA_DIR / "uploads")
MAX_PHOTO_BYTES = 5 * 1024 * 1024


def category_data(category):
    return {name: getattr(category, name) for name in CategoryRead.model_fields}


def category_list(db):
    return [category_data(row) for row in db.scalars(select(Category).where(~Category.archived).order_by(Category.id))]


def public_category(db, category_id):
    category = db.get(Category, category_id)
    if category is None or category.archived:
        raise HTTPException(404, "Категория не найдена")
    return category


def public_dish(db, dish_id):
    dish = db.get(Dish, dish_id)
    if dish is None or dish.archived:
        raise HTTPException(404, "Блюдо не найдено")
    return dish


def dish_data(dish, rating=None, review_count=0, favorite=False):
    values = {field: getattr(dish, field) for field in DishInput.model_fields}
    return dict(values, id=dish.id, image_url=dish.image_url, available=bool(dish.available and not dish.archived),
                rating=round(rating, 2) if rating is not None else None, review_count=review_count, favorite=favorite)


def rated_dishes(user_id, *, include_archived=False):
    reviews = select(Review.dish_id, func.avg(Review.rating).label("avg"), func.count().label("n")).group_by(Review.dish_id).subquery()
    favorite = select(Favorite.dish_id).where(Favorite.user_id == user_id, Favorite.dish_id == Dish.id).exists()
    statement = select(Dish, reviews.c.avg, func.coalesce(reviews.c.n, 0), favorite).outerjoin(reviews, Dish.id == reviews.c.dish_id)
    if not include_archived:
        statement = statement.where(~Dish.archived)
    return statement, reviews.c.avg, favorite


def dish_page(db, user_id=None, *, name=None, category_id=None, min_price=None, max_price=None,
              available=None, vegetarian=None, sort="name", direction="asc", page=1, page_size=8, lang="ru"):
    if min_price is not None and max_price is not None and min_price > max_price:
        raise HTTPException(422, "Минимальная цена выше максимальной")
    statement, rating, _ = rated_dishes(user_id)
    if name and name.strip():
        term = search_text(name)
        statement = statement.where(or_(Dish.search_ru.contains(term, autoescape=True), Dish.search_kk.contains(term, autoescape=True)))
    for column, value in ((Dish.category_id, category_id), (Dish.available, available), (Dish.vegetarian, vegetarian)):
        if value is not None:
            statement = statement.where(column == value)
    if min_price is not None:
        statement = statement.where(Dish.price_tiyn >= min_price)
    if max_price is not None:
        statement = statement.where(Dish.price_tiyn <= max_price)
    total = db.scalar(select(func.count()).select_from(statement.subquery()))
    column = {"name": Dish.search_kk if lang == "kk" else Dish.search_ru, "rating": rating, "price": Dish.price_tiyn}[sort]
    ordering = column.desc() if direction == "desc" else column.asc()
    statement = statement.order_by(ordering.nulls_last(), Dish.id).offset((page - 1) * page_size).limit(page_size)
    return {"items": [dish_data(*row) for row in db.execute(statement)], "total": total,
            "page": page, "page_size": page_size, "pages": (total + page_size - 1) // page_size}


def may_review(db, dish_id, user_id):
    from app.models.order import Order, OrderItem
    from app.models.reservation import Reservation

    if user_id is None:
        return False
    purchased = select(OrderItem.id).join(Order, Order.id == OrderItem.order_id).join(Reservation, Reservation.id == Order.reservation_id).where(
        OrderItem.dish_id == dish_id, Order.user_id == user_id, Order.status == "confirmed",
        Reservation.owner_id == user_id, Reservation.status == "completed")
    previous = select(Review.id).where(Review.dish_id == dish_id, Review.user_id == user_id)
    return bool(db.scalar(select(purchased.exists()).where(~previous.exists())))


def review_data(review):
    return {"id": review.id, "rating": review.rating, "comment": review.comment,
            "created_at": review.created_at.replace(tzinfo=timezone.utc)}


def dish_detail(db, dish_id, user_id=None):
    statement, _, _ = rated_dishes(user_id)
    row = db.execute(statement.where(Dish.id == dish_id)).first()
    if row is None:
        raise HTTPException(404, "Блюдо не найдено")
    reviews = db.scalars(select(Review).where(Review.dish_id == dish_id).order_by(Review.created_at.desc(), Review.id.desc()))
    return dict(dish_data(*row), reviews=[review_data(item) for item in reviews], can_review=may_review(db, dish_id, user_id))


def favorite_list(db, user_id):
    statement, _, favorite = rated_dishes(user_id)
    return [dish_data(*row) for row in db.execute(statement.where(favorite).order_by(Dish.id))]


@router.get("/api/categories", response_model=list[CategoryRead])
@router.get("/api/admin/categories", response_model=list[CategoryRead], dependencies=[Depends(admin_user)])
def categories(db: Session = Depends(get_db)):
    return category_list(db)


@router.get("/api/dishes", response_model=DishPage)
@router.get("/api/admin/dishes", response_model=DishPage, dependencies=[Depends(admin_user)])
def dishes(name: str | None = Query(None, max_length=120), category_id: int | None = Query(None, gt=0),
           min_price: int | None = Query(None, ge=0), max_price: int | None = Query(None, ge=0),
           available: bool | None = None, vegetarian: bool | None = None, sort: Sort = "name",
           direction: Direction = "asc", page: int = Query(1, ge=1, le=1000000), page_size: int = Query(8, ge=1, le=100),
           lang: Language = "ru", db: Session = Depends(get_db), user: User | None = Depends(optional_user)):
    return dish_page(db, user.id if user else None, name=name, category_id=category_id, min_price=min_price,
                     max_price=max_price, available=available, vegetarian=vegetarian, sort=sort,
                     direction=direction, page=page, page_size=page_size, lang=lang)


@router.get("/api/dishes/{dish_id}", response_model=DishDetail)
def get_dish(dish_id: int, db: Session = Depends(get_db), user: User | None = Depends(optional_user)):
    return dish_detail(db, dish_id, user.id if user else None)


@router.get("/api/favorites", response_model=list[DishRead])
def favorites(db: Session = Depends(get_db), user: User = Depends(current_user)):
    return favorite_list(db, user.id)


@router.put("/api/favorites/{dish_id}", response_model=FavoriteRead)
def add_favorite(dish_id: int, db: Session = Depends(get_db), user: User = Depends(current_user)):
    begin_write(db)
    public_dish(db, dish_id)
    if db.get(Favorite, (user.id, dish_id)) is None:
        db.add(Favorite(user_id=user.id, dish_id=dish_id))
    db.commit()
    return {"favorite": True}


@router.delete("/api/favorites/{dish_id}", response_model=FavoriteRead)
def remove_favorite(dish_id: int, db: Session = Depends(get_db), user: User = Depends(current_user)):
    begin_write(db)
    favorite = db.get(Favorite, (user.id, dish_id))
    if favorite:
        db.delete(favorite)
    db.commit()
    return {"favorite": False}


@router.post("/api/dishes/{dish_id}/reviews", response_model=ReviewRead, status_code=201)
def add_review(dish_id: int, values: ReviewInput, db: Session = Depends(get_db), user: User = Depends(current_user)):
    begin_write(db)
    public_dish(db, dish_id)
    if not may_review(db, dish_id, user.id):
        raise HTTPException(403, "Один отзыв на блюдо доступен после завершённого посещения с этим блюдом в предзаказе")
    review = Review(dish_id=dish_id, user_id=user.id, **values.model_dump())
    db.add(review)
    db.commit()
    return review_data(review)


@router.post("/api/admin/categories", response_model=CategoryRead, status_code=201, dependencies=[Depends(admin_user)])
def create_category(values: CategoryInput, db: Session = Depends(get_db)):
    begin_write(db)
    record = Category(**values.model_dump())
    db.add(record)
    db.commit()
    return category_data(record)


@router.patch("/api/admin/categories/{category_id}", response_model=CategoryRead, dependencies=[Depends(admin_user)])
def update_category(category_id: int, values: CategoryPatch, db: Session = Depends(get_db)):
    begin_write(db)
    record = public_category(db, category_id)
    for key, value in values.model_dump(exclude_unset=True).items():
        setattr(record, key, value)
    db.commit()
    return category_data(record)


@router.delete("/api/admin/categories/{category_id}", status_code=204, dependencies=[Depends(admin_user)])
def delete_category(category_id: int, db: Session = Depends(get_db)):
    begin_write(db)
    record = public_category(db, category_id)
    if db.scalar(select(Dish.id).where(Dish.category_id == category_id, ~Dish.archived).limit(1)):
        raise HTTPException(409, "Перенесите или удалите блюда этой категории")
    record.archived = True
    db.commit()


@router.post("/api/admin/dishes", response_model=DishRead, status_code=201, dependencies=[Depends(admin_user)])
def create_dish(values: DishInput, db: Session = Depends(get_db)):
    begin_write(db)
    public_category(db, values.category_id)
    record = Dish(**values.model_dump())
    db.add(record)
    db.commit()
    return dish_data(record)


@router.patch("/api/admin/dishes/{dish_id}", response_model=DishRead, dependencies=[Depends(admin_user)])
def update_dish(dish_id: int, values: DishPatch, db: Session = Depends(get_db)):
    begin_write(db)
    record = public_dish(db, dish_id)
    if values.category_id is not None:
        public_category(db, values.category_id)
    for key, value in values.model_dump(exclude_unset=True).items():
        setattr(record, key, value)
    db.commit()
    statement, _, _ = rated_dishes(None)
    return dish_data(*db.execute(statement.where(Dish.id == dish_id)).one())


@router.delete("/api/admin/dishes/{dish_id}", status_code=204, dependencies=[Depends(admin_user)])
def delete_dish(dish_id: int, db: Session = Depends(get_db)):
    begin_write(db)
    record = public_dish(db, dish_id)
    record.available = False
    record.archived = True
    db.commit()


@router.post("/api/admin/dishes/{dish_id}/photo", response_model=DishRead, dependencies=[Depends(admin_user)])
def upload_photo(dish_id: int, file: UploadFile = File(...), db: Session = Depends(get_db)):
    raw = file.file.read(MAX_PHOTO_BYTES + 1)
    if len(raw) > MAX_PHOTO_BYTES:
        raise HTTPException(413, "Фотография должна быть меньше 5 МБ")
    try:
        with Image.open(io.BytesIO(raw)) as source:
            if source.format not in {"JPEG", "PNG", "WEBP"} or max(source.size) > 4096 or getattr(source, "is_animated", False):
                raise ValueError()
            source.verify()
        with Image.open(io.BytesIO(raw)) as source:
            photo = ImageOps.exif_transpose(source).convert("RGB")
            photo.thumbnail((1600, 1600))
            encoded = io.BytesIO()
            photo.save(encoded, format="WEBP", quality=86)
    except (UnidentifiedImageError, OSError, SyntaxError, ValueError, Image.DecompressionBombError):
        raise HTTPException(422, "Выберите фотографию JPEG, PNG или WebP размером до 4096 × 4096")
    begin_write(db)
    record = public_dish(db, dish_id)
    UPLOAD_DIR.mkdir(parents=True, exist_ok=True)
    path = UPLOAD_DIR / (uuid.uuid4().hex + ".webp")
    try:
        path.write_bytes(encoded.getvalue())
        record.image_url = "/uploads/" + path.name
        db.commit()
    except Exception:
        db.rollback()
        path.unlink(missing_ok=True)
        raise
    statement, _, _ = rated_dishes(None)
    return dish_data(*db.execute(statement.where(Dish.id == dish_id)).one())
