import mimetypes
import re
import secrets
from contextlib import asynccontextmanager
from urllib.parse import parse_qs

from fastapi import FastAPI, Request
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles
from fastapi_offline import FastAPIOffline

from app.database import APP_DIR, STATIC_DIR, init_db
from app.routers import auth, cart, commerce_pages, orders, products, reservations, web


@asynccontextmanager
async def lifespan(_app: FastAPI):
    init_db()
    yield


app = FastAPIOffline(
    title="Sera · бронирование и предзаказы", version="1.0",
    description="Меню, бронирование столиков и предзаказы сезонного бистро. "
                "Для работы с кабинетом в Swagger нажмите Authorize и введите почту и пароль.",
    lifespan=lifespan, docs_url=None, favicon_url="/static/favicon.svg",
)
for router in (auth.router, reservations.router, products.router, cart.router, orders.router, commerce_pages.router, web.router):
    app.include_router(router)


def random_cookie(value):
    return value if value and re.fullmatch(r"[A-Za-z0-9_-]{43}", value) else secrets.token_urlsafe(32)


STYLESHEETS = {
    "common.css": "shared/base.css",
    "fonts.css": "shared/fonts.css",
    "layout.css": "shared/layout.css",
    "shop.css": "shared/shop-layout.css",
    "home.css": "home/sections.css",
    "quick-booking.css": "home/quick-booking.css",
    "booking.css": "booking/page.css",
    "floor-plan.css": "booking/floor-plan.css",
    "account.css": "account/account.css",
    "admin-bookings.css": "admin/bookings.css",
    "admin-menu.css": "admin/menu.css",
}
PUBLIC_FILES = {
    "styles.css": f"templates/{STYLESHEETS['common.css']}",
    "booking.css": f"templates/{STYLESHEETS['booking.css']}",
    "floor-plan.css": f"templates/{STYLESHEETS['floor-plan.css']}",
    "assets/typography.css": f"templates/{STYLESHEETS['fonts.css']}",
    "icons.js": "static/icons.js",
    "app.js": "static/app.js",
    "floor-plan.js": "static/floor-plan.js",
    **{f"static/css/{alias}": f"templates/{path}" for alias, path in STYLESHEETS.items()},
    **{f"static/css/{path}": f"templates/{path}" for path in STYLESHEETS.values()},
}
STATIC_PREFIXES = ("/static/", "/assets/", "/static-offline-docs/", "/uploads/")


@app.middleware("http")
async def browser_state(request: Request, call_next):
    path = request.url.path
    if path.startswith(STATIC_PREFIXES) or path[1:] in PUBLIC_FILES:
        return await call_next(request)
    old_csrf = request.cookies.get("atelier_csrf")
    request.state.csrf = random_cookie(old_csrf)
    cart_key = request.cookies.get("atelier_cart")
    request.state.cart_key = random_cookie(cart_key)
    if request.method not in ("GET", "HEAD", "OPTIONS"):
        browser_session = bool(cart_key or request.cookies.get(auth.SESSION_COOKIE) or old_csrf)
        token_auth = request.headers.get("authorization", "").lower().startswith("bearer ")
        if not path.startswith("/api/") or (browser_session and not token_auth):
            submitted = request.headers.get("X-CSRF-Token", "")
            if not submitted and request.headers.get("content-type", "").startswith("application/x-www-form-urlencoded"):
                body = await request.body()
                if len(body) < 16384:
                    submitted = parse_qs(body.decode("utf-8", errors="replace")).get("csrf", [""])[0]
            if not old_csrf or not secrets.compare_digest(submitted.encode(), request.state.csrf.encode()):
                return JSONResponse({"detail": "Обновите страницу и повторите действие"}, 403)
    response = await call_next(request)
    if request.state.csrf != old_csrf:
        response.set_cookie("atelier_csrf", request.state.csrf, secure=auth.SECURE_COOKIE, samesite="lax")
    if request.state.cart_key != cart_key and path not in ("/logout", "/api/auth/logout"):
        response.set_cookie("atelier_cart", request.state.cart_key, max_age=30 * 86400,
                            httponly=True, secure=auth.SECURE_COOKIE, samesite="lax")
    response.headers["Cache-Control"] = "private, no-store"
    response.headers["Referrer-Policy"] = "same-origin"
    response.headers["X-Content-Type-Options"] = "nosniff"
    return response


@app.get("/docs", include_in_schema=False, response_class=HTMLResponse)
def swagger():
    return """<!doctype html><html lang="ru"><head><meta charset="utf-8">
    <meta name="viewport" content="width=device-width,initial-scale=1"><title>Sera · Swagger UI</title>
    <link rel="icon" href="/favicon.ico" sizes="16x16 24x24 32x32 48x48">
    <link rel="icon" href="/static/favicon.svg" type="image/svg+xml" sizes="any">
    <link rel="stylesheet" href="/static-offline-docs/swagger-ui.css"></head><body>
    <div id="swagger-ui"></div><script src="/static-offline-docs/swagger-ui-bundle.js"></script>
    <script>SwaggerUIBundle({url:'/openapi.json',dom_id:'#swagger-ui',deepLinking:true,
    validatorUrl:null,requestInterceptor:req=>{
      if(new URL(req.url,location.href).origin===location.origin) {
        const token=document.cookie.split('; ').find(v=>v.startsWith('atelier_csrf='));
        if(token) req.headers['X-CSRF-Token']=token.slice(13);
      }
      return req;
    }});</script></body></html>"""


public_resources = StaticFiles(directory=APP_DIR)


def public_file(filename):
    async def serve_file(request: Request):
        return await public_resources.get_response(filename, request.scope)
    return serve_file


# Exact routes publish only the listed assets from the template directory.
for url, filename in PUBLIC_FILES.items():
    app.add_api_route(f"/{url}", public_file(filename), methods=["GET", "HEAD"], include_in_schema=False)


@app.get("/booking", include_in_schema=False)
def booking():
    return RedirectResponse("/#booking", 303)


@app.get("/admin", include_in_schema=False)
def admin():
    return RedirectResponse("/#admin", 303)


@app.api_route("/favicon.ico", methods=["GET", "HEAD"], include_in_schema=False)
def favicon():
    return FileResponse(STATIC_DIR / "favicon.ico", media_type="image/x-icon")


mimetypes.add_type("image/webp", ".webp")
app.mount("/assets", StaticFiles(directory=STATIC_DIR / "assets"), name="assets")
app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")
products.UPLOAD_DIR.mkdir(parents=True, exist_ok=True)
app.mount("/uploads", StaticFiles(directory=products.UPLOAD_DIR), name="uploads")
