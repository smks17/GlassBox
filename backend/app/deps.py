import secrets
import time
from datetime import timezone
from typing import Annotated

from fastapi import Depends, Header, HTTPException, Request, Response
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import get_settings
from app.database import get_db
from app.models import AuthToken, User, now_utc
from app.schemas import UserRead
from app.security import hash_token

settings = get_settings()
_rate: dict[str, list[float]] = {}


async def get_current_user(request: Request, db: Annotated[AsyncSession, Depends(get_db)], authorization: Annotated[str | None, Header()] = None) -> User:
    token = None
    if authorization and authorization.lower().startswith("bearer "):
        token = authorization[7:].strip()
    elif request.cookies.get("glass_session"):
        token = request.cookies["glass_session"]
        if request.method not in {"GET", "HEAD", "OPTIONS"}:
            csrf = request.headers.get("x-csrf-token", "")
            expected = request.cookies.get("glass_csrf", "")
            if not csrf or not expected or not secrets.compare_digest(csrf, expected):
                raise HTTPException(403, "CSRF token required")
    if not token:
        raise HTTPException(401, "Authentication required")
    if request.method in {"POST", "PUT", "PATCH", "DELETE"} and db.bind.dialect.name == "sqlite":
        await db.execute(text("BEGIN IMMEDIATE"))
    row = await db.scalar(select(AuthToken).where(AuthToken.token_hash == hash_token(token), AuthToken.revoked_at.is_(None)))
    if row is None or row.expires_at.replace(tzinfo=timezone.utc) <= now_utc():
        raise HTTPException(401, "Authentication required")
    user = await db.get(User, row.user_id)
    if user is None:
        raise HTTPException(401, "Authentication required")
    return user


CurrentUser = Annotated[User, Depends(get_current_user)]
DB = Annotated[AsyncSession, Depends(get_db)]


def auth_throttle(request: Request) -> None:
    now = time.monotonic()
    key = request.client.host if request.client else "unknown"
    hits = [stamp for stamp in _rate.get(key, []) if now - stamp < settings.auth_rate_window_seconds]
    if len(hits) >= settings.auth_rate_limit:
        raise HTTPException(429, "Too many authentication attempts")
    hits.append(now)
    _rate[key] = hits


def check_browser_origin(request: Request) -> None:
    origin = request.headers.get("origin")
    if origin is not None and origin not in settings.allowed_origins:
        raise HTTPException(403, "Origin is not allowed")


def token_response(user: User, raw_token: str, response: Response, cli: bool = False) -> UserRead:
    if cli:
        return UserRead(id=user.id, username=user.username, credential=raw_token)
    csrf = secrets.token_urlsafe(24)
    response.set_cookie("glass_session", raw_token, httponly=True, secure=settings.cookie_secure, samesite=settings.cookie_samesite, max_age=settings.session_days * 86400, path="/")
    response.set_cookie("glass_csrf", csrf, httponly=False, secure=settings.cookie_secure, samesite=settings.cookie_samesite, max_age=settings.session_days * 86400, path="/")
    return UserRead(id=user.id, username=user.username, csrf_token=csrf)
