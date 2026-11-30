import os
import secrets
from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from fastapi.security import OAuth2PasswordBearer, OAuth2PasswordRequestForm
from jose import JWTError, jwt
from passlib.hash import bcrypt
from sqlalchemy import delete, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.database import DATA_DIR, begin_write, get_db
from app.models.user import LoginSession, User
from app.schemas.user import TokenRead, UserCreate, UserRead

router = APIRouter(prefix="/api/auth", tags=["Авторизация"])
oauth2 = OAuth2PasswordBearer(tokenUrl="/api/auth/token", auto_error=False)
SESSION_COOKIE = "atelier_session"
SECURE_COOKIE = os.getenv("ATELIER_SECURE_COOKIE", "").lower() in {"1", "true"}
SESSION_HOURS = 12


def signing_key():
    configured = os.getenv("ATELIER_SECRET")
    if configured:
        if len(configured) < 32:
            raise RuntimeError("ATELIER_SECRET должен содержать хотя бы 32 символа")
        return configured
    path = DATA_DIR / "session.key"
    # An exclusive link publishes only the complete key, including with two workers.
    if not path.exists():
        temporary = DATA_DIR / ("key-" + secrets.token_hex(12))
        temporary.write_text(secrets.token_urlsafe(48), encoding="ascii")
        try:
            os.link(temporary, path)
        except FileExistsError:
            pass
        finally:
            temporary.unlink(missing_ok=True)
    return path.read_text(encoding="ascii").strip()


def create_user(db, data: UserCreate, role="customer"):
    user = User(name=data.name, email=str(data.email).casefold(),
                password_hash=bcrypt.hash(data.password), role=role)
    begin_write(db)
    db.add(user)
    try:
        db.flush()
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(409, "Этот адрес уже зарегистрирован") from exc
    return user


def authenticate(db, email, password):
    user = db.scalar(select(User).where(User.email == email.strip().casefold()))
    if not user or len(password.encode()) > 72 or "\x00" in password or not bcrypt.verify(password, user.password_hash):
        raise HTTPException(401, "Проверьте почту и пароль", headers={"WWW-Authenticate": "Bearer"})
    return user


def issue_session(db, user, request):
    from app.routers.orders import merge_cart
    begin_write(db)
    merge_cart(db, request.state.cart_key, user.id)
    now = datetime.now(timezone.utc)
    expires = int((now + timedelta(hours=SESSION_HOURS)).timestamp())
    db.execute(delete(LoginSession).where(LoginSession.expires <= int(now.timestamp())))
    session_id = secrets.token_urlsafe(24)
    db.add(LoginSession(id=session_id, user_id=user.id, expires=expires))
    token = jwt.encode({"sub": str(user.id), "jti": session_id, "exp": expires},
                       signing_key(), algorithm="HS256")
    db.commit()
    return token


def set_login_cookie(response, token):
    response.set_cookie(SESSION_COOKIE, token, max_age=SESSION_HOURS * 3600,
                        httponly=True, secure=SECURE_COOKIE, samesite="lax")


def claims(token):
    if token:
        try:
            return jwt.decode(token, signing_key(), algorithms=["HS256"],
                              options={"require_exp": True, "require_sub": True, "require_jti": True})
        except JWTError:
            pass
    return {}


def user_for(db, token):
    payload = claims(token)
    if not payload:
        return None
    session = db.get(LoginSession, payload["jti"])
    if session and str(session.user_id) == payload["sub"]:
        return db.get(User, session.user_id)
    return None


def optional_user(request: Request, db: Session = Depends(get_db), token: str | None = Depends(oauth2)):
    return user_for(db, token or request.cookies.get(SESSION_COOKIE))


def current_user(user: User | None = Depends(optional_user)):
    if not user:
        raise HTTPException(401, "Войдите в аккаунт", headers={"WWW-Authenticate": "Bearer"})
    return user


def admin_user(user: User = Depends(current_user)):
    if not user.is_admin:
        raise HTTPException(403, "Нужны права администратора")
    return user


def end_session(db, token):
    session_id = claims(token).get("jti")
    if session_id:
        db.execute(delete(LoginSession).where(LoginSession.id == session_id))
        db.commit()


@router.post("/register", response_model=UserRead, status_code=201)
def register(data: UserCreate, request: Request, response: Response, db: Session = Depends(get_db)):
    user = create_user(db, data)
    set_login_cookie(response, issue_session(db, user, request))
    return user


@router.post("/token", response_model=TokenRead)
def token(request: Request, form: OAuth2PasswordRequestForm = Depends(), db: Session = Depends(get_db)):
    user = authenticate(db, form.username, form.password)
    return TokenRead(access_token=issue_session(db, user, request))


@router.get("/me", response_model=UserRead)
def me(user: User = Depends(current_user)):
    return user


@router.post("/logout", status_code=204)
def logout(request: Request, db: Session = Depends(get_db), token: str | None = Depends(oauth2)):
    end_session(db, token or request.cookies.get(SESSION_COOKIE))
    response = Response(status_code=204)
    response.delete_cookie(SESSION_COOKIE)
    return response
