"""Company watchlist (profiles round, Phase C1): what the watchlist pages read,
worked out in one place.

    companies_out   each followed company with its kind, the team suppliers it
                    is (a Library producer the team buys from, by the rule the
                    Library's "Our supplier" uses: supplier_trust.team_producer_map),
                    the Library products it makes that the team buys (its links
                    on Library cards, the producer page's own rule, joined to
                    the team's products), its latest event and its counts
    company_detail  one company with its events, newest first, and the radar
                    signals on its team suppliers
    feed            events across every followed company, newest first, with
                    the radar signals on their team suppliers, each labelled as
                    a radar signal; events by type over the last 12 months

Rights are checked by the router: `suppliers.view` to read, and
`suppliers.edit` or `strategy.edit` to write (a strategy member follows
companies without editing suppliers). The team's products need
`products.view` and the radar's signals `indexes.view` (the right the radar's
own signal list asks for); a person without one gets the rest.
"""
from __future__ import annotations

import uuid
from collections import Counter, defaultdict
from datetime import date, datetime, timedelta, timezone

from fastapi import HTTPException
from sqlalchemy import func
from sqlalchemy.orm import Session

from app.models.dimension import normalize_value
from app.models.producer import Producer, ProducerFormula
from app.models.radar import MarketSignal
from app.models.supplier import Supplier
from app.models.user import User
from app.models.watchlist import (
    EVENT_TYPE_LABELS, KIND_LABELS, NEWS_EVENT_TYPE, WatchedCompany, WatchedCompanyEvent,
)
from app.services.permissions import has_permission, require_permission

READ = "suppliers.view"
WRITE_ANY = ("suppliers.edit", "strategy.edit")
FEED_DEFAULT = 50
FEED_MAX = 200
CHART_DAYS = 365
# An event is dated when it happened or was announced: not ahead of today
# (one day of slack for time zones).
FUTURE_SLACK_DAYS = 1
OLDEST_EVENT = date(1900, 1, 1)
RADAR_LABEL = "Radar signal"
_EPOCH = datetime(1970, 1, 1, tzinfo=timezone.utc)


# ── Small helpers ────────────────────────────────────────────────────────────

def _iso(x) -> str | None:
    return x.isoformat() if x is not None else None


def name_key(name: str) -> str:
    """The duplicate key: the rule behind Producer.normalized_name."""
    return normalize_value(name)[:200]


def _person(u: User | None) -> dict | None:
    if u is None:
        return None
    return {"id": str(u.id), "name": u.display_name or u.email}


def people_by_id(db: Session, ids) -> dict:
    ids = {i for i in ids if i}
    if not ids:
        return {}
    return {u.id: u for u in db.query(User).filter(User.id.in_(ids)).all()}


def vocabulary() -> dict:
    def rows(labels):
        return [{"code": k, "label": v} for k, v in labels.items()]
    return {
        "kinds": rows(KIND_LABELS),
        "event_types": rows(EVENT_TYPE_LABELS),
        "news_event_types": dict(NEWS_EVENT_TYPE),
    }


# ── Rights ───────────────────────────────────────────────────────────────────

def can_write(db: Session, user: User, team_id: uuid.UUID) -> bool:
    return any(has_permission(db, user, team_id, k) for k in WRITE_ANY)


def require_read(db: Session, user: User, team_id: uuid.UUID) -> None:
    require_permission(db, user, team_id, READ)


def require_write(db: Session, user: User, team_id: uuid.UUID) -> None:
    if not can_write(db, user, team_id):
        raise HTTPException(status_code=403, detail="Permission required: suppliers.edit or strategy.edit")


def rights(db: Session, user: User, team_id: uuid.UUID) -> dict:
    return {"edit": can_write(db, user, team_id)}


# ── Team-owned lookups (cross-team ids are refused, whatever RLS allows) ─────

def team_company(db: Session, team_id: uuid.UUID, company_id: uuid.UUID) -> WatchedCompany:
    c = (db.query(WatchedCompany)
         .filter(WatchedCompany.id == company_id, WatchedCompany.team_id == team_id)
         .first())
    if c is None:
        raise HTTPException(status_code=404, detail="Company not on the watchlist")
    return c


def team_event(db: Session, team_id: uuid.UUID, company_id: uuid.UUID,
               event_id: uuid.UUID) -> WatchedCompanyEvent:
    e = (db.query(WatchedCompanyEvent)
         .filter(WatchedCompanyEvent.id == event_id, WatchedCompanyEvent.team_id == team_id,
                 WatchedCompanyEvent.company_id == company_id)
         .first())
    if e is None:
        raise HTTPException(status_code=404, detail="Event not found")
    return e


def library_producer(db: Session, producer_id: uuid.UUID) -> Producer:
    """A Library producer that is one company (a group of unnamed makers is
    not something to follow)."""
    p = db.get(Producer, producer_id)
    if p is None:
        raise HTTPException(status_code=422, detail="No Library producer has this id.")
    if p.is_bucket:
        raise HTTPException(status_code=422,
                            detail="This is a group of producers, not one company, so it can't be followed.")
    return p


def check_duplicate(db: Session, team_id: uuid.UUID, *, producer_id: uuid.UUID | None,
                    key: str, skip: uuid.UUID | None = None) -> None:
    """One company per Library producer and per name (case and spacing aside)."""
    q = db.query(WatchedCompany).filter(WatchedCompany.team_id == team_id)
    if skip is not None:
        q = q.filter(WatchedCompany.id != skip)
    if producer_id is not None:
        hit = q.filter(WatchedCompany.producer_id == producer_id).first()
        if hit is not None:
            raise HTTPException(status_code=409, detail=f"{hit.name} is already on the watchlist.")
    hit = q.filter(WatchedCompany.name_key == key).first()
    if hit is not None:
        raise HTTPException(status_code=409, detail=f"{hit.name} is already on the watchlist.")


def check_event_date(d: date, today: date | None = None) -> None:
    today = today or date.today()
    if d > today + timedelta(days=FUTURE_SLACK_DAYS):
        raise HTTPException(status_code=422, detail="An event date can't be in the future.")
    if d < OLDEST_EVENT:
        raise HTTPException(status_code=422, detail="An event date can't be before 1900.")


# ── What a company carries ───────────────────────────────────────────────────

def linked_suppliers(db: Session, team_id: uuid.UUID, producer_ids) -> dict[uuid.UUID, list[dict]]:
    """producer id → the team suppliers that are that producer (stored link,
    then name: supplier_trust.team_producer_map, the Library's own rule)."""
    producer_ids = {p for p in producer_ids if p}
    if not producer_ids:
        return {}
    from app.services.supplier_trust import team_producer_map
    by_producer: dict[uuid.UUID, list[int]] = defaultdict(list)
    for supplier_id, producer_id in team_producer_map(db, team_id).items():
        if producer_id in producer_ids:
            by_producer[producer_id].append(supplier_id)
    ids = [s for ids in by_producer.values() for s in ids]
    if not ids:
        return {}
    names = dict(db.query(Supplier.id, Supplier.name)
                 .filter(Supplier.team_id == team_id, Supplier.id.in_(ids)).all())
    out: dict[uuid.UUID, list[dict]] = {}
    for producer_id, sids in by_producer.items():
        rows = [{"id": s, "name": names[s]} for s in sorted(sids) if s in names]
        if rows:
            out[producer_id] = sorted(rows, key=lambda r: (r["name"] or "").casefold())
    return out


def _team_products_by_pid(db: Session, team_id: uuid.UUID) -> dict[str, list[dict]]:
    """Library product code → the team's products that stand for it (the
    template a product is linked to, else its first cost model's:
    strategy.team_portfolio, the rule every portfolio page uses)."""
    from app.services.strategy import team_portfolio
    out: dict[str, list[dict]] = defaultdict(list)
    for tp in team_portfolio(db, team_id):
        if tp.pid:
            out[tp.pid].append({"id": str(tp.product.id), "name": tp.product.name})
    return dict(out)


def products_made(db: Session, team_id: uuid.UUID, producer_ids) -> dict[uuid.UUID, list[dict]]:
    """producer id → the Library products it makes that the team buys.

    The producer page's rule (intel_reference.get_supplier): its links on
    Library cards, every role, counted makers first; one entry per product
    (a producer is often linked once per region)."""
    producer_ids = {p for p in producer_ids if p}
    if not producer_ids:
        return {}
    team_pids = _team_products_by_pid(db, team_id)
    if not team_pids:
        return {}
    from app.services.intel_reference import get_snapshot
    snap = get_snapshot(db)
    links = (db.query(ProducerFormula.producer_id, ProducerFormula.subject_code,
                      ProducerFormula.role, ProducerFormula.counts_toward_floor)
             .filter(ProducerFormula.producer_id.in_(producer_ids),
                     ProducerFormula.subject_code.in_(list(team_pids)))
             .all())
    acc: dict[uuid.UUID, dict[str, dict]] = defaultdict(dict)
    for producer_id, code, role, counts in links:
        t = snap.templates.get(code)
        if t is None or not t.visible:
            continue
        row = acc[producer_id].setdefault(code, {
            "pid": code, "name": t.name, "team_products": team_pids[code],
            "counted": False, "distributor_only": True,
        })
        row["counted"] = row["counted"] or bool(counts)
        row["distributor_only"] = row["distributor_only"] and role == "distributor"
    return {pid: sorted(rows.values(), key=lambda r: (not r["counted"], r["distributor_only"],
                                                       r["name"].casefold(), r["pid"]))
            for pid, rows in acc.items()}


def _latest_events(db: Session, team_id: uuid.UUID, company_ids) -> dict[uuid.UUID, WatchedCompanyEvent]:
    if not company_ids:
        return {}
    rows = (db.query(WatchedCompanyEvent)
            .filter(WatchedCompanyEvent.team_id == team_id,
                    WatchedCompanyEvent.company_id.in_(company_ids))
            .distinct(WatchedCompanyEvent.company_id)
            .order_by(WatchedCompanyEvent.company_id, WatchedCompanyEvent.event_date.desc(),
                      WatchedCompanyEvent.created_at.desc(), WatchedCompanyEvent.id)
            .all())
    return {e.company_id: e for e in rows}


def _event_counts(db: Session, team_id: uuid.UUID, company_ids, since: date) -> dict[uuid.UUID, tuple[int, int]]:
    """company id → (all events, events since `since`)."""
    if not company_ids:
        return {}
    rows = (db.query(WatchedCompanyEvent.company_id, func.count(WatchedCompanyEvent.id),
                     func.count(WatchedCompanyEvent.id).filter(WatchedCompanyEvent.event_date >= since))
            .filter(WatchedCompanyEvent.team_id == team_id,
                    WatchedCompanyEvent.company_id.in_(company_ids))
            .group_by(WatchedCompanyEvent.company_id)
            .all())
    return {cid: (int(n), int(recent)) for cid, n, recent in rows}


def _signals_query(db: Session, team_id: uuid.UUID, supplier_ids, today: date):
    """Radar signals on these team suppliers that the team may see (its own
    and the platform's, never another team's: the filter is explicit, not
    left to RLS, which shows a member of two teams both) and dated by today."""
    return (db.query(MarketSignal)
            .filter((MarketSignal.team_id == team_id) | (MarketSignal.team_id.is_(None)))
            .filter(MarketSignal.supplier_id.in_(list(supplier_ids)),
                    MarketSignal.as_of_date <= today))


def _radar_counts(db: Session, team_id: uuid.UUID, supplier_ids, today: date) -> Counter:
    if not supplier_ids:
        return Counter()
    rows = (_signals_query(db, team_id, supplier_ids, today)
            .with_entities(MarketSignal.supplier_id, func.count(MarketSignal.id))
            .group_by(MarketSignal.supplier_id).all())
    return Counter({sid: int(n) for sid, n in rows})


def event_out(e: WatchedCompanyEvent, company: WatchedCompany, people: dict) -> dict:
    return {
        "source": "watchlist",
        "id": str(e.id),
        "company_id": str(company.id),
        "company_name": company.name,
        "company_kind": company.kind,
        "event_date": _iso(e.event_date),
        "event_type": e.event_type,
        "type_label": EVENT_TYPE_LABELS.get(e.event_type, e.event_type),
        "headline": e.headline,
        "source_url": e.source_url,
        "notes": e.notes,
        "created_by": _person(people.get(e.created_by)),
        "created_at": _iso(e.created_at),
    }


def signal_out(s: MarketSignal, company: WatchedCompany, supplier: dict | None) -> dict:
    from app.services.market_events import TYPE_LABEL
    return {
        "source": "radar",
        "source_label": RADAR_LABEL,
        "id": str(s.id),
        "company_id": str(company.id),
        "company_name": company.name,
        "company_kind": company.kind,
        "supplier": supplier,
        "event_date": _iso(s.as_of_date),
        "event_type": s.signal_type,
        "type_label": TYPE_LABEL.get(s.signal_type, s.signal_type),
        "headline": s.headline,
        "source_url": s.source_url,
        "region": s.region,
        "created_at": _iso(s.created_at),
    }


def _company_base(c: WatchedCompany, people: dict) -> dict:
    return {
        "id": str(c.id),
        "name": c.name,
        "kind": c.kind,
        "kind_label": KIND_LABELS.get(c.kind, c.kind),
        "producer_id": str(c.producer_id) if c.producer_id else None,
        "website": c.website,
        "notes": c.notes,
        "created_by": _person(people.get(c.created_by)),
        "created_at": _iso(c.created_at),
        "updated_at": _iso(c.updated_at),
    }


def _kind_order(kind: str) -> int:
    order = list(KIND_LABELS)
    return order.index(kind) if kind in order else len(order)


def companies_out(db: Session, user: User, team_id: uuid.UUID, companies: list[WatchedCompany],
                  *, enrich: bool = True, today: date | None = None) -> list[dict]:
    """Each company with its latest event and counts; with `enrich`, also the
    team suppliers it is and the Library products it makes that the team buys.
    A bounded number of queries whatever the number of companies."""
    today = today or date.today()
    ids = [c.id for c in companies]
    producer_ids = {c.producer_id for c in companies if c.producer_id}
    latest = _latest_events(db, team_id, ids)
    counts = _event_counts(db, team_id, ids, today - timedelta(days=CHART_DAYS))
    people = people_by_id(db, [c.created_by for c in companies]
                     + [e.created_by for e in latest.values()])

    suppliers: dict = {}
    products: dict = {}
    products_shown = enrich and has_permission(db, user, team_id, "products.view")
    radar_shown = enrich and has_permission(db, user, team_id, "indexes.view")
    if enrich:
        suppliers = linked_suppliers(db, team_id, producer_ids)
    if products_shown:
        products = products_made(db, team_id, producer_ids)
    radar = (_radar_counts(db, team_id, {s["id"] for rows in suppliers.values() for s in rows}, today)
             if radar_shown else Counter())

    out = []
    for c in companies:
        sup = suppliers.get(c.producer_id, []) if c.producer_id else []
        n, recent = counts.get(c.id, (0, 0))
        e = latest.get(c.id)
        row = {
            **_company_base(c, people),
            "latest_event": event_out(e, c, people) if e is not None else None,
            "counts": {"events": n, "events_12m": recent,
                       "radar_signals": sum(radar.get(s["id"], 0) for s in sup) if radar_shown else None},
        }
        if enrich:
            row["suppliers"] = sup
            row["products"] = products.get(c.producer_id, []) if (products_shown and c.producer_id) else []
        out.append(row)
    out.sort(key=lambda r: (_kind_order(r["kind"]),
                            -(date.fromisoformat(r["latest_event"]["event_date"]).toordinal()
                              if r["latest_event"] else 0),
                            r["name"].casefold()))
    return out


def list_companies(db: Session, user: User, team_id: uuid.UUID, *,
                   producer_id: uuid.UUID | None = None) -> list[dict]:
    q = db.query(WatchedCompany).filter(WatchedCompany.team_id == team_id)
    if producer_id is not None:
        q = q.filter(WatchedCompany.producer_id == producer_id)
    return companies_out(db, user, team_id, q.all(), enrich=producer_id is None)


def company_detail(db: Session, user: User, team_id: uuid.UUID, company: WatchedCompany,
                   today: date | None = None) -> dict:
    """One company as the list shows it, with its events (newest first) and
    the radar signals on its team suppliers."""
    today = today or date.today()
    row = companies_out(db, user, team_id, [company], today=today)[0]
    events = (db.query(WatchedCompanyEvent)
              .filter(WatchedCompanyEvent.team_id == team_id, WatchedCompanyEvent.company_id == company.id)
              .order_by(WatchedCompanyEvent.event_date.desc(), WatchedCompanyEvent.created_at.desc())
              .all())
    people = people_by_id(db, [e.created_by for e in events])
    signals = []
    if has_permission(db, user, team_id, "indexes.view") and row.get("suppliers"):
        by_id = {s["id"]: s for s in row["suppliers"]}
        signals = [signal_out(s, company, by_id.get(s.supplier_id))
                   for s in _signals_query(db, team_id, by_id, today)
                   .order_by(MarketSignal.as_of_date.desc(), MarketSignal.created_at.desc()).all()]
    return {**row, "events": [event_out(e, company, people) for e in events], "radar_signals": signals,
            "radar_shown": has_permission(db, user, team_id, "indexes.view")}


def _by_type(db: Session, team_id: uuid.UUID, since: date) -> list[dict]:
    rows = dict(db.query(WatchedCompanyEvent.event_type, func.count(WatchedCompanyEvent.id))
                .filter(WatchedCompanyEvent.team_id == team_id, WatchedCompanyEvent.event_date >= since)
                .group_by(WatchedCompanyEvent.event_type).all())
    return [{"code": k, "label": v, "count": int(rows.get(k, 0))} for k, v in EVENT_TYPE_LABELS.items()]


def feed(db: Session, user: User, team_id: uuid.UUID, *, limit: int = FEED_DEFAULT,
         include_radar: bool = True, today: date | None = None) -> dict:
    """Events across every followed company, newest first (event date, then
    when it was recorded), with the radar signals on their team suppliers
    labelled as such; the company count; events by type over 12 months."""
    today = today or date.today()
    companies = {c.id: c for c in db.query(WatchedCompany).filter(WatchedCompany.team_id == team_id).all()}
    events = (db.query(WatchedCompanyEvent)
              .filter(WatchedCompanyEvent.team_id == team_id)
              .order_by(WatchedCompanyEvent.event_date.desc(), WatchedCompanyEvent.created_at.desc(),
                        WatchedCompanyEvent.id)
              .limit(limit).all())
    people = people_by_id(db, [e.created_by for e in events])
    # (date, recorded, item): sorted on the values, not on their text.
    rows = [(e.event_date, e.created_at, event_out(e, companies[e.company_id], people))
            for e in events if e.company_id in companies]

    radar_shown = include_radar and has_permission(db, user, team_id, "indexes.view")
    if radar_shown:
        followed = {c.producer_id: c for c in companies.values() if c.producer_id}
        suppliers = linked_suppliers(db, team_id, followed)
        company_of: dict[int, tuple[WatchedCompany, dict]] = {}
        for producer_id, sups in suppliers.items():
            for sup in sups:
                company_of[sup["id"]] = (followed[producer_id], sup)
        if company_of:
            for s in (_signals_query(db, team_id, company_of, today)
                      .order_by(MarketSignal.as_of_date.desc(), MarketSignal.created_at.desc())
                      .limit(limit).all()):
                company, sup = company_of[s.supplier_id]
                rows.append((s.as_of_date, s.created_at, signal_out(s, company, sup)))

    rows.sort(key=lambda r: (r[0], r[1] or _EPOCH), reverse=True)
    since = today - timedelta(days=CHART_DAYS)
    return {
        "items": [r[2] for r in rows[:limit]],
        "company_count": len(companies),
        "radar_shown": radar_shown,
        "by_type_12m": _by_type(db, team_id, since),
        "since": since.isoformat(),
        "today": today.isoformat(),
    }


def json_safe(d: dict) -> dict:
    def js(v):
        if isinstance(v, (date, datetime)):
            return v.isoformat()
        if isinstance(v, uuid.UUID):
            return str(v)
        return v
    return {k: js(v) for k, v in d.items()}
