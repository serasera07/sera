"""Input and response schemas for dishes, categories, favorites, and reviews."""

from datetime import datetime
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, model_validator


CategoryName = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80)]
DishName = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]
Description = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=1500)]
Weight = Annotated[int, Field(gt=0, le=10000, strict=True)]
Price = Annotated[int, Field(gt=0, le=100000000, strict=True)]
Sort = Literal["name", "price", "rating"]
Direction = Literal["asc", "desc"]
Language = Literal["ru", "kk"]


class Input(BaseModel):
    model_config = ConfigDict(extra="forbid")


class PatchInput(Input):
    @model_validator(mode="before")
    @classmethod
    def require_changes(cls, data):
        if isinstance(data, dict) and (not data or None in data.values()):
            raise ValueError("Укажите изменённые поля с заполненными значениями")
        return data


class CategoryInput(Input):
    name_ru: CategoryName
    name_kk: CategoryName


class CategoryPatch(PatchInput):
    name_ru: CategoryName | None = None
    name_kk: CategoryName | None = None


class CategoryRead(CategoryInput):
    id: int


class DishInput(Input):
    category_id: int = Field(gt=0)
    name_ru: DishName
    name_kk: DishName
    description_ru: Description
    description_kk: Description
    weight_g: Weight
    price_tiyn: Price
    available: bool = True
    vegetarian: bool = False


class DishPatch(PatchInput):
    category_id: int | None = Field(default=None, gt=0)
    name_ru: DishName | None = None
    name_kk: DishName | None = None
    description_ru: Description | None = None
    description_kk: Description | None = None
    weight_g: Weight | None = None
    price_tiyn: Price | None = None
    available: bool | None = None
    vegetarian: bool | None = None


class DishRead(DishInput):
    id: int
    image_url: str | None
    rating: float | None
    review_count: int
    favorite: bool


class DishPage(BaseModel):
    items: list[DishRead]
    total: int
    page: int
    page_size: int
    pages: int


class ReviewInput(Input):
    rating: int = Field(ge=1, le=5, strict=True)
    comment: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=1200)]


class ReviewRead(ReviewInput):
    id: int
    created_at: datetime


class DishDetail(DishRead):
    reviews: list[ReviewRead]
    can_review: bool


class FavoriteRead(BaseModel):
    favorite: bool
