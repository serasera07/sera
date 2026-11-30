from urllib.parse import quote, unquote, urlsplit

from fastapi import APIRouter, Depends, Form, HTTPException, Request
from fastapi.responses import RedirectResponse
from fastapi.templating import Jinja2Templates
from pydantic import ValidationError
from sqlalchemy import case, select
from sqlalchemy.orm import Session

from app.database import SessionLocal, TEMPLATES_DIR, get_db
from app.routers import auth

router = APIRouter(include_in_schema=False)
templates = Jinja2Templates(directory=TEMPLATES_DIR)
SEASONAL_DISH_ORDER = {
    "Свёкла с козьим сыром": 0,
    "Утиная ножка конфи": 1,
    "Грушевая тарталетка": 2,
}


def safe_next(value, default="/account"):
    if not value:
        return default
    decoded = unquote(value)
    if (not decoded.startswith("/") or decoded.startswith("//") or "\\" in decoded
            or any(ord(ch) < 32 for ch in decoded)):
        return default
    parts = urlsplit(decoded)
    return default if parts.scheme or parts.netloc else value


def web_user(request, db):
    return auth.user_for(db, request.cookies.get(auth.SESSION_COOKIE))


def language(request):
    return "kk" if request.cookies.get("atelier_lang") == "kk" else "ru"


def render(request, template, status_code=200, **context):
    lang = language(request)
    if "user" not in context:
        with SessionLocal() as db:
            context["user"] = web_user(request, db)
    path = request.url.path
    if request.url.query:
        path += "?" + request.url.query
    context.update(lang=lang, csrf=request.state.csrf, url_next=quote(path, safe=""),
                   tr=lambda ru, kk: kk if lang == "kk" else ru)
    return templates.TemplateResponse(request=request, name=template, context=context,
                                      status_code=status_code)


@router.get("/")
def home(request: Request, db: Session = Depends(get_db)):
    from datetime import timedelta
    from app.models.product import Category, Dish
    from app.routers.products import dish_data
    from app.routers.reservations import availability, future, restaurant_now
    from app.seating import TABLES, TZ
    seasonal_order = case(SEASONAL_DISH_ORDER, value=Dish.name_ru, else_=len(SEASONAL_DISH_ORDER))
    choices = (select(Dish, Category).join(Category, Dish.category_id == Category.id)
               .where(Dish.available, ~Dish.archived, ~Category.archived, Dish.image_url.is_not(None))
               .order_by(seasonal_order, Dish.id).limit(3))
    dishes = [dict(dish_data(dish), category_ru=category.name_ru, category_kk=category.name_kk)
              for dish, category in db.execute(choices)]
    now = restaurant_now()
    day = now.date()
    if not future(day, "19:00", now):
        day += timedelta(days=1)
    calendar = availability(day, "19:00", 2, "main", db)
    available = [t for t in TABLES.values() if t["zone"] == "main" and calendar["statuses"][t["id"]] == "available"]
    suggested = min(available, key=lambda t: (t["id"] != "04", t["capacity"], t["id"]), default=None)
    return render(request, "home/index.html", featured_dishes=dishes, user=web_user(request, db),
                  restaurant_time=now.isoformat(), restaurant_zone=TZ.key, booking_day=day, booking_calendar=calendar,
                  booking_tables=TABLES.values(), suggested_table=suggested)


@router.get("/language/{locale}")
def set_language(locale: str, next: str = "/"):
    if locale not in ("kk", "ru"):
        raise HTTPException(404)
    response = RedirectResponse(safe_next(next, "/"), 303)
    response.set_cookie("atelier_lang", locale, max_age=365 * 86400, samesite="lax")
    return response


@router.get("/register")
@router.get("/login")
def entry(request: Request, next: str = "/account", db: Session = Depends(get_db)):
    destination = safe_next(next)
    if web_user(request, db):
        return RedirectResponse(destination, 303)
    return render(request, "account/sign-in.html", registering=request.url.path == "/register",
                  next=destination, next_encoded=quote(destination, safe=""), values={}, errors={})


def field_errors(exc, lang):
    labels = {
        "name": ("Укажите имя длиной от 2 до 80 символов.", "Аты-жөніңізді енгізіңіз (2–80 таңба)."),
        "email": ("Введите действующий адрес почты.", "Электрондық пошта мекенжайын енгізіңіз."),
        "password": ("Используйте от 8 символов, до 72 байт.", "Құпиясөз кемінде 8 таңба, ең көбі 72 байт болуы керек."),
    }
    return {field: labels[field][lang == "kk"] for item in exc.errors()
            if (field := item["loc"][0]) in labels}


@router.post("/register")
@router.post("/login")
def submit_entry(request: Request, email: str = Form(""), password: str = Form(""),
                 name: str = Form(""), next: str = Form("/account"), db: Session = Depends(get_db)):
    destination = safe_next(next)
    registering = request.url.path == "/register"
    lang = language(request)
    try:
        if registering:
            user = auth.create_user(db, auth.UserCreate(name=name, email=email, password=password))
        else:
            user = auth.authenticate(db, email, password)
        token = auth.issue_session(db, user, request)
    except (ValidationError, HTTPException) as exc:
        if isinstance(exc, ValidationError):
            status = 422
            errors = field_errors(exc, lang)
        else:
            status = exc.status_code
            translations = {409: "Бұл пошта мекенжайы тіркелген.", 401: "Пошта мен құпиясөзді тексеріңіз."}
            errors = {"form": translations.get(status, exc.detail) if lang == "kk" else exc.detail}
        return render(request, "account/sign-in.html", status_code=status, registering=registering, errors=errors,
                      values={"name": name, "email": email}, next=destination,
                      next_encoded=quote(destination, safe=""))
    response = RedirectResponse(destination, 303)
    auth.set_login_cookie(response, token)
    return response


@router.post("/logout")
def sign_out(request: Request, db: Session = Depends(get_db)):
    auth.end_session(db, request.cookies.get(auth.SESSION_COOKIE))
    response = RedirectResponse("/", 303)
    response.delete_cookie(auth.SESSION_COOKIE)
    response.delete_cookie("atelier_cart")
    return response


@router.get("/account")
def account(request: Request, db: Session = Depends(get_db)):
    from app.models.reservation import Reservation
    user = web_user(request, db)
    if not user:
        return RedirectResponse("/login?next=/account", 303)
    visits = db.scalars(select(Reservation).where(Reservation.owner_id == user.id)
                        .order_by(Reservation.date.desc(), Reservation.time.desc(), Reservation.id.desc())).all()
    statuses = {"confirmed": ("Подтверждено", "Расталды"), "arrived": ("Гости пришли", "Қонақтар келді"),
                "completed": ("Завершено", "Аяқталды"), "no_show": ("Не пришли", "Келмеді"),
                "cancelled": ("Отменено", "Бас тартылды")}
    return render(request, "account/index.html", visits=visits, statuses=statuses, user=user)
