"""One index, its own page (consolidation C5): GET /api/indexes/{id}/page.

Assembles, in one read, what a buyer needs to judge one price index:

    measures    what it measures: unit or index base, currency, region, frequency
    series      the numbers for the chart: actual months (or quarters) solid,
                Laurent's forecast months dashed
    health      current or late, from the one series-health rule (series_health)
    move        the latest move, from the one "index moved" rule
                (trigger_radar.index_move), with the team's threshold when a
                team is given
    outlook     Laurent's forecast when his record has one (`source: library`,
                shown as the Library forecast), else our stored projection
                (`source: app`), else nothing (`source: null`)
                (index_projection.latest_projection)
    source      who publishes the numbers ("Source not recorded yet" when
                blank) and the link to the source
    team        which of the team's products use it (each opens /portfolio/:id)
                and whether the viewer already gets an alert when it moves

Nothing here is a second engine: every figure comes from the module named
beside it. Every index is platform data, so the page shows without a team;
only the `team` block needs one, and it checks the viewer's own rights
(costing.view) rather than failing the page. Nothing here writes.
"""
from __future__ import annotations

import uuid

from sqlalchemy.orm import Session

from app.models.index_data import CommodityIndex, IndexValue
from app.models.index_layer import IndexCard, IndexMonthlyValue
from app.models.user import User

MONTHS = ("Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec")
NOT_RECORDED = "not recorded yet"

HEALTH_LABEL = {
    "current": "Current",
    "stale": "Late",
    "forecast_only": "Forecast only",
    "empty": "No numbers yet",
    "composite": "Computed from other indexes",
}
# A difference this small between the forecast's end and the last actual is
# no direction at all (the drop carries forecasts that repeat the last value).
FLAT_PCT = 0.5


def _month_label(y: int, m: int) -> str:
    return f"{MONTHS[m - 1]} {y}"


def _ym_label(ym: str | None) -> str | None:
    if not ym:
        return None
    y, m = ym.split("-")
    return _month_label(int(y), int(m))


def _q_label(y: int | None, q: int | None) -> str | None:
    return f"Q{q} {y}" if y and q else None


def _r(x, n=2):
    return round(float(x), n) if x is not None else None


def _num(v: float) -> str:
    return f"{v:,.1f}" if abs(v) >= 10 else f"{v:,.2f}"


def _direction(pct: float | None) -> str | None:
    if pct is None:
        return None
    return "flat" if abs(pct) < FLAT_PCT else ("up" if pct > 0 else "down")


# ── blocks ───────────────────────────────────────────────────────────────────

def _measures(ci: CommodityIndex, cards: list[IndexCard], store: str | None, region: str | None) -> dict:
    is_level = (ci.value_kind == "index_level")
    if is_level:
        what = "Index level, January 2023 = 100" if ci.base_period == "2023-01" else "Index level"
    else:
        unit = ci.unit or ""
        ccy = ci.currency if ci.currency and ci.currency not in unit else None
        what = ("Price, " + ", ".join(x for x in (unit, ccy) if x)) if (unit or ccy) else None
    # The card that shows this series as itself, not one that borrows it as a
    # stand-in (those sit under the "multi" region, as the loader files them).
    own = [c for c in cards if (c.region or "").lower() != "multi"]
    card = next((c for c in own if c.region_label), own[0] if own else None)
    return {
        "what": what,
        "is_index_level": is_level,
        # An index level is points, not money: say so rather than "not recorded".
        "unit": ci.unit or ("index points" if is_level else None),
        "currency": ci.currency or ("none (an index, not a price)" if is_level else None),
        "region": (card.region_label if card and card.region_label else None) or ci.source_region or region,
        "frequency": ci.frequency,
        "category": ci.category or (card.category if card else None),
        "store": store,
    }


def rule_words(rule: str) -> str:
    """Why a series counts as late after N months, in words (series_health's
    stale_rule is a short code: "content drop", "monthly", "quarterly, Eurostat
    publishes 3 months behind", "default")."""
    if rule.startswith("content drop"):
        return "the Library updates it with each content release"
    if rule == "default":
        return "the usual allowance, as its publishing frequency is not recorded"
    head, _, tail = rule.partition(", ")
    return f"a {head} series; {tail}" if tail else f"a {head} series"


def _health(db: Session, cid: int) -> dict | None:
    from app.services.series_health import series_health

    h = series_health(db, cid)
    if h is None:
        return None
    last = _ym_label(h.last_actual)
    rule = rule_words(h.stale_rule)
    if h.state == "current":
        text = (f"Up to date. Latest value {last}, {h.months_old} month{'s' if h.months_old != 1 else ''} ago. "
                f"It counts as late after {h.stale_after_months} months ({rule}).")
    elif h.state == "stale":
        text = (f"Late. Latest value {last}, {h.months_old} months ago; it counts as late after "
                f"{h.stale_after_months} months ({rule}).")
    elif h.state == "forecast_only":
        text = "Only forecast values so far, no published value yet."
    elif h.state == "composite":
        text = "Computed from other indexes, so it is as current as they are."
    else:
        text = "No numbers yet."
    return {"state": h.state, "label": HEALTH_LABEL.get(h.state, h.state), "text": text,
            "last_actual": h.last_actual, "last_actual_label": last, "months_old": h.months_old,
            "stale_after_months": h.stale_after_months, "reason": h.reason}


def _series(db: Session, cid: int) -> tuple[str | None, list[str], dict]:
    """(store, regions, {region|None: [points]}) — points are
    {year, month, level, kind}; a quarter is drawn at its middle month."""
    monthly = (db.query(IndexMonthlyValue.year, IndexMonthlyValue.month, IndexMonthlyValue.value,
                        IndexMonthlyValue.kind)
               .filter(IndexMonthlyValue.commodity_id == cid)
               .order_by(IndexMonthlyValue.year, IndexMonthlyValue.month).all())
    quarterly = (db.query(IndexValue.region, IndexValue.year, IndexValue.quarter, IndexValue.value)
                 .filter(IndexValue.commodity_id == cid)
                 .order_by(IndexValue.year, IndexValue.quarter).all())
    if quarterly:
        by_region: dict = {}
        for reg, y, q, v in quarterly:
            by_region.setdefault(reg, []).append(
                {"year": int(y), "month": int(q) * 3 - 1, "quarter": int(q), "level": _r(v, 4), "kind": "actual"})
        return "quarterly", sorted(by_region), by_region
    if monthly:
        pts = [{"year": int(y), "month": int(m), "level": _r(v, 4), "kind": k} for y, m, v, k in monthly]
        return "monthly", [], {None: pts}
    return None, [], {}


def _outlook(db: Session, cid: int, region: str, points: list[dict]) -> dict:
    from app.services.index_projection import SOURCE_FORECAST, latest_projection

    run = latest_projection(db, cid, region)
    actual = [p for p in points if p["kind"] == "actual" and p["level"] is not None]
    last = actual[-1] if actual else None
    if run is None:
        return {"source": None, "label": "No outlook yet",
                "text": "There is no forecast in the source record and no projection has been run for this index.",
                "points": []}
    pts = [{"year": p.year, "quarter": p.quarter, "value": _r(p.value, 4),
            "ci_lo": _r(p.ci_lo, 4), "ci_hi": _r(p.ci_hi, 4)} for p in run.points]
    vintage = run.vintage_at
    vintage_label = vintage.strftime("%B %Y") if vintage else None
    out = {"method": run.method, "status": run.status, "vintage": vintage.isoformat() if vintage else None,
           "vintage_label": vintage_label, "points": pts}
    if run.method == SOURCE_FORECAST:
        months = [(y, m, v) for y, m, v in getattr(run, "monthly", [])]
        end = months[-1] if months else None
        pct = ((end[2] / last["level"] - 1) * 100) if (end and last and last["level"]) else None
        # Laurent's own forecast, shown to buyers as the Library's (the name the
        # chemical pages already use for it).
        out.update(source="library", label=f"Library forecast, {vintage_label}")
        if end is None or last is None:
            out["text"] = "The Library record has forecast months for this index."
        elif _direction(pct) == "flat":
            out["text"] = (f"The Library forecast holds it at about {_num(end[2])} to {_month_label(end[0], end[1])}: "
                           "it repeats the last value, so it gives no direction.")
        else:
            out["text"] = (f"The Library forecast puts it at {_num(end[2])} in {_month_label(end[0], end[1])}, "
                           f"{abs(pct):.0f}% {'above' if pct > 0 else 'below'} the last value "
                           f"({_num(last['level'])}, {_month_label(last['year'], last['month'])}). "
                           f"It ends there; nothing is projected past it.")
        out.update(change_pct=_r(pct, 1), direction=_direction(pct),
                   ends=_month_label(end[0], end[1]) if end else None)
        return out
    out.update(source="app", label=f"Trend projection, made {vintage.strftime('%d %B %Y') if vintage else 'earlier'}")
    if run.status == "no_history" or not pts:
        out["text"] = "Not enough history to project this index."
        return out
    end = pts[-1]
    base = last["level"] if last else None
    pct = ((end["value"] / base - 1) * 100) if base else None
    if run.status == "hold":
        out["text"] = (f"Held flat at {_num(end['value'])}: the recent quarters barely moved (or are too few), "
                       "so no trend is claimed.")
    else:
        band = (f" (likely between {_num(end['ci_lo'])} and {_num(end['ci_hi'])})"
                if end["ci_lo"] is not None and end["ci_hi"] is not None else "")
        out["text"] = (f"A straight-line trend over the last {run.history_points_used} quarters points to "
                       f"{_num(end['value'])} by {_q_label(end['year'], end['quarter'])}{band}. "
                       "An estimate from the history, not a forecast from the source.")
    out.update(change_pct=_r(pct, 1), direction=_direction(pct), ends=_q_label(end["year"], end["quarter"]))
    return out


def _move(db: Session, cid: int, region: str | None, threshold: float | None) -> dict | None:
    from app.services.trigger_radar import index_move

    m = index_move(db, cid, region)
    if m is None:
        return None
    return {"from_quarter": _q_label(m.from_year, m.from_quarter), "to_quarter": _q_label(m.to_year, m.to_quarter),
            "from_value": _r(m.from_value, 2), "to_value": _r(m.to_value, 2), "move_pct": _r(m.move_pct, 1),
            "direction": m.direction if abs(m.move_pct) >= 0.05 else "flat",
            "crosses": m.crosses(threshold) if threshold is not None else None, "threshold": threshold}


def _source(ci: CommodityIndex, cards: list[IndexCard]) -> dict:
    provider = ci.provider or ci.free_source_name or next((c.agency for c in cards if c.agency), None)
    note = (ci.proxy_logic or {}).get("note") if isinstance(ci.proxy_logic, dict) else None
    return {
        "line": provider or f"Source {NOT_RECORDED}",
        "provider": provider,
        "url": ci.source_url or ci.free_source_url,
        "used_as_stand_in_for": note,
        "access": next((c.access for c in cards if c.access), None) or ci.access_tier,
    }


def _team(db: Session, user: User, team_id: uuid.UUID, cid: int, region: str | None) -> dict:
    from app.models.alerts import AlertSubscription
    from app.models.cost_model import CostModel
    from app.models.team import Team
    from app.services.formula_resolver import get_effective_lines
    from app.services.permissions import has_permission
    from app.services.thresholds import effective_threshold

    team = db.query(Team).filter(Team.id == team_id).first()
    out = {"id": str(team_id), "name": team.name if team else None, "can_view": False,
           "products": [], "alert": None, "threshold": None}
    if team is None or not has_permission(db, user, team_id, "costing.view"):
        return out
    out["can_view"] = True
    thr = effective_threshold(db, team_id)
    out["threshold"] = {"value": thr.value, "unit": thr.unit, "source": thr.source}

    rows = []
    for cm in db.query(CostModel).filter(CostModel.team_id == team_id).all():
        fv = cm.current_formula
        if fv is None:
            continue
        try:
            lines, _reason = get_effective_lines(db, fv, cm)
        except Exception:     # one broken recipe must not take the page down
            continue
        hits = [ln for ln in lines if ln.commodity_id == cid]
        if not hits:
            continue
        rows.append({
            "cost_model_id": str(cm.id),
            "product": cm.product.name if cm.product else None,
            "supplier": cm.supplier.name if cm.supplier else None,
            "region": cm.region,
            "destination": cm.destination_country,
            "share_pct": _r(sum(float(ln.weight or 0) for ln in hits) * 100, 1),
            "cost_lines": sorted({ln.label for ln in hits if ln.label}),
            "stand_in": any(bool(ln.is_proxy) for ln in hits),
            "to": f"/portfolio/{cm.id}",
        })
    rows.sort(key=lambda r: (-(r["share_pct"] or 0), r["product"] or ""))
    out["products"] = rows

    subs = (db.query(AlertSubscription)
            .filter(AlertSubscription.team_id == team_id, AlertSubscription.user_id == user.id,
                    AlertSubscription.trigger_type == "index_move", AlertSubscription.active == True)  # noqa: E712
            .all())
    own = next((s for s in subs if s.commodity_id == cid), None)
    every = next((s for s in subs if s.commodity_id is None), None)
    sub = own or every
    if sub is not None:
        eff = effective_threshold(db, team_id, sub)
        out["alert"] = {"subscription_id": str(sub.id), "scope": "this index" if own else "every index you buy on",
                        "threshold": eff.value, "channel": sub.channel}
    return out


# ── entry point ─────────────────────────────────────────────────────────────

def build(db: Session, user: User, commodity_id: int, team_id: uuid.UUID | None,
          region: str | None) -> dict | None:
    from app.services.index_projection import monthly_series_region

    ci = db.query(CommodityIndex).filter(CommodityIndex.id == commodity_id).first()
    if ci is None:
        return None
    cards = db.query(IndexCard).filter(IndexCard.commodity_id == commodity_id).order_by(IndexCard.id).all()
    store, regions, by_region = _series(db, commodity_id)
    if store == "quarterly":
        chosen = region if region in by_region else (
            "GLOBAL" if "GLOBAL" in by_region else max(by_region, key=lambda r: len(by_region[r])))
        points = by_region[chosen]
        move_region = chosen
    else:
        chosen = monthly_series_region(db, commodity_id) if store == "monthly" else (region or "GLOBAL")
        points = by_region.get(None, [])
        move_region = None

    measures = _measures(ci, cards, store, chosen)
    team = _team(db, user, team_id, commodity_id, chosen) if team_id else None
    threshold = (team or {}).get("threshold", {}) or {}
    actual = [p for p in points if p["kind"] == "actual"]
    return {
        "id": ci.id,
        "name": ci.name,
        "commodity_key": ci.commodity_key,
        "category": ci.category,
        "measures": measures,
        "region": chosen,
        "regions": regions,
        "series": {
            "store": store,
            "points": points,
            "last_actual_label": (_month_label(actual[-1]["year"], actual[-1]["month"]) if store == "monthly"
                                  else _q_label(actual[-1]["year"], actual[-1]["quarter"])) if actual else None,
        },
        "health": _health(db, commodity_id),
        "move": _move(db, commodity_id, move_region, threshold.get("value")),
        "outlook": _outlook(db, commodity_id, chosen, points),
        "source": _source(ci, cards),
        "cards": [{"name": c.name, "region": c.region, "region_label": c.region_label,
                   "category": c.category} for c in cards],
        "team": team,
    }
