"""Market events on a team's products (profiles round, Phase A, Dec 2026).

GET /api/journeys/home/events?team_id=&since= feeds one panel, shared by the
Category management and Portfolio strategy homes: the radar's market signals
the team may see, each with the team's supply lines it touches and one next
step.

    source       radar market signals (models/radar.MarketSignal): the team's
                 own and the platform feed (team_id NULL), never another
                 team's private ones; live today (not expired) and dated in
                 the last `days` days
    lines        the team's supply lines a signal touches, by the radar's own
                 rule (trigger_radar._market_signal_feed): by supplier when the
                 signal names one, otherwise by the cost index it names, on the
                 line's effective cost lines (trigger_radar.team_coverage)
    lanes        supply (disruption, capacity), regulation (policy, tariff),
                 producers (supplier announcement), innovation (technology),
                 other
    next step    a touched line above the team's threshold opens its
                 negotiation brief; otherwise the first touched line's product
                 page; a signal touching no line opens the radar in Monitor.
                 "Above the threshold" is the one needs-an-answer rule
                 (routers.portfolio.needs_answer: past the threshold and not
                 Agreed), the rule the homes list as "Above threshold".

Nothing here writes. Rights: costing.view, the gate on the Price review home
and on the radar's windows, which carry the same signals.
"""
from __future__ import annotations

import uuid
from collections import Counter
from datetime import date, datetime, timedelta, timezone

from sqlalchemy.orm import Session, joinedload

from app.models.cost_model import CostModel
from app.models.radar import MarketSignal
from app.models.user import User
from app.services.permissions import require_permission

DEFAULT_DAYS = 120
LINES_SHOWN = 5
BODY_CHARS = 240
# Only the needs-an-answer flag is read from the portfolio summary; the
# currency sets how its totals are added up, which this panel does not show.
REPORTING_CCY = "EUR"
RADAR_HREF = "/monitor#radar"

# The words RadarView's signal form uses, so a type reads the same everywhere.
TYPE_LABEL = {
    "supplier_announcement": "Supplier announcement",
    "disruption": "Disruption / force majeure",
    "policy": "Regulation or policy",
    "tariff": "Tariff or trade measure",
    "capacity": "Capacity change",
    "technology": "Innovation or technology",
    "other": "Other",
}

TYPE_LANE = {
    "disruption": "supply",
    "capacity": "supply",
    "policy": "regulation",
    "tariff": "regulation",
    "supplier_announcement": "producers",
    "technology": "innovation",
}

LANES = (
    ("supply", "Supply and capacity"),
    ("regulation", "Regulation and tariffs"),
    ("producers", "Producers"),
    ("innovation", "Innovation"),
    ("other", "Other"),
)


def lane_of(signal_type: str | None) -> str:
    return TYPE_LANE.get(signal_type or "", "other")


def _short(text: str | None, n: int = BODY_CHARS) -> str | None:
    """The body on one line, cut at a word boundary when it runs long."""
    if not text:
        return None
    flat = " ".join(text.split())
    if len(flat) <= n:
        return flat
    cut = flat[:n].rsplit(" ", 1)[0].rstrip(",;:.-")
    return f"{cut}…"


def _utc(dt: datetime | None) -> datetime | None:
    if dt is None:
        return None
    return dt.replace(tzinfo=timezone.utc) if dt.tzinfo is None else dt


def _signals(db: Session, team_id: uuid.UUID, today: date, days: int) -> list[MarketSignal]:
    """Signals this team may see, live today and dated within `days`.

    The team filter is explicit, not left to row-level security: a person in
    two teams may read both teams' signals, and this panel is about one."""
    oldest = today - timedelta(days=days)
    rows = (
        db.query(MarketSignal)
        .filter((MarketSignal.team_id == team_id) | (MarketSignal.team_id.is_(None)))
        .filter(MarketSignal.as_of_date <= today, MarketSignal.as_of_date >= oldest)
        .order_by(MarketSignal.as_of_date.desc(), MarketSignal.created_at.desc())
        .all()
    )
    return [s for s in rows if s.is_live(today)]


def _touched(db: Session, team_id: uuid.UUID, signals: list[MarketSignal]) -> dict[uuid.UUID, list[uuid.UUID]]:
    """The team's cost models each signal touches.

    The radar's own rule, as trigger_radar._market_signal_feed applies it: a
    signal naming a supplier touches the team's lines with that supplier (and
    only those, even if it also names an index); otherwise a signal naming an
    index touches every line with an effective cost line on that index. The
    effective lines come from trigger_radar.team_coverage, the radar's own
    read, and are only worked out when some signal is matched by index."""
    supplier_ids = {s.supplier_id for s in signals if s.supplier_id}
    by_supplier: dict[int, list[uuid.UUID]] = {}
    if supplier_ids:
        rows = (
            db.query(CostModel.id, CostModel.supplier_id)
            .filter(CostModel.team_id == team_id, CostModel.supplier_id.in_(supplier_ids))
            .all()
        )
        for cm_id, sup_id in rows:
            by_supplier.setdefault(sup_id, []).append(cm_id)

    by_series: dict[int, list[uuid.UUID]] = {}
    if any(s.commodity_id and not s.supplier_id for s in signals):
        from app.services.trigger_radar import team_coverage
        for cov in team_coverage(db, team_id):
            for cid in {ln.commodity_id for ln in cov.lines if ln.commodity_id}:
                by_series.setdefault(cid, []).append(cov.cost_model_id)

    out: dict[uuid.UUID, list[uuid.UUID]] = {}
    for s in signals:
        if s.supplier_id:
            out[s.id] = list(by_supplier.get(s.supplier_id, []))
        elif s.commodity_id:
            out[s.id] = list(by_series.get(s.commodity_id, []))
        else:
            out[s.id] = []
    return out


def _lines(db: Session, team_id: uuid.UUID, cm_ids: set[uuid.UUID]) -> dict[uuid.UUID, dict]:
    """Each touched line: product, supplier, site, and whether it is above the
    team's threshold (the portfolio summary's needs_answer). A line with no
    formula is not in the summary and counts as not above."""
    if not cm_ids:
        return {}
    from app.routers.portfolio import _portfolio_summary
    from app.services.data_resolver import index_lookup_cache

    models = (
        db.query(CostModel)
        .options(joinedload(CostModel.product), joinedload(CostModel.supplier))
        .filter(CostModel.team_id == team_id, CostModel.id.in_(list(cm_ids)))
        .all()
    )
    with index_lookup_cache():
        summary = _portfolio_summary(db, team_id, REPORTING_CCY)
    above = {s.cost_model_id: s.needs_answer for s in summary.models}
    return {
        cm.id: {
            "cost_model_id": str(cm.id),
            "product": cm.product.name if cm.product else None,
            "supplier": cm.supplier.name if cm.supplier else None,
            "site": cm.destination_country,
            "above_threshold": bool(above.get(cm.id, False)),
        }
        for cm in models
    }


def _next(lines: list[dict]) -> dict:
    """One next step, from the first touched line (above-threshold lines first)."""
    if not lines:
        return {"kind": "radar", "label": "Open the radar", "to": RADAR_HREF}
    first = lines[0]
    if first["above_threshold"]:
        return {"kind": "brief", "label": "Negotiation brief",
                "to": f"/negotiate/{first['cost_model_id']}"}
    return {"kind": "product", "label": "Product page", "to": f"/portfolio/{first['cost_model_id']}"}


def market_events(db: Session, user: User, team_id: uuid.UUID, since: datetime | None = None,
                  days: int = DEFAULT_DAYS, today: date | None = None) -> dict:
    require_permission(db, user, team_id, "costing.view")
    today = today or datetime.now(timezone.utc).date()
    since = _utc(since)

    signals = _signals(db, team_id, today, days)
    touched = _touched(db, team_id, signals)
    line_of = _lines(db, team_id, {cm for ids in touched.values() for cm in ids})

    items = []
    for s in signals:
        lines = [line_of[cm] for cm in touched.get(s.id, []) if cm in line_of]
        lines.sort(key=lambda ln: (not ln["above_threshold"], ln["product"] or "",
                                   ln["supplier"] or "", ln["site"] or ""))
        created = _utc(s.created_at)
        lane = lane_of(s.signal_type)
        items.append({
            "id": str(s.id),
            "signal_type": s.signal_type,
            "type_label": TYPE_LABEL.get(s.signal_type, s.signal_type),
            "lane": lane,
            "headline": s.headline,
            "body": _short(s.body),
            "as_of_date": s.as_of_date.isoformat(),
            "as_of_inferred": bool(s.as_of_inferred),
            "expires_at": s.expires_at.isoformat() if s.expires_at else None,
            "region": s.region,
            "origin": s.origin,
            "platform": s.team_id is None,
            "source_url": s.source_url,
            "created_at": created.isoformat() if created else None,
            "is_new": (created is not None and created > since) if since else None,
            "lines": [dict(ln) for ln in lines[:LINES_SHOWN]],
            "lines_total": len(lines),
            "next": _next(lines),
        })

    per_lane = Counter(it["lane"] for it in items)
    return {
        "team_id": str(team_id),
        "as_of": today.isoformat(),
        "days": days,
        "since": since.isoformat() if since else None,
        "total": len(items),
        "new_since": sum(1 for it in items if it["is_new"]) if since else None,
        "counts": {key: per_lane.get(key, 0) for key, _ in LANES},
        "lanes": [{"key": key, "label": label} for key, label in LANES],
        "items": items,
    }
