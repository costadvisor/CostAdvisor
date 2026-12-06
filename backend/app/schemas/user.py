import uuid
from datetime import datetime
from pydantic import BaseModel, EmailStr, field_validator

from app.constants.journeys import normalize_journey


class UserOut(BaseModel):
    id: uuid.UUID
    email: str
    display_name: str | None
    company: str | None = None
    avatar_url: str | None
    is_super_admin: bool = False
    theme: str = "light"
    journey: str | None = None
    workspace_prefs: dict | None = None
    created_at: datetime

    model_config = {"from_attributes": True}

    # A November journey key, still stored on some people, reads as the profile
    # that took over its job (constants/journeys.py), so no migration is needed.
    @field_validator("journey", mode="before")
    @classmethod
    def _profile(cls, v):
        return normalize_journey(v)


class UserWithTeams(UserOut):
    memberships: list["TeamMembershipOut"] = []


# Avoid circular import
from app.schemas.team import TeamMembershipOut  # noqa: E402
UserWithTeams.model_rebuild()