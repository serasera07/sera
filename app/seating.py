"""Расписание посадки и схема столиков для Python и веб-интерфейса."""
import json
from zoneinfo import ZoneInfo

from app.database import STATIC_DIR


TZ = ZoneInfo("Asia/Almaty")
SLOTS = tuple(f"{minute // 60:02}:{minute % 60:02}" for minute in range(17 * 60, 20 * 60 + 31, 30))
table_source = STATIC_DIR / "booking-tables.js"
TABLES = {table["id"]: table for table in json.loads(table_source.read_text("utf-8").split("=", 1)[1].strip().removesuffix(";"))}
