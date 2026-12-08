from fastapi import APIRouter

from app.deps import CurrentUser, DB
from app.models import UserSettings
from app.schemas import SettingsPatch, SettingsRead

router = APIRouter(prefix="/settings", tags=["settings"])


@router.get("", response_model=SettingsRead)
async def read_settings(user: CurrentUser, db: DB) -> SettingsRead:
    row = await db.get(UserSettings, user.id)
    if row is None:
        return SettingsRead(**SettingsPatch().model_dump())
    return SettingsRead.model_validate(row, from_attributes=True)


@router.patch("", response_model=SettingsRead)
async def patch_settings(payload: SettingsPatch, user: CurrentUser, db: DB) -> UserSettings:
    row = await db.get(UserSettings, user.id)
    if row is None:
        row = UserSettings(user_id=user.id)
        db.add(row)
    for key, value in payload.model_dump(exclude_unset=True).items():
        setattr(row, key, value)
    await db.commit()
    await db.refresh(row)
    return row
