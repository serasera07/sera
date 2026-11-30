"""Utilities for initial setup. Run with python -m app.cli --help."""
import argparse
import getpass
import os
from datetime import timedelta
from pathlib import Path
from tempfile import NamedTemporaryFile

from fastapi import HTTPException
from passlib.hash import bcrypt
from pydantic import ValidationError
from sqlalchemy import select

from app.database import DATA_DIR, SessionLocal, begin_write, init_db
from app.models.user import User
from app.routers.auth import create_user
from app.schemas.user import UserCreate


def seed(demo=False):
    from app.menu_seed import seed_menu
    from app.models.order import Promo
    from app.routers.reservations import restaurant_now, seed_reservations
    with SessionLocal() as db:
        begin_write(db)
        seed_menu(db)
        if demo:
            seed_reservations(db)
            if not db.scalar(select(Promo).where(Promo.code == "ATELIER10")):
                today = restaurant_now().date()
                db.add(Promo(code="ATELIER10", percent=10, starts_on=today,
                             ends_on=today + timedelta(days=365), active=True))
        db.commit()


def write_demo_access(path: Path, contents: bytes):
    temporary = NamedTemporaryFile(dir=path.parent, delete=False)
    temporary_path = Path(temporary.name)
    try:
        with temporary:
            temporary.write(contents)
        temporary_path.replace(path)
    finally:
        temporary_path.unlink(missing_ok=True)


def demo_access(*, reset_password=False):
    address = "admin@sera.com"
    previous_address = "hostess@atelier.example.com"
    password = "admin07"
    path = DATA_DIR / "demo-access.txt"
    with SessionLocal() as db:
        begin_write(db)
        user = db.scalar(select(User).where(User.email == address))
        if user is not None:
            if not user.is_admin:
                raise HTTPException(409, f"Адрес {address} уже занят обычным аккаунтом.")
            if not reset_password:
                return
        else:
            user = db.scalar(select(User).where(User.email == previous_address, User.role == "admin"))
            if user is None:
                user = User(name="Администратор Sera", email=address, role="admin")
                db.add(user)
                reset_password = True
            else:
                user.email = address

        if reset_password:
            user.password_hash = bcrypt.hash(password)
        db.flush()
        if reset_password:
            contents = f"Локальный кабинет администратора Sera\nПочта: {address}\nПароль: {password}\n"
            write_demo_access(path, contents.encode("utf-8"))
        elif path.is_file():
            contents = path.read_bytes()
            updated = contents.replace(
                f"Почта: {previous_address}".encode("utf-8"),
                f"Почта: {address}".encode("utf-8"),
            )
            if updated != contents:
                write_demo_access(path, updated)

        db.commit()
    if path.is_file():
        print(f"Доступ к демо-кабинету: {path}")


def main():
    parser = argparse.ArgumentParser(description="Настройка ресторана Sera")
    sub = parser.add_subparsers(dest="command", required=True)
    sub.add_parser("init", help="Создать таблицы")
    sub.add_parser("seed-menu", help="Заполнить пустой каталог блюдами ресторана")
    sub.add_parser("seed-demo", help="Добавить меню, демонстрационный календарь, промокод и локальный доступ хостес")
    sub.add_parser("demo-access", help="Создать демо-администратора или восстановить его пароль")
    admin = sub.add_parser("create-admin", help="Создать отдельного администратора с паролем")
    admin.add_argument("--email", required=True)
    admin.add_argument("--name", default="Хостес")
    args = parser.parse_args()
    init_db()
    if args.command in ("seed-demo", "demo-access"):
        try:
            demo_access(reset_password=args.command == "demo-access")
        except HTTPException as exc:
            parser.exit(1, str(exc.detail) + "\n")
    if args.command in ("seed-menu", "seed-demo"):
        seed(args.command == "seed-demo")
    elif args.command == "create-admin":
        password = os.environ.get("ATELIER_ADMIN_PASSWORD") or getpass.getpass("Пароль: ")
        try:
            with SessionLocal() as db:
                create_user(db, UserCreate(email=args.email, name=args.name, password=password), role="admin")
                db.commit()
        except (HTTPException, ValidationError) as exc:
            parser.exit(1, str(exc.detail if isinstance(exc, HTTPException) else "Проверьте имя, email и длину пароля.") + "\n")
    print("Готово.")


if __name__ == "__main__":
    main()
