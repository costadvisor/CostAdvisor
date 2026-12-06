"""Company watchlist (profiles round, Phase C1): the companies a team follows
and what happens to them.

The owner's brief for Portfolio strategy: "following competitors, following
startups, following innovations". A team follows Library producers, peers,
startups and other companies; each followed company carries its own dated
events (a new plant, a capacity change, funding, ...).

* **Watched company**: one per (team, Library producer) and one per (team,
  normalised name). `producer_id` is optional: a startup or a peer is often
  not in the Library. `name` is kept, so the row still reads if the Library
  producer goes away.
* **Event**: a dated fact about one followed company, with its source link.

Both tables carry `team_id` and the strict `tenant_isolation` policy (see the
migration `wch1a2b3c4d5e`). Kinds and event types are stored as codes; their
labels are the `*_LABELS` maps below (served by `GET /api/watchlist/vocabulary`).
"""
import uuid
from datetime import date, datetime, timezone

from sqlalchemy import (
    CheckConstraint, Date, DateTime, ForeignKey, Index, String, Text, UniqueConstraint,
)
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.database import Base


def _now() -> datetime:
    return datetime.now(timezone.utc)


# ── Vocabulary (codes → labels) ──────────────────────────────────────────────

KIND_LABELS = {
    "producer": "Producer",
    "competitor": "Competitor",
    "startup": "Startup",
    "other": "Other",
}

EVENT_TYPE_LABELS = {
    "new_plant": "New plant",
    "capacity": "Capacity change",
    "closure": "Closure",
    "merger_acquisition": "Merger or acquisition",
    "funding": "Funding",
    "product_technology": "Product or technology",
    "regulation": "Regulation",
    "other": "Other",
}

# The news engine's event types (schemas/search_profile.EventType) read as
# watchlist event types, so a news item can become an event without a new
# vocabulary.
NEWS_EVENT_TYPE = {
    "new_plant": "new_plant",
    "capacity_change": "capacity",
    "closure": "closure",
    "m_and_a": "merger_acquisition",
    "technology": "product_technology",
    "regulation": "regulation",
    "new_supplier": "other",
    "other": "other",
}


def _in(column: str, values) -> str:
    return f"{column} IN ({', '.join(repr(v) for v in values)})"


class WatchedCompany(Base):
    """A company the team follows."""
    __tablename__ = "watched_companies"
    __table_args__ = (
        CheckConstraint(_in("kind", KIND_LABELS), name="ck_watched_company_kind"),
        UniqueConstraint("team_id", "name_key", name="uq_watched_company_team_name"),
        # One row per Library producer; any number of companies without one.
        Index("uq_watched_company_team_producer", "team_id", "producer_id", unique=True,
              postgresql_where="producer_id IS NOT NULL"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    team_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("teams.id", ondelete="CASCADE"), nullable=False, index=True)
    producer_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("producers.id", ondelete="SET NULL"), nullable=True)
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    # `name` with case and spacing aside (models/dimension.normalize_value,
    # the rule behind Producer.normalized_name): the duplicate key.
    name_key: Mapped[str] = mapped_column(String(200), nullable=False)
    kind: Mapped[str] = mapped_column(String(16), nullable=False)
    website: Mapped[str | None] = mapped_column(String(500), nullable=True)
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_by: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now, onupdate=_now)

    events: Mapped[list["WatchedCompanyEvent"]] = relationship(
        back_populates="company", cascade="all, delete-orphan", passive_deletes=True,
        order_by="(WatchedCompanyEvent.event_date.desc(), WatchedCompanyEvent.created_at.desc())")


class WatchedCompanyEvent(Base):
    """One dated fact about a followed company."""
    __tablename__ = "watched_company_events"
    __table_args__ = (
        CheckConstraint(_in("event_type", EVENT_TYPE_LABELS), name="ck_watched_event_type"),
        Index("ix_watched_company_events_team_date", "team_id", "event_date"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    team_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("teams.id", ondelete="CASCADE"), nullable=False, index=True)
    company_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("watched_companies.id", ondelete="CASCADE"),
        nullable=False, index=True)
    event_date: Mapped[date] = mapped_column(Date, nullable=False)
    event_type: Mapped[str] = mapped_column(String(24), nullable=False)
    headline: Mapped[str] = mapped_column(String(300), nullable=False)
    source_url: Mapped[str | None] = mapped_column(String(1000), nullable=True)
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_by: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now, onupdate=_now)

    company: Mapped[WatchedCompany] = relationship(back_populates="events")
