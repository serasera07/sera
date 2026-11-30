"""Persistence models for the menu, favorites, and guest reviews."""

from datetime import datetime, timezone

from sqlalchemy import Boolean, CheckConstraint, DateTime, ForeignKey, Integer, String, Text, UniqueConstraint, event
from sqlalchemy.orm import Mapped, mapped_column

from app.database import Base


class Category(Base):
    __tablename__ = "categories"
    id: Mapped[int] = mapped_column(primary_key=True)
    name_ru: Mapped[str] = mapped_column(String(80))
    name_kk: Mapped[str] = mapped_column(String(80))
    archived: Mapped[bool] = mapped_column(Boolean, default=False)


class Dish(Base):
    __tablename__ = "dishes"
    __table_args__ = (CheckConstraint("price_tiyn > 0 AND weight_g > 0"),)
    id: Mapped[int] = mapped_column(primary_key=True)
    category_id: Mapped[int] = mapped_column(ForeignKey("categories.id"), index=True)
    name_ru: Mapped[str] = mapped_column(String(120))
    name_kk: Mapped[str] = mapped_column(String(120))
    description_ru: Mapped[str] = mapped_column(Text)
    description_kk: Mapped[str] = mapped_column(Text)
    search_ru: Mapped[str] = mapped_column(String(120))
    search_kk: Mapped[str] = mapped_column(String(120))
    weight_g: Mapped[int] = mapped_column(Integer)
    price_tiyn: Mapped[int] = mapped_column(Integer)
    available: Mapped[bool] = mapped_column(Boolean, default=True)
    vegetarian: Mapped[bool] = mapped_column(Boolean, default=False)
    archived: Mapped[bool] = mapped_column(Boolean, default=False)
    image_url: Mapped[str | None] = mapped_column(String(250))


def search_text(value):
    return value.strip().casefold().replace("ё", "е")


@event.listens_for(Dish, "before_insert")
@event.listens_for(Dish, "before_update")
def index_names(mapper, connection, dish):
    # SQLite's built-in lower() handles ASCII only.
    dish.search_ru = search_text(dish.name_ru)
    dish.search_kk = search_text(dish.name_kk)


class Favorite(Base):
    __tablename__ = "favorites"
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), primary_key=True)
    dish_id: Mapped[int] = mapped_column(ForeignKey("dishes.id"), primary_key=True)


class Review(Base):
    __tablename__ = "reviews"
    __table_args__ = (UniqueConstraint("user_id", "dish_id"), CheckConstraint("rating BETWEEN 1 AND 5"))
    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"))
    dish_id: Mapped[int] = mapped_column(ForeignKey("dishes.id"), index=True)
    rating: Mapped[int] = mapped_column(Integer)
    comment: Mapped[str] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=lambda: datetime.now(timezone.utc).replace(tzinfo=None))
