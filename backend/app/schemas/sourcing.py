"""Request bodies for New sourcing: sourcing requests and supplier records.

Codes are checked here (a wrong one answers 422 with the allowed values);
rules that need the database (award shares, team ownership) are checked in
the routers. Update bodies are partial: only the fields sent change, and a
field sent as null is cleared.
"""
from __future__ import annotations

import uuid
from datetime import date, datetime
from typing import Literal

from pydantic import BaseModel, Field, field_validator, model_validator

from app.constants.incoterms import all_valid_codes
from app.models.sourcing import (
    APPROVAL_STATE_LABELS, DECISION_LABELS, DOCUMENT_STATUS_LABELS, DOCUMENT_TYPE_LABELS,
    INTERACTION_KIND_LABELS, REQUEST_STATUS_LABELS, STAGE_LABELS,
)

RequestStatus = Literal[tuple(REQUEST_STATUS_LABELS)]
Stage = Literal[tuple(STAGE_LABELS)]
Decision = Literal[tuple(DECISION_LABELS)]
ApprovalState = Literal[tuple(APPROVAL_STATE_LABELS)]
DocumentType = Literal[tuple(DOCUMENT_TYPE_LABELS)]
DocumentStatus = Literal[tuple(DOCUMENT_STATUS_LABELS)]
InteractionKind = Literal[tuple(INTERACTION_KIND_LABELS)]

_INCOTERMS = frozenset(all_valid_codes(include_deprecated=True))

# What the columns hold, so a larger number answers 422 rather than failing
# at the flush: prices are NUMERIC(14,4), quantities NUMERIC(14,3).
PRICE_MAX = 1e10
QTY_MAX = 1e11
LEAD_TIME_MAX = 3650


def _text(v: str | None) -> str | None:
    """Trimmed text; empty means not given."""
    if v is None:
        return None
    v = v.strip()
    return v or None


def _incoterm(v: str | None) -> str | None:
    v = _text(v)
    if v is None:
        return None
    v = v.upper()
    if v not in _INCOTERMS:
        raise ValueError(f"Unknown Incoterm {v!r}. Use one of: {', '.join(sorted(_INCOTERMS))}.")
    return v


def _currency(v: str | None) -> str | None:
    v = _text(v)
    if v is None:
        return None
    v = v.upper()
    if len(v) != 3 or not v.isalpha():
        raise ValueError("A currency is a three-letter code, such as EUR.")
    return v


class _Body(BaseModel):
    model_config = {"extra": "forbid"}


# ── Sourcing requests ────────────────────────────────────────────────────────

class InviteIn(_Body):
    """Invite one supplier: a team supplier, a Library producer, or (for a
    company in neither) a name. A producer the team already has as a supplier
    (suppliers.producer_id) is linked to that supplier."""
    supplier_id: int | None = None
    producer_id: uuid.UUID | None = None
    name: str | None = Field(None, max_length=200)

    _t = field_validator("name")(_text)

    @model_validator(mode="after")
    def _one_of(self):
        if self.supplier_id is None and self.producer_id is None and not self.name:
            raise ValueError("Name the supplier: supplier_id, producer_id or name.")
        return self


class _RequestFields(_Body):
    product_id: uuid.UUID | None = None
    pid: str | None = Field(None, max_length=64)
    region: str | None = Field(None, max_length=20)
    grade: str | None = Field(None, max_length=200)
    quantity: float | None = Field(None, gt=0, lt=QTY_MAX)
    quantity_unit: str | None = Field(None, max_length=10)
    incoterm: str | None = None
    destination: str | None = Field(None, max_length=128)
    needed_by: date | None = None
    target_price: float | None = Field(None, gt=0, lt=PRICE_MAX)
    target_currency: str | None = None
    notes: str | None = None

    _t = field_validator("pid", "region", "grade", "quantity_unit", "destination", "notes")(_text)
    _i = field_validator("incoterm")(_incoterm)
    _c = field_validator("target_currency")(_currency)


class RequestCreate(_RequestFields):
    # Defaults to the product's name when left out.
    title: str | None = Field(None, max_length=200)
    status: RequestStatus = "draft"
    # Suppliers to invite in the same call (the "Request info, sample or
    # quote" button opens a request with that producer invited).
    suppliers: list[InviteIn] = []

    _tt = field_validator("title")(_text)


class RequestUpdate(_RequestFields):
    title: str | None = Field(None, max_length=200)
    status: RequestStatus | None = None

    _tt = field_validator("title")(_text)


class RequestSupplierUpdate(_Body):
    stage: Stage | None = None
    quote_price: float | None = Field(None, gt=0, lt=PRICE_MAX)
    quote_currency: str | None = None
    quote_unit: str | None = Field(None, max_length=10)
    quote_incoterm: str | None = None
    quote_named_place: str | None = Field(None, max_length=128)
    quote_lead_time_days: int | None = Field(None, ge=0, le=LEAD_TIME_MAX)
    quote_moq: float | None = Field(None, gt=0, lt=QTY_MAX)
    quote_valid_until: date | None = None
    delivered_price: float | None = Field(None, gt=0, lt=PRICE_MAX)
    decision: Decision | None = None
    award_share_pct: float | None = Field(None, gt=0, le=100)
    notes: str | None = None

    _t = field_validator("quote_unit", "quote_named_place", "notes")(_text)
    _i = field_validator("quote_incoterm")(_incoterm)
    _c = field_validator("quote_currency")(_currency)


# ── Supplier record ──────────────────────────────────────────────────────────

class _ApprovalFields(_Body):
    product_id: uuid.UUID | None = None
    pid: str | None = Field(None, max_length=64)
    site: str | None = Field(None, max_length=200)
    condition: str | None = None
    review_date: date | None = None
    order_cap: float | None = Field(None, gt=0, lt=QTY_MAX)
    order_cap_unit: str | None = Field(None, max_length=10)
    notes: str | None = None

    _t = field_validator("pid", "site", "condition", "order_cap_unit", "notes")(_text)


class ApprovalCreate(_ApprovalFields):
    state: ApprovalState = "not_engaged"


class ApprovalUpdate(_ApprovalFields):
    state: ApprovalState | None = None


class _DocumentFields(_Body):
    title: str | None = Field(None, max_length=200)
    reference: str | None = Field(None, max_length=500)
    issued: date | None = None
    expires: date | None = None
    requested_at: datetime | None = None

    _t = field_validator("title", "reference")(_text)


class DocumentCreate(_DocumentFields):
    doc_type: DocumentType
    status: DocumentStatus = "missing"


class DocumentUpdate(_DocumentFields):
    doc_type: DocumentType | None = None
    status: DocumentStatus | None = None


class _ContactFields(_Body):
    role: str | None = Field(None, max_length=200)
    email: str | None = Field(None, max_length=254)
    phone: str | None = Field(None, max_length=64)
    notes: str | None = None

    _t = field_validator("role", "email", "phone", "notes")(_text)


class ContactCreate(_ContactFields):
    name: str = Field(..., max_length=200)

    @field_validator("name")
    @classmethod
    def _name(cls, v: str) -> str:
        v = (v or "").strip()
        if not v:
            raise ValueError("A contact needs a name.")
        return v


class ContactUpdate(_ContactFields):
    name: str | None = Field(None, max_length=200)

    _n = field_validator("name")(_text)


class _InteractionFields(_Body):
    occurred_on: date | None = None
    follow_up: str | None = None
    due_date: date | None = None
    owner_id: uuid.UUID | None = None
    request_id: uuid.UUID | None = None

    _t = field_validator("follow_up")(_text)


class InteractionCreate(_InteractionFields):
    kind: InteractionKind
    summary: str

    @field_validator("summary")
    @classmethod
    def _summary(cls, v: str) -> str:
        v = (v or "").strip()
        if not v:
            raise ValueError("Say what happened.")
        return v


class InteractionUpdate(_InteractionFields):
    kind: InteractionKind | None = None
    summary: str | None = None
    # true closes the follow-up (done_at = now), false reopens it.
    done: bool | None = None

    _s = field_validator("summary")(_text)
