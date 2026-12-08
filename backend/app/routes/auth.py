import logging
import secrets
from typing import Annotated

from fastapi import APIRouter, Header, HTTPException, Request, Response, status
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError

from app.deps import DB, CurrentUser, auth_throttle, check_browser_origin, token_response
from app.models import AuthToken, User, now_utc
from app.schemas import Credentials, UserRead
from app.security import create_user, hash_token, issue_token, verify_credentials

router = APIRouter(prefix="/auth", tags=["auth"])
log = logging.getLogger("glassbox.api.auth")


@router.post("/register", response_model=UserRead, status_code=201)
async def register(payload: Credentials, response: Response, request: Request, db: DB) -> UserRead:
    auth_throttle(request)
    check_browser_origin(request)
    if await db.scalar(select(func.lower(User.username)).where(func.lower(User.username) == payload.username.lower())):
        raise HTTPException(409, "Username is unavailable")
    try:
        user = await create_user(db, payload.username.lower(), payload.password)
        raw = await issue_token(db, user)
        await db.commit()
    except IntegrityError as exc:
        await db.rollback()
        raise HTTPException(409, "Username is unavailable") from exc
    log.info("account registered user_id=%s", user.id)
    return token_response(user, raw, response, request.headers.get("x-auth-mode") == "cli")


@router.post("/login", response_model=UserRead)
async def login(payload: Credentials, response: Response, request: Request, db: DB) -> UserRead:
    auth_throttle(request)
    check_browser_origin(request)
    user = await verify_credentials(db, payload.username.lower(), payload.password)
    if user is None:
        raise HTTPException(401, "Invalid username or password")
    raw = await issue_token(db, user)
    await db.commit()
    return token_response(user, raw, response, request.headers.get("x-auth-mode") == "cli")


@router.post("/logout", status_code=204)
async def logout(request: Request, response: Response, db: DB, authorization: Annotated[str | None, Header()] = None) -> Response:
    check_browser_origin(request)
    has_bearer = bool(authorization and authorization.lower().startswith("bearer "))
    if not has_bearer and request.cookies.get("glass_session"):
        csrf = request.headers.get("x-csrf-token", "")
        expected = request.cookies.get("glass_csrf", "")
        if not csrf or not expected or not secrets.compare_digest(csrf, expected):
            raise HTTPException(403, "CSRF token required")
    token = authorization[7:].strip() if has_bearer else request.cookies.get("glass_session")
    if token:
        row = await db.get(AuthToken, hash_token(token))
        if row and row.revoked_at is None:
            row.revoked_at = now_utc()
            await db.commit()
    response.delete_cookie("glass_session", path="/")
    response.delete_cookie("glass_csrf", path="/")
    response.status_code = status.HTTP_204_NO_CONTENT
    return response


@router.get("/me", response_model=UserRead)
async def me(user: CurrentUser, request: Request) -> UserRead:
    return UserRead(id=user.id, username=user.username, csrf_token=request.cookies.get("glass_csrf"))
