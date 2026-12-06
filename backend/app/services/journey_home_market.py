"""J3 "Understand a market, then make it ours" (local journeys build, Nov 2026).

Two readers:

    build(db, user, team_id)              GET /api/journeys/home/market[?team_id=]
    product_workspace(db, user, team_id, pid)
                                          GET /api/intel/products/{pid}/workspace?team_id=

Both join the shared Library (the catalogue snapshot, `intel_catalogue`) to the
team's Workspace (products, cost models, suppliers, prices). Nothing here is a
second engine:

* Library numbers come from the catalogue snapshot's monthly should-cost index
  (`intel_market`: base 100 = Jan 2023), the same series the chemical page
  draws, so a move on the home and on the page always agree.
* Workspace money comes from the portfolio summary (`routers.portfolio`:
  should-cost today, latest price paid, gap), the figures every team page shows.
* Index moves: which index moved, between which quarters and by how much is
  the one rule (`trigger_radar.index_move`); the money uses the costing
  engine's own pieces (`get_effective_lines`, `get_single_index_value`), the
  way `calculate_price_change` splits a fair price change by cost line.
* "Our supplier" uses `supplier_trust.team_producer_map` (team supplier →
  producer).

The Library block works without a team. Each team block checks the caller's
own rights first, so a member sees what a member may read and never a 403.
The snapshot's card dicts are shared by every request and every team: they are
copied, never written to.
"""
from __future__ import annotations

import uuid
from collections import defaultdict

from sqlalchemy.orm import Session

from app.models.actual_volume import ActualVolume
from app.models.cost_model import CostModel
from app.models.product import Product as TeamProduct
from app.models.supplier import Supplier
from app.models.team import Team, TeamMembership
from app.models.user import User
from app.services import intel_market as mk
from app.services.intel_catalogue import (
    DROP_REGION_BY_APP, Catalogue, NotFound, get_catalogue, resolve, suppliers as maker_rows,
)
from app.services.permissions import has_permission

MOVER_COUNT = 6
MARKET_LIMIT = 12
INDEX_MOVE_LIMIT = 6
MAKERS_LIMIT = 8
# Months of cost index shown as a trend line per followed product.
SPARK_MONTHS = 12
# Below this many index points over three months a chemical is "flat".
FLAT_POINTS = 0.5


# ── Small helpers ────────────────────────────────────────────────────────────

def _month_label(key: str | None) -> str | None:
    if not key:
        return None
    y, m = key.split("-")
    return f"{mk.MONTH_ABBR[int(m) - 1]} {y}"


def _quarter_label(y: int | None, q: int | None) -> str | None:
    return f"Q{q} {y}" if y and q else None


def _r(x, digits: int = 2):
    return round(float(x), digits) if x is not None else None


def _template_index(cat: Catalogue) -> dict[str, str]:
    """catalogue template id → card code, for every card (listed or not)."""
    return {str(p.id): code for code, p in cat.products.items() if p.id is not None}


def _card_templates(cat: Catalogue, code: str) -> set[str]:
    """The template ids a team product may be linked to and still be "this
    card": the card's own, and each template that prices one of its regions
    (a group card is priced by its members)."""
    p = cat.products.get(code)
    if p is None:
        return set()
    out = {str(p.id)} if p.id is not None else set()
    for c in p.combos:
        src = cat.products.get(c.source_pid)
        if src is not None and src.id is not None:
            out.add(str(src.id))
    for m in p.group_members:
        mp = cat.products.get(m)
        if mp is not None and mp.id is not None:
            out.add(str(mp.id))
    return out


def _catalogue_ids(db: Session, products) -> dict[str, str]:
    """A team copy of a catalogue recipe stands for the recipe it came from:
    `{copy template id: catalogue template id}` for the products linked to a
    copy, so the card still reads "We buy this" (P-RECIPE, integration)."""
    from app.models.formula_template import FormulaTemplate
    ids = {prod.formula_template_id for prod in products if prod.formula_template_id}
    if not ids:
        return {}
    rows = (db.query(FormulaTemplate.id, FormulaTemplate.origin_id)
            .filter(FormulaTemplate.id.in_(ids), FormulaTemplate.origin_id.isnot(None)).all())
    return {str(i): str(o) for i, o in rows}


def _team_ref(db: Session, user: User, team_id: uuid.UUID | None) -> dict | None:
    """The caller's view of the team, or None when they are not in it."""
    if team_id is None:
        return None
    team = db.query(Team).filter(Team.id == team_id).first()
    if team is None:
        return None
    m = db.query(TeamMembership).filter(TeamMembership.user_id == user.id,
                                        TeamMembership.team_id == team_id).first()
    if m is None and not user.is_super_admin:
        return None
    can = {k: has_permission(db, user, team_id, k) for k in (
        "products.view", "products.edit", "cost_models.view", "cost_models.edit",
        "costing.view", "suppliers.view", "suppliers.edit", "prices.view", "prices.edit",
        "volumes.view", "strategy.view", "strategy.edit")}
    return {
        "id": str(team.id), "name": team.name, "role": m.role if m else "staff",
        "can": can,
        # Track it writes a product, a supplier, a cost model and a price paid.
        "can_track": can["products.edit"] and can["cost_models.edit"],
    }


def _market_numbers(cat: Catalogue, code: str, drop_region: str | None) -> dict | None:
    """3-month move, cycle position and 6-month direction for one card in one
    region, from the monthly should-cost index (the chemical page's series)."""
    p = cat.products.get(code)
    if p is None or not p.combos:
        return None
    region = drop_region if drop_region in p.regions else p.default_region()
    combo = p.combo_for(region)
    if combo is None:
        return None
    tl = cat.timeline
    cs = mk.combo_series(combo.lines, cat.series, tl)
    if cs is None or not tl.actual:
        return None
    last = tl.last_actual
    now = cs.levels[last]
    prev3 = cs.levels[last - 3] if last >= 3 else None
    move3 = round(round(now, 1) - round(prev3, 1), 1) if prev3 is not None else None
    cyc = mk.cycle(cs, tl)
    direction = None
    if tl.forecast:
        horizon = min(6, len(tl.forecast))
        ahead = cs.levels[last + horizon]
        flat = mk.is_flat_forecast(cs, tl)
        pts = round(round(ahead, 1) - round(now, 1), 1)
        direction = {
            "points": pts,
            "dir": "flat" if flat or abs(pts) < FLAT_POINTS else ("up" if pts > 0 else "down"),
            "to": mk.period_key(tl.months[last + horizon]),
            "to_label": mk.month_label(tl.months[last + horizon]),
            "carry_forward": flat,
        }
    # The last twelve months of the same series, for the home's trend line
    # (a new list: the snapshot's series stay untouched). Ends on index_now.
    first = max(0, last - (SPARK_MONTHS - 1))
    spark = [round(float(v), 1) if v is not None else None for v in cs.levels[first:last + 1]]
    return {
        "region": region,
        "index_now": round(now, 1),
        "spark": spark,
        "spark_from": mk.month_label(tl.months[first]),
        "spark_to": mk.month_label(tl.months[last]),
        "move_3m": move3,
        "move_3m_dir": (None if move3 is None else "flat" if abs(move3) < FLAT_POINTS
                        else "up" if move3 > 0 else "down"),
        "window_3m": f"{mk.month_label(tl.actual[last - 3])} – {mk.month_label(tl.actual[last])}"
        if last >= 3 else None,
        "cycle": {"percentile": cyc["percentile"], "position": cyc["position"],
                  "window_months": cyc["window_months"]},
        "direction_6m": direction,
    }


# ── Library block (no team needed) ───────────────────────────────────────────

def _movers(cat: Catalogue) -> dict:
    """The biggest 3-month moves among chemicals with verified supply (the
    catalogue's default view), from each card's 12-month sparkline: last
    actual month vs three months before. Copies, never the snapshot dicts."""
    rows = []
    for item in cat.items:
        p = cat.products.get(item["pid"])
        if p is None or not p.default_view:
            continue
        spark = item.get("sparkline") or []
        if len(spark) < 4:
            continue
        move = round(round(spark[-1], 1) - round(spark[-4], 1), 1)
        if abs(move) < FLAT_POINTS:
            continue
        rows.append({
            "pid": item["pid"], "name": item["name"],
            "family": (item.get("family") or {}).get("name"),
            "line": (item.get("line") or {}).get("name"),
            "region": item.get("sparkline_region"),
            "index_now": round(spark[-1], 1),
            "move_3m": move,
            "sparkline": list(spark[-6:]),
        })
    up = sorted((r for r in rows if r["move_3m"] > 0), key=lambda r: -r["move_3m"])[:MOVER_COUNT]
    down = sorted((r for r in rows if r["move_3m"] < 0), key=lambda r: r["move_3m"])[:MOVER_COUNT]
    tl = cat.timeline
    last = tl.last_actual
    return {
        "up": up, "down": down,
        "window": (f"{mk.month_label(tl.actual[last - 3])} – {mk.month_label(tl.actual[last])}"
                   if last >= 3 else None),
    }


def _library(cat: Catalogue) -> dict:
    tl = cat.timeline
    data_month = mk.period_key(tl.actual[-1]) if tl.actual else None
    families: dict[str, dict] = {}
    for item in cat.items:
        fam = item.get("family")
        if not fam:
            continue
        f = families.setdefault(str(fam["id"]), {"id": fam["id"], "name": fam["name"],
                                                 "listed": 0, "verified": 0, "up": 0, "down": 0})
        f["listed"] += 1
        p = cat.products.get(item["pid"])
        if p is not None and p.default_view:
            f["verified"] += 1
        if item.get("trend_dir") == "up":
            f["up"] += 1
        elif item.get("trend_dir") == "down":
            f["down"] += 1
    return {
        "data_month": data_month,
        "data_month_label": _month_label(data_month),
        "base": "base 100 = Jan 2023",
        "counts": {"listed": len(cat.items),
                   "verified": sum(1 for i in cat.items
                                   if (p := cat.products.get(i["pid"])) and p.default_view),
                   "families": len(families)},
        "families": sorted(families.values(), key=lambda f: f["name"].casefold()),
        "movers": _movers(cat),
    }


# ── Team blocks ──────────────────────────────────────────────────────────────

def _summary_by_model(db: Session, team_id: uuid.UUID) -> dict[str, dict]:
    """The portfolio summary rows (should-cost today, latest price paid, gap)
    keyed by cost model id — the figures every team page shows."""
    from app.routers.portfolio import _portfolio_summary
    from app.services.data_resolver import index_lookup_cache
    with index_lookup_cache():
        resp = _portfolio_summary(db, team_id, "EUR")
    return {str(m.cost_model_id): m.model_dump() for m in resp.models}


def _team_lines(db: Session, team_id: uuid.UUID) -> tuple[list[TeamProduct], dict[str, list[CostModel]]]:
    products = db.query(TeamProduct).filter(TeamProduct.team_id == team_id).all()
    models: dict[str, list[CostModel]] = defaultdict(list)
    for cm in (db.query(CostModel).filter(CostModel.team_id == team_id)
               .order_by(CostModel.created_at).all()):
        models[str(cm.product_id)].append(cm)
    return products, models


def _line_row(cm: CostModel, s: dict | None, producer_by_supplier: dict) -> dict:
    sup = cm.supplier
    return {
        "cost_model_id": str(cm.id),
        "supplier_id": cm.supplier_id,
        "supplier": sup.name if sup else None,
        "producer_id": (str(producer_by_supplier[cm.supplier_id])
                        if cm.supplier_id in producer_by_supplier else None),
        "region": cm.region,
        "currency": cm.currency,
        "unit": cm.product.unit if cm.product else None,
        "should_cost": _r(s["current_should_cost"]) if s else None,
        "should_cost_period": _quarter_label(s.get("as_of_year"), s.get("as_of_quarter")) if s else None,
        "last_price": _r(s["latest_actual_price"]) if s and s.get("latest_actual_price") is not None else None,
        "last_price_period": (_quarter_label(s.get("latest_actual_year"), s.get("latest_actual_quarter"))
                              if s else None),
        "gap_pct": _r(s["gap_pct"], 1) if s and s.get("gap_pct") is not None else None,
        "flag_price_drift": bool(s and s.get("flag_price_drift")),
    }


def _index_moves(db: Session, team_id: uuid.UUID, models: list[CostModel]) -> list[dict]:
    """Which indexes moved the team's should-costs, and by how much money.
    Whether an index moved, between which two quarters and by how much is the
    one rule (`trigger_radar.index_move`, for the line's region). Per cost line
    the money is the engine's own sum taken apart at those two quarters
    (`_compute_indexed_cost`: cost pool × weight × index / index at the base
    quarter, then the margin re-applied). A year's effect uses the last four
    quarters' volume when there is one."""
    from app.services.costing_engine import (
        _component_base, _effective_base_price, get_effective_lines, latest_data_quarter,
        quantity_in_product_unit,
    )
    from app.services.data_resolver import get_single_index_value, index_lookup_cache
    from app.services.trigger_radar import index_move
    from app.models.index_data import CommodityIndex

    by_index: dict[int, dict] = {}
    moves: dict[tuple[int, str], object] = {}
    with index_lookup_cache():
        for cm in models:
            try:
                y, q = latest_data_quarter(db, cm)
            except Exception:  # a model with no data window yet
                continue
            fv = cm.formula_for_period(y, q)
            if fv is None or fv.formula_type != "simple":
                continue
            base_price = _effective_base_price(db, cm.id, fv)
            comp_base = _component_base(base_price, fv.margin_type, fv.margin_value)
            # `_apply_margin` divides a percentage margin back in.
            margin_factor = 1.0
            if fv.margin_type == "pct" and fv.margin_value is not None and 0 <= float(fv.margin_value) < 100:
                margin_factor = 1 / (1 - float(fv.margin_value) / 100.0)
            lines, _reason = get_effective_lines(db, fv, cm)
            # A year's volume, in the product's unit.
            vols = (db.query(ActualVolume.volume, ActualVolume.unit)
                    .filter(ActualVolume.cost_model_id == cm.id)
                    .order_by(ActualVolume.year.desc(), ActualVolume.quarter.desc()).limit(4).all())
            unit = cm.product.unit if cm.product else None
            annual = sum(quantity_in_product_unit(float(v), u, unit) for v, u in vols) if vols else None
            for line in lines:
                cid = getattr(line, "commodity_id", None)
                if not cid:
                    continue
                if (cid, cm.region) not in moves:
                    moves[(cid, cm.region)] = index_move(db, cid, cm.region)
                mv = moves[(cid, cm.region)]
                if mv is None:
                    continue
                py, pq, ty, tq = mv.from_year, mv.from_quarter, mv.to_year, mv.to_quarter
                ref = get_single_index_value(db, team_id, cid, cm.region, fv.base_year, fv.base_quarter)
                prev = get_single_index_value(db, team_id, cid, cm.region, py, pq)
                cur = get_single_index_value(db, team_id, cid, cm.region, ty, tq)
                if not prev or not cur or not ref:
                    continue
                per_unit = comp_base * float(line.weight) * (cur - prev) / ref * margin_factor
                e = by_index.setdefault(cid, {
                    "commodity_id": cid, "name": getattr(line, "commodity_name", None),
                    "region": cm.region, "change_pct": round(mv.move_pct, 2),
                    "from": _quarter_label(py, pq), "to": _quarter_label(ty, tq),
                    "currency": cm.currency, "per_year": 0.0, "has_volume": False,
                    "products": {},
                })
                key = str(cm.id)
                prod = e["products"].setdefault(key, {
                    "cost_model_id": key, "product": cm.product.name if cm.product else None,
                    "supplier": cm.supplier.name if cm.supplier else None,
                    "per_unit": 0.0, "unit": unit, "currency": cm.currency,
                })
                prod["per_unit"] += per_unit
                if annual and cm.currency == e["currency"]:
                    e["per_year"] += per_unit * annual
                    e["has_volume"] = True
        names = {i: n for i, n in db.query(CommodityIndex.id, CommodityIndex.name)
                 .filter(CommodityIndex.id.in_(list(by_index)))} if by_index else {}
    out = []
    for cid, e in by_index.items():
        prods = sorted(e["products"].values(), key=lambda p: -abs(p["per_unit"]))
        for p in prods:
            p["per_unit"] = round(p["per_unit"], 2)
        if all(abs(p["per_unit"]) < 0.005 for p in prods):
            continue
        out.append({**e, "name": names.get(cid) or e["name"],
                    "region_drop": DROP_REGION_BY_APP.get(e["region"]),
                    "per_year": round(e["per_year"]) if e["has_volume"] else None,
                    "products": prods[:4], "product_count": len(prods)})
    out.sort(key=lambda e: -(abs(e["per_year"]) if e["per_year"] is not None
                             else max(abs(p["per_unit"]) for p in e["products"])))
    return out[:INDEX_MOVE_LIMIT]


def _reports(db: Session, cat: Catalogue, tracked: list[dict]) -> list[dict]:
    """The market reports covering the product lines we buy on, with a flag
    when the reader would see a 'may be out of date' note in it."""
    from app.models.market_report import MarketReport, MarketReportLine, MarketReportSection
    from app.services.staleness import reader_note
    lines: dict[int, list[str]] = defaultdict(list)
    for t in tracked:
        p = cat.products.get(t["pid"])
        if p is not None and p.line_id:
            if t["name"] not in lines[p.line_id]:
                lines[p.line_id].append(t["name"])
    if not lines:
        return []
    joins = db.query(MarketReportLine.slug, MarketReportLine.product_line_id).filter(
        MarketReportLine.product_line_id.in_(list(lines))).all()
    by_slug: dict[str, set[int]] = defaultdict(set)
    for slug, lid in joins:
        by_slug[slug].add(lid)
    if not by_slug:
        return []
    stale: dict[str, int] = defaultdict(int)
    for slug, reasons in db.query(MarketReportSection.slug, MarketReportSection.stale_reasons).filter(
            MarketReportSection.slug.in_(list(by_slug))):
        if reader_note(reasons):
            stale[slug] += 1
    out = []
    for r in db.query(MarketReport).filter(MarketReport.slug.in_(list(by_slug))):
        lids = sorted(by_slug[r.slug])
        first = lids[0]
        ours = []
        for lid in lids:
            for n in lines[lid]:
                if n not in ours:
                    ours.append(n)
        out.append({
            "slug": r.slug, "name": r.name,
            "as_of": r.as_of.strftime("%Y-%m") if r.as_of else None,
            "as_of_label": r.as_of.strftime("%b %Y") if r.as_of else None,
            "line": {"id": first, "name": (cat.lines.get(first) or {}).get("name")},
            "lines": len(lids),
            "our_products": ours,
            "stale_sections": stale.get(r.slug, 0),
            "out_of_date": stale.get(r.slug, 0) > 0,
        })
    out.sort(key=lambda r: (-len(r["our_products"]), r["name"].casefold()))
    return out


def _makers_to_know(db: Session, cat: Catalogue, tracked: list[dict],
                    our_producers: set[str]) -> list[dict]:
    """Makers of the chemicals we track, making them in a region we buy in,
    that we do not buy from yet. Evidence level always shown; never called
    qualified."""
    best: dict[str, dict] = {}
    for t in tracked:
        regions = set(t.get("regions_drop") or [])
        for row in maker_rows(db, t["pid"]):
            if row["evidence"]["code"] == "distributor" or row["is_bucket"]:
                continue
            producers = [p for p in row["producers"] if not p["is_bucket"]]
            if len(producers) != 1:
                continue
            prod = producers[0]
            if prod["producer_id"] in our_producers:
                continue
            made_in = set(row.get("regions") or [])
            if regions and not (made_in & regions):
                continue
            e = best.setdefault(prod["producer_id"], {
                "producer_id": prod["producer_id"], "name": prod["name"], "hq": row["hq"],
                "evidence": row["evidence"], "rank": row["display_rank"],
                # The source is unsure where it is made: claim no region.
                "regions": ([] if row.get("region_uncertain")
                            else sorted(made_in & regions) if regions else sorted(made_in)),
                "region_uncertain": bool(row.get("region_uncertain")),
                "chemicals": [],
            })
            if row["display_rank"] < e["rank"]:
                e["rank"], e["evidence"] = row["display_rank"], row["evidence"]
            if t["name"] not in [c["name"] for c in e["chemicals"]]:
                e["chemicals"].append({"pid": t["pid"], "name": t["name"]})
    out = sorted(best.values(), key=lambda e: (e["rank"], -len(e["chemicals"]), e["name"].casefold()))
    return out[:MAKERS_LIMIT]


def _team_block(db: Session, cat: Catalogue, team: dict) -> dict:
    from app.services.supplier_trust import team_producer_map
    team_id = uuid.UUID(team["id"])
    can = team["can"]
    out: dict = {**team, "our_pids": {}, "markets": [], "index_moves": [], "reports": [],
                 "makers_to_know": [], "untracked_products": 0, "notes": [],
                 # New sourcing home (profiles round): see _supplier_spread.
                 "single_source": [], "supplier_spread": [], "spend_currency": None}
    if not can["products.view"]:
        out["notes"].append("Your role cannot see the team's products.")
        return out
    t_index = _template_index(cat)
    products, models = _team_lines(db, team_id)
    summary = _summary_by_model(db, team_id) if can["costing.view"] else {}
    producer_by_supplier = team_producer_map(db, team_id) if can["suppliers.view"] else {}
    our_producers = {str(v) for v in producer_by_supplier.values()}

    tracked: list[dict] = []
    origin = _catalogue_ids(db, products)
    for prod in products:
        tid = str(prod.formula_template_id) if prod.formula_template_id else None
        code = t_index.get(origin.get(tid, tid)) if tid else None
        cms = models.get(str(prod.id), [])
        if code is None:
            out["untracked_products"] += 1
            continue
        lines = [_line_row(cm, summary.get(str(cm.id)), producer_by_supplier) for cm in cms]
        app_regions = [cm.region for cm in cms] or ["Europe"]
        drop = DROP_REGION_BY_APP.get(app_regions[0])
        nums = _market_numbers(cat, code, drop)
        priced = [l for l in lines if l["gap_pct"] is not None]
        worst = max(priced, key=lambda l: l["gap_pct"]) if priced else None
        card = cat.products.get(code)
        tracked.append({
            "product_id": str(prod.id), "name": prod.name, "pid": code,
            "card_name": card.name if card else None,
            "cost_model_id": lines[0]["cost_model_id"] if lines else None,
            "lines": lines,
            "regions_drop": sorted({DROP_REGION_BY_APP.get(r) for r in app_regions
                                    if DROP_REGION_BY_APP.get(r)}),
            "market": nums,
            "gap": ({"pct": worst["gap_pct"], "supplier": worst["supplier"],
                     "cost_model_id": worst["cost_model_id"], "last_price": worst["last_price"],
                     "should_cost": worst["should_cost"], "currency": worst["currency"],
                     "unit": worst["unit"], "period": worst["last_price_period"]} if worst else None),
        })
        out["our_pids"][code] = {"product_id": str(prod.id),
                                 "cost_model_id": lines[0]["cost_model_id"] if lines else None}
    # Biggest 3-month moves first: what changed is what to look at.
    tracked.sort(key=lambda t: -abs((t["market"] or {}).get("move_3m") or 0))
    out["markets"] = tracked[:MARKET_LIMIT]
    out["tracked_count"] = len(tracked)
    if can["costing.view"]:
        all_models = [cm for cms in models.values() for cm in cms]
        if all_models:
            out["index_moves"] = _index_moves(db, team_id, all_models)
    out["reports"] = _reports(db, cat, tracked)
    out["makers_to_know"] = _makers_to_know(db, cat, tracked, our_producers)
    if can["suppliers.view"]:
        out.update(_supplier_spread(db, cat, team, products, models, producer_by_supplier,
                                    {t["product_id"]: t["pid"] for t in tracked}))
    return out


def _my_actions(db: Session, user: User, team: dict) -> list[dict]:
    """The strategy actions assigned to this person in this team and not done,
    overdue first, then by due date. The rows are the category plan's own
    (`strategy.action_rows`: what each concerns and where its Open button
    leads, `action_target`), so the home and the plan never disagree."""
    from datetime import date

    from app.models.strategy import Playbook, StrategyAction
    from app.services import strategy as svc
    if not team["can"].get("strategy.view"):
        return []
    team_id = uuid.UUID(team["id"])
    acts = (db.query(StrategyAction)
            .filter(StrategyAction.team_id == team_id,
                    StrategyAction.assignee_user_id == user.id,
                    StrategyAction.status != "Done")
            .all())
    if not acts:
        return []
    by_slug: dict[str, list] = defaultdict(list)
    for a in acts:
        by_slug[a.playbook_slug].append(a)
    names = {p.slug: p.name for p in db.query(Playbook.slug, Playbook.name)
             .filter(Playbook.slug.in_(list(by_slug)))}
    out = []
    for slug, rows in by_slug.items():
        for r in svc.action_rows(db, team_id, slug, rows):
            out.append({
                "id": r["id"], "title": r["title"], "status": r["status"],
                "due_date": r["due_date"], "overdue": r["overdue"],
                "pct_complete": r["pct_complete"], "assignee": r["assignee"],
                "about": r["about"], "open": r["open"], "lever": r["lever"],
                "category": {"slug": slug, "name": names.get(slug) or slug},
            })
    out.sort(key=lambda r: (not r["overdue"], r["due_date"] or date.max, r["title"]))
    return out


# ── New sourcing home (profiles round, Dec 2026) ─────────────────────────────
#
# Two blocks on top of the market reads above, served by the same route:
#
# * `recent` (top level): the Library products the person looked up last, from
#   their own prefs (`prefs.home.recent`: [{pid, name, region, at}], newest
#   first, written by the Library product page). Each card carries the cost
#   index over three months, the regions where the Library lists a verified
#   maker, a few of their names, and whether the team buys it.
# * `team.single_source` and `team.supplier_spread`: how many suppliers each
#   Portfolio product is bought from, and the products bought from one.
#
# Makers are named, never counted: the Library's house rule (rules 4 and 10b,
# ARCHITECTURE_LIVE_DATA §4.1) allows no "N makers" figure on any screen, so
# these blocks serve names and regions, not numbers.

RECENT_KEEP = 8        # entries kept in prefs.home.recent
RECENT_SHOWN = 6       # cards on the home
NAMES_SHOWN = 3        # maker names per card or row
SPREAD_BUCKETS = (("one", "One supplier"), ("two", "Two suppliers"), ("three_plus", "Three or more"))


def recent_lookups(prefs: dict | None) -> list[dict]:
    """The person's recent Library lookups from their prefs, newest first:
    well-formed entries only, one per pid (the newest), at most RECENT_KEEP.
    Never raises on a malformed prefs object."""
    home = prefs.get("home") if isinstance(prefs, dict) else None
    rows = home.get("recent") if isinstance(home, dict) else None
    out: list[dict] = []
    seen: set[str] = set()
    for r in rows if isinstance(rows, list) else []:
        if not isinstance(r, dict):
            continue
        pid = r.get("pid")
        if not isinstance(pid, str) or not pid.strip() or pid in seen:
            continue
        seen.add(pid)
        out.append({k: (r.get(k) if isinstance(r.get(k), str) else None)
                    for k in ("pid", "name", "region", "at")})
        if len(out) >= RECENT_KEEP:
            break
    return out


def _verified_makers(db: Session, code: str) -> list[dict]:
    """The Library's verified makers of one card, in the Producers tab's
    order: named producers only (no bucket; a distributor is never
    "verified"), each with where it makes the product."""
    out = []
    for row in maker_rows(db, code):
        if row["is_bucket"] or row["evidence"]["code"] != "verified":
            continue
        ids = [p["producer_id"] for p in row["producers"] if not p["is_bucket"]]
        if not ids:
            continue
        out.append({"name": row["name"], "producer_ids": ids,
                    "regions": list(row.get("regions") or []),
                    "region_uncertain": bool(row.get("region_uncertain")),
                    "_rank": (row["display_rank"], row["row_order"] or 0)})
    out.sort(key=lambda m: m["_rank"])
    return out


def _makes_in(maker: dict, region: str | None) -> bool:
    """The Producers tab's region rule: a maker whose region the source is
    unsure of shows under every region ("Region not stated")."""
    return region is None or maker["region_uncertain"] or region in maker["regions"]


def _names(makers: list[dict], region: str | None) -> list[dict]:
    """Up to NAMES_SHOWN makers for a region, those that state it first."""
    here = [m for m in makers if _makes_in(m, region)]
    here.sort(key=lambda m: m["region_uncertain"])  # stable: keeps the tab's order
    return [{"name": m["name"], "region_uncertain": m["region_uncertain"],
             **({"ours": m["ours"]} if "ours" in m else {})} for m in here[:NAMES_SHOWN]]


def _region_sorted(codes) -> list[str]:
    order = {r: i for i, r in enumerate(mk.REGION_ORDER)}
    return sorted(set(codes), key=lambda r: (order.get(r, len(order)), r))


def recent_cards(db: Session, cat: Catalogue, user: User, our_pids: dict) -> list[dict]:
    """One card per recent lookup the Library still answers (an unknown pid
    is skipped; a pointer or duplicate reads as its card), newest first, at
    most RECENT_SHOWN. `our_pids` is the team block's (card code → our
    product), empty without a team."""
    from app.services.catalog_visibility import status_badge
    out: list[dict] = []
    seen: set[str] = set()
    for r in recent_lookups(user.workspace_prefs):
        try:
            p, _redirected = resolve(cat, r["pid"])
        except NotFound:
            continue
        if p.code in seen:
            continue
        seen.add(p.code)
        region = r["region"] if r["region"] in p.regions else p.default_region()
        nums = _market_numbers(cat, p.code, region)
        makers = _verified_makers(db, p.code)
        badge = status_badge(p.supply_status)
        ours = our_pids.get(p.code)
        out.append({
            "pid": p.code,
            "name": p.name or r["name"] or p.code,
            "family": p.family,
            "line": p.line["name"] if p.line else None,
            "status": {k: badge[k] for k in ("code", "label", "tone")} if badge else None,
            "region": (nums or {}).get("region") or region,
            "at": r["at"],
            "market": ({k: nums[k] for k in ("index_now", "move_3m", "move_3m_dir", "window_3m",
                                              "spark", "spark_from", "spark_to")}
                       if nums else None),
            # Where the Library lists a verified maker (stated regions only),
            # and whether one more says only "region not stated".
            "verified_regions": _region_sorted(r_ for m in makers if not m["region_uncertain"]
                                               for r_ in m["regions"]),
            "verified_region_unstated": any(m["region_uncertain"] for m in makers),
            "makers_here": _names(makers, region),
            "in_portfolio": ours is not None,
            "cost_model_id": (ours or {}).get("cost_model_id"),
        })
        if len(out) >= RECENT_SHOWN:
            break
    return out


def _supplier_spread(db: Session, cat: Catalogue, team: dict, products: list[TeamProduct],
                     models: dict[str, list[CostModel]], producer_by_supplier: dict,
                     pid_by_product: dict[str, str]) -> dict:
    """How many suppliers each Portfolio product is bought from, and the
    products bought from exactly one (single-source).

    A product's suppliers are the distinct suppliers on its supply lines
    (cost models): two lines from one supplier (two sites, two Incoterms)
    are one supplier. A line with no supplier counts for none, and a product
    with no supplier on any line is left out.

    Spend (last 4 quarters) is the strategy engine's yearly spend
    (`TeamContext.spend`), the figure Portfolio shows, for a role that may
    see costing; otherwise it is null.

    For a single-source product with a Library product: the verified makers
    of it in its buying region other than its supplier, by name, the ones
    already our suppliers for something else first (tagged `ours`)."""
    team_id = uuid.UUID(team["id"])
    spend, currency = {}, None
    if team["can"]["costing.view"]:
        from app.services.strategy import TeamContext
        ctx = TeamContext(db, team_id)
        spend, currency = ctx.spend(), ctx.currency
    our_producers = {str(v) for v in producer_by_supplier.values()}
    buckets = {k: {"key": k, "label": label, "products": 0,
                   "spend": 0.0 if currency else None} for k, label in SPREAD_BUCKETS}
    single = []
    for prod in products:
        cms = models.get(str(prod.id), [])
        sups: dict[int, str | None] = {}
        for cm in cms:
            if cm.supplier_id is not None and cm.supplier_id not in sups:
                sups[cm.supplier_id] = cm.supplier.name if cm.supplier else None
        if not sups:
            continue
        paid = [spend[cm.id] for cm in cms if cm.id in spend and spend[cm.id].has_volume]
        value = round(sum(s.value for s in paid), 2) if paid else None
        b = buckets["one" if len(sups) == 1 else "two" if len(sups) == 2 else "three_plus"]
        b["products"] += 1
        if b["spend"] is not None and value is not None:
            b["spend"] += value
        if len(sups) != 1:
            continue
        (sid, sname), = sups.items()
        region = DROP_REGION_BY_APP.get(cms[0].region)
        code = pid_by_product.get(str(prod.id))
        alts = None
        if code:
            theirs = {str(producer_by_supplier[sid])} if sid in producer_by_supplier else set()
            alts = [{**m, "ours": bool(set(m["producer_ids"]) & our_producers)}
                    for m in _verified_makers(db, code)
                    if not set(m["producer_ids"]) & theirs]
            alts.sort(key=lambda m: not m["ours"])  # stable: keeps the tab's order
        single.append({
            "product_id": str(prod.id), "name": prod.name, "pid": code,
            "cost_model_id": str(cms[0].id), "line_count": len(cms),
            "supplier_id": sid, "supplier": sname,
            "region": region,
            "spend": value, "currency": currency,
            # null = no Library product to look in; [] = none found yet there.
            "alternatives": _names(alts, region) if alts is not None else None,
            # The other regions where one is listed (stated regions only).
            "alternatives_elsewhere": _region_sorted(
                r_ for m in alts or [] if not m["region_uncertain"]
                for r_ in m["regions"] if r_ != region),
        })
    single.sort(key=lambda s: (s["spend"] is None, -(s["spend"] or 0), s["name"].casefold()))
    spread = list(buckets.values())
    for b in spread:
        if b["spend"] is not None:
            b["spend"] = round(b["spend"], 2)
    return {"single_source": single, "supplier_spread": spread, "spend_currency": currency}


def build(db: Session, user: User, team_id: uuid.UUID | None) -> dict:
    from datetime import date
    cat = get_catalogue(db)
    team = _team_ref(db, user, team_id)
    team_block = _team_block(db, cat, team) if team else None
    return {
        "library": _library(cat),
        "team": team_block,
        # "Each owner sees their actions on their own home": the J3 reader
        # (often a member asked for a quote or a maker check) sees theirs.
        "my_actions": _my_actions(db, user, team) if team else [],
        "today": date.today(),
        # New sourcing home: the person's own recent Library lookups (with or
        # without a team; "In Portfolio" needs one).
        "recent": recent_cards(db, cat, user, (team_block or {}).get("our_pids") or {}),
    }


# ── The Workspace strip on a chemical's Library page ─────────────────────────

def _trackers(db: Session, team_id: uuid.UUID) -> list[dict]:
    """The team's owners and admins by name, owners first: the people who can
    track a chemical (products and cost models are theirs to add)."""
    rows = (db.query(TeamMembership.role, User.display_name, User.email)
            .join(User, User.id == TeamMembership.user_id)
            .filter(TeamMembership.team_id == team_id,
                    TeamMembership.role.in_(("owner", "admin")))
            .all())
    rows.sort(key=lambda r: (r.role != "owner", (r.display_name or r.email or "").casefold()))
    return [{"name": r.display_name or r.email, "role": r.role} for r in rows]


def _open_actions(db: Session, user: User, team_id: uuid.UUID) -> list[dict]:
    """The team's strategy actions that are not done, the person's own first,
    then overdue, then by due date: the picker of "Add these makers to an
    action". Titles and dates only; the page reads the action's current text
    from the category's own list before it writes."""
    from datetime import date

    from app.models.strategy import Playbook, StrategyAction
    from app.services.strategy import action_is_overdue
    acts = (db.query(StrategyAction)
            .filter(StrategyAction.team_id == team_id, StrategyAction.status != "Done")
            .all())
    if not acts:
        return []
    slugs = {a.playbook_slug for a in acts}
    playbooks = {s: n for s, n in db.query(Playbook.slug, Playbook.name)
                 .filter(Playbook.slug.in_(list(slugs)))}
    people = {u.id: (u.display_name or u.email) for u in db.query(User).filter(
        User.id.in_([a.assignee_user_id for a in acts if a.assignee_user_id]))}
    today = date.today()
    out = [{
        "id": str(a.id), "title": a.title, "status": a.status,
        "due_date": a.due_date.isoformat() if a.due_date else None,
        "overdue": action_is_overdue(a, today),
        "category": {"slug": a.playbook_slug, "name": playbooks.get(a.playbook_slug) or a.playbook_slug},
        "assignee": people.get(a.assignee_user_id),
        "mine": a.assignee_user_id == user.id,
    } for a in acts]
    out.sort(key=lambda r: (not r["mine"], not r["overdue"], r["due_date"] or "9999", r["title"]))
    return out

def product_workspace(db: Session, user: User, team_id: uuid.UUID, pid: str) -> dict:
    """What the team has to do with one catalogue chemical: do we buy it (our
    products on its recipe, each supplier line with our last price and the
    should-cost), which makers are our suppliers, and may this person track
    it. Raises NotFound for an unknown chemical; answers `team: null` when the
    caller is not in the team."""
    from app.services.supplier_trust import team_producer_map
    cat = get_catalogue(db)
    p, _redirected = resolve(cat, pid)
    team = _team_ref(db, user, team_id)
    if team is None:
        return {"pid": p.code, "team": None, "tracked": False, "products": [], "lines": [],
                "our_producers": {}, "team_suppliers": [], "open_actions": []}
    can = team["can"]
    templates = _card_templates(cat, p.code)
    products, models = _team_lines(db, team_id) if can["products.view"] else ([], {})
    origin = _catalogue_ids(db, products)
    ours = [prod for prod in products if prod.formula_template_id
            and origin.get(str(prod.formula_template_id), str(prod.formula_template_id)) in templates]
    producer_by_supplier = team_producer_map(db, team_id) if can["suppliers.view"] else {}
    summary = {}
    if ours and can["costing.view"]:
        summary = _summary_by_model(db, team_id)
    lines = []
    for prod in ours:
        for cm in models.get(str(prod.id), []):
            lines.append({**_line_row(cm, summary.get(str(cm.id)), producer_by_supplier),
                          "product_id": str(prod.id), "product": prod.name})
    sup_rows = (db.query(Supplier.id, Supplier.name).filter(Supplier.team_id == team_id)
                .order_by(Supplier.name).all()) if can["suppliers.view"] else []
    our_producers: dict[str, list[str]] = defaultdict(list)
    names = {sid: n for sid, n in sup_rows}
    for sid, prod_id in producer_by_supplier.items():
        our_producers[str(prod_id)].append(names.get(sid) or "")
    team_out = {k: v for k, v in team.items() if k != "can"}
    if not team["can_track"]:
        # Who can track it, by name, so a member knows whom to ask.
        team_out["trackers"] = _trackers(db, team_id)
    return {
        "pid": p.code,
        "team": team_out,
        "can": can,
        # The team's open actions, for "Add these makers to an action".
        "open_actions": _open_actions(db, user, team_id) if can["strategy.view"] else [],
        "tracked": bool(ours),
        "products": [{"product_id": str(x.id), "name": x.name, "unit": x.unit,
                      "has_cost_model": bool(models.get(str(x.id)))} for x in ours],
        "lines": lines,
        # producer id → our supplier name(s), for the makers' "our supplier" tag.
        "our_producers": dict(our_producers),
        "team_suppliers": [{"id": sid, "name": n,
                            "producer_id": (str(producer_by_supplier[sid])
                                            if sid in producer_by_supplier else None)}
                           for sid, n in sup_rows],
    }
