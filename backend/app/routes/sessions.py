import base64
import binascii
import hashlib
from uuid import uuid4

from fastapi import APIRouter, Header, HTTPException, Response
from sqlalchemy import func, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import defer

from app.config import get_settings
from app.deps import CurrentUser, DB
from app.models import SavedSession, SnapshotOperation, User, now_utc
from app.schemas import SessionCreate, SessionRead, SessionRename, SnapshotRead, SnapshotWrite

router = APIRouter(prefix="/sessions", tags=["sessions"])
settings = get_settings()


async def owned_session(db: AsyncSession, user: User, session_id: str) -> SavedSession:
    row = await db.scalar(select(SavedSession).where(SavedSession.id == session_id, SavedSession.user_id == user.id))
    if row is None:
        raise HTTPException(404, "Session not found")
    return row


def decode_snapshot(value: str) -> bytes:
    try:
        raw = base64.b64decode(value, validate=True)
    except (binascii.Error, ValueError) as exc:
        raise HTTPException(422, "Snapshot must be base64 encoded") from exc
    if not raw or len(raw) > settings.max_snapshot_bytes:
        raise HTTPException(413 if len(raw) > settings.max_snapshot_bytes else 422, "Snapshot size is invalid")
    return raw


@router.get("", response_model=list[SessionRead])
async def list_sessions(user: CurrentUser, db: DB, limit: int = 50, offset: int = 0) -> list[SavedSession]:
    if not 1 <= limit <= 100 or offset < 0:
        raise HTTPException(422, "Invalid pagination")
    result = await db.scalars(
        select(SavedSession)
        .options(defer(SavedSession.snapshot))
        .where(SavedSession.user_id == user.id)
        .order_by(SavedSession.updated_at.desc(), SavedSession.id)
        .limit(limit)
        .offset(offset)
    )
    return list(result)


@router.post("", response_model=SessionRead, status_code=201)
async def create_session(payload: SessionCreate, user: CurrentUser, db: DB, x_client_id: str | None = Header(default=None)) -> SavedSession:
    data = decode_snapshot(payload.snapshot)
    digest = hashlib.sha256(payload.name.encode() + b"\0" + data).hexdigest()
    client_id = x_client_id or payload.client_id
    if client_id != payload.client_id:
        raise HTTPException(400, "Client id mismatch")
    existing = await db.scalar(select(SavedSession).where(SavedSession.user_id == user.id, SavedSession.create_client_id == client_id))
    if existing:
        if existing.create_digest != digest:
            raise HTTPException(409, "Client id was already used for a different session")
        await db.commit()
        return existing
    count = await db.scalar(select(func.count()).select_from(SavedSession).where(SavedSession.user_id == user.id))
    if count >= settings.max_sessions_per_user:
        raise HTTPException(409, "Saved session limit reached")
    row = SavedSession(id=str(uuid4()), user_id=user.id, create_client_id=client_id, create_digest=digest, name=payload.name, snapshot=data)
    db.add(row)
    try:
        await db.commit()
    except IntegrityError as exc:
        await db.rollback()
        existing = await db.scalar(select(SavedSession).where(SavedSession.user_id == user.id, SavedSession.create_client_id == client_id))
        if existing:
            if existing.create_digest == digest:
                return existing
            raise HTTPException(409, "Client id was already used for a different session") from exc
        raise HTTPException(409, "Session could not be created") from exc
    await db.refresh(row)
    return row


@router.get("/{session_id}", response_model=SnapshotRead)
async def get_session(session_id: str, user: CurrentUser, db: DB) -> SnapshotRead:
    row = await owned_session(db, user, session_id)
    return SnapshotRead(id=row.id, name=row.name, revision=row.revision, snapshot=base64.b64encode(row.snapshot).decode())


@router.patch("/{session_id}", response_model=SessionRead)
async def rename_session(session_id: str, payload: SessionRename, user: CurrentUser, db: DB) -> SavedSession:
    row = await owned_session(db, user, session_id)
    row.name = payload.name
    row.updated_at = now_utc()
    await db.commit()
    await db.refresh(row)
    return row


@router.delete("/{session_id}", status_code=204)
async def delete_session(session_id: str, user: CurrentUser, db: DB) -> Response:
    row = await owned_session(db, user, session_id)
    await db.delete(row)
    await db.commit()
    return Response(status_code=204)


@router.get("/{session_id}/snapshot", response_model=SnapshotRead)
async def read_snapshot(session_id: str, user: CurrentUser, db: DB) -> SnapshotRead:
    return await get_session(session_id, user, db)


@router.put("/{session_id}/snapshot", response_model=SnapshotRead)
async def write_snapshot(session_id: str, payload: SnapshotWrite, user: CurrentUser, db: DB) -> SnapshotRead:
    row = await owned_session(db, user, session_id)
    data = decode_snapshot(payload.snapshot)
    operation = await db.scalar(select(SnapshotOperation).where(SnapshotOperation.session_id == row.id, SnapshotOperation.operation_id == payload.operation_id))
    digest = hashlib.sha256(data).hexdigest()
    if operation:
        if operation.request_digest != digest or operation.expected_revision != payload.expected_revision:
            raise HTTPException(409, "Operation id was already used for a different snapshot")
        return SnapshotRead(id=row.id, name=row.name, revision=operation.revision, snapshot=payload.snapshot)
    if row.revision != payload.expected_revision:
        raise HTTPException(409, detail={"message": "Snapshot revision conflict", "revision": row.revision})
    new_revision = payload.expected_revision + 1
    result = await db.execute(update(SavedSession).where(SavedSession.id == row.id, SavedSession.user_id == user.id, SavedSession.revision == payload.expected_revision).values(snapshot=data, revision=new_revision, updated_at=now_utc()))
    if result.rowcount != 1:
        await db.rollback()
        current = await owned_session(db, user, row.id)
        raise HTTPException(409, detail={"message": "Snapshot revision conflict", "revision": current.revision})
    db.add(SnapshotOperation(session_id=row.id, operation_id=payload.operation_id, revision=new_revision, expected_revision=payload.expected_revision, request_digest=digest))
    await db.commit()
    return SnapshotRead(id=row.id, name=row.name, revision=new_revision, snapshot=payload.snapshot)
