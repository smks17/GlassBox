# GlassBox backend

The 0.3.0 clients use the FastAPI account API at `/api/v1`. It stores private
session snapshots and account settings in SQLite. The browser uses a session
cookie, and the CLI uses an account token.

Run from `backend/` with Python 3.12 or newer:

```sh
python3.12 -m venv .venv
. .venv/bin/activate
python -m pip install .
alembic upgrade head
uvicorn app.main:app --reload
```

Alembic creates the account tables in `glassbox.sqlite3` by default. To use
another database path, set `GLASS_DATABASE_URL` to a SQLAlchemy URL such as
`sqlite+aiosqlite:////var/lib/glassbox/glassbox.sqlite3`. Use the same setting
for migrations and the API process. Keep the database on persistent storage.

- `GET /health` checks that the API responds. `GET /ready` checks database access and that a migration revision exists.
- Set `NEXT_PUBLIC_BACKEND_URL=http://localhost:8000` when running or building the browser app. The API allows `http://localhost:3000` by default. Set `GLASS_ALLOWED_ORIGINS` to a JSON list of the actual frontend origins.
- For the native CLI, set `GLASS_API_URL=http://localhost:8000` and use `glass -save-session NAME` or `glass -open-session ID`. The CLI prompts for the GlassBox account when no account token is supplied.
- Use HTTPS for a hosted API. For a cross-site browser setup, configure `GLASS_COOKIE_SECURE=true` and `GLASS_COOKIE_SAMESITE=none`.

Deploy FastAPI separately on a Python host. `deploy.sh` publishes the WASM
engine and static frontend.

### Upgrading from 0.2.0

The old `main:app` service and its anonymous `/sessions` links use a separate
API and database layout. The account API does not import those links or their
SQLite rows. Back up the legacy database before switching and keep the old
service available if you still need those links. The 0.3.0 browser and CLI should
point to the new account API.
