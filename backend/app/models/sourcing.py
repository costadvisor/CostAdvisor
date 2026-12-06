"""New sourcing (profiles round, Phase B): sourcing requests and supplier records.

The owner's spec (`docs/demos/supplier_sourcing/SPEC.md`) names two objects:

* **Sourcing request** — the team-owned object that suppliers are invited to.
  RFI, sample and quote are stages of each invited supplier inside it, never
  separate objects. Incoterm sits on the requirement and on every quote.
* **Supplier record** — the team's private relationship with one supplier:
  approvals (by product and site), documents, contacts and a contact log.

Certificate expiry is a warning worked out from `supplier_documents.expires`
on read; it is not a state and is not stored.

Every table carries `team_id` and the strict `tenant_isolation` policy (see
the migration `src1a2b3c4d5e`). States are stored as codes; their labels, in
the owner's words, are the `*_LABELS` maps below (served by
`GET /api/sourcing/vocabulary`).
"""
import uuid
from datetime import date, datetime, timezone

from sqlalchemy import (
    CheckConstraint, Date, DateTime, ForeignKey, Index, Integer, Numeric, SmallInteger,
    String, Text,
)
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.database import Base


def _now() -> datetime:
    return datetime.now(timezone.utc)


# ── Vocabulary (codes → the owner's words) ───────────────────────────────────

REQUEST_STATUS_LABELS = {
    "draft": "Draft",
    "open": "Open",
    "comparing": "Comparing",
    "decided": "Decided",
    "closed": "Closed",
    "cancelled": "Cancelled",
}
# A request still being worked on: on the home and counted as open.
REQUEST_ACTIVE = ("draft", "open", "comparing", "decided")

# The stage strip, in order. The last two end a supplier's part in the request.
STAGE_LABELS = {
    "invited": "Invited",
    "info_requested": "Info requested",
    "info_received": "Info received",
    "sample_requested": "Sample requested",
    "sample_received": "Sample received",
    "quote_requested": "Quote requested",
    "quote_received": "Quote received",
    "declined": "Declined",
    "no_response": "No response",
}

DECISION_LABELS = {
    "shortlisted": "Shortlisted",
    "awarded": "Awarded",
    "not_awarded": "Not awarded",
}

APPROVAL_STATE_LABELS = {
    "not_engaged": "Not engaged",
    "in_qualification": "In qualification",
    "conditionally_approved": "Conditionally approved",
    "approved": "Approved",
    "rejected": "Rejected",
}
# States that are a decision: setting one records who decided and when.
APPROVAL_DECIDED = ("conditionally_approved", "approved", "rejected")

DOCUMENT_TYPE_LABELS = {
    "sds": "SDS",
    "tds": "TDS",
    "coa": "CoA",
    "iso_9001": "ISO 9001",
    "iso_14001": "ISO 14001",
    "reach": "REACH",
    "gmp": "GMP",
    "halal": "Halal",
    "kosher": "Kosher",
    "other": "Other",
}

DOCUMENT_STATUS_LABELS = {
    "missing": "Missing",
    "requested": "Requested",
    "received": "Received",
}

INTERACTION_KIND_LABELS = {
    "call": "Call",
    "email": "Email",
    "meeting": "Meeting",
    "sample_shipped": "Sample shipped",
    "lab_result": "Lab result",
    "note": "Note",
}


def _in(column: str, values) -> str:
    return f"{column} IN ({', '.join(repr(v) for v in values)})"


# ── Sourcing requests ────────────────────────────────────────────────────────

class SourcingRequest(Base):
    """What the team needs to buy, and the suppliers invited to quote for it."""
    __tablename__ = "sourcing_requests"
    __table_args__ = (
        CheckConstraint(_in("status", REQUEST_STATUS_LABELS), name="ck_sourcing_request_status"),
        Index("ix_sourcing_requests_team_status", "team_id", "status"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    team_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("teams.id", ondelete="CASCADE"), nullable=False)
    created_by: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    title: Mapped[str] = mapped_column(String(200), nullable=False)
    # The team product it is for, when the team already has one.
    product_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("products.id", ondelete="SET NULL"), nullable=True)
    # The Library product (catalogue card code), when it started from one.
    pid: Mapped[str | None] = mapped_column(String(64), nullable=True)
    # regions.code (Europe, NA, ...): where the should-cost target was read.
    region: Mapped[str | None] = mapped_column(String(20), nullable=True)
    grade: Mapped[str | None] = mapped_column(String(200), nullable=True)
    quantity: Mapped[float | None] = mapped_column(Numeric(14, 3), nullable=True)
    quantity_unit: Mapped[str | None] = mapped_column(String(10), nullable=True)
    incoterm: Mapped[str | None] = mapped_column(String(8), nullable=True)
    # A site or a country: the named place quotes are compared at.
    destination: Mapped[str | None] = mapped_column(String(128), nullable=True)
    needed_by: Mapped[date | None] = mapped_column(Date, nullable=True)
    # Team-private: never shown to a supplier. Per `quantity_unit`.
    target_price: Mapped[float | None] = mapped_column(Numeric(14, 4), nullable=True)
    target_currency: Mapped[str | None] = mapped_column(String(3), nullable=True)
    status: Mapped[str] = mapped_column(String(16), nullable=False, default="draft",
                                        server_default="draft")
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now, onupdate=_now)

    suppliers: Mapped[list["SourcingRequestSupplier"]] = relationship(
        back_populates="request", cascade="all, delete-orphan",
        order_by="SourcingRequestSupplier.created_at")
    product = relationship("Product")
    creator = relationship("User", foreign_keys=[created_by])


class SourcingRequestSupplier(Base):
    """One supplier invited to one request: its stage, its quote, the decision.

    Either a team supplier, a Library producer, or both (a producer the team
    already buys from is linked to that supplier). `name` is kept so the row
    still reads after the supplier is deleted.
    """
    __tablename__ = "sourcing_request_suppliers"
    __table_args__ = (
        CheckConstraint(_in("stage", STAGE_LABELS), name="ck_sourcing_supplier_stage"),
        CheckConstraint(f"decision IS NULL OR {_in('decision', DECISION_LABELS)}",
                        name="ck_sourcing_supplier_decision"),
        CheckConstraint("award_share_pct IS NULL OR (award_share_pct > 0 AND award_share_pct <= 100)",
                        name="ck_sourcing_supplier_award_share"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    team_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("teams.id", ondelete="CASCADE"), nullable=False, index=True)
    request_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("sourcing_requests.id", ondelete="CASCADE"),
        nullable=False, index=True)
    supplier_id: Mapped[int | None] = mapped_column(
        Integer, ForeignKey("suppliers.id", ondelete="SET NULL"), nullable=True, index=True)
    producer_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("producers.id", ondelete="SET NULL"), nullable=True)
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    stage: Mapped[str] = mapped_column(String(20), nullable=False, default="invited",
                                       server_default="invited")
    # The quote. Every field is optional: quotes arrive piece by piece.
    quote_price: Mapped[float | None] = mapped_column(Numeric(14, 4), nullable=True)
    quote_currency: Mapped[str | None] = mapped_column(String(3), nullable=True)
    quote_unit: Mapped[str | None] = mapped_column(String(10), nullable=True)
    quote_incoterm: Mapped[str | None] = mapped_column(String(8), nullable=True)
    quote_named_place: Mapped[str | None] = mapped_column(String(128), nullable=True)
    quote_lead_time_days: Mapped[int | None] = mapped_column(Integer, nullable=True)
    # Minimum order quantity, in `quote_unit`.
    quote_moq: Mapped[float | None] = mapped_column(Numeric(14, 3), nullable=True)
    quote_valid_until: Mapped[date | None] = mapped_column(Date, nullable=True)
    # As entered. On read it defaults to the price when the quote's Incoterm
    # and place are the requirement's (services/sourcing.compare_row).
    delivered_price: Mapped[float | None] = mapped_column(Numeric(14, 4), nullable=True)
    decision: Mapped[str | None] = mapped_column(String(16), nullable=True)
    award_share_pct: Mapped[float | None] = mapped_column(Numeric(5, 2), nullable=True)
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now, onupdate=_now)

    request: Mapped[SourcingRequest] = relationship(back_populates="suppliers")


# ── Supplier record ──────────────────────────────────────────────────────────

class SupplierApproval(Base):
    """Whether the team may buy one product from one supplier (at one site)."""
    __tablename__ = "supplier_approvals"
    __table_args__ = (
        CheckConstraint(_in("state", APPROVAL_STATE_LABELS), name="ck_supplier_approval_state"),
        CheckConstraint("state <> 'conditionally_approved' OR "
                        "(condition IS NOT NULL AND length(trim(condition)) > 0)",
                        name="ck_supplier_approval_condition"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    team_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("teams.id", ondelete="CASCADE"), nullable=False, index=True)
    supplier_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("suppliers.id", ondelete="CASCADE"), nullable=False, index=True)
    product_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("products.id", ondelete="SET NULL"), nullable=True)
    # A Library product the team does not have as a product yet.
    pid: Mapped[str | None] = mapped_column(String(64), nullable=True)
    site: Mapped[str | None] = mapped_column(String(200), nullable=True)
    state: Mapped[str] = mapped_column(String(24), nullable=False, default="not_engaged",
                                       server_default="not_engaged")
    condition: Mapped[str | None] = mapped_column(Text, nullable=True)
    review_date: Mapped[date | None] = mapped_column(Date, nullable=True)
    order_cap: Mapped[float | None] = mapped_column(Numeric(14, 3), nullable=True)
    order_cap_unit: Mapped[str | None] = mapped_column(String(10), nullable=True)
    decided_by: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    decided_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now, onupdate=_now)

    product = relationship("Product")
    decider = relationship("User", foreign_keys=[decided_by])


class SupplierDocument(Base):
    """One line of a supplier's documents checklist."""
    __tablename__ = "supplier_documents"
    __table_args__ = (
        CheckConstraint(_in("doc_type", DOCUMENT_TYPE_LABELS), name="ck_supplier_document_type"),
        CheckConstraint(_in("status", DOCUMENT_STATUS_LABELS), name="ck_supplier_document_status"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    team_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("teams.id", ondelete="CASCADE"), nullable=False, index=True)
    supplier_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("suppliers.id", ondelete="CASCADE"), nullable=False, index=True)
    doc_type: Mapped[str] = mapped_column(String(16), nullable=False)
    # What an `other` document is, or a qualifier ("Plant 2").
    title: Mapped[str | None] = mapped_column(String(200), nullable=True)
    status: Mapped[str] = mapped_column(String(16), nullable=False, default="missing",
                                        server_default="missing")
    # A certificate number or a link.
    reference: Mapped[str | None] = mapped_column(String(500), nullable=True)
    issued: Mapped[date | None] = mapped_column(Date, nullable=True)
    expires: Mapped[date | None] = mapped_column(Date, nullable=True)
    requested_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now, onupdate=_now)


class SupplierContact(Base):
    """A person at the supplier the team deals with."""
    __tablename__ = "supplier_contacts"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    team_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("teams.id", ondelete="CASCADE"), nullable=False, index=True)
    supplier_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("suppliers.id", ondelete="CASCADE"), nullable=False, index=True)
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    role: Mapped[str | None] = mapped_column(String(200), nullable=True)
    email: Mapped[str | None] = mapped_column(String(254), nullable=True)
    phone: Mapped[str | None] = mapped_column(String(64), nullable=True)
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now, onupdate=_now)


class SupplierInteraction(Base):
    """One entry of the contact log, with an optional follow-up (text, due
    date, owner). A follow-up is open until `done_at` is set."""
    __tablename__ = "supplier_interactions"
    __table_args__ = (
        CheckConstraint(_in("kind", INTERACTION_KIND_LABELS), name="ck_supplier_interaction_kind"),
        Index("ix_supplier_interactions_team_due", "team_id", "due_date"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    team_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("teams.id", ondelete="CASCADE"), nullable=False, index=True)
    supplier_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("suppliers.id", ondelete="CASCADE"), nullable=False, index=True)
    request_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("sourcing_requests.id", ondelete="SET NULL"), nullable=True)
    kind: Mapped[str] = mapped_column(String(16), nullable=False)
    summary: Mapped[str] = mapped_column(Text, nullable=False)
    occurred_on: Mapped[date] = mapped_column(Date, nullable=False, default=date.today)
    follow_up: Mapped[str | None] = mapped_column(Text, nullable=True)
    due_date: Mapped[date | None] = mapped_column(Date, nullable=True)
    owner_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    done_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_by: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now, onupdate=_now)

    owner = relationship("User", foreign_keys=[owner_id])
    creator = relationship("User", foreign_keys=[created_by])
