"""Модели бронирования и демонстрационного календаря."""
from datetime import date as Date

from sqlalchemy import Date as SQLDate, ForeignKey, Index, String, Text
from sqlalchemy.orm import Mapped, mapped_column

from app.database import Base
from app.seating import TABLES


class Reservation(Base):
    __tablename__ = "reservations"
    __table_args__ = (Index("ix_reservations_calendar", "date", "table_id", "status"),)
    id: Mapped[int] = mapped_column(primary_key=True)
    owner_id: Mapped[int | None] = mapped_column(ForeignKey("users.id"), index=True)
    table_id: Mapped[str] = mapped_column(String(2))
    date: Mapped[Date] = mapped_column(SQLDate)
    time: Mapped[str] = mapped_column(String(5))
    guests: Mapped[int]
    name: Mapped[str] = mapped_column(String(64))
    phone: Mapped[str] = mapped_column(String(24))
    status: Mapped[str] = mapped_column(String(16), default="confirmed")
    token_hash: Mapped[str | None] = mapped_column(String(64), unique=True)
    change_reason: Mapped[str | None] = mapped_column(Text)

    @property
    def zone(self) -> str:
        return TABLES[self.table_id]["zone"]


class DemoCalendarDay(Base):
    __tablename__ = "demo_calendar_days"
    date: Mapped[Date] = mapped_column(SQLDate, primary_key=True)
