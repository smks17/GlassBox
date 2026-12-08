import logging
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from app.config import get_settings
from app.database import engine
from app.middleware import RequestSizeLimitMiddleware, prevent_account_response_caching
from app.routes import auth, router as api_router, sessions, settings as user_settings

logging.basicConfig(
    level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s"
)
config = get_settings()


@asynccontextmanager
async def lifespan(_: FastAPI):
    async with engine.connect() as connection:
        result = await connection.exec_driver_sql(
            "SELECT version_num FROM alembic_version LIMIT 1"
        )
        if result.first() is None:
            raise RuntimeError("database migrations have not been applied")
    yield


app = FastAPI(title="glassBox API", version="1.0.0", lifespan=lifespan)
app.add_middleware(
    RequestSizeLimitMiddleware,
)
app.add_middleware(
    CORSMiddleware,
    allow_origins=config.allowed_origins,
    allow_credentials=True,
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=[
        "Authorization",
        "Content-Type",
        "X-CSRF-Token",
        "X-Client-Id",
        "X-Auth-Mode",
    ],
)
api_router.include_router(auth.router)
api_router.include_router(sessions.router)
api_router.include_router(user_settings.router)
app.include_router(api_router)


app.middleware("http")(prevent_account_response_caching)


@app.get("/health")
async def health() -> dict[str, bool]:
    return {"ok": True}


@app.get("/ready")
async def ready() -> dict[str, bool]:
    async with engine.connect() as connection:
        result = await connection.exec_driver_sql(
            "SELECT version_num FROM alembic_version LIMIT 1"
        )
        if result.first() is None:
            raise RuntimeError("database migrations have not been applied")
    return {"ready": True}
