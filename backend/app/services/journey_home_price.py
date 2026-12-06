"""J1 home: Price review, grown into the Category dashboard (journeys build,
Nov 2026; restore round R1; profiles round, Dec 2026).

GET /api/journeys/home/price-rise?team_id= assembles, in one call, the
category manager's dashboard (profile manage_products): the charts first
(savings potential by product, price paid against should-cost for the top
lines), then the decision lines, the index moves, the outlook and the
followed products. Monitor's watch list reads the same call.

    needs_decision   lines above threshold: above should-cost beyond the
                     team threshold and not Agreed (the one rule,
                     routers.portfolio.needs_answer). Lines in negotiation
                     stay here on purpose; their button is the negotiation's
                     next step, so a line has one next step on the page.
    watch            lines above should-cost but under the threshold
    negotiations     lines flagged in negotiation / under review / agreed,
                     with the step reached, the Strategy actions about them
                     and, once Agreed, the recorded outcome
    moved            the indexes behind the team's lines that moved most over
                     the last two quarters that have index data, with the
                     money effect on our lines
    coming_up        contract notice dates, open radar windows and Strategy
                     action due dates in the next 90 days (overdue included)
    savings_by_product  savings potential per product (agreed lines left
                     out), the bar chart; totals.open_per_year is its sum
    trend            price paid and should-cost by quarter for the top lines
                     (costing_engine.calculate_evolution, the Evolution page's
                     own engine)
    index_moves      every index in `moved`'s ranking, not only the top five:
                     the Category dashboard's "Index moves under our products"
                     (`moved` stays the top five, as Monitor reads it)
    since            counts since the person's previous visit to the home,
                     read from their prefs (home.lastSeenAt; the page writes
                     it after it loads): alerts fired, lines above threshold
                     now, index moves past the threshold (_since)
    outlook          per index under the team's formulas, its published
                     quarters and its forward line, as Forecast's Index
                     outlook draws them, with the buy-window signal of each
                     supplier line it drives (Forecast's Buy windows) (_outlook)
    followed         the Market overview's followed products: each product's
                     12-month cost index and price gap (journey_home_market)

ONE money definition, reused everywhere on this home:
    Savings potential (€/yr) = (latest price paid − should-cost today)
                               × the last four quarters' volume.
Should-cost, gap, gap % and the drift flag come straight from the portfolio
summary engine (routers.portfolio._portfolio_summary), so this home, the
Dashboard, Monitor and the brief agree on the gap. The summary's own
`cumulative_impact` (gap × ALL volume on record, the old "exposure") is not
shown here.

Nothing here writes. Rights: costing.view to read; contract dates only with
contracts.view.
"""
from __future__ import annotations

import logging
import uuid
from collections import defaultdict
from datetime import date, datetime, timedelta, timezone

from fastapi import HTTPException
from sqlalchemy import false as sa_false, func, true as sa_true
from sqlalchemy.orm import Session

from app.models.actual_volume import ActualVolume
from app.models.audit_log import AuditLog
from app.models.cost_model import CostModel
from app.models.price_data import ActualPrice
from app.models.user import User
from app.services.permissions import has_permission, require_permission
from app.services.thresholds import effective_threshold

REPORTING_CCY = "EUR"
HORIZON_DAYS = 90
MOVED_TOP_N = 5
ACTIVE_STATES = ("in_negotiation", "under_review")
STATE_LABEL = {
    "in_negotiation": "In negotiation",
    "under_review": "Under review",
    "agreed": "Agreed",
    "none": None,
}
# Resolver sources that carry an earlier value forward: a quarter priced only
# from these has no index data of its own (data_resolver).
CARRIED_SOURCES = {"scraped_temporal_carry_forward", "monthly_carry_forward", "fixed", None}
# How far back "what moved" looks for a quarter with index data.
MOVED_LOOKBACK_QUARTERS = 8
MONEY_DEFINITION = (
    "Savings potential (€/yr) = (last price paid − should-cost today) × "
    "the volume bought over the last four quarters with a volume."
)
# Lines charted as price paid against should-cost on the home.
TREND_LINES = 3
TREND_QUARTERS = 8
# "Since the last visit": a first visit counts the last week.
SINCE_DEFAULT_DAYS = 7
# Outlook: values read from four years back, as Forecast's Index outlook
# (IndexOutlook.jsx), and the published quarters drawn before the forward line.
OUTLOOK_LOOKBACK_YEARS = 4
OUTLOOK_HISTORY_QUARTERS = 8
# Forecast's Index outlook status words (IndexOutlook.jsx STATUS).
OUTLOOK_STATUS = {
    "source_forecast": "Library forecast",
    "fitted": "Our trend",
    "hold": "Flat hold",
    "no_history": "No history",
    "none": "Not projected",
    "superseded": "Superseded",
    "source_past": "Library forecast passed",
}
FORWARD_STATUSES = ("fitted", "source_forecast")

log = logging.getLogger(__name__)


# ── small helpers ─────────────────────────────────────────────────────────────

def _qlabel(y: int | None, q: int | None) -> str | None:
    return f"Q{q}-{str(y)[-2:]}" if y and q else None


def _prev_q(y: int, q: int) -> tuple[int, int]:
    return (y - 1, 4) if q == 1 else (y, q - 1)


def _r(x, n=2):
    return round(float(x), n) if x is not None else None


def _to_reporting(db: Session, amount: float, ccy: str, y: int | None, q: int | None, team_id) -> float:
    if not amount or ccy == REPORTING_CCY or not y or not q:
        return amount
    from app.services.fx_converter import convert_price
    try:
        return convert_price(db, amount, ccy, REPORTING_CCY, y, q, team_id=team_id)
    except Exception:  # an FX gap must not take the home down
        return amount


def _trailing_volume(db: Session, models: dict[uuid.UUID, CostModel]) -> dict[uuid.UUID, tuple[float, int]]:
    """Last four quarters' volume per cost model, in the product's unit, and how
    many quarters it covers. The same read as the priority matrix."""
    from app.services.costing_engine import quantity_in_product_unit
    out: dict[uuid.UUID, tuple[float, int]] = {}
    if not models:
        return out
    rows = (
        db.query(ActualVolume.cost_model_id, ActualVolume.volume, ActualVolume.unit,
                 ActualVolume.year, ActualVolume.quarter)
        .filter(ActualVolume.cost_model_id.in_(list(models)))
        .order_by(ActualVolume.cost_model_id, ActualVolume.year.desc(), ActualVolume.quarter.desc())
        .all()
    )
    seen: dict[uuid.UUID, int] = defaultdict(int)
    for cm_id, vol, unit, _y, _q in rows:
        if seen[cm_id] >= 4:
            continue
        seen[cm_id] += 1
        cm = models[cm_id]
        qty = quantity_in_product_unit(float(vol), unit, cm.product.unit if cm.product else None)
        tot, n = out.get(cm_id, (0.0, 0))
        out[cm_id] = (tot + qty, n + 1)
    return out


def _price_at(db: Session, cm_ids: list[uuid.UUID]) -> dict[tuple[uuid.UUID, int, int], float]:
    rows = (
        db.query(ActualPrice.cost_model_id, ActualPrice.year, ActualPrice.quarter, ActualPrice.price)
        .filter(ActualPrice.cost_model_id.in_(cm_ids))
        .all()
    ) if cm_ids else []
    return {(c, y, q): float(p) for c, y, q, p in rows}


def agreed_outcome(db: Session, cm: CostModel) -> dict | None:
    """What an Agreed line settled at, read from the product home's own outcome
    (services.product_home._outcome, never recomputed here): the agreed price,
    the quarter it runs from, and the reduction against the last price paid,
    per unit and per year. None when no agreed price is recorded yet (the flag
    says Agreed but no new starting point follows the last price paid).

    The product home names the reduction `reduction_vs_last_paid` /
    `reduction_per_year`; older builds call it `held_below_ask` /
    `held_per_year`, so both are read. My products reads this too."""
    from app.services.product_home import _outcome, line_answer

    if cm.negotiation_state != "agreed" or cm.current_formula is None:
        return None
    out = _outcome(cm, line_answer(db, cm))
    if not out:
        return None
    per_unit = out.get("reduction_vs_last_paid", out.get("held_below_ask"))
    per_year = out.get("reduction_per_year", out.get("held_per_year"))
    return {
        "agreed_price": out.get("agreed_price"),
        "from_label": out.get("from_label"),
        "last_paid": out.get("ask"),
        "last_paid_label": out.get("ask_label"),
        "reduction_per_unit": per_unit,
        "reduction_per_year": per_year,
    }


def _series_regions(db: Session, cids) -> dict[int, set[str]]:
    """The regions each index is stored under, as the Index library lists it:
    the regions of its quarterly rows, or, for a series kept only in the
    monthly layer, its card's region mapped the way the library maps it
    (data_resolver._monthly_synthetic_quarterly_rows: GL / multi / none read
    as GLOBAL). So a link opens the library row that holds the data."""
    from app.models.index_data import CommodityIndex, IndexValue
    from app.models.index_layer import IndexCard
    from app.services.drop.common import REGION_MAP

    cids = list({c for c in cids if c})
    have: dict[int, set[str]] = defaultdict(set)
    if not cids:
        return have
    for cid, reg in (db.query(IndexValue.commodity_id, IndexValue.region)
                     .filter(IndexValue.commodity_id.in_(cids)).distinct()):
        have[cid].add(reg)
    monthly = [c for c in cids if c not in have]
    if monthly:
        drop_ids = {cid for (cid,) in db.query(CommodityIndex.id).filter(
            CommodityIndex.id.in_(monthly), CommodityIndex.commodity_key.isnot(None))}
        cards = defaultdict(set)
        for cid, reg in db.query(IndexCard.commodity_id, IndexCard.region).filter(
                IndexCard.commodity_id.in_(list(drop_ids))):
            cards[cid].add(REGION_MAP.get((reg or "").upper(), "GLOBAL"))
        for cid in drop_ids:
            have[cid] = cards.get(cid) or {"GLOBAL"}
    return have


def _has_index_data(breakdown) -> bool:
    """True when at least one index line of this should-cost breakdown is
    priced from data of its own quarter (not a value carried forward)."""
    return any(c.commodity_id and c.has_data and c.source not in CARRIED_SOURCES
               for c in breakdown.components)


# ── sections ──────────────────────────────────────────────────────────────────

def _lines(db: Session, team_id: uuid.UUID, models: dict, summary, threshold) -> tuple[list[dict], dict]:
    """One row per supplier line, with the one money figure, a verdict and a
    stage. Also returns the breakdowns at the latest and previous quarter,
    which the 'what moved' section reuses (moving them back to the last two
    quarters with index data when the latest is only carried forward)."""
    from app.services.costing_engine import calculate_should_cost_breakdown

    vol4 = _trailing_volume(db, models)
    prices = _price_at(db, list(models))
    breakdowns: dict[uuid.UUID, tuple] = {}
    out = []
    for s in summary.models:
        cm = models.get(s.cost_model_id)
        if cm is None:
            continue
        vol, nq = vol4.get(cm.id, (0.0, 0))
        gap = s.gap
        per_year = (gap * vol) if (gap is not None and vol) else None
        y, q = s.as_of_year, s.as_of_quarter

        # The quarter before, from the same engine, for "the gap widened" and
        # for the per-index moves.
        prev_gap_pct = None
        if y and q:
            py, pq = _prev_q(y, q)
            try:
                b_now = calculate_should_cost_breakdown(db, cm, target_year=y, target_quarter=q)
                b_prev = calculate_should_cost_breakdown(db, cm, target_year=py, target_quarter=pq)
                prev_price = prices.get((cm.id, py, pq))
                if prev_price is not None and b_prev.should_cost:
                    prev_gap_pct = (prev_price - b_prev.should_cost) / b_prev.should_cost * 100
                # "What moved" compares the last two quarters that HAVE index
                # data. A should-cost quarter past the data (a team whose
                # prices run ahead of the index months) only carries the last
                # value forward, so it and the quarter before read as no move.
                m_now, m_prev, m_to, m_from = b_now, b_prev, (y, q), (py, pq)
                if not _has_index_data(b_now):
                    ty, tq = py, pq
                    for _ in range(MOVED_LOOKBACK_QUARTERS):
                        b_try = calculate_should_cost_breakdown(db, cm, target_year=ty, target_quarter=tq)
                        if _has_index_data(b_try):
                            fy, fq = _prev_q(ty, tq)
                            m_now, m_to = b_try, (ty, tq)
                            m_prev, m_from = calculate_should_cost_breakdown(
                                db, cm, target_year=fy, target_quarter=fq), (fy, fq)
                            break
                        ty, tq = _prev_q(ty, tq)
                breakdowns[cm.id] = (m_now, m_prev, m_from, m_to)
            except Exception:
                pass

        if s.flag_price_drift:
            verdict = "challenge"
        elif gap is not None and gap > 0:
            verdict = "watch"
        else:
            verdict = "fine"

        state = cm.negotiation_state or "none"
        if state in ACTIVE_STATES:
            stage = "negotiating"
        elif state == "agreed":
            stage = "agreed"
        else:
            stage = {"challenge": "decide", "watch": "watch", "fine": "fine"}[verdict]

        out.append({
            "cost_model_id": str(cm.id),
            "product_id": str(cm.product_id),
            "product": s.product_name,
            "product_reference": s.product_reference,
            "supplier": s.supplier_name,
            "supplier_id": s.supplier_id,
            "region": s.region,
            "destination": s.destination_country,
            "incoterm": cm.incoterm,
            "currency": s.currency,
            "unit": cm.product.unit if cm.product else None,
            "should_cost": _r(s.current_should_cost),
            "price": _r(s.latest_actual_price),
            "price_quarter": _qlabel(s.latest_actual_year, s.latest_actual_quarter),
            "should_cost_quarter": _qlabel(y, q),
            "gap": _r(gap),
            "gap_pct": _r(s.gap_pct, 1),
            "prev_gap_pct": _r(prev_gap_pct, 1),
            "prev_quarter": _qlabel(*_prev_q(y, q)) if y and q else None,
            "volume_4q": _r(vol, 1) if vol else None,
            "volume_quarters": nq,
            "per_year": _r(per_year, 0),
            "per_year_reporting": _r(_to_reporting(db, per_year, s.currency, y, q, team_id), 0)
            if per_year is not None else None,
            "verdict": verdict,
            "negotiation_state": state,
            "negotiation_label": STATE_LABEL.get(state),
            "stage": stage,
        })

    # Rank by the money it costs a year at today's gap; lines with no volume
    # fall back to the per-unit gap, after every line that has a yearly figure.
    out.sort(key=lambda r: (r["per_year_reporting"] is not None, r["per_year_reporting"] or 0, r["gap"] or 0),
             reverse=True)
    return out, breakdowns


def _why(line: dict, rank_in_watch: int, threshold) -> str:
    """One short factual note: why this line is on the home."""
    unit = line["unit"] or "unit"
    sym = {"EUR": "€", "USD": "$", "GBP": "£"}.get(line["currency"], f"{line['currency']} ")
    line_txt = f"{threshold['value']:g}%" if threshold["unit"] == "pct" else f"{sym}{threshold['value']:g}"
    if line["verdict"] == "challenge":
        prev = line.get("prev_gap_pct")
        if prev is not None and line["gap_pct"] - prev >= 1.0:
            return (f"Price {line['gap_pct']:+.1f}% over should-cost ({prev:+.1f}% in "
                    f"{line['prev_quarter']}); above the {line_txt} threshold.")
        return f"Price {line['gap_pct']:+.1f}% over should-cost; above the {line_txt} threshold."
    prev, now = line.get("prev_gap_pct"), line.get("gap_pct")
    if prev is not None and now is not None and now - prev >= 1.0:
        return f"Price {now:+.1f}% over should-cost ({prev:+.1f}% in {line['prev_quarter']}); gap widening."
    if rank_in_watch < 3 and line.get("per_year") and line.get("volume_4q"):
        return (f"Price {now:+.1f}% over should-cost; {line['volume_4q']:,.0f} {unit} "
                f"over the last four quarters.")
    if now is not None and now >= 3.0:
        return f"Price {now:+.1f}% over should-cost; within the {line_txt} threshold."
    return f"Price {sym}{line['gap']:.0f}/{unit} over should-cost."


def _negotiations(db: Session, team_id: uuid.UUID, lines: list[dict], models: dict) -> list[dict]:
    """Lines with a negotiation flag, the step reached, who set the flag, the
    Strategy actions about them (strategy_actions.cost_model_id/supplier_id)
    and, once Agreed, the recorded outcome (agreed_outcome)."""
    from app.models.negotiation_prep import SupplierClaim
    from app.models.strategy import StrategyAction

    flagged = [ln for ln in lines if ln["negotiation_state"] in (*ACTIVE_STATES, "agreed")]
    if not flagged:
        return []
    ids = [ln["cost_model_id"] for ln in flagged]

    events = defaultdict(set)
    flag_by: dict[str, AuditLog] = {}
    for ev in (
        db.query(AuditLog)
        .filter(AuditLog.team_id == team_id, AuditLog.entity_id.in_(ids),
                AuditLog.event_type.in_(["brief_generated", "update"]))
        .order_by(AuditLog.timestamp.asc())
        .all()
    ):
        if ev.event_type == "update":
            if ev.entity_type == "cost_model_flag":
                flag_by[ev.entity_id] = ev  # latest wins (ascending order)
            continue
        events[ev.entity_id].add(ev.event_type)

    claims = defaultdict(int)
    for (cm_id,) in db.query(SupplierClaim.cost_model_id).filter(
            SupplierClaim.team_id == team_id,
            SupplierClaim.cost_model_id.in_([uuid.UUID(i) for i in ids])):
        claims[str(cm_id)] += 1

    users = {}
    uid_set = {ev.user_id for ev in flag_by.values()}
    all_actions = db.query(StrategyAction).filter(StrategyAction.team_id == team_id).all()
    actions = [a for a in all_actions if a.status != "Done"]
    done_actions = [a for a in all_actions if a.status == "Done"]
    uid_set |= {a.assignee_user_id for a in actions if a.assignee_user_id}
    if uid_set:
        for u in db.query(User).filter(User.id.in_(list(uid_set))).all():
            users[u.id] = u.display_name or u.email

    today = date.today()
    out = []
    for ln in flagged:
        cid = ln["cost_model_id"]
        evs = events.get(cid, set())
        state = ln["negotiation_state"]
        steps = [
            {"key": "checked", "label": "Price change analysed", "done": True},
            {"key": "answer", "label": "Brief prepared", "done": "brief_generated" in evs},
            # Opening the prep page logs negotiation_prep_generated on every
            # view, so it is not evidence of preparation: a logged supplier
            # claim is.
            {"key": "prep", "label": "Negotiation prepared", "done": claims.get(cid, 0) > 0},
            {"key": "outcome", "label": "Outcome recorded", "done": state == "agreed"},
        ]
        cm = models.get(uuid.UUID(cid))
        outcome = agreed_outcome(db, cm) if (state == "agreed" and cm is not None) else None
        # The outcome panel on the product home is #outcome; the router does
        # not scroll to it by itself, the page does once its data is in.
        if state == "agreed":
            nxt = ({"label": "Agreed price", "to": f"/portfolio/{cid}#outcome"} if outcome
                   else {"label": "Record agreed price", "to": f"/portfolio/{cid}#outcome"})
        elif not steps[1]["done"]:
            nxt = {"label": "Prepare negotiation brief", "to": f"/negotiate/{cid}"}
        elif not steps[2]["done"]:
            nxt = {"label": "Prepare negotiation", "to": f"/negotiate/{cid}/prep"}
        else:
            nxt = {"label": "Record outcome", "to": f"/portfolio/{cid}#outcome"}

        def _about(a) -> bool:
            return bool((a.cost_model_id and str(a.cost_model_id) == cid) or (
                not a.cost_model_id and a.supplier_id and a.supplier_id == ln["supplier_id"]))

        about = []
        for a in actions:
            if not _about(a):
                continue
            about.append({
                "id": str(a.id),
                "title": a.title,
                "status": a.status,
                "due_date": a.due_date.isoformat() if a.due_date else None,
                "overdue": bool(a.due_date and a.due_date < today),
                "assignee": users.get(a.assignee_user_id),
                "category_slug": a.playbook_slug,
                "exact": bool(a.cost_model_id),
                "to": f"/strategy/{a.playbook_slug}?tab=actions",
            })
        about.sort(key=lambda a: (not a["exact"], a["due_date"] or "9999"))
        # An action already Done that names this line (or its supplier), so the
        # card can say so instead of "no action names this line".
        done = sorted((a for a in done_actions if _about(a)),
                      key=lambda a: (not a.cost_model_id, -(a.updated_at.timestamp() if getattr(a, "updated_at", None) else 0)))
        done_out = [{"id": str(a.id), "title": a.title, "exact": bool(a.cost_model_id),
                     "to": f"/strategy/{a.playbook_slug}?tab=actions"} for a in done[:1]]

        fb = flag_by.get(cid)
        out.append({
            **{k: ln[k] for k in ("cost_model_id", "product", "supplier", "currency", "unit", "price",
                                  "should_cost", "gap", "gap_pct", "per_year", "per_year_reporting",
                                  "negotiation_state", "negotiation_label", "price_quarter")},
            "steps": steps,
            # An Agreed line has reached the last step, whichever steps it
            # took on the way (a talk can close without a logged claim).
            "step_reached": 4 if state == "agreed" else sum(1 for s in steps if s["done"]),
            "claims_logged": claims.get(cid, 0),
            "flag_set_by": users.get(fb.user_id) if fb else None,
            "flag_set_on": fb.timestamp.date().isoformat() if fb else None,
            "actions": about,
            "actions_done": done_out,
            "outcome": outcome,
            "next": nxt,
        })
    return out


def _moved(db: Session, team_id: uuid.UUID, lines: list[dict], breakdowns: dict,
           top_n: int | None = MOVED_TOP_N, models: dict | None = None) -> list[dict]:
    """The indexes behind our lines that moved, ranked by the money effect on
    our lines.

    Whether an index moved, between which two quarters, and by how much is the
    one rule (`trigger_radar.index_move`): its latest quarter with a published
    value against the quarter before it that has one. Per line, the effect is
    the change in that cost line's contribution to the should-cost (the costing
    engine's own breakdown at those two quarters, before supplier margin), ×
    the line's last four quarters' volume."""
    from app.services.costing_engine import calculate_should_cost_breakdown
    from app.services.index_dossier import dossier_for
    from app.services.trigger_radar import index_move

    by_id = {ln["cost_model_id"]: ln for ln in lines}
    agg: dict[tuple[int, str], dict] = {}
    moves: dict[tuple[int, str], object] = {}
    # The engine's breakdown per (line, quarter). The two quarters `_lines`
    # already priced are reused; others are computed once.
    cached: dict[tuple, object] = {}

    def _breakdown(cm_id, yq):
        key = (cm_id, yq)
        if key not in cached:
            cm = (models or {}).get(cm_id)
            try:
                cached[key] = calculate_should_cost_breakdown(
                    db, cm, target_year=yq[0], target_quarter=yq[1]) if cm is not None else None
            except Exception:
                cached[key] = None
        return cached[key]

    for cm_id, (b_now, b_prev, (py, pq), (y, q)) in breakdowns.items():
        cached[(cm_id, (y, q))] = b_now
        cached[(cm_id, (py, pq))] = b_prev
    for cm_id, (b_now, _b_prev, _f, _t) in breakdowns.items():
        ln = by_id.get(str(cm_id))
        if not ln:
            continue
        for c in b_now.components:
            if not c.commodity_id:
                continue
            region = c.line_region or ln["region"]
            key = (c.commodity_id, region)
            if key not in moves:
                moves[key] = index_move(db, c.commodity_id, region)
            mv = moves[key]
            if mv is None:
                continue
            fy, fq, ty, tq = mv.from_year, mv.from_quarter, mv.to_year, mv.to_quarter
            b_to, b_from = _breakdown(cm_id, (ty, tq)), _breakdown(cm_id, (fy, fq))
            if b_to is None or b_from is None:
                continue
            c_to = next((x for x in b_to.components
                         if x.commodity_id == c.commodity_id and x.label == c.label), None)
            c_from = next((x for x in b_from.components
                           if x.commodity_id == c.commodity_id and x.label == c.label), None)
            if c_to is None or c_from is None or not c_to.current_value or not c_from.current_value:
                continue
            c, p, y, q = c_to, c_from, ty, tq
            row = agg.setdefault(key, {
                "commodity_id": c.commodity_id,
                "name": c.commodity_name,
                "region": region,
                "from_quarter": _qlabel(fy, fq),
                "to_quarter": _qlabel(ty, tq),
                "from_value": mv.from_value,
                "to_value": mv.to_value,
                "move_pct": _r(mv.move_pct, 1),
                # Unrounded, for the threshold test (IndexMove.crosses).
                "move_pct_exact": mv.move_pct,
                "effect_per_year": 0.0,
                "stand_in": False,
                "lines": [],
            })
            d_unit = float(c.contribution) - float(p.contribution)
            vol = ln.get("volume_4q") or 0.0
            eff = d_unit * vol
            eff_rep = _to_reporting(db, eff, ln["currency"], y, q, team_id) if eff else 0.0
            row["effect_per_year"] += eff_rep
            row["stand_in"] = row["stand_in"] or bool(c.is_proxy)
            # One entry per supplier line: a recipe can use the same index on
            # more than one cost line (electricity for two steps), so sum them.
            hit = next((x for x in row["lines"] if x["cost_model_id"] == ln["cost_model_id"]), None)
            if hit is None:
                hit = {"cost_model_id": ln["cost_model_id"], "product": ln["product"],
                       "supplier": ln["supplier"], "weight_pct": 0.0, "effect_per_unit": 0.0,
                       "effect_per_year": 0.0, "unit": ln["unit"], "currency": ln["currency"]}
                row["lines"].append(hit)
            hit["weight_pct"] = _r(hit["weight_pct"] + float(c.weight_pct), 1)
            hit["effect_per_unit"] = _r(hit["effect_per_unit"] + d_unit, 2)
            hit["effect_per_year"] = _r(hit["effect_per_year"] + eff_rep, 0)

    rows = []
    for row in agg.values():
        row["effect_per_year"] = _r(row["effect_per_year"], 0)
        row["lines"].sort(key=lambda x: abs(x["effect_per_year"] or 0), reverse=True)
        row["line_count"] = len(row["lines"])
        if not row["move_pct"]:
            continue
        rows.append(row)
    rows.sort(key=lambda r: (abs(r["effect_per_year"] or 0), abs(r["move_pct"] or 0)), reverse=True)
    top = rows[:top_n] if top_n else rows
    # The index address matches the library row's region exactly; a series kept
    # only as GLOBAL (crude oil, LME metals) or North America (scrap) answers a
    # Europe line, so link the region the series is stored under.
    have = _series_regions(db, [r["commodity_id"] for r in top])
    for row in top:
        regs = have.get(row["commodity_id"], set())
        if row["region"] not in regs:
            row["region"] = "GLOBAL" if "GLOBAL" in regs else (sorted(regs)[0] if regs else row["region"])
        try:
            d = dossier_for(db, row["commodity_id"], region=None)
            row["talking_points"] = len(d.pointers) if d else 0
        except Exception:
            row["talking_points"] = 0
        row["to"] = f"/indexes/{row['commodity_id']}?region={row['region']}"
        for k in ("from_value", "to_value"):
            row[k] = _r(row[k], 2)
    return top


def _coming_up(db: Session, user: User, team_id: uuid.UUID, lines: list[dict]) -> dict:
    """Dated things in the next 90 days, read directly (the radar's nightly run
    does not happen locally): contract notice deadlines and ends, open radar
    windows, and Strategy action due dates. Overdue actions come first."""
    from app.models.contract import Contract
    from app.models.radar import NegotiationWindow
    from app.models.strategy import StrategyAction
    from app.models.supplier import Supplier

    today = date.today()
    until = today + timedelta(days=HORIZON_DAYS)
    items = []
    by_id = {ln["cost_model_id"]: ln for ln in lines}

    can_contracts = has_permission(db, user, team_id, "contracts.view")
    contracts_on_file = 0
    if can_contracts:
        contracts = db.query(Contract).filter(Contract.team_id == team_id).all()
        contracts_on_file = len(contracts)
        sup_names = {}
        sids = {c.supplier_id for c in contracts if c.supplier_id}
        if sids:
            sup_names = {s.id: s.name for s in db.query(Supplier).filter(Supplier.id.in_(list(sids)))}
        for c in contracts:
            who = sup_names.get(c.supplier_id) or "supplier"
            ref = c.reference or "contract"
            if c.notice_deadline and today <= c.notice_deadline <= until:
                items.append({"kind": "notice", "kind_label": "Notice deadline", "date": c.notice_deadline.isoformat(),
                              "title": f"{who} · {ref}",
                              "to": f"/contracts?contract={c.id}", "cta": "Open contract"})
            if c.term_end and today <= c.term_end <= until:
                items.append({"kind": "contract_end", "kind_label": "Contract end", "date": c.term_end.isoformat(),
                              "title": f"{who} · {ref}",
                              "to": f"/contracts?contract={c.id}", "cta": "Open contract"})

    for w in (
        db.query(NegotiationWindow)
        .filter(NegotiationWindow.team_id == team_id, NegotiationWindow.state == "open")
        .all()
    ):
        when = w.closes_on or w.opens_on
        if when and when <= until:
            items.append({"kind": "window", "kind_label": "Radar window",
                          "date": when.isoformat(),
                          "date_basis": "closes" if w.closes_on else "opened",
                          "title": w.headline, "to": "/monitor#radar", "cta": "Open radar"})

    # Strategy actions only for someone who may see Strategy (its pages need
    # strategy.view); the rest of "Upcoming" stays.
    can_strategy = has_permission(db, user, team_id, "strategy.view")
    for a in (
        db.query(StrategyAction)
        .filter(StrategyAction.team_id == team_id, StrategyAction.status != "Done",
                StrategyAction.due_date.isnot(None), StrategyAction.due_date <= until,
                sa_true() if can_strategy else sa_false())
        .all()
    ):
        ln = by_id.get(str(a.cost_model_id)) if a.cost_model_id else None
        items.append({
            "kind": "action", "kind_label": "Strategy action",
            "date": a.due_date.isoformat(),
            "overdue": a.due_date < today,
            "status": a.status,
            "title": a.title,
            "about": f"{ln['product']} · {ln['supplier']}" if ln else None,
            "to": f"/strategy/{a.playbook_slug}?tab=actions", "cta": "Open in Actions Management",
        })

    items.sort(key=lambda i: (not i.get("overdue", False), i["date"]))
    return {
        "horizon_days": HORIZON_DAYS,
        "items": items,
        "can_view_contracts": can_contracts,
        "can_edit_contracts": has_permission(db, user, team_id, "contracts.edit") if can_contracts else False,
        "contracts_on_file": contracts_on_file,
    }


def _open_lines(lines: list[dict]) -> list[dict]:
    """Lines whose savings potential counts on the home: priced above
    should-cost with a yearly figure, negotiation not Agreed."""
    return [ln for ln in lines
            if ln["stage"] != "agreed" and (ln["per_year_reporting"] or 0) > 0]


def _savings_by_product(lines: list[dict]) -> list[dict]:
    """Savings potential per product, the home's bar chart: the same per-line
    figure as the decision lines, added up over each product's supplier lines
    (agreed lines left out). The bars add up to totals.open_per_year."""
    agg: dict[str, dict] = {}
    for ln in _open_lines(lines):
        v = ln["per_year_reporting"]
        e = agg.setdefault(ln["product_id"], {
            "product_id": ln["product_id"], "product": ln["product"], "per_year": 0.0,
            "lines": 0, "suppliers": [], "above_threshold": False,
            "cost_model_id": ln["cost_model_id"], "_top": v,
        })
        e["per_year"] += v
        e["lines"] += 1
        if ln["supplier"] and ln["supplier"] not in e["suppliers"]:
            e["suppliers"].append(ln["supplier"])
        e["above_threshold"] = e["above_threshold"] or ln["verdict"] == "challenge"
        if v > e["_top"]:
            e["_top"], e["cost_model_id"] = v, ln["cost_model_id"]
    rows = []
    for e in agg.values():
        e.pop("_top")
        e["per_year"] = round(e["per_year"])
        rows.append(e)
    rows.sort(key=lambda r: (-r["per_year"], r["product"] or ""))
    return rows


def _trend(db: Session, models: dict, lines: list[dict], n: int = TREND_LINES) -> list[dict]:
    """Price paid and should-cost by quarter for the top open lines by savings
    potential, from the Evolution page's own engine (calculate_evolution, in
    the line's currency and unit). The window ends at the later of the latest
    price paid and the latest quarter with index data, TREND_QUARTERS long."""
    from app.schemas.costing import EvolutionRequest
    from app.services.costing_engine import calculate_evolution, latest_data_quarter

    top = sorted(_open_lines(lines), key=lambda r: r["per_year_reporting"], reverse=True)[:n]
    prices = _price_at(db, [uuid.UUID(ln["cost_model_id"]) for ln in top])
    out = []
    for ln in top:
        cm = models.get(uuid.UUID(ln["cost_model_id"]))
        if cm is None or cm.current_formula is None:
            continue
        paid = sorted((y, q) for c, y, q in prices if c == cm.id)
        try:
            data_yq = tuple(latest_data_quarter(db, cm))
        except Exception:
            data_yq = None
        ends = [yq for yq in (paid[-1] if paid else None, data_yq) if yq]
        if not ends:
            continue
        ty, tq = max(ends)
        fy, fq = ty, tq
        for _ in range(TREND_QUARTERS - 1):
            fy, fq = _prev_q(fy, fq)
        try:
            res = calculate_evolution(db, cm, EvolutionRequest(
                cost_model_id=cm.id, from_year=fy, from_quarter=fq, to_year=ty, to_quarter=tq))
        except Exception:
            continue
        points = [{"period": _qlabel(p.year, p.quarter), "year": p.year, "quarter": p.quarter,
                   "price": _r(p.actual), "should_cost": _r(p.theoretical)} for p in res.periods]
        if len(points) < 2:
            continue
        out.append({
            **{k: ln[k] for k in ("cost_model_id", "product", "supplier", "currency", "unit", "verdict",
                                  "stage", "per_year_reporting", "price", "should_cost", "gap_pct",
                                  "price_quarter", "should_cost_quarter")},
            "points": points,
        })
    return out


# ── Category dashboard sections (profiles round, Dec 2026) ───────────────────

def _qord(y: int, q: int) -> int:
    return y * 4 + q


def _qlabel_key(label: str) -> tuple[str, str]:
    """Sort key for a "Q2-26" label: year, then quarter."""
    return (label[-2:], label[1:2])


def last_seen(user: User, now: datetime | None = None) -> tuple[datetime, bool]:
    """The person's previous visit to the home and whether this is a first
    visit. Read from their prefs (`home.lastSeenAt`, the ISO time the page
    writes once it has loaded), so the counts run from the visit before this
    one. A missing, unreadable or future time reads as a first visit: the last
    SINCE_DEFAULT_DAYS days."""
    now = now or datetime.now(timezone.utc)
    prefs = user.workspace_prefs if isinstance(user.workspace_prefs, dict) else {}
    home = prefs.get("home") if isinstance(prefs.get("home"), dict) else {}
    raw = home.get("lastSeenAt")
    if isinstance(raw, str) and raw.strip():
        try:
            seen = datetime.fromisoformat(raw.strip().replace("Z", "+00:00"))
        except ValueError:
            seen = None
        if seen is not None:
            if seen.tzinfo is None:
                seen = seen.replace(tzinfo=timezone.utc)
            if seen <= now:
                return seen, False
    return now - timedelta(days=SINCE_DEFAULT_DAYS), True


def _since(db: Session, user: User, team_id: uuid.UUID, moves: list[dict],
           needs: list[dict], threshold: dict) -> dict:
    """The "since the last visit" strip.

    alerts           alerts fired for the team after the previous visit (the
                     Alerts page's history, AlertEvent), by kind
    above_threshold  lines above threshold now (the home's own list)
    index_moves_past_threshold
                     indexes behind our lines whose latest quarter's move
                     reaches the team threshold: the Alerts page's "Right now"
                     rule (services.alerts.preview_team_alerts: move_crosses on
                     the unrounded move, at the threshold's value), so the two
                     pages count the same moves."""
    from app.models.alerts import AlertEvent
    from app.services.trigger_radar import move_crosses

    start, first = last_seen(user)
    by_type = {t: int(n) for t, n in (
        db.query(AlertEvent.trigger_type, func.count(AlertEvent.id))
        .filter(AlertEvent.team_id == team_id, AlertEvent.triggered_at > start)
        .group_by(AlertEvent.trigger_type)
        .all()
    )}
    past = [m for m in moves
            if move_crosses(m.get("move_pct_exact", m.get("move_pct")), threshold["value"])]
    return {
        "from": start.isoformat(),
        "first_visit": first,
        "default_days": SINCE_DEFAULT_DAYS,
        "alerts": sum(by_type.values()),
        "alerts_by_type": by_type,
        "above_threshold": len(needs),
        "index_moves_past_threshold": len(past),
        "index_moves": [{"commodity_id": m["commodity_id"], "name": m["name"], "move_pct": m["move_pct"],
                         "from_quarter": m["from_quarter"], "to_quarter": m["to_quarter"]} for m in past],
        "index_quarters": sorted({m["to_quarter"] for m in past if m.get("to_quarter")}, key=_qlabel_key),
    }


def _buy_windows(db: Session, models: dict) -> dict[str, dict]:
    """Forecast's Buy windows, per supplier line: should-cost today against its
    average over the four quarters before, ±3% for "Cheap now" / "Expensive
    now" (routers.portfolio._buy_signal, the GET /api/portfolio/buy-windows
    engine), keyed by cost model id. A signal belongs to a line, not to an
    index: the outlook lists, per index, the signals of the lines it drives."""
    from app.routers.portfolio import _buy_signal

    out: dict[str, dict] = {}
    for cm in models.values():
        try:
            w = _buy_signal(db, cm)
        except Exception:  # one line's history must not take the home down
            log.warning("buy window failed for cost model %s", cm.id, exc_info=True)
            continue
        if w is None:
            continue
        out[str(cm.id)] = {
            "cost_model_id": str(cm.id), "product": w.product_name, "supplier": w.supplier_name,
            "region": w.region, "currency": w.currency,
            "current_should_cost": w.current_should_cost, "avg_4q": w.avg_4q,
            "deviation_pct": w.deviation_pct, "signal": w.signal,
        }
    return out


def _outlook(db: Session, team_id: uuid.UUID, models: dict, buy: dict[str, dict] | None) -> list[dict]:
    """Forecast's Index outlook (components/lists/IndexOutlook.jsx), read on
    the server with the same pieces and the same rules:

    * the indexes under the team's formulas (each cost model's current formula
      version), the ones driving most products first, then by total weight;
    * their published quarters (data_resolver.resolve_index_values, the
      team's own values, from four years back), in the region with the newest
      quarter;
    * their forward line (index_projection.latest_projection: the Library
      forecast published with the series when it has one, else our latest
      stored trend), keeping only quarters after the last published one;
    * the status words, and the change from the latest published value to
      the last forward quarter.

    Each index also carries the buy-window signal of every supplier line it
    drives (`_buy_windows`); no signal is made up for an index itself."""
    from app.models.index_data import CommodityIndex
    from app.services.data_resolver import resolve_index_values
    from app.services.index_projection import latest_projection

    usage: dict[int, dict] = {}
    for cm in models.values():
        fv = cm.current_formula
        if fv is None:
            continue
        for c in fv.components:
            if not c.commodity_id:
                continue
            u = usage.setdefault(c.commodity_id, {"products": set(), "weight": 0.0, "lines": []})
            u["products"].add(str(cm.product_id))
            u["weight"] += float(c.weight or 0)
            if str(cm.id) not in u["lines"]:
                u["lines"].append(str(cm.id))
    if not usage:
        return []
    meta = {i: (n, unit) for i, n, unit in db.query(
        CommodityIndex.id, CommodityIndex.name, CommodityIndex.unit).filter(CommodityIndex.id.in_(list(usage)))}
    order = sorted(usage, key=lambda cid: (-len(usage[cid]["products"]), -usage[cid]["weight"]))
    from_year = date.today().year - OUTLOOK_LOOKBACK_YEARS

    out = []
    for cid in order:
        name, unit = meta.get(cid, (None, None))
        if not name:
            continue
        rows = [r for r in resolve_index_values(db, team_id, commodity_name=name, from_year=from_year)
                if r.value is not None]
        if not rows:
            continue
        # One region per index: the one with the newest quarter (the first
        # such row on a tie, as the Forecast page picks it).
        newest = rows[0]
        for r in rows[1:]:
            if _qord(r.year, r.quarter) > _qord(newest.year, newest.quarter):
                newest = r
        region = newest.region
        pts = sorted(((r.year, r.quarter, float(r.value)) for r in rows if r.region == region),
                     key=lambda p: _qord(p[0], p[1]))
        ly, lq, latest = pts[-1]

        run = latest_projection(db, cid, region)
        status = run.status if run is not None else "none"
        fwd, stale = [], False
        if run is not None and run.status in FORWARD_STATUSES:
            last_obs = _qord(ly, lq)
            fwd = sorted((p for p in (run.points or []) if _qord(p.year, p.quarter) > last_obs),
                         key=lambda p: _qord(p.year, p.quarter))
            # Only our own trend can be fitted before the latest published
            # quarter; the Library forecast is dated by its vintage.
            if run.status == "fitted" and run.history_to_year is not None:
                stale = _qord(run.history_to_year, run.history_to_quarter) < last_obs
            if not fwd:
                status = "superseded" if run.status == "fitted" else "source_past"
        last = fwd[-1] if fwd else None
        change = ((float(last.value) - latest) / latest * 100) if (last is not None and latest) else None

        lines = usage[cid]["lines"]
        bw = None
        if buy is not None:
            sig = [buy[i] for i in lines if i in buy]
            counts = {k: 0 for k in ("expensive", "neutral", "cheap", "insufficient")}
            for s in sig:
                counts[s["signal"]] = counts.get(s["signal"], 0) + 1
            # Furthest from its four-quarter average first.
            sig.sort(key=lambda s: (s["deviation_pct"] is None, -abs(s["deviation_pct"] or 0)))
            bw = {"counts": counts, "lines": sig}

        out.append({
            "commodity_id": cid,
            "name": name,
            "region": region,
            "unit": unit,
            "products": len(usage[cid]["products"]),
            "line_count": len(lines),
            "history": [{"period": _qlabel(y, q), "year": y, "quarter": q, "value": _r(v, 2)}
                        for y, q, v in pts[-OUTLOOK_HISTORY_QUARTERS:]],
            "latest": _r(latest, 2),
            "latest_period": _qlabel(ly, lq),
            "forward": [{"period": _qlabel(p.year, p.quarter), "year": p.year, "quarter": p.quarter,
                         "value": _r(p.value, 2), "ci_lo": _r(getattr(p, "ci_lo", None), 2),
                         "ci_hi": _r(getattr(p, "ci_hi", None), 2)} for p in fwd],
            "to_period": _qlabel(last.year, last.quarter) if last is not None else None,
            "change_pct": _r(change, 1),
            "status": status,
            "status_label": OUTLOOK_STATUS.get(status, OUTLOOK_STATUS["none"]),
            "method": getattr(run, "method", None),
            "vintage_at": run.vintage_at.isoformat() if run is not None and run.vintage_at else None,
            "stale": stale,
            "buy_window": bw,
            "to": f"/indexes/{cid}?region={region}",
        })
    return out


def _followed(db: Session, user: User, team_id: uuid.UUID) -> dict:
    """The Market overview's followed products, from its own service
    (journey_home_market._team_block, with the caller's own rights): each
    Portfolio product linked to a Library formula, with its 12-month cost
    index, 3-month move, cycle position, 6-month direction and price gap.
    Largest 3-month move first, as on the Market overview."""
    from app.services import journey_home_market as jm
    from app.services.intel_catalogue import get_catalogue

    team = jm._team_ref(db, user, team_id)
    if team is None:
        return {"markets": [], "tracked_count": 0, "untracked_products": 0, "notes": []}
    block = jm._team_block(db, get_catalogue(db), team)
    return {
        "markets": block.get("markets") or [],
        "tracked_count": block.get("tracked_count") or 0,
        "untracked_products": block.get("untracked_products") or 0,
        "notes": block.get("notes") or [],
    }


def _guarded(db: Session, label: str, fn, default=None):
    """A Category dashboard section that fails shows as unavailable (None);
    the rest of the home, and Monitor, which reads this call too, still load.
    Each section runs in a savepoint, so a database error inside one is rolled
    back to it and the queries after it still run. These sections only read."""
    try:
        with db.begin_nested():
            return fn()
    except Exception:
        log.exception("price-rise home: %s failed", label)
        return default


# ── entry points ──────────────────────────────────────────────────────────────

def index_moves_now(db: Session, team_id: uuid.UUID) -> list[dict]:
    """Every index behind the team's lines, latest quarter with data against the
    one before, with the money effect on our lines: the same figures as the
    home's "What moved" block. Alerts reads this for its "right now" list, so
    the two pages never disagree on a move. The caller checks rights."""
    from app.routers.portfolio import _portfolio_summary, _team_cost_models
    from app.services.data_resolver import index_lookup_cache

    with index_lookup_cache():
        models = {cm.id: cm for cm in _team_cost_models(db, team_id)}
        summary = _portfolio_summary(db, team_id, REPORTING_CCY)
        lines, breakdowns = _lines(db, team_id, models, summary, None)
        return _moved(db, team_id, lines, breakdowns, top_n=None, models=models)


def build(db: Session, user: User, team_id: uuid.UUID | None, *, dashboard: bool = True) -> dict:
    """`dashboard=False` leaves out the home-only blocks (buy windows, outlook,
    followed products) for pages that read the same lines, such as Monitor."""
    if team_id is None:
        raise HTTPException(422, "team_id is required")
    require_permission(db, user, team_id, "costing.view")

    from app.routers.portfolio import _portfolio_summary, _team_cost_models
    from app.services.data_resolver import index_lookup_cache

    thr = effective_threshold(db, team_id)
    threshold = {"value": thr.value, "unit": thr.unit, "source": thr.source}

    with index_lookup_cache():
        models = {cm.id: cm for cm in _team_cost_models(db, team_id)}
        summary = _portfolio_summary(db, team_id, REPORTING_CCY)
        lines, breakdowns = _lines(db, team_id, models, summary, threshold)
        # Every index that moved, ranked; `moved` stays the top five (Monitor
        # and the older tests read it), `index_moves` is the whole list.
        index_moves = _moved(db, team_id, lines, breakdowns, top_n=None, models=models)
        moved = index_moves[:MOVED_TOP_N]
        trend = _trend(db, models, lines)
        buy = _guarded(db, "buy windows", lambda: _buy_windows(db, models)) if dashboard else None
        outlook = _guarded(db, "outlook", lambda: _outlook(db, team_id, models, buy)) if dashboard else None
        followed = _guarded(db, "followed products", lambda: _followed(db, user, team_id)) if dashboard else None

    watch_rank = 0
    for ln in lines:
        if ln["verdict"] == "watch" and ln["stage"] == "watch":
            ln["why"] = _why(ln, watch_rank, threshold)
            watch_rank += 1
        elif ln["verdict"] == "watch":
            ln["why"] = _why(ln, 99, threshold)
        else:
            ln["why"] = _why(ln, 99, threshold) if ln["verdict"] == "challenge" else None
        # "Analyse price change" lands on the product home's price check
        # (FairCheck, id="price-check"), not the top of the page.
        ln["next"] = {"label": "Analyse price change", "to": f"/portfolio/{ln['cost_model_id']}#price-check"}

    negotiations = _negotiations(db, team_id, lines, models)
    # One next step per line: a line already in negotiation carries its
    # negotiation's next step on its "Needs a decision" card too.
    neg_next = {n["cost_model_id"]: n for n in negotiations}
    for ln in lines:
        n = neg_next.get(ln["cost_model_id"])
        if n is not None and ln["stage"] == "negotiating":
            ln["next"] = n["next"]
            ln["step_reached"] = n["step_reached"]

    # The one next-step rule (product_home.next_step), the same key the product
    # page and every list line carry, so a line shows one next step wherever it
    # appears. The page turns the key into its button (components/product/
    # nextStep.js); `next` stays as the fallback for steps that lead away from
    # the line (an agreed line's outcome).
    from app.services.product_home import next_step
    can_act = (has_permission(db, user, team_id, "cost_models.edit")
               and has_permission(db, user, team_id, "prices.edit"))
    for ln in lines:
        ln["next_step"] = next_step(
            negotiation_state=ln["negotiation_state"], has_price=ln["price"] is not None,
            past_threshold=ln["verdict"] == "challenge", gap=ln["gap"], can_act=can_act)
    step_of = {ln["cost_model_id"]: ln["next_step"] for ln in lines}
    for n in negotiations:
        n["next_step"] = step_of.get(n["cost_model_id"])

    # The one "needs an answer" rule (routers.portfolio.needs_answer): past
    # the threshold and not Agreed. Lines in negotiation stay in the queue.
    needs = [ln for ln in lines if ln["verdict"] == "challenge" and ln["stage"] != "agreed"]
    # A line already in negotiation or agreed shows under Open negotiations, not here.
    watch = [ln for ln in lines if ln["verdict"] == "watch" and ln["stage"] == "watch"]
    fine = [ln for ln in lines if ln["verdict"] == "fine"]
    latest = max(((ln["price_quarter"] or "") for ln in lines), default=None,
                 key=lambda s: (s[-2:], s[1:2]) if s else ("", ""))

    def _sum(rows):
        vals = [r["per_year_reporting"] for r in rows if r["per_year_reporting"]]
        return round(sum(max(v, 0) for v in vals)) if vals else 0

    # The quarters "what moved" compares, and the latest price quarter, so the
    # page can say when the index data stops short of the prices.
    moved_window = None
    if moved:
        moved_window = {"from": moved[0]["from_quarter"], "to": moved[0]["to_quarter"]}
    else:
        spans = [(b[2], b[3]) for b in breakdowns.values()]
        if spans:
            f, t = max(spans, key=lambda ft: ft[1])
            moved_window = {"from": _qlabel(*f), "to": _qlabel(*t)}

    return {
        "team_id": str(team_id),
        "reporting_currency": REPORTING_CCY,
        "threshold": threshold,
        "latest_price_quarter": latest or None,
        "money_definition": MONEY_DEFINITION,
        "can_edit": has_permission(db, user, team_id, "cost_models.edit"),
        "counts": {
            "lines": len(lines), "needs_decision": len(needs), "watch": len(watch), "fine": len(fine),
            "negotiating": sum(1 for ln in lines if ln["stage"] == "negotiating"),
            "agreed": sum(1 for ln in lines if ln["stage"] == "agreed"),
            # Within threshold: above should-cost, under the threshold, not
            # agreed (in negotiation included), the KPI beside within_per_year.
            "within": sum(1 for ln in lines if ln["verdict"] == "watch" and ln["stage"] != "agreed"),
        },
        "totals": {
            "needs_decision_per_year": _sum(needs), "watch_per_year": _sum(watch),
            # Every open line above should-cost (the bar chart's total): above
            # threshold + within threshold, lines in negotiation included.
            "open_per_year": _sum(_open_lines(lines)),
            "within_per_year": _sum([ln for ln in _open_lines(lines) if ln["verdict"] == "watch"]),
        },
        "savings_by_product": _savings_by_product(lines),
        "trend": trend,
        "needs_decision": needs,
        "watch": watch,
        "negotiations": negotiations,
        "moved": moved,
        "moved_window": moved_window,
        "coming_up": _coming_up(db, user, team_id, lines),
        # Category dashboard (profiles round). A section that failed is None.
        "index_moves": index_moves,
        "since": _guarded(db, "since the last visit", lambda: _since(db, user, team_id, index_moves, needs, threshold)),
        "outlook": outlook,
        "followed": followed,
    }
