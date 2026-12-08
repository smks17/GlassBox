from datetime import datetime
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError
from pydantic import BaseModel, Field, ConfigDict, field_validator


class Credentials(BaseModel):
    username: str = Field(min_length=3, max_length=64, pattern=r"^[A-Za-z0-9_.-]+$")
    password: str = Field(min_length=10, max_length=256)


class UserRead(BaseModel):
    id: str
    username: str
    credential: str | None = None
    csrf_token: str | None = None


class SessionCreate(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    snapshot: str = Field(min_length=1, max_length=14_000_000)
    client_id: str = Field(min_length=1, max_length=128)

    @field_validator("name")
    @classmethod
    def non_blank_name(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("name cannot be blank")
        return value


class SessionRename(BaseModel):
    name: str = Field(min_length=1, max_length=120)

    @field_validator("name")
    @classmethod
    def non_blank_name(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("name cannot be blank")
        return value


class SessionRead(BaseModel):
    id: str
    name: str
    revision: int
    created_at: datetime
    updated_at: datetime
    model_config = ConfigDict(from_attributes=True)


class SnapshotWrite(BaseModel):
    expected_revision: int = Field(ge=1)
    operation_id: str = Field(min_length=1, max_length=128)
    snapshot: str = Field(min_length=1, max_length=14_000_000)


class SnapshotRead(BaseModel):
    id: str
    name: str
    revision: int
    snapshot: str


class SettingsPatch(BaseModel):
    autosync_enabled: bool = True
    autosync_interval_seconds: int = Field(default=30, ge=10, le=300)
    initial_cwd: str | None = Field(default=None, max_length=512)
    timezone: str | None = Field(default=None, max_length=128)

    @field_validator("initial_cwd")
    @classmethod
    def safe_initial_cwd(cls, value: str | None) -> str | None:
        if value is None:
            return None
        if not value.startswith("/") or "\x00" in value or ".." in value.split("/"):
            raise ValueError("initial_cwd must be a normalized absolute virtual path")
        return value

    @field_validator("timezone")
    @classmethod
    def known_timezone(cls, value: str | None) -> str | None:
        if value is not None:
            try:
                ZoneInfo(value)
            except (ZoneInfoNotFoundError, ValueError) as exc:
                raise ValueError("timezone must be a known IANA timezone") from exc
        return value


class SettingsRead(BaseModel):
    autosync_enabled: bool
    autosync_interval_seconds: int
    initial_cwd: str | None
    timezone: str | None
