import base64
import asyncio
from datetime import timedelta

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.database import get_db
from app.main import app
from app.models import AuthToken, Base, now_utc
from app.security import hash_token


@pytest.fixture
async def client(tmp_path):
    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'test.sqlite3'}", connect_args={"timeout": 10})
    async with engine.begin() as connection:
        await connection.run_sync(Base.metadata.create_all)
        await connection.exec_driver_sql("PRAGMA foreign_keys=ON")
        await connection.exec_driver_sql("PRAGMA journal_mode=WAL")
    factory = async_sessionmaker(engine, expire_on_commit=False)

    async def override_db():
        async with factory() as session:
            yield session

    app.dependency_overrides[get_db] = override_db
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as test_client:
        yield test_client, factory
    app.dependency_overrides.clear()
    await engine.dispose()


async def register(client, username="alice"):
    response = await client.post("/api/v1/auth/register", headers={"X-Auth-Mode": "cli"}, json={"username": username, "password": "correct horse battery"})
    assert response.status_code == 201
    return response.json()


def auth_headers(user):
    return {"Authorization": f"Bearer {user['credential']}"}


@pytest.mark.asyncio
async def test_auth_token_is_hashed_revoked_and_expiry_enforced(client):
    http, factory = client
    # CLI mode returns an opaque credential; database stores only its digest.
    response = await http.post("/api/v1/auth/register", headers={"X-Auth-Mode": "cli"}, json={"username": "alice", "password": "correct horse battery"})
    token = response.json()["credential"]
    async with factory() as db:
        stored = await db.get(AuthToken, hash_token(token))
        assert stored is not None
        assert stored.token_hash != token
        stored.expires_at = now_utc() - timedelta(seconds=1)
        await db.commit()
    assert (await http.get("/api/v1/auth/me", headers={"Authorization": f"Bearer {token}"})).status_code == 401

    user = await register(http, "carol")
    headers = auth_headers(user)
    assert (await http.get("/api/v1/auth/me", headers=headers)).status_code == 200
    assert (await http.post("/api/v1/auth/logout", headers=headers)).status_code == 204
    assert (await http.get("/api/v1/auth/me", headers=headers)).status_code == 401


@pytest.mark.asyncio
async def test_browser_cookie_requires_csrf_and_origin(client):
    http, _ = client
    response = await http.post("/api/v1/auth/register", headers={"Origin": "http://localhost:3000"}, json={"username": "browser", "password": "correct horse battery"})
    assert response.status_code == 201
    assert "httponly" in response.headers["set-cookie"].lower()
    assert (await http.post("/api/v1/auth/logout", headers={"Origin": "https://attacker.example"})).status_code == 403
    assert (await http.post("/api/v1/auth/logout", headers={"Origin": "http://localhost:3000"})).status_code == 403
    csrf = http.cookies.get("glass_csrf")
    response = await http.post("/api/v1/auth/logout", headers={"Origin": "http://localhost:3000", "X-CSRF-Token": csrf})
    assert response.status_code == 204


@pytest.mark.asyncio
async def test_saved_session_privacy_idempotency_revision_and_quota_bytes(client):
    http, _ = client
    alice = await register(http, "alice")
    bob = await register(http, "bobby")
    headers = auth_headers(alice)
    encoded = base64.b64encode(b'{"fake":"engine snapshot"}').decode()
    payload = {"name": "work", "snapshot": encoded, "client_id": "create-op-1"}
    created = await http.post("/api/v1/sessions", headers=headers, json=payload)
    assert created.status_code == 201
    session_id = created.json()["id"]
    repeated = await http.post("/api/v1/sessions", headers=headers, json=payload)
    assert repeated.json()["id"] == session_id
    listing = await http.get("/api/v1/sessions", headers=headers)
    assert listing.status_code == 200 and "snapshot" not in listing.text
    assert (await http.get(f"/api/v1/sessions/{session_id}", headers=auth_headers(bob))).status_code == 404

    update_body = {"expected_revision": 1, "operation_id": "sync-op-1", "snapshot": base64.b64encode(b"revision two").decode()}
    updated = await http.put(f"/api/v1/sessions/{session_id}/snapshot", headers=headers, json=update_body)
    assert updated.status_code == 200 and updated.json()["revision"] == 2
    assert (await http.put(f"/api/v1/sessions/{session_id}/snapshot", headers=headers, json=update_body)).json()["revision"] == 2
    replay_mismatch = {**update_body, "snapshot": base64.b64encode(b"different bytes").decode()}
    assert (await http.put(f"/api/v1/sessions/{session_id}/snapshot", headers=headers, json=replay_mismatch)).status_code == 409
    conflict = {**update_body, "operation_id": "sync-op-2", "expected_revision": 1}
    assert (await http.put(f"/api/v1/sessions/{session_id}/snapshot", headers=headers, json=conflict)).status_code == 409

    assert (await http.get(f"/api/v1/sessions/{session_id}/snapshot", headers=headers)).json()["revision"] == 2
    assert (await http.get("/api/v1/settings", headers=headers)).json()["autosync_interval_seconds"] == 30
    assert (await http.patch("/api/v1/settings", headers=headers, json={"autosync_interval_seconds": 9})).status_code == 422
    assert (await http.patch("/api/v1/settings", headers=headers, json={"autosync_enabled": None})).status_code == 422
    assert (await http.patch(f"/api/v1/sessions/{session_id}", headers=auth_headers(bob), json={"name": "stolen"})).status_code == 404
    assert (await http.delete(f"/api/v1/sessions/{session_id}", headers=auth_headers(bob))).status_code == 404


@pytest.mark.asyncio
async def test_concurrent_create_replay_and_snapshot_compare_and_swap(client, monkeypatch):
    from app.routes import sessions as session_routes

    http, _ = client
    user = await register(http, "concurrent")
    headers = auth_headers(user)
    encoded = base64.b64encode(b"initial").decode()
    body = {"name": "concurrent", "snapshot": encoded, "client_id": "same-create-operation"}
    first, replay = await asyncio.gather(
        http.post("/api/v1/sessions", headers=headers, json=body),
        http.post("/api/v1/sessions", headers=headers, json=body),
    )
    assert first.status_code == replay.status_code == 201
    assert first.json()["id"] == replay.json()["id"]
    session_id = first.json()["id"]
    old_limit = session_routes.settings.max_sessions_per_user
    monkeypatch.setattr(session_routes.settings, "max_sessions_per_user", 2)
    limited = await asyncio.gather(
        http.post("/api/v1/sessions", headers=headers, json={"name": "one", "snapshot": encoded, "client_id": "quota-one"}),
        http.post("/api/v1/sessions", headers=headers, json={"name": "two", "snapshot": encoded, "client_id": "quota-two"}),
    )
    assert sorted(response.status_code for response in limited) == [201, 409]
    monkeypatch.setattr(session_routes.settings, "max_sessions_per_user", old_limit)

    first_write = {"expected_revision": 1, "operation_id": "cas-a", "snapshot": base64.b64encode(b"writer-a").decode()}
    second_write = {"expected_revision": 1, "operation_id": "cas-b", "snapshot": base64.b64encode(b"writer-b").decode()}
    writes = await asyncio.gather(
        http.put(f"/api/v1/sessions/{session_id}/snapshot", headers=headers, json=first_write),
        http.put(f"/api/v1/sessions/{session_id}/snapshot", headers=headers, json=second_write),
    )
    assert sorted(response.status_code for response in writes) == [200, 409]
    current = await http.get(f"/api/v1/sessions/{session_id}/snapshot", headers=headers)
    assert current.json()["revision"] == 2


@pytest.mark.asyncio
async def test_chunked_snapshot_request_is_bounded_before_auth(client, monkeypatch):
    from app import main
    from app.middleware import RequestSizeLimitMiddleware

    http, _ = client
    size_limit_middleware = next(
        middleware
        for middleware in main.app.user_middleware
        if middleware.cls is RequestSizeLimitMiddleware
    )
    monkeypatch.setitem(
        size_limit_middleware.kwargs, "max_snapshot_request_bytes", 100
    )
    # Earlier requests may have already built the stack with the default limit.
    monkeypatch.setattr(main.app, "middleware_stack", None)

    async def body_chunks():
        yield b'{"name":"oversize","snapshot":"' + b"x" * 80
        yield b"x" * 80 + b'","client_id":"oversize"}'

    response = await http.post("/api/v1/sessions", content=body_chunks())
    assert "content-length" not in response.request.headers
    assert response.status_code == 413


@pytest.mark.asyncio
async def test_settings_are_private_and_persist_per_account(client):
    http, _ = client
    assert (await http.get("/api/v1/settings")).status_code == 401
    headers = auth_headers(await register(http, "settings-user"))
    initial = await http.get("/api/v1/settings", headers=headers)
    assert initial.headers["cache-control"] == "no-store"
    assert initial.json()["initial_cwd"] is None

    settings = {"initial_cwd": "/root", "timezone": "UTC", "autosync_enabled": False}
    updated = await http.patch("/api/v1/settings", headers=headers, json=settings)
    assert updated.status_code == 200
    loaded = await http.get("/api/v1/settings", headers=headers)
    assert loaded.json() == {**settings, "autosync_interval_seconds": 30}

    other = auth_headers(await register(http, "other-settings-user"))
    assert (await http.get("/api/v1/settings", headers=other)).json() == initial.json()
