"""Server-rendered pages for the seasonal menu and preorders."""

from datetime import datetime, timezone
from decimal import Decimal, InvalidOperation
from urllib.parse import urlencode, urlsplit

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import RedirectResponse
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.database import get_db
from app.models.order import Order
from app.models.product import Dish
from app.models.reservation import Reservation
from app.routers.orders import cart_data, promo_list, user_orders
from app.routers.products import category_list, dish_data, dish_detail, dish_page, favorite_list
from app.routers.reservations import future, restaurant_now
from app.routers.web import language, render, safe_next, web_user
from app.seating import TZ

router = APIRouter(include_in_schema=False)
SORT_OPTIONS = (
    ("name-asc", "По названию, А–Я", "Атауы бойынша, А–Я"),
    ("name-desc", "По названию, Я–А", "Атауы бойынша, Я–А"),
    ("price-asc", "Сначала дешевле", "Алдымен арзанырақ"),
    ("price-desc", "Сначала дороже", "Алдымен қымбатырақ"),
    ("rating-desc", "Сначала высокий рейтинг", "Алдымен жоғары баға"),
    ("rating-asc", "Сначала низкий рейтинг", "Алдымен төмен баға"),
)


def money(tiyn):
    """Use integer arithmetic for both the order snapshot and current prices."""
    whole, part = divmod(abs(tiyn), 100)
    amount = f"{whole:,}".replace(",", "\u202f")
    if part:
        amount += f",{part:02d}"
    return ("−" if tiyn < 0 else "") + amount + "\xa0₸"


def price_input(tiyn):
    return format(Decimal(tiyn) / 100, "f")


def format_stamp(value):
    if isinstance(value, str):
        value = datetime.fromisoformat(value.replace("Z", "+00:00"))
    if value.tzinfo is None:
        value = value.replace(tzinfo=timezone.utc)
    return value.astimezone(TZ).strftime("%d.%m.%Y · %H:%M")


def page_render(request, template, **context):
    fragment = request.headers.get("X-Atelier-Fragment") == "commerce"
    response = render(request, template, money=money, price_input=price_input, format_stamp=format_stamp,
                      commerce_fragment=fragment, **context)
    response.headers["Vary"] = "X-Atelier-Fragment"
    return response


def auth_link(request, route="/login"):
    destination = request.url.path
    if request.url.query:
        destination += "?" + request.url.query
    return route + "?" + urlencode({"next": destination})


def query_url(request, **changes):
    params = dict(request.query_params)
    for key, value in changes.items():
        if value is None:
            params.pop(key, None)
        else:
            params[key] = str(value)
    query = urlencode({k: v for k, v in params.items() if v != ""})
    return request.url.path + ("?" + query if query else "")


def positive_int(value, fallback=None):
    if value and value.isascii() and value.isdigit() and len(value) <= 9:
        number = int(value)
        if number > 0:
            return number
    return fallback


def filter_tiyn(value):
    if not value:
        return None
    amount = Decimal(value.replace(",", "."))
    if not amount.is_finite() or not 0 <= amount <= 1_000_000 or amount * 100 != (amount * 100).to_integral_value():
        raise ValueError
    return int(amount * 100)


def pages(current, count):
    keep = sorted(n for n in {1, current - 1, current, current + 1, count} if 0 < n <= count)
    result = []
    for i, n in enumerate(keep):
        if i and n - keep[i - 1] > 1:
            result.append(None)
        result.append(n)
    return result


def category_names(categories, lang):
    key = "name_kk" if lang == "kk" else "name_ru"
    return {row["id"]: row[key] for row in categories}


def error_page(request, status, title_ru, title_kk):
    return page_render(request, "shared/shop-error.html", status_code=status, messages=(title_ru, title_kk))


@router.get("/menu")
def menu(request: Request, db: Session = Depends(get_db)):
    lang = language(request)
    query = request.query_params
    order = query.get("order", "name-asc")
    if order not in {s[0] for s in SORT_OPTIONS}:
        order = "name-asc"
    filters = {
        "name": query.get("name", "").strip()[:120],
        "category_id": positive_int(query.get("category_id")),
        "order": order,
        "min_price": query.get("min_price", "")[:32],
        "max_price": query.get("max_price", "")[:32],
        "available": query.get("available") in ("1", "true"),
        "vegetarian": query.get("vegetarian") in ("1", "true"),
    }
    error = None
    try:
        low, high = (filter_tiyn(filters[k]) for k in ("min_price", "max_price"))
        if low is not None and high is not None and low > high:
            raise ValueError
    except (ValueError, InvalidOperation):
        error = ("Укажите корректный диапазон цен от 0 до 1 000 000 ₸." if lang != "kk"
                 else "0 мен 1 000 000 ₸ аралығындағы баға ауқымын дұрыс көрсетіңіз.")
    sort, direction = order.split("-")
    current = positive_int(query.get("page"), 1)
    user = web_user(request, db)
    if error:
        data = {"items": [], "total": 0, "page": 1, "pages": 0}
    else:
        data = dish_page(db, user.id if user else None, name=filters["name"], category_id=filters["category_id"],
                         min_price=low, max_price=high, available=filters["available"] or None,
                         vegetarian=filters["vegetarian"] or None, sort=sort, direction=direction,
                         page=current, page_size=8, lang=lang)
        if current > max(data["pages"], 1):
            return RedirectResponse(query_url(request, page=data["pages"] or None), 303)
    categories = category_list(db)
    advanced = any(filters[k] for k in ("min_price", "max_price", "available", "vegetarian"))
    return page_render(request, "menu/index.html", data=data, filters=filters, categories=categories,
                       categories_by_id=category_names(categories, lang),
                       sort_options=SORT_OPTIONS, filter_error=error, advanced=advanced,
                       has_filters=advanced or filters["name"] or filters["category_id"] or order != "name-asc",
                       page_numbers=pages(current, data["pages"]), page_url=lambda n: query_url(request, page=n),
                       category_url=lambda c: query_url(request, category_id=c, page=None), menu_source=query_url(request))


@router.get("/menu/{dish_id}")
def dish_view(dish_id: str, request: Request, db: Session = Depends(get_db)):
    if not dish_id.isascii() or not dish_id.isdecimal() or len(dish_id) > 19 or int(dish_id) > 2**63 - 1:
        return error_page(request, 404, "Блюдо не найдено", "Тағам табылмады")
    user = web_user(request, db)
    try:
        dish = dish_detail(db, int(dish_id), user.id if user else None)
    except HTTPException as exc:
        if exc.status_code != 404:
            raise
        return error_page(request, 404, "Блюдо не найдено", "Тағам табылмады")
    names = category_names(category_list(db), language(request))
    category_url = "/menu?" + urlencode({"category_id": dish["category_id"]})
    from_menu = safe_next(request.query_params.get("from"), category_url)
    source = urlsplit(from_menu)
    inline_menu = source.path == "/" and (source.fragment == "menu" or source.fragment.startswith("menu?"))
    if source.path != "/menu" and not inline_menu:
        from_menu = category_url
    return page_render(request, "menu/dish.html", dish=dish, category_name=names.get(dish["category_id"], ""),
                       from_menu=from_menu, menu_source=request.query_params.get("from") == from_menu,
                       signed_in=user is not None, login_url=auth_link(request))


@router.get("/cart")
def cart_view(request: Request, db: Session = Depends(get_db)):
    user = web_user(request, db)
    uid = user.id if user else None
    cart = cart_data(db, request.state.cart_key, uid)
    visits = []
    if user and cart["items"]:
        now = restaurant_now()
        has_order = select(Order.id).where(Order.reservation_id == Reservation.id).exists()
        eligible = select(Reservation).where(Reservation.owner_id == uid, Reservation.status == "confirmed",
                                              Reservation.date >= now.date(), ~has_order).order_by(Reservation.date, Reservation.time)
        visits = [v for v in db.scalars(eligible) if future(v.date, v.time, now)]
    preferred = request.query_params.get("reservation_id")
    selected = next((str(v.id) for v in visits if str(v.id) == preferred), None)
    if not selected and len(visits) == 1:
        selected = str(visits[0].id)
    return page_render(request, "cart/index.html", cart=cart, visits=visits, selected_visit=selected,
                       signed_in=user is not None, login_url=auth_link(request), register_url=auth_link(request, "/register"))


@router.get("/orders")
def orders_view(request: Request, db: Session = Depends(get_db)):
    user = web_user(request, db)
    if not user:
        return RedirectResponse(auth_link(request), 303)
    orders = user_orders(db, user.id)
    ids = [o["reservation_id"] for o in orders]
    visits = db.scalars(select(Reservation).where(Reservation.owner_id == user.id, Reservation.id.in_(ids))) if ids else []
    table = "үстел" if language(request) == "kk" else "стол"
    labels = {str(v.id): f"{v.date:%d.%m.%Y} · {v.time} · {table} {v.table_id}" for v in visits}
    return page_render(request, "account/orders.html", orders=orders, visit_labels=labels, created=request.query_params.get("created"))


@router.get("/favorites")
def favorites_view(request: Request, db: Session = Depends(get_db)):
    user = web_user(request, db)
    if not user:
        return RedirectResponse(auth_link(request), 303)
    names = category_names(category_list(db), language(request))
    return page_render(request, "account/favorites.html", dishes=favorite_list(db, user.id), categories_by_id=names)


@router.get("/admin/menu")
def manage_menu(request: Request, db: Session = Depends(get_db)):
    user = web_user(request, db)
    if not user:
        return RedirectResponse(auth_link(request), 303)
    if not user.is_admin:
        return error_page(request, 403, "Этот раздел доступен хостес", "Бұл бөлім хостеске арналған")
    query = request.query_params
    tab = query.get("tab", "dishes")
    if tab not in ("dishes", "categories", "promos"):
        tab = "dishes"
    categories = category_list(db)
    lang = language(request)
    current = positive_int(query.get("page"), 1)
    search = query.get("name", "")[:120].strip()
    data = dish_page(db, name=search, page=current, lang=lang) if tab == "dishes" else {"pages": 0}
    if tab == "dishes" and current > max(1, data["pages"]):
        return RedirectResponse(query_url(request, page=data["pages"] or None), 303)
    editing = positive_int(query.get("edit"))
    if tab == "dishes" and editing and all(row["id"] != editing for row in data["items"]):
        edited = db.get(Dish, editing)
        if edited and not edited.archived:
            data["items"].insert(0, dish_data(edited))
    return page_render(request, "admin/menu.html", categories=categories, categories_by_id=category_names(categories, lang),
                       promos=promo_list(db) if tab == "promos" else [], tab=tab, search=search, data=data,
                       editing=editing, page_numbers=pages(current, data["pages"]),
                       page_url=lambda n: query_url(request, page=n, edit=None))
