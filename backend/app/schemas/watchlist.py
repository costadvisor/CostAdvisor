"""Request bodies for the company watchlist.

Codes are checked here (a wrong one answers 422 with the allowed values);
rules that need the database (duplicates, team ownership) are checked in the
router. Update bodies are partial: only the fields sent change, and a field
sent as null is cleared (the router refuses null on the required ones).
"""
from __future__ import annotations

import uuid
from datetime import date
from typing import Literal
from urllib.parse import urlsplit

from pydantic import BaseModel, Field, field_validator, model_validator

from app.models.watchlist import EVENT_TYPE_LABELS, KIND_LABELS

Kind = Literal[tuple(KIND_LABELS)]
EventType = Literal[tuple(EVENT_TYPE_LABELS)]


def _text(v: str | None) -> str | None:
    """Trimmed text; empty means not given."""
    if v is None:
        return None
    v = v.strip()
    return v or None


def _link(v: str | None) -> str | None:
    """A web address (http or https, with a host), or nothing."""
    v = _text(v)
    if v is None:
        return None
    if any(c.isspace() for c in v):
        raise ValueError("A link can't contain spaces.")
    parts = urlsplit(v)
    if parts.scheme.lower() not in ("http", "https") or not parts.netloc:
        raise ValueError("A link starts with http:// or https://.")
    return v


class _Body(BaseModel):
    model_config = {"extra": "forbid"}


# ── Companies ────────────────────────────────────────────────────────────────

class CompanyCreate(_Body):
    """Follow a Library producer (`producer_id`; its name is the Library's)
    or a company by name (a startup, a peer). `kind` defaults to producer for
    a Library producer and must be given for a company added by name."""
    producer_id: uuid.UUID | None = None
    name: str | None = Field(None, max_length=200)
    kind: Kind | None = None
    website: str | None = Field(None, max_length=500)
    notes: str | None = None

    _t = field_validator("name", "notes")(_text)
    _w = field_validator("website")(_link)

    @model_validator(mode="after")
    def _one_of(self):
        if self.producer_id is None and not self.name:
            raise ValueError("Name the company: producer_id or name.")
        if self.producer_id is None and self.kind is None:
            raise ValueError("Say what kind of company it is: producer, competitor, startup or other.")
        return self


class CompanyUpdate(_Body):
    name: str | None = Field(None, max_length=200)
    kind: Kind | None = None
    website: str | None = Field(None, max_length=500)
    notes: str | None = None

    _t = field_validator("name", "notes")(_text)
    _w = field_validator("website")(_link)


# ── Events ───────────────────────────────────────────────────────────────────

class _EventFields(_Body):
    source_url: str | None = Field(None, max_length=1000)
    notes: str | None = None

    _t = field_validator("notes")(_text)
    _u = field_validator("source_url")(_link)


class EventCreate(_EventFields):
    event_date: date
    event_type: EventType
    headline: str = Field(..., max_length=300)

    @field_validator("headline")
    @classmethod
    def _headline(cls, v: str) -> str:
        v = " ".join((v or "").split())
        if not v:
            raise ValueError("An event needs a headline.")
        return v


class EventUpdate(_EventFields):
    event_date: date | None = None
    event_type: EventType | None = None
    headline: str | None = Field(None, max_length=300)

    @field_validator("headline")
    @classmethod
    def _headline(cls, v: str | None) -> str | None:
        if v is None:
            return None
        return " ".join(v.split()) or None
