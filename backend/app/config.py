from functools import lru_cache

from pydantic import field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_prefix="GLASS_", env_file=".env", extra="ignore")

    database_url: str = "sqlite+aiosqlite:///./glassbox.sqlite3"
    allowed_origins: list[str] = ["http://localhost:3000"]
    cookie_secure: bool = False
    cookie_samesite: str = "lax"
    session_days: int = 30
    max_snapshot_bytes: int = 10 * 1024 * 1024
    max_sessions_per_user: int = 100
    auth_rate_limit: int = 12
    auth_rate_window_seconds: int = 60

    @field_validator("cookie_samesite")
    @classmethod
    def valid_samesite(cls, value: str) -> str:
        if value.lower() not in {"lax", "strict", "none"}:
            raise ValueError("cookie_samesite must be lax, strict, or none")
        return value.lower()

    @model_validator(mode="after")
    def secure_none_cookie(self):
        if self.cookie_samesite == "none" and not self.cookie_secure:
            raise ValueError("cookie_secure must be enabled when cookie_samesite is none")
        return self


@lru_cache
def get_settings() -> Settings:
    return Settings()
