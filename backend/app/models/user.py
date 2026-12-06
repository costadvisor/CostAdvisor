import uuid
from datetime import datetime, timezone
from sqlalchemy import String, Boolean, DateTime
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.database import Base


class User(Base):
    __tablename__ = "users"

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    google_id: Mapped[str] = mapped_column(String(64), unique=True, nullable=False)
    email: Mapped[str] = mapped_column(String(255), unique=True, nullable=False)
    display_name: Mapped[str | None] = mapped_column(String(128))
    company: Mapped[str | None] = mapped_column(String(128))
    avatar_url: Mapped[str | None] = mapped_column(String(512))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=lambda: datetime.now(timezone.utc)
    )
    is_super_admin: Mapped[bool] = mapped_column(Boolean, default=False)
    theme: Mapped[str] = mapped_column(
        String(16), default="light", server_default="light", nullable=False
    )
    # Journeys (local build, Nov 2026): the customer journey this person chose at
    # first sign-in, which sets their home, default menu and onboarding. NULL =
    # not chosen yet (the app shows the journey picker). See constants/journeys.py.
    journey: Mapped[str | None] = mapped_column(String(32))
    # Their own layout on top of the journey's default: menu order, hidden
    # items, onboarding progress. Shape checked in routers/auth.py.
    workspace_prefs: Mapped[dict | None] = mapped_column(JSONB)
    last_login_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))

    # Relationships
    memberships = relationship("TeamMembership", back_populates="user", lazy="selectin")