"""One product home (local journeys build, Nov 2026).

`/portfolio/:id` is the one page for a product line (one product from one
supplier). This module assembles, in one read, what that page answers first.
It computes nothing new: every number comes from an engine that already
exists, so the product home, the lists and the brief agree.

    answer       should-cost now, last price paid, gap (EUR/unit and %), and
                 money per year at today's gap. Should-cost "now" is the one
                 every list uses: `latest_data_quarter` + `calculate_should_cost`
                 (portfolio summary, brief). Money per year = gap x the volume
                 bought in the last four quarters with volumes; Spend = what was
                 paid in those quarters, each quarter's price x its volume.
    fair_check   "Is this rise fair?" over a window the buyer picks (default:
                 the last four quarters ending at the latest price). Index move
                 per cost line from the price-change analyzer
                 (`calculate_price_change`, the Pricing page's engine); the EUR
                 effect per line from the should-cost breakdown at both ends
                 (`calculate_should_cost_breakdown`), so the lines add up to the
                 should-cost move. Beside it, what the supplier's own price did.
    siblings     the team's other lines for the same product, with price paid.
    library      the catalogue product this line is built on (its pid) and the
                 team's suppliers matched to Library producers
                 (`supplier_trust.team_producer_map`), so the page can tag makers.
    strategy     strategy actions that name this line (`cost_model_id`), plus
                 the open actions of the product's categories as context.
    outcome      once the flag says Agreed and a new starting point sits after
                 the last price paid: the agreed price, the last price paid
                 and the reduction against it (per unit and per year).
    contract     the contract covering the line and its notice date, for a
                 person who may read contracts.

Rights: reading needs `costing.view` on the line's team (the router checks
it). Strategy actions are added only when the person may read strategy.
"""
from __future__ import annotations

import uuid
from datetime import date

from sqlalchemy.orm import Session

from app.models.audit_log import AuditLog
from app.models.cost_model import CostModel
from app.models.formula_template import FormulaTemplate
from app.models.price_data import ActualPrice
from app.models.actual_volume import ActualVolume
from app.models.user import User
from app.schemas.costing import PriceChangeRequest
from app.services.costing_engine import (
    calculate_price_change, calculate_should_cost, calculate_should_cost_breakdown,
    latest_data_quarter, quantity_in_product_unit,
)
from app.services.permissions import has_permission
from app.services.thresholds import effective_threshold

# Quarters in the default "is this rise fair?" window and in the volume behind
# "money per year".
WINDOW_QUARTERS = 4
VOLUME_QUARTERS = 4
# A supplier change within this share of the starting price of what costs did
# reads as fair (rounding, a carried month, a small freight move).
FAIR_TOLERANCE = 0.015
# Below this share of the rise explained by costs, the verdict is "not justified".
NOT_JUSTIFIED_SHARE = 0.25


def qlabel(y: int | None, q: int | None) -> str | None:
    return f"Q{q}-{str(y)[-2:]}" if y and q else None


def shift_quarter(y: int, q: int, n: int) -> tuple[int, int]:
    """(y, q) moved n quarters (negative = back)."""
    idx = y * 4 + (q - 1) + n
    return idx // 4, idx % 4 + 1


def _r(v, nd=2):
    return round(v, nd) if v is not None else None


# ── Answer: should-cost now, last price paid, gap, money per year ────────────

def _prices(db: Session, cm: CostModel) -> dict[tuple[int, int], float]:
    return {(y, q): float(p) for y, q, p in db.query(
        ActualPrice.year, ActualPrice.quarter, ActualPrice.price,
    ).filter(ActualPrice.cost_model_id == cm.id)}


# ── The year behind both money figures (consolidation C6, fix round) ─────────
#
# "€ a year at today's gap" and "Spend" count the same quarters: the last four
# quarters with a volume on record. Spend is what was actually paid in them,
# each quarter's price × that quarter's volume. A quarter in that window with
# a volume but no price adds nothing to Spend (no price is filled in for it).
# The product home, the brief, the portfolio summary and the strategy engine's
# yearly spend (services.strategy.TeamContext.spend, which My products, My
# suppliers, the supplier page and the categories read) all call these two.

def year_window(volumes: dict, n: int = VOLUME_QUARTERS) -> list[tuple[int, int]]:
    """The last `n` quarters with a volume, newest first. `volumes` maps
    (year, quarter) to the quantity bought."""
    return sorted(volumes, reverse=True)[:n]


def paid_in_window(prices: dict, volumes: dict, n: int = VOLUME_QUARTERS) -> list[tuple]:
    """Spend's terms: `(period, price, quantity)` for each quarter of
    `year_window` that has a price. Sum price × quantity for Spend."""
    return [(p, prices[p], volumes[p]) for p in year_window(volumes, n) if p in prices]


def _volumes(db: Session, cm: CostModel) -> dict[tuple[int, int], float]:
    """Every quarter's volume for the line, in the product's unit."""
    return {(v.year, v.quarter): quantity_in_product_unit(float(v.volume), v.unit, cm.product.unit)
            for v in db.query(ActualVolume).filter(ActualVolume.cost_model_id == cm.id)}


def _volume_last_quarters(db: Session, cm: CostModel, n: int = VOLUME_QUARTERS, volumes: dict | None = None):
    """Volume bought in the last `n` quarters with a volume, in the product's
    unit, and the quarters it covers (the priority matrix's trailing volume)."""
    volumes = _volumes(db, cm) if volumes is None else volumes
    window = year_window(volumes, n)
    if not window:
        return None, None
    total = sum(volumes[p] for p in window)
    return total, [qlabel(*window[-1]), qlabel(*window[0])]


def line_answer(db: Session, cm: CostModel, prices: dict | None = None) -> dict:
    """The answer a line gives at the top of its page, with the definitions the
    lists use (portfolio summary): should-cost at the latest quarter with data,
    gap = last price paid - should-cost, gap % of the should-cost."""
    prices = _prices(db, cm) if prices is None else prices
    y, q = latest_data_quarter(db, cm)
    sc = calculate_should_cost(db, cm, target_year=y, target_quarter=q).should_cost if cm.current_formula else None
    last = max(prices) if prices else None
    paid = prices[last] if last else None
    gap = (paid - sc) if (paid is not None and sc is not None) else None
    gap_pct = (gap / sc * 100) if (gap is not None and sc) else None
    volumes = _volumes(db, cm)
    vol, vol_span = _volume_last_quarters(db, cm, volumes=volumes)
    per_year = (gap * vol) if (gap is not None and vol) else None
    # Spend: what was paid over the same quarters, each quarter's price x that
    # quarter's volume (the second labelled money figure; see year_window).
    terms = paid_in_window(prices, volumes)
    spend = sum(p * qty for _period, p, qty in terms) if terms else None
    return {
        "should_cost": _r(sc, 4),
        "as_of_year": y, "as_of_quarter": q, "as_of_label": qlabel(y, q),
        "paid": _r(paid, 4),
        "paid_year": last[0] if last else None, "paid_quarter": last[1] if last else None,
        "paid_label": qlabel(*last) if last else None,
        "gap": _r(gap, 4), "gap_pct": _r(gap_pct, 2),
        "volume_4q": _r(vol, 1), "volume_span": vol_span,
        # Signed (negative under should-cost), as the lists read it; a page
        # shows max(0, per_year): only a line above should-cost counts.
        "per_year": _r(per_year, 0),
        "spend": _r(spend, 0),
    }


# ── Is this rise fair? ───────────────────────────────────────────────────────

def _verdict(sup_change: float | None, sc_change: float, start_price: float | None) -> dict:
    """A plain verdict on the supplier's change against what costs did, both in
    money per unit over the same window."""
    if sup_change is None or not start_price:
        return {"key": "unknown", "label": "Needs two prices",
                "explained_share": None, "unexplained": None}
    tol = FAIR_TOLERANCE * start_price
    unexplained = sup_change - sc_change
    share = None
    if sup_change > 0:
        share = max(sc_change, 0.0) / sup_change
    if unexplained <= tol:
        key, label = "fair", "Fair"
    elif sup_change > tol and sc_change > 0 and (share or 0) >= NOT_JUSTIFIED_SHARE:
        key, label = "partly", "Partly justified"
    elif sup_change > tol:
        key, label = "not", "Not justified by costs"
    else:
        # The price fell or held while costs fell further.
        key, label = "not_passed", "Cost fall not passed on"
    return {"key": key, "label": label, "explained_share": _r(share, 3), "unexplained": _r(unexplained, 2)}


def fair_check(db: Session, cm: CostModel, prices: dict,
               from_yq: tuple[int, int] | None, to_yq: tuple[int, int] | None) -> dict:
    """Each cost line's index move and EUR effect on the should-cost over a
    window, against the supplier's own change over the same window."""
    data_y, data_q = latest_data_quarter(db, cm)
    price_quarters = sorted(prices)
    if to_yq is None:
        # The window ends at the latest price (not past the data), so the
        # supplier's change and the cost move cover the same quarters.
        last_price = price_quarters[-1] if price_quarters else (data_y, data_q)
        to_yq = min(last_price, (data_y, data_q))
    if from_yq is None:
        from_yq = shift_quarter(*to_yq, -WINDOW_QUARTERS)
        # A short or gappy history: start on the nearest earlier quarter with a
        # price, else the first price, so the default window compares two prices.
        if from_yq not in prices:
            earlier = [p for p in price_quarters if p < from_yq]
            later = [p for p in price_quarters if from_yq < p < to_yq]
            if earlier:
                from_yq = earlier[-1]
            elif later:
                from_yq = later[0]
    if from_yq >= to_yq:
        from_yq = shift_quarter(*to_yq, -1)
    fy, fq = from_yq
    ty, tq = to_yq

    sc_from_b = calculate_should_cost_breakdown(db, cm, fy, fq)
    sc_to_b = calculate_should_cost_breakdown(db, cm, ty, tq)
    analyzer = calculate_price_change(db, cm, PriceChangeRequest(
        cost_model_id=cm.id, from_year=fy, from_quarter=fq, to_year=ty, to_quarter=tq))

    from_by_pos = sc_from_b.components
    lines = []
    for i, c in enumerate(sc_to_b.components):
        a = analyzer.components[i] if i < len(analyzer.components) else None
        if a is not None and a.label != c.label:
            a = next((x for x in analyzer.components if x.label == c.label), None)
        prev = from_by_pos[i] if i < len(from_by_pos) and from_by_pos[i].label == c.label else \
            next((x for x in from_by_pos if x.label == c.label), None)
        effect = (c.contribution - prev.contribution) if prev is not None else None
        if a is not None:
            move = a.index_change_pct if (a.index_start and a.index_end) else None
        elif prev is not None and prev.current_value and c.current_value:
            move = (c.current_value / prev.current_value - 1) * 100
        else:
            move = None
        lines.append({
            "label": c.label,
            "commodity_id": c.commodity_id,
            "index_name": c.commodity_name,
            "line_region": c.line_region,
            "is_proxy": c.is_proxy,
            "has_index": bool(c.commodity_id),
            # Share of the price (the analyzer's weight: the pool weight scaled
            # by the margin), so the column reads like the formula.
            "weight_pct": a.weight if a is not None else _r(c.weight_pct, 2),
            "index_from": a.index_start if a is not None else (prev.current_value if prev else None),
            "index_to": a.index_end if a is not None else c.current_value,
            "index_move_pct": _r(move, 2),
            "effect": _r(effect, 2),
        })
    margin_effect = sc_to_b.margin_amount - sc_from_b.margin_amount
    if abs(margin_effect) >= 0.005:
        lines.append({"label": "Margin on top of the formula", "commodity_id": None, "index_name": None,
                      "line_region": None, "is_proxy": None, "has_index": False,
                      "weight_pct": None, "index_from": None, "index_to": None,
                      "index_move_pct": None, "effect": _r(margin_effect, 2)})

    sc_from, sc_to = sc_from_b.should_cost, sc_to_b.should_cost
    sc_change = sc_to - sc_from
    p_from, p_to = prices.get(from_yq), prices.get(to_yq)
    sup_change = (p_to - p_from) if (p_from is not None and p_to is not None) else None
    verdict = _verdict(sup_change, sc_change, p_from)
    # A new starting point inside the window re-bases the should-cost: say so.
    rebased = cm.formula_for_period(fy, fq) is not cm.formula_for_period(ty, tq)

    return {
        "from_year": fy, "from_quarter": fq, "from_label": qlabel(fy, fq),
        "to_year": ty, "to_quarter": tq, "to_label": qlabel(ty, tq),
        "should_cost_from": _r(sc_from, 2), "should_cost_to": _r(sc_to, 2),
        "should_cost_change": _r(sc_change, 2),
        "should_cost_change_pct": _r(sc_change / sc_from * 100, 2) if sc_from else None,
        "price_from": _r(p_from, 2), "price_to": _r(p_to, 2),
        "price_change": _r(sup_change, 2),
        "price_change_pct": _r(sup_change / p_from * 100, 2) if (sup_change is not None and p_from) else None,
        "verdict": verdict,
        "lines": lines,
        "advanced_formula": not sc_to_b.components and sc_to_b.margin_type != "unknown",
        "rebased_in_window": rebased,
        "price_quarters": [{"year": y, "quarter": q, "label": qlabel(y, q)} for y, q in price_quarters],
        "data_year": data_y, "data_quarter": data_q,
    }


# ── The rest of the page ─────────────────────────────────────────────────────

def _siblings(db: Session, cm: CostModel) -> list[dict]:
    """The team's other lines for the same product: who else supplies it, to
    which site, at what price."""
    others = (db.query(CostModel)
              .filter(CostModel.team_id == cm.team_id, CostModel.product_id == cm.product_id,
                      CostModel.id != cm.id).all())
    out = []
    for o in others:
        a = line_answer(db, o)
        out.append({
            "cost_model_id": o.id,
            "supplier_id": o.supplier_id,
            "supplier_name": o.supplier.name if o.supplier else None,
            "destination_country": o.destination_country,
            "region": o.region,
            "currency": o.currency,
            "negotiation_state": o.negotiation_state,
            **{k: a[k] for k in ("should_cost", "paid", "paid_label", "gap", "gap_pct")},
        })
    out.sort(key=lambda r: (r["paid"] is None, r["paid"] or 0))
    return out


def _library(db: Session, cm: CostModel) -> dict:
    """The catalogue product this line is built on, and the team's suppliers
    that resolve to a Library producer (for 'our supplier' tags)."""
    from app.services.supplier_trust import team_producer_map

    template = None
    tid = cm.product.formula_template_id
    if tid:
        template = db.get(FormulaTemplate, tid)
        if template is not None and template.team_id is not None and template.origin_id:
            template = db.get(FormulaTemplate, template.origin_id)
    pid = template.code if (template is not None and template.team_id is None) else None
    ours = []
    try:
        pmap = team_producer_map(db, cm.team_id)
    except Exception:   # a resolver hiccup must not take the page down
        pmap = {}
    if pmap:
        from app.models.supplier import Supplier
        names = dict(db.query(Supplier.id, Supplier.name).filter(Supplier.id.in_(list(pmap))).all())
        ours = [{"supplier_id": sid, "supplier_name": names.get(sid), "producer_id": str(prod)}
                for sid, prod in pmap.items()]
    this_producer = pmap.get(cm.supplier_id) if cm.supplier_id else None
    return {
        "pid": pid,
        "template_id": str(template.id) if template is not None else None,
        "template_name": template.name if template is not None else None,
        "our_producers": ours,
        "this_supplier_producer_id": str(this_producer) if this_producer else None,
    }


def _strategy(db: Session, user: User, cm: CostModel) -> dict | None:
    """Actions that name this line, and the open actions of the categories the
    product belongs to (context until every action names its line)."""
    if not has_permission(db, user, cm.team_id, "strategy.view"):
        return None
    from app.models.strategy import Playbook, StrategyAction, StrategyRecord
    from app.services import strategy as svc
    from app.services.effective_lines import effective_lines

    eff = effective_lines(db, [cm.product_id]).get(cm.product_id)
    slugs: set[str] = set()
    if eff is not None:
        for s in svc.playbooks_by_line(db, eff.line_ids).values():
            slugs |= s
    linked = db.query(StrategyAction).filter(
        StrategyAction.team_id == cm.team_id, StrategyAction.cost_model_id == cm.id).all()
    slugs |= {a.playbook_slug for a in linked}
    names = dict(db.query(Playbook.slug, Playbook.name).filter(Playbook.slug.in_(slugs)).all()) if slugs else {}
    adopted = {s for (s,) in db.query(StrategyRecord.playbook_slug).filter(
        StrategyRecord.team_id == cm.team_id, StrategyRecord.playbook_slug.in_(slugs))} if slugs else set()

    def rows(actions):
        out = []
        for slug in sorted({a.playbook_slug for a in actions}):
            out += svc.action_rows(db, cm.team_id, slug, [a for a in actions if a.playbook_slug == slug])
        return out

    linked_rows = rows(linked)
    linked_ids = {a.id for a in linked}
    others = db.query(StrategyAction).filter(
        StrategyAction.team_id == cm.team_id, StrategyAction.playbook_slug.in_(slugs),
        StrategyAction.status != "Done").all() if slugs else []
    # Actions naming another line belong on that line's page.
    others = [a for a in others if a.id not in linked_ids and a.cost_model_id is None]
    other_rows = rows(others)
    other_rows.sort(key=lambda r: (not r["overdue"], r["due_date"] or date.max))
    # A category the team has started comes first: the page's next step for a
    # line with nothing to challenge opens that plan, not a new one.
    return {
        "categories": sorted(
            ({"slug": s, "name": names.get(s, s), "adopted": s in adopted} for s in slugs),
            key=lambda c: (not c["adopted"], c["slug"])),
        "linked": linked_rows,
        "category_open": other_rows,
        "can_edit": has_permission(db, user, cm.team_id, "strategy.edit"),
    }


def _flag_set(db: Session, cm: CostModel) -> dict | None:
    """Who set the negotiation flag last, from the activity log."""
    row = (db.query(AuditLog)
           .filter(AuditLog.team_id == cm.team_id, AuditLog.entity_type == "cost_model_flag",
                   AuditLog.entity_id == str(cm.id))
           .order_by(AuditLog.timestamp.desc()).first())
    if row is None:
        return None
    who = db.get(User, row.user_id)
    return {"state": (row.new_value or {}).get("negotiation_state"),
            "by": (who.display_name or who.email) if who else None,
            "at": row.timestamp.isoformat() if row.timestamp else None}


def _outcome(cm: CostModel, answer: dict) -> dict | None:
    """The recorded outcome: an Agreed flag with a starting point set after the
    last price paid (the agreed price from that quarter), against the last
    price paid before it. No supplier ask is stored, so the reduction is
    measured from the last price paid; `ask`, `ask_label`, `held_below_ask`
    and `held_per_year` stay as aliases for the pages that read them first."""
    fv = cm.current_formula
    if fv is None or cm.negotiation_state != "agreed":
        return None
    paid_yq = (answer["paid_year"], answer["paid_quarter"]) if answer["paid_year"] else None
    if paid_yq is None or (fv.base_year, fv.base_quarter) <= paid_yq:
        return None
    agreed = float(fv.base_price)
    last_paid = answer["paid"]
    reduction = last_paid - agreed if last_paid is not None else None
    vol = answer["volume_4q"]
    per_year = _r(reduction * vol, 0) if (reduction is not None and vol) else None
    return {
        "agreed_price": _r(agreed, 2), "from_year": fv.base_year, "from_quarter": fv.base_quarter,
        "from_label": qlabel(fv.base_year, fv.base_quarter),
        # The formula version that holds the agreed price (the outcome panel
        # replaces it when the outcome changes).
        "version_id": fv.id,
        "last_paid": _r(last_paid, 2), "last_paid_label": answer["paid_label"],
        "reduction_vs_last_paid": _r(reduction, 2),
        "reduction_per_year": per_year,
        # Aliases, same values.
        "ask": _r(last_paid, 2), "ask_label": answer["paid_label"],
        "held_below_ask": _r(reduction, 2),
        "held_per_year": per_year,
    }


def _pending_start(cm: CostModel, answer: dict) -> dict | None:
    """A starting point that begins after the last price paid, whatever the
    flag says: an agreed price waiting for its quarter. After a re-flag the
    outcome reads None, but this version is still there, and recording a new
    outcome replaces it rather than stacking a second one on top."""
    fv = cm.current_formula
    if fv is None or not answer["paid_year"]:
        return None
    if (fv.base_year, fv.base_quarter) <= (answer["paid_year"], answer["paid_quarter"]):
        return None
    if len(cm.formula_versions) < 2:
        return None   # the only version: never a candidate for replacing
    return {"version_id": fv.id, "price": _r(float(fv.base_price), 2),
            "year": fv.base_year, "quarter": fv.base_quarter,
            "label": qlabel(fv.base_year, fv.base_quarter)}


def _contract(db: Session, user: User, cm: CostModel) -> dict | None:
    """The contract that covers this line (soonest notice date first), for a
    person who may read contracts. None when they may not, so the page never
    asks for what it would be refused."""
    if not has_permission(db, user, cm.team_id, "contracts.view"):
        return None
    from app.models.contract import Contract, ContractCostModel

    rows = (db.query(Contract)
            .join(ContractCostModel, ContractCostModel.contract_id == Contract.id)
            .filter(Contract.team_id == cm.team_id, ContractCostModel.cost_model_id == cm.id)
            .order_by(Contract.notice_deadline.asc().nullslast(), Contract.created_at.desc())
            .all())
    can_edit = has_permission(db, user, cm.team_id, "contracts.edit")
    if not rows:
        return {"covered": None, "can_edit": can_edit}
    c = rows[0]
    days = (c.notice_deadline - date.today()).days if c.notice_deadline else None
    return {
        "covered": {"id": str(c.id), "reference": c.reference,
                    "notice_deadline": c.notice_deadline.isoformat() if c.notice_deadline else None,
                    "days_to_notice": days,
                    "term_end": c.term_end.isoformat() if c.term_end else None},
        "can_edit": can_edit,
    }


# ── One thread: the story of the line, in date order (consolidation C9) ──────
#
# Read-merges what already exists; stores nothing new:
#   status      the negotiation flag's changes (activity log, `cost_model_flag`)
#   claim       what the supplier said (supplier_claims, the prep page's rows).
#               Its verdict is computed on the prep page, off the brief; the
#               thread shows what was said and links there.
#   note        team notes, replies under their parent (cost_model_notes)
#   outcome     the recorded outcome (`_outcome`), dated by the write of the
#               formula version that holds the agreed price
#   action      Strategy actions that name this line (created), and their
#   action_status  status changes (activity log, `strategy_action`)
# One "Save the outcome" writes several of these within seconds (the version,
# the flag, the linked actions, a note); they fold into the outcome entry as
# its `parts`, so one event reads as one entry.

OUTCOME_FOLD_SECONDS = 120
_STATE_LABEL = {"none": "No flag", "in_negotiation": "In negotiation",
                "under_review": "Under review", "agreed": "Agreed"}


def _aware(ts):
    """Every source's timestamp as an aware datetime (naive = UTC)."""
    from datetime import timezone
    if ts is None:
        return None
    return ts if ts.tzinfo is not None else ts.replace(tzinfo=timezone.utc)


def _iso(ts) -> str | None:
    ts = _aware(ts)
    return ts.isoformat() if ts is not None else None


def _claim_drivers(db: Session, cm: CostModel, as_of: tuple[int, int]) -> list[str]:
    """The cost lines a claim can name: the effective lines of the version in
    force at the as-of quarter, as the brief and the prep page read them."""
    from app.services.costing_engine import get_effective_lines
    fv = cm.formula_for_period(*as_of) if as_of[0] else cm.current_formula
    if fv is None:
        return []
    try:
        lines, _ = get_effective_lines(db, fv, cm)
    except Exception:   # a resolver hiccup must not take the thread down
        lines = list(fv.components or [])
    return [ln.label for ln in lines if getattr(ln, "label", None)]


def thread(db: Session, user: User, cm: CostModel) -> dict:
    """Everything that happened on this line, oldest first, and what the
    person may add to it. Rights: reading needs `costing.view` (the router
    checks it); Strategy actions appear only for a person who may read
    strategy, as on the product home."""
    from app.models.collaboration import CostModelNote
    from app.models.negotiation_prep import SupplierClaim
    from app.models.strategy import StrategyAction

    team_id = cm.team_id
    entries: list[dict] = []
    user_ids: set = set()

    # Status changes. A re-save of the same state is not a change.
    flag_rows = (db.query(AuditLog)
                 .filter(AuditLog.team_id == team_id, AuditLog.entity_type == "cost_model_flag",
                         AuditLog.entity_id == str(cm.id))
                 .order_by(AuditLog.timestamp.asc()).all())
    for r in flag_rows:
        prev = (r.previous_value or {}).get("negotiation_state") or "none"
        new = (r.new_value or {}).get("negotiation_state") or "none"
        if prev == new:
            continue
        user_ids.add(r.user_id)
        entries.append({"id": f"status:{r.id}", "kind": "status", "at": _aware(r.timestamp), "by_id": r.user_id,
                        "from": prev, "to": new,
                        "from_label": _STATE_LABEL.get(prev, prev), "to_label": _STATE_LABEL.get(new, new)})

    # Claims.
    for c in (db.query(SupplierClaim).filter(SupplierClaim.cost_model_id == cm.id)
              .order_by(SupplierClaim.created_at.asc()).all()):
        user_ids.add(c.created_by)
        entries.append({"id": f"claim:{c.id}", "kind": "claim", "at": _aware(c.created_at), "by_id": c.created_by,
                        "claim_id": str(c.id), "said": c.said, "driver_label": c.driver_label,
                        "claimed_change_pct": float(c.claimed_change_pct) if c.claimed_change_pct is not None else None,
                        "period_label": qlabel(c.year, c.quarter), "in_script": bool(c.include_in_script)})

    # Notes, replies under their parent.
    can_edit = has_permission(db, user, team_id, "cost_models.edit")
    notes = (db.query(CostModelNote).filter(CostModelNote.cost_model_id == cm.id)
             .order_by(CostModelNote.created_at.asc()).all())
    parent_ids = {n.id for n in notes if n.parent_note_id is None}

    def note_row(n):
        user_ids.add(n.author_user_id)
        return {"note_id": str(n.id), "body": n.body, "at": _aware(n.created_at), "by_id": n.author_user_id,
                "author_user_id": str(n.author_user_id),
                "can_delete": n.author_user_id == user.id or can_edit}

    replies: dict = {}
    for n in notes:
        if n.parent_note_id is not None and n.parent_note_id in parent_ids:
            replies.setdefault(n.parent_note_id, []).append(note_row(n))
    for n in notes:
        if n.parent_note_id is None or n.parent_note_id not in parent_ids:
            row = note_row(n)
            entries.append({"id": f"note:{n.id}", "kind": "note", **row, "replies": replies.get(n.id, [])})

    # Strategy actions that name this line, and their status changes.
    strat = _strategy(db, user, cm)
    if strat is not None:
        linked = strat["linked"]
        by_id = {str(a["id"]): a for a in linked}
        created_by = dict(db.query(StrategyAction.id, StrategyAction.created_by)
                          .filter(StrategyAction.id.in_([a["id"] for a in linked])).all()) if linked else {}
        for a in linked:
            who = created_by.get(a["id"])
            user_ids.add(who)
            entries.append({"id": f"action:{a['id']}", "kind": "action", "at": _aware(a["created_at"]), "by_id": who,
                            "action_id": str(a["id"]), "title": a["title"], "status": a["status"],
                            "assignee": a["assignee"], "due_date": a["due_date"].isoformat() if a["due_date"] else None,
                            "overdue": a["overdue"], "playbook_slug": a["playbook_slug"],
                            "lever": a["lever"], "open": a["open"]})
        if by_id:
            for r in (db.query(AuditLog)
                      .filter(AuditLog.team_id == team_id, AuditLog.entity_type == "strategy_action",
                              AuditLog.entity_id.in_(list(by_id)), AuditLog.event_type == "update")
                      .order_by(AuditLog.timestamp.asc()).all()):
                prev = (r.previous_value or {}).get("status")
                new = (r.new_value or {}).get("status")
                if not new or prev == new:
                    continue
                user_ids.add(r.user_id)
                a = by_id[r.entity_id]
                entries.append({"id": f"action_status:{r.id}", "kind": "action_status", "at": _aware(r.timestamp),
                                "by_id": r.user_id, "action_id": r.entity_id, "title": a["title"],
                                "from": prev, "to": new, "playbook_slug": a["playbook_slug"]})

    # The recorded outcome, dated by the write of its formula version.
    answer = line_answer(db, cm)
    out = _outcome(cm, answer)
    if out is not None:
        row = (db.query(AuditLog)
               .filter(AuditLog.team_id == team_id, AuditLog.entity_type == "formula_version",
                       AuditLog.entity_id == str(out["version_id"]))
               .order_by(AuditLog.timestamp.desc()).first())
        fv = next((v for v in cm.formula_versions if v.id == out["version_id"]), None)
        at = _aware(row.timestamp) if row is not None else (
            _aware((fv.updated_at or fv.created_at)) if fv is not None else None)
        who = row.user_id if row is not None else None
        user_ids.add(who)
        outcome = {"id": f"outcome:{out['version_id']}", "kind": "outcome", "at": at, "by_id": who,
                   **{k: out[k] for k in ("agreed_price", "from_label", "last_paid", "last_paid_label",
                                          "reduction_vs_last_paid", "reduction_per_year")},
                   "parts": []}
        if at is not None and who is not None:
            # The save writes the version first, then the flag, the actions
            # and the note: only what follows it (a 2 s clock allowance) folds.
            def folds(e):
                if e["by_id"] != who or e["at"] is None:
                    return False
                if not -2 <= (e["at"] - at).total_seconds() <= OUTCOME_FOLD_SECONDS:
                    return False
                return ((e["kind"] == "status" and e["to"] == "agreed")
                        or (e["kind"] == "action_status" and e["to"] == "Done")
                        or (e["kind"] == "note" and not e.get("replies")))
            outcome["parts"] = [e for e in entries if folds(e)]
            folded = {e["id"] for e in outcome["parts"]}
            entries = [e for e in entries if e["id"] not in folded]
        entries.append(outcome)

    # Names, then date order (an undated entry, e.g. a seeded one, goes first).
    names = {}
    ids = [u for u in user_ids if u is not None]
    if ids:
        names = {uid: (dn or em) for uid, dn, em in
                 db.query(User.id, User.display_name, User.email).filter(User.id.in_(ids)).all()}

    def finish(e):
        e = dict(e)
        e["by"] = names.get(e.pop("by_id", None))
        e["at"] = _iso(e.get("at"))
        if "replies" in e:
            e["replies"] = [finish(r) for r in e["replies"]]
        if "parts" in e:
            e["parts"] = [finish(p) for p in e["parts"]]
        return e

    from datetime import datetime, timezone
    floor = datetime.min.replace(tzinfo=timezone.utc)
    entries.sort(key=lambda e: (e["at"] or floor, e["id"]))
    entries = [finish(e) for e in entries]

    # Where it stands now, and since when (the latest change to it, if any).
    state = cm.negotiation_state or "none"
    since = next((e for e in reversed(entries) if e["kind"] == "status" and e["to"] == state), None)
    if since is None:
        since = next((p for e in reversed(entries) if e["kind"] == "outcome"
                      for p in e["parts"] if p["kind"] == "status" and p["to"] == state), None)

    as_of = (answer["as_of_year"], answer["as_of_quarter"])
    categories = strat["categories"] if strat is not None else []
    return {
        "cost_model_id": cm.id,
        "team_id": team_id,
        "negotiation_state": state,
        "state_label": _STATE_LABEL.get(state, state),
        "state_since": {"at": since["at"], "by": since["by"]} if since else None,
        "entries": entries,
        "claim_period": {"year": as_of[0], "quarter": as_of[1], "label": qlabel(*as_of)} if as_of[0] else None,
        "claim_drivers": _claim_drivers(db, cm, as_of),
        "action_categories": [{"slug": c["slug"], "name": c["name"]} for c in categories],
        "category_open": len(strat["category_open"]) if strat is not None else 0,
        "can": {
            "note": True,
            "claim": True,
            "status": can_edit,
            "outcome": can_edit,
            "action": bool(strat is not None and strat["can_edit"] and categories),
            "strategy": strat is not None,
        },
    }


# ── The one next step for a supply line (consolidation fix round, I5) ──────
#
# The product page header, My products, My suppliers and the supplier page
# show the same next step for a line. The rule lives here; the working list
# (routers.products.team_supply_lines) puts its answer on every line, and the
# frontend turns the key into a button (components/product/nextStep.js).
#
#   back_home      Agreed: the line has left the queue
#   prepare        in negotiation or under review: prepare the call
#   add_price      no price paid on record yet
#   build_answer   needs an answer (past the team's threshold, not agreed)
#   check_rise     a little above should-cost, inside the threshold
#   fine           at or below should-cost
#   read_brief     prepare / build_answer for a role that may not record
#                  prices or outcomes: the brief is there to read
#   ask_for_price  add_price for that role: someone with edit rights adds it

def next_step(*, negotiation_state: str | None, has_price: bool, past_threshold: bool,
              gap: float | None, can_act: bool = True) -> str:
    """The one primary next step for a line in this state."""
    state = negotiation_state or "none"
    if state == "agreed":
        return "back_home"
    if state in ("in_negotiation", "under_review"):
        return "prepare" if can_act else "read_brief"
    if not has_price:
        return "add_price" if can_act else "ask_for_price"
    if past_threshold:
        return "build_answer" if can_act else "read_brief"
    if gap is not None and gap > 0:
        return "check_rise"
    return "fine"


def build(db: Session, user: User, cm: CostModel,
          from_yq: tuple[int, int] | None = None, to_yq: tuple[int, int] | None = None) -> dict:
    prices = _prices(db, cm)
    answer = line_answer(db, cm, prices)
    threshold = effective_threshold(db, cm.team_id)
    above = None
    if answer["gap"] is not None:
        drift = answer["gap_pct"] if threshold.is_pct else answer["gap"]
        above = drift is not None and drift > threshold.value
    fv = cm.current_formula
    can_edit = has_permission(db, user, cm.team_id, "cost_models.edit")
    can_price = has_permission(db, user, cm.team_id, "prices.edit")
    return {
        "cost_model_id": cm.id,
        "team_id": cm.team_id,
        "product_id": cm.product_id,
        "product_name": cm.product.name,
        "product_reference": cm.product.formula,
        "supplier_id": cm.supplier_id,
        "supplier_name": cm.supplier.name if cm.supplier else None,
        "destination_country": cm.destination_country,
        "region": cm.region,
        "currency": cm.currency,
        "unit": cm.product.unit,
        "negotiation_state": cm.negotiation_state or "none",
        "flag_set": _flag_set(db, cm),
        "has_formula": fv is not None,
        "threshold": {"value": threshold.value, "is_pct": threshold.is_pct},
        "above_threshold": above,
        "answer": answer,
        "fair_check": fair_check(db, cm, prices, from_yq, to_yq) if fv is not None else None,
        "siblings": _siblings(db, cm),
        "library": _library(db, cm),
        "strategy": _strategy(db, user, cm),
        "outcome": _outcome(cm, answer),
        "pending_start": _pending_start(cm, answer),
        "contract": _contract(db, user, cm),
        "next_step": next_step(negotiation_state=cm.negotiation_state, has_price=answer["paid"] is not None,
                               past_threshold=bool(above), gap=answer["gap"], can_act=can_edit and can_price),
        "can_edit": can_edit,
        # Replacing an earlier agreed starting point deletes a formula version.
        "can_delete": has_permission(db, user, cm.team_id, "cost_models.delete"),
        "can_price": can_price,
    }


__all__ = ["build", "line_answer", "fair_check", "thread", "qlabel", "shift_quarter",
           "next_step", "year_window", "paid_in_window"]
