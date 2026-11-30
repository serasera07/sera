"""Данные визита, управление бронью и подтверждение."""
import re
from datetime import date as Date
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.seating import SLOTS, TABLES


Status = Literal["confirmed", "arrived", "completed", "no_show", "cancelled"]
Zone = Literal["main", "terrace"]


class Visit(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    date: Date
    time: str
    table_id: str
    guests: int = Field(ge=1, le=8, strict=True)

    @field_validator("time")
    @classmethod
    def valid_time(cls, value):
        if value not in SLOTS:
            raise ValueError("Выберите время посадки с 17:00 до 20:30")
        return value

    @field_validator("table_id")
    @classmethod
    def valid_table(cls, value):
        if value not in TABLES:
            raise ValueError("Выберите столик на схеме")
        return value


class ReservationCreate(Visit):
    name: str = Field(min_length=2, max_length=64)
    phone: str = Field(min_length=10, max_length=24)

    @field_validator("name")
    @classmethod
    def valid_name(cls, value):
        if not any(c.isalpha() for c in value):
            raise ValueError("Введите имя гостя")
        return " ".join(value.split())

    @field_validator("phone")
    @classmethod
    def valid_phone(cls, value):
        if not re.fullmatch(r"\+?[\d ().-]+", value) or not 10 <= sum(c.isdigit() for c in value) <= 15:
            raise ValueError("Введите телефон с кодом страны или города")
        return value


class Reschedule(Visit):
    reason: str = Field(min_length=1, max_length=250)
    confirm: Literal[True]


class Cancellation(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)
    confirm: Literal[True]
    reason: str = Field(min_length=1, max_length=250)


class StatusChange(BaseModel):
    status: Literal["arrived", "completed", "no_show"]
    confirm: Literal[True]


class ReservationRead(Visit):
    model_config = ConfigDict(from_attributes=True)
    id: int
    owner_id: int | None
    name: str
    phone: str
    status: Status
    zone: Zone
    change_reason: str | None


class Receipt(ReservationRead):
    manage_url: str
