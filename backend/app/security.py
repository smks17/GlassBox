import hashlib
import secrets
import asyncio
from datetime import timedelta

from pwdlib import PasswordHash
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import get_settings
from app.models import AuthToken, User, UserSettings, now_utc

password_hash = PasswordHash.recommended()
_dummy_password_hash = password_hash.hash(secrets.token_urlsafe(24))


def hash_token(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


async def create_user(db: AsyncSession, username: str, password: str) -> User:
    password_digest = await asyncio.to_thread(password_hash.hash, password)
    user = User(id=secrets.token_hex(16), username=username, password_hash=password_digest)
    db.add(user)
    await db.flush()
    db.add(UserSettings(user_id=user.id, autosync_enabled=True, autosync_interval_seconds=30))
    return user


async def issue_token(db: AsyncSession, user: User) -> str:
    raw = secrets.token_urlsafe(32)
    expires = now_utc() + timedelta(days=get_settings().session_days)
    db.add(AuthToken(token_hash=hash_token(raw), user_id=user.id, expires_at=expires))
    return raw


async def verify_credentials(db: AsyncSession, username: str, password: str) -> User | None:
    user = await db.scalar(select(User).where(User.username == username))
    stored_hash = user.password_hash if user is not None else _dummy_password_hash
    verified = await asyncio.to_thread(password_hash.verify, password, stored_hash)
    if user is None or not verified:
        return None
    return user
