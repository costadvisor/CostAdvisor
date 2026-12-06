"""Company watchlist (profiles round, Phase C1): `/api/watchlist`.

    GET    /vocabulary                                  kinds and event types with their labels
    GET    /feed?team_id[&limit&include_radar]          events across followed companies, newest first,
                                                        with radar signals on their team suppliers
    GET    ?team_id[&producer_id]                       the followed companies (one Library producer's
                                                        row with producer_id, for the Follow control)
    POST   ?team_id                                     follow a Library producer, or a company by name
    GET    /{company_id}?team_id                        one company: events and radar signals
    PATCH  /{company_id}?team_id                        name, kind, website, notes
    DELETE /{company_id}?team_id                        stop following (its events go with it)
    GET    /{company_id}/events?team_id
    POST   /{company_id}/events?team_id                 record an event
    PATCH  /{company_id}/events/{event_id}?team_id
    DELETE /{company_id}/events/{event_id}?team_id

Rights: `suppliers.view` to read; `suppliers.edit` or `strategy.edit` to
write (a strategy member follows companies without editing suppliers). Super
admins pass, as everywhere. Every id is checked against `team_id`, so an id
from another team answers 404 even for someone who belongs to both. Answers
to writes are built before the commit: the RLS settings last one transaction.
"""
from __future__ import annotations

import uuid

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.database import get_db
from app.models.user import User
from app.models.watchlist import WatchedCompany, WatchedCompanyEvent
from app.routers.auth import get_current_user
from app.schemas.watchlist import CompanyCreate, CompanyUpdate, EventCreate, EventUpdate
from app.services import watchlist as svc
from app.services.audit import log_event

router = APIRouter()

_COMPANY_REQUIRED = ("name", "kind")
_EVENT_REQUIRED = ("event_date", "event_type", "headline")


def _no_null(changes: dict, fields) -> None:
    for k in fields:
        if k in changes and changes[k] is None:
            raise HTTPException(status_code=422, detail=f"{k} can't be empty.")


def _insert(db: Session, obj, duplicate: str) -> None:
    """Insert inside a SAVEPOINT: a unique clash (two Follow clicks at once)
    answers 409, and the request's transaction and RLS settings carry on."""
    try:
        with db.begin_nested():
            db.add(obj)
            db.flush()
    except IntegrityError:
        raise HTTPException(status_code=409, detail=duplicate)


def _company_then_commit(db: Session, user: User, team_id: uuid.UUID, company: WatchedCompany) -> dict:
    db.flush()
    db.refresh(company)
    out = {**svc.company_detail(db, user, team_id, company), "rights": svc.rights(db, user, team_id)}
    db.commit()
    return out


def _event_then_commit(db: Session, company: WatchedCompany, event: WatchedCompanyEvent) -> dict:
    db.flush()
    db.refresh(event)
    out = svc.event_out(event, company, svc.people_by_id(db, [event.created_by]))
    db.commit()
    return out


# ── Vocabulary and feed (before /{company_id}) ───────────────────────────────

@router.get("/vocabulary")
def vocabulary(current_user: User = Depends(get_current_user)):
    return svc.vocabulary()


@router.get("/feed")
def feed(
    team_id: uuid.UUID,
    limit: int = Query(svc.FEED_DEFAULT, ge=1, le=svc.FEED_MAX),
    include_radar: bool = True,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    svc.require_read(db, current_user, team_id)
    return {**svc.feed(db, current_user, team_id, limit=limit, include_radar=include_radar),
            "rights": svc.rights(db, current_user, team_id)}


# ── Companies ────────────────────────────────────────────────────────────────

@router.get("")
def list_companies(
    team_id: uuid.UUID,
    producer_id: uuid.UUID | None = None,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    svc.require_read(db, current_user, team_id)
    return {"companies": svc.list_companies(db, current_user, team_id, producer_id=producer_id),
            "rights": svc.rights(db, current_user, team_id)}


@router.post("", status_code=201)
def add_company(
    team_id: uuid.UUID,
    data: CompanyCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    svc.require_write(db, current_user, team_id)
    name, kind = data.name, data.kind
    if data.producer_id is not None:
        producer = svc.library_producer(db, data.producer_id)
        # The Library's name, so the row reads like the producer page.
        name = producer.name
        kind = kind or "producer"
    key = svc.name_key(name)
    svc.check_duplicate(db, team_id, producer_id=data.producer_id, key=key)
    company = WatchedCompany(team_id=team_id, producer_id=data.producer_id, name=name[:200], name_key=key,
                             kind=kind, website=data.website, notes=data.notes, created_by=current_user.id)
    _insert(db, company, f"{name} is already on the watchlist.")
    log_event(db, team_id, current_user.id, "follow", "watched_company", str(company.id),
              new_value=svc.json_safe({"name": company.name, "kind": company.kind,
                                       "producer_id": company.producer_id}))
    return _company_then_commit(db, current_user, team_id, company)


@router.get("/{company_id}")
def get_company(
    company_id: uuid.UUID,
    team_id: uuid.UUID,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    svc.require_read(db, current_user, team_id)
    company = svc.team_company(db, team_id, company_id)
    return {**svc.company_detail(db, current_user, team_id, company),
            "rights": svc.rights(db, current_user, team_id)}


@router.patch("/{company_id}")
def update_company(
    company_id: uuid.UUID,
    team_id: uuid.UUID,
    data: CompanyUpdate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    svc.require_write(db, current_user, team_id)
    company = svc.team_company(db, team_id, company_id)
    changes = data.model_dump(exclude_unset=True)
    _no_null(changes, _COMPANY_REQUIRED)
    if "name" in changes:
        key = svc.name_key(changes["name"])
        svc.check_duplicate(db, team_id, producer_id=None, key=key, skip=company.id)
        company.name_key = key
    for k, v in changes.items():
        setattr(company, k, v)
    try:
        with db.begin_nested():
            db.flush()
    except IntegrityError:
        raise HTTPException(status_code=409, detail=f"{company.name} is already on the watchlist.")
    return _company_then_commit(db, current_user, team_id, company)


@router.delete("/{company_id}")
def remove_company(
    company_id: uuid.UUID,
    team_id: uuid.UUID,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Stop following a company. Its events are deleted with it."""
    svc.require_write(db, current_user, team_id)
    company = svc.team_company(db, team_id, company_id)
    n_events = (db.query(WatchedCompanyEvent)
                .filter(WatchedCompanyEvent.team_id == team_id, WatchedCompanyEvent.company_id == company.id)
                .count())
    log_event(db, team_id, current_user.id, "unfollow", "watched_company", str(company.id),
              previous_value=svc.json_safe({"name": company.name, "kind": company.kind,
                                            "producer_id": company.producer_id, "events": n_events}))
    db.delete(company)
    db.commit()
    return {"status": "deleted", "events_deleted": n_events}


# ── Events ───────────────────────────────────────────────────────────────────

@router.get("/{company_id}/events")
def list_events(
    company_id: uuid.UUID,
    team_id: uuid.UUID,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    svc.require_read(db, current_user, team_id)
    company = svc.team_company(db, team_id, company_id)
    detail = svc.company_detail(db, current_user, team_id, company)
    return {"events": detail["events"], "radar_signals": detail["radar_signals"]}


@router.post("/{company_id}/events", status_code=201)
def record_event(
    company_id: uuid.UUID,
    team_id: uuid.UUID,
    data: EventCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    svc.require_write(db, current_user, team_id)
    company = svc.team_company(db, team_id, company_id)
    svc.check_event_date(data.event_date)
    event = WatchedCompanyEvent(team_id=team_id, company_id=company.id, created_by=current_user.id,
                                **data.model_dump())
    db.add(event)
    return _event_then_commit(db, company, event)


@router.patch("/{company_id}/events/{event_id}")
def update_event(
    company_id: uuid.UUID,
    event_id: uuid.UUID,
    team_id: uuid.UUID,
    data: EventUpdate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    svc.require_write(db, current_user, team_id)
    company = svc.team_company(db, team_id, company_id)
    event = svc.team_event(db, team_id, company.id, event_id)
    changes = data.model_dump(exclude_unset=True)
    _no_null(changes, _EVENT_REQUIRED)
    if "event_date" in changes:
        svc.check_event_date(changes["event_date"])
    for k, v in changes.items():
        setattr(event, k, v)
    return _event_then_commit(db, company, event)


@router.delete("/{company_id}/events/{event_id}")
def delete_event(
    company_id: uuid.UUID,
    event_id: uuid.UUID,
    team_id: uuid.UUID,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    svc.require_write(db, current_user, team_id)
    company = svc.team_company(db, team_id, company_id)
    event = svc.team_event(db, team_id, company.id, event_id)
    log_event(db, team_id, current_user.id, "delete", "watched_company_event", str(event.id),
              previous_value=svc.json_safe({"company_id": company.id, "event_date": event.event_date,
                                            "event_type": event.event_type, "headline": event.headline}))
    db.delete(event)
    db.commit()
    return {"status": "deleted"}
