"""Request and response schemas for cart items and orders."""

from datetime import date, datetime
from typing import Annotated, Literal

from pydantic import BaseModel, Field, StringConstraints, model_validator

from app.schemas.product import DishRead, Input, PatchInput


Quantity = Annotated[int, Field(ge=1, le=99, strict=True)]
PromoCode = Annotated[str, StringConstraints(strip_whitespace=True, to_upper=True, pattern=r"^[A-Za-z0-9_-]{2,32}$")]
Percent = Annotated[int, Field(ge=1, le=100, strict=True)]


class CartQuantity(Input):
    quantity: Quantity


class CartAdd(CartQuantity):
    dish_id: int = Field(gt=0)


class CartLineRead(BaseModel):
    dish_id: int
    quantity: int
    dish: DishRead
    line_total_tiyn: int


class CartRead(BaseModel):
    items: list[CartLineRead]
    subtotal_tiyn: int


class PromoInput(Input):
    code: PromoCode
    percent: Percent
    starts_on: date
    ends_on: date
    active: bool = True

    @model_validator(mode="after")
    def valid_interval(self):
        if self.ends_on < self.starts_on:
            raise ValueError("Последний день акции раньше первого")
        return self


class PromoPatch(PatchInput):
    code: PromoCode | None = None
    percent: Percent | None = None
    starts_on: date | None = None
    ends_on: date | None = None
    active: bool | None = None


class PromoRead(PromoInput):
    id: int


class QuoteInput(Input):
    promo_code: PromoCode | None = None


class QuoteRead(BaseModel):
    subtotal_tiyn: int
    discount_tiyn: int
    total_tiyn: int
    promo_code: str | None


class CheckoutInput(QuoteInput):
    reservation_id: int = Field(gt=0)
    idempotency_key: Annotated[str, StringConstraints(strip_whitespace=True, min_length=8, max_length=128)]


class OrderItemRead(BaseModel):
    dish_id: int
    name_ru: str
    name_kk: str
    quantity: int
    price_tiyn: int
    line_total_tiyn: int


class OrderRead(QuoteRead):
    id: int
    reservation_id: int
    status: Literal["confirmed", "cancelled"]
    created_at: datetime
    items: list[OrderItemRead]
