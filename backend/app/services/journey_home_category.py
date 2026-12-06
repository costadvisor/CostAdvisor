"""Journey home — J2 "Category overview" (journeys build, Nov 2026; restore R1).

GET /api/journeys/home/category?team_id= answers, in one call, what a
category manager (and the director above them) sees first on /home:

- overpay     every category the team's products reach, with its spend
              (last 4 quarters) and savings potential (€/yr), ranked by
              savings potential, with how much its costs swing. The total
              counts each line once.
- mine        a row per started category the person owns.
- actions     open actions across categories (overdue first), each with what
              it concerns and the screen its Open button leads to.
- actions_by_week  the same open actions counted by due week (column chart).
- market      the Library's read of each product (3-month cost index move,
              cycle position, the content forecast).
- suggested   categories the team's products reach that nobody started.

Profiles round (Dec 2026): the same read is the Portfolio strategy home
("Portfolio overview"), with two more blocks:

- this_month  up to five facts at the head of the page, each with the page it
              comes from: savings potential now (and its change on the
              previous quarter when every line allows it), lines above the
              team's threshold, the largest index move under the portfolio,
              actions overdue, categories not started and their spend. A fact
              with no data behind it is left out (see `this_month`).
- markets     the Library's largest 3-month cost index moves in the families
              the team buys, and the market reports on the team's product
              lines (the Market overview's own functions, by import).

Every number comes from an engine that already exists: spend and the gap per
line from services.strategy (TeamContext: costing engine should-cost today x
the year's volume), levers and actions from the same service, the market read
from the Library's product page (services.intel_catalogue.product_market).
The threshold count is the portfolio summary's one "needs an answer" rule and
the index move is Monitor's own list (journey_home_price.index_moves_now).
Nothing is written. Rights: strategy.view (the same key as /strategy); the
threshold and index-move facts also need costing.view, like the pages they
come from.
"""
from __future__ import annotations

import dataclasses
import logging
import uuid
from collections import defaultdict
from datetime import date, timedelta

from sqlalchemy.orm import Session

from app.models.market_report import MarketReportPanel
from app.models.strategy import Playbook, StrategyAction, StrategyRecord
from app.models.user import User
from app.services import strategy as svc
from app.services.permissions import has_permission, require_permission

logger = logging.getLogger(__name__)

# Library product pages are priced per drop region; the team's cost models
# carry the app's region name ("Europe").
DEFAULT_DROP_REGION = "EU"


def _library_reads(db: Session, pids_regions: set[tuple[str, str]]) -> dict[tuple, dict]:
    """(pid, drop region) -> the Library's market read for that product, the
    numbers the Library product page shows (no licensed text)."""
    if not pids_regions:
        return {}
    from app.services.intel_catalogue import NotFound, get_catalogue, product_market
    try:
        cat = get_catalogue(db)
    except Exception:  # noqa: BLE001 — the home works without the Library strip
        logger.warning("catalogue unavailable for the category home", exc_info=True)
        return {}
    out = {}
    for pid, region in sorted(pids_regions):
        try:
            m = product_market(db, cat, pid, region=region)
        except NotFound:
            try:
                m = product_market(db, cat, pid)
            except Exception:  # noqa: BLE001
                continue
        except Exception:  # noqa: BLE001 — one product must not sink the home
            logger.warning("library read failed for %s", pid, exc_info=True)
            continue
        if not m.get("evaluable"):
            continue
        dyn = m.get("dynamics") or {}
        cyc = m.get("cycle") or {}
        vol = m.get("volatility") or {}
        fc = m.get("forecast") or {}
        series = (m.get("series_by_region") or {}).get(m.get("region")) or []
        actual = [p for p in series if p.get("kind") == "actual" and p.get("level") is not None]
        ahead = [p for p in series if p.get("kind") == "forecast" and p.get("level") is not None]
        forecast_pct = forecast_to = None
        if actual and ahead and actual[-1]["level"]:
            forecast_pct = round((ahead[-1]["level"] / actual[-1]["level"] - 1) * 100, 1)
            forecast_to = ahead[-1]["period"]
        out[(pid, region)] = {
            "pid": pid, "name": m.get("name"), "region": m.get("region"),
            "data_as_of": m.get("data_as_of"),
            "move_pct": dyn.get("short_pct"), "move_months": dyn.get("short_window_months"),
            "cycle_position": cyc.get("position"), "cycle_percentile": cyc.get("percentile"),
            "cycle_window": cyc.get("window_label"),
            "forecast_pct": forecast_pct, "forecast_to": forecast_to,
            "forecast_vintage": fc.get("vintage_label"),
            "flat_forecast": m.get("flat_forecast"),
            "swing_pct": vol.get("dispersion"), "swing_percentile": vol.get("percentile"),
        }
    return out


def _drop_region(cm) -> str:
    from app.services.intel_catalogue import normalize_region
    try:
        return normalize_region(cm.region) or DEFAULT_DROP_REGION
    except Exception:  # noqa: BLE001
        return DEFAULT_DROP_REGION


def _stale_sections(db: Session, report_slugs) -> dict[str, int]:
    """report slug -> how many of its sections carry an out-of-date note."""
    slugs = [s for s in report_slugs if s]
    if not slugs:
        return {}
    counts: dict[str, int] = defaultdict(int)
    for slug, reasons in db.query(MarketReportPanel.slug, MarketReportPanel.stale_reasons).filter(
            MarketReportPanel.slug.in_(slugs), MarketReportPanel.stale_reasons.isnot(None)):
        if reasons:
            counts[slug] += 1
    return dict(counts)


ACTION_WEEKS = 8


def actions_by_week(actions: list[dict], today: date, weeks: int = ACTION_WEEKS) -> list[dict]:
    """Open actions counted by when they are due, for the home's column chart:
    Overdue, then `weeks` calendar weeks from the Monday of this week, then
    Later and No date. Each bucket counts the whole team and the person's own
    (`mine`: assigned to them or in a category they own). Every open action
    sits in exactly one bucket, so the columns add up to the actions listed."""
    monday = today - timedelta(days=today.weekday())
    out = [{"key": "overdue", "label": "Overdue", "start": None, "end": None, "count": 0, "mine": 0}]
    for i in range(weeks):
        start = monday + timedelta(days=7 * i)
        out.append({"key": f"w{i}", "label": "This week" if i == 0 else f"{start.day} {start:%b}",
                    "start": start, "end": start + timedelta(days=6), "count": 0, "mine": 0})
    later = {"key": "later", "label": "Later", "start": monday + timedelta(days=7 * weeks), "end": None,
             "count": 0, "mine": 0}
    nodate = {"key": "nodate", "label": "No date", "start": None, "end": None, "count": 0, "mine": 0}
    out += [later, nodate]
    for a in actions:
        due = a.get("due_date")
        if isinstance(due, str):
            due = date.fromisoformat(due[:10])
        if a.get("overdue"):
            b = out[0]
        elif due is None:
            b = nodate
        else:
            i = max(0, (due - monday).days // 7)
            b = out[1 + i] if i < weeks else later
        b["count"] += 1
        b["mine"] += 1 if a.get("mine") else 0
    return out


# ── This month (Portfolio strategy home) ─────────────────────────────────────

def _quarter_before(yq: tuple[int, int]) -> tuple[int, int]:
    y, q = yq
    return (y, q - 1) if q > 1 else (y - 1, 4)


def savings_previous_quarter(db: Session, ctx: svc.TeamContext, models) -> float | None:
    """Savings potential one quarter earlier, on the lines in today's figure
    (`TeamContext.numbers_for(models)["above_per_year"]`: the lines with a
    should-cost, a price and a year's volume).

    Both clocks step back one quarter: the price is the latest one paid on or
    before the quarter before today's price, the should-cost is the costing
    engine's at the quarter before today's should-cost quarter. The volume is
    today's (the same year of volume), so the change reads as a change in the
    gap, not in the quantity bought. Per line it is clamped at zero, as today's
    figure is, and converted at the earlier price's quarter rate (today's
    figure uses today's price quarter).

    None when any line in today's figure has no earlier price or should-cost:
    the change would then compare different lines."""
    from app.services.costing_engine import calculate_should_cost
    spend, gaps = ctx.spend(), ctx.gaps([cm for _tp, cm in models])
    total, counted = 0.0, 0
    for _tp, cm in models:
        g, ms = gaps.get(cm.id), spend.get(cm.id)
        if g is None or ms is None or g.sc_per_year is None:
            continue                      # not in today's figure either
        if g.as_of is None or g.last_period is None:
            return None
        before = _quarter_before(g.last_period)
        price_q = max((p for p in ms.prices if p <= before), default=None)
        if price_q is None:
            return None
        sy, sq = _quarter_before(g.as_of)
        try:
            sc = calculate_should_cost(db, cm, target_year=sy, target_quarter=sq).should_cost
        except Exception:  # noqa: BLE001 — no earlier should-cost: no change shown
            return None
        if not sc:
            return None
        counted += 1
        gap = ms.prices[price_q] - sc
        if gap > 0:
            total += ctx.fx(gap * ms.volume, cm.currency, price_q)
    return round(total, 2) if counted else None


def _above_threshold(db: Session, ctx: svc.TeamContext, team_id: uuid.UUID) -> dict | None:
    """How many priced lines need an answer: the portfolio summary's one rule
    (routers.portfolio.needs_answer: past the team's threshold, not Agreed),
    the count Portfolio's "Above threshold" filter lists."""
    from app.routers.portfolio import _portfolio_summary
    from app.services.thresholds import effective_threshold
    summary = _portfolio_summary(db, team_id, ctx.currency)
    priced = [m for m in summary.models if m.latest_actual_price is not None]
    if not priced:
        return None
    thr = effective_threshold(db, team_id)
    return {"key": "above_threshold", "to": "/portfolio?status=above",
            "count": sum(1 for m in priced if m.needs_answer), "lines": len(priced),
            "threshold": {"value": thr.value, "unit": thr.unit}}


def _index_move(db: Session, team_id: uuid.UUID) -> dict | None:
    """The largest index move under the team's lines (by % change, then by
    money): Monitor's own list (index_moves_now), so the quarters, the % and
    the lines it drives read the same on both pages."""
    from app.services.journey_home_price import index_moves_now
    moves = [m for m in index_moves_now(db, team_id) if m.get("move_pct")]
    if not moves:
        return None
    top = max(moves, key=lambda m: (abs(m["move_pct"]), abs(m.get("effect_per_year") or 0)))
    return {"key": "index_move", "to": "/monitor",
            "commodity_id": top["commodity_id"], "name": top["name"], "region": top["region"],
            "move_pct": top["move_pct"],
            "from_quarter": top["from_quarter"], "to_quarter": top["to_quarter"],
            "lines": top["line_count"], "effect_per_year": top.get("effect_per_year")}


def this_month(db: Session, user: User, team_id: uuid.UUID, ctx: svc.TeamContext,
               all_models, team_total: dict, actions: list[dict],
               suggested: list[dict]) -> list[dict]:
    """The facts at the head of the Portfolio strategy home, in this order,
    each with `key` and `to` (the page it comes from; "#actions" is the
    actions section of the home itself). A fact is left out when there is
    nothing behind it:

        savings          lines with a should-cost, a price and a volume
        above_threshold  costing.view and at least one priced line
        index_move       costing.view and an index under the lines that moved
        actions_overdue  open actions
        not_started      categories nobody started

    Values only; the page words them (one currency format with the tiles)."""
    out: list[dict] = []
    gaps = ctx.gaps([cm for _tp, cm in all_models])
    compared = [(tp, cm) for tp, cm in all_models
                if cm.id in gaps and gaps[cm.id].sc_per_year is not None]
    if compared:
        prev = savings_previous_quarter(db, ctx, compared)
        now = team_total["above_per_year"]
        out.append({"key": "savings", "to": "/portfolio", "value": now, "previous": prev,
                    "change": round(now - prev, 2) if prev is not None else None})
    if has_permission(db, user, team_id, "costing.view"):
        for part in (lambda: _above_threshold(db, ctx, team_id), lambda: _index_move(db, team_id)):
            try:
                row = part()
            except Exception:  # noqa: BLE001 — one fact must not sink the home
                logger.warning("a this-month fact failed for team %s", team_id, exc_info=True)
                row = None
            if row:
                out.append(row)
    if actions:
        out.append({"key": "actions_overdue", "to": "#actions",
                    "overdue": sum(1 for a in actions if a["overdue"]), "open": len(actions)})
    if suggested:
        seen, models = set(), []
        for r in suggested:
            for tp, cm in ctx.category_models(r["slug"]):
                if cm.id not in seen:           # a line in two categories counts once
                    seen.add(cm.id)
                    models.append((tp, cm))
        out.append({"key": "not_started", "to": "/strategy", "count": len(suggested),
                    "spend": ctx.numbers_for(models)["spend"]})
    return out


# ── Markets (Portfolio strategy home) ────────────────────────────────────────

def markets(db: Session, ctx: svc.TeamContext) -> dict | None:
    """The Library's largest 3-month cost index moves on the product lines the
    team buys (its families when no line is known), and the market reports on
    the team's product lines. The Market
    overview's own functions (journey_home_market._movers, _reports), so the
    two homes rank and list alike: `_movers` reads a family-filtered copy of
    the catalogue snapshot (never the shared one). None when the team has no
    product in a Library family; the home works without it."""
    tracked = [{"pid": tp.pid, "name": tp.product.name} for tp in ctx.portfolio if tp.pid]
    fam_ids = {tp.family_id for tp in ctx.portfolio if tp.family_id is not None}
    if not tracked and not fam_ids:
        return None
    from app.services.intel_catalogue import get_catalogue
    from app.services.journey_home_market import _movers, _reports
    try:
        cat = get_catalogue(db)
        for t in tracked:
            p = cat.products.get(t["pid"])
            if p is not None and p.family_id is not None:
                fam_ids.add(p.family_id)
        # The product lines the team buys, when the Library places its products
        # on lines; a whole family is too broad (one product filed under a big
        # family would pull in unrelated movers). Families are the fallback.
        tracked_pids = {t["pid"] for t in tracked}
        line_ids = {(i.get("line") or {}).get("id") for i in cat.items if i["pid"] in tracked_pids}
        line_ids.discard(None)
        if line_ids:
            items = [i for i in cat.items if (i.get("line") or {}).get("id") in line_ids]
        else:
            items = [i for i in cat.items if (i.get("family") or {}).get("id") in fam_ids]
        view = dataclasses.replace(cat, items=items, _facets={}, _search={})
        families = {i["family"]["id"]: i["family"]["name"] for i in items}
        our_pids = {}
        for tp in ctx.portfolio:
            if tp.pid and tp.pid not in our_pids:
                our_pids[tp.pid] = {"product_id": str(tp.product.id)}
        return {
            "families": sorted(({"id": k, "name": v} for k, v in families.items()),
                               key=lambda f: (f["name"] or "").casefold()),
            "movers": _movers(view),
            "our_pids": our_pids,
            "reports": _reports(db, cat, tracked) if tracked else [],
        }
    except Exception:  # noqa: BLE001 — the home works without the markets block
        logger.warning("markets block unavailable for the portfolio home", exc_info=True)
        return None


def build(db: Session, user: User, team_id: uuid.UUID | None, *, dashboard: bool = True) -> dict:
    """`dashboard=False` leaves out the home-only blocks (this_month, markets)
    for pages that read the same figures, such as Strategy's Portfolio overview."""
    from app.services.data_resolver import index_lookup_cache
    # One index memo for the whole read: the gaps, the quarter before, the
    # threshold rule and the index moves price the same index quarters.
    with index_lookup_cache():
        return _build(db, user, team_id, dashboard=dashboard)


def _build(db: Session, user: User, team_id: uuid.UUID | None, *, dashboard: bool = True) -> dict:
    require_permission(db, user, team_id, "strategy.view")
    ctx = svc.TeamContext(db, team_id)
    today = date.today()
    prefs = user.workspace_prefs or {}
    focus = (prefs.get("home") or {}).get("focus")

    records = {r.playbook_slug: r for r in db.query(StrategyRecord).filter(
        StrategyRecord.team_id == team_id).all()}
    # Not-started playbooks a product reaches only outside its own family
    # (aluminium sulphate → Polycarboxylate resins) are left out of the
    # ranking and the suggestions; started ones always stay.
    reachable = ctx.suggestable_slugs()
    slugs = set(records) | reachable
    playbooks = {p.slug: p for p in db.query(Playbook).filter(Playbook.slug.in_(slugs)).all()} \
        if slugs else {}
    slugs = {s for s in slugs if s in playbooks}
    owners = svc.users_by_id(db, [r.owner_user_id for r in records.values()])
    levers = svc.merged_levers(db, team_id, slugs)

    # ── Actions (open ones; Done is history) ─────────────────────────────
    all_actions = db.query(StrategyAction).filter(
        StrategyAction.team_id == team_id, StrategyAction.playbook_slug.in_(slugs)).all() \
        if slugs else []
    by_slug: dict[str, list[StrategyAction]] = defaultdict(list)
    for a in all_actions:
        by_slug[a.playbook_slug].append(a)
    action_out = []
    for slug, acts in by_slug.items():
        for row in svc.action_rows(db, team_id, slug, acts, levers.get(slug, [])):
            if row["status"] == "Done":
                continue
            rec = records.get(slug)
            assigned = row["assignee_user_id"] == user.id
            owns = bool(rec and rec.owner_user_id == user.id)
            action_out.append({
                "id": row["id"], "title": row["title"], "status": row["status"],
                "due_date": row["due_date"], "overdue": row["overdue"],
                "pct_complete": row["pct_complete"],
                "assignee": row["assignee"], "about": row["about"], "open": row["open"],
                "lever": row["lever"],
                "category": {"slug": slug, "name": playbooks[slug].name},
                "assigned_to_me": assigned, "mine": assigned or owns,
            })
    action_out.sort(key=lambda r: (not r["overdue"], r["due_date"] or date.max, r["title"]))

    # ── Library reads for every product the team buys in these categories ─
    pid_regions: dict[uuid.UUID, set[tuple[str, str]]] = defaultdict(set)
    for tp in ctx.portfolio:
        if tp.pid and tp.slugs & slugs:
            for cm in tp.cost_models or [None]:
                pid_regions[tp.product.id].add(
                    (tp.pid, _drop_region(cm) if cm is not None else DEFAULT_DROP_REGION))
    library = _library_reads(db, {pr for prs in pid_regions.values() for pr in prs})
    spend = ctx.spend()

    def product_spend(tp) -> float:
        return sum(spend[cm.id].value for cm in tp.cost_models if cm.id in spend)

    def swing_for(slug: str) -> dict | None:
        """Spend-weighted month-on-month swing of the category's products'
        should-cost (the Library's volatility measure)."""
        num = den = 0.0
        pct = []
        for tp in ctx.products_for(slug):
            reads = [library.get(pr) for pr in pid_regions.get(tp.product.id, ())]
            reads = [r for r in reads if r and r.get("swing_pct") is not None]
            if not reads:
                continue
            w = product_spend(tp) or 1.0
            num += w * reads[0]["swing_pct"]
            den += w
            if reads[0].get("swing_percentile") is not None:
                pct.append(reads[0]["swing_percentile"])
        if not den:
            return None
        return {"pct": round(num / den, 1),
                "percentile": round(sum(pct) / len(pct)) if pct else None}

    # ── Per category ─────────────────────────────────────────────────────
    stale = _stale_sections(db, {playbooks[s].report_slug for s in slugs})
    rows = {}
    for slug in slugs:
        pb, rec = playbooks[slug], records.get(slug)
        nums = ctx.category_numbers(slug)
        lv = levers.get(slug, [])
        open_acts = [a for a in action_out if a["category"]["slug"] == slug]
        upcoming = sorted([a for a in open_acts if a["due_date"]], key=lambda a: a["due_date"])
        owner = owners.get(rec.owner_user_id) if rec and rec.owner_user_id else None
        models = ctx.category_models(slug)
        lines = ctx.model_lines(models)
        biggest = max((r for r in lines if r["above_per_year"] > 0),
                      key=lambda r: r["above_per_year"], default=None)
        rows[slug] = {
            "slug": slug, "name": pb.name, "family": pb.family,
            "kraljic": svc.kraljic_of(pb),
            "adopted": rec is not None, "status": rec.status if rec else "Not started",
            "owner": svc.user_ref(owner), "mine": bool(rec and rec.owner_user_id == user.id),
            **nums,
            "swing": swing_for(slug),
            "biggest_gap": {k: biggest[k] for k in (
                "cost_model_id", "product", "supplier", "site", "gap_pct", "above_per_year")}
            if biggest else None,
            # The levers page's counts (one rule: svc.lever_counts); the card
            # reads "{chosen} chosen · {to_decide} to decide".
            **svc.lever_counts(lv),
            "open_levers": sum(1 for r in lv if svc.is_open_opportunity(r)),
            "actions_open": len(open_acts),
            "actions_overdue": sum(1 for a in open_acts if a["overdue"]),
            "next_due": {"date": upcoming[0]["due_date"], "title": upcoming[0]["title"],
                         "overdue": upcoming[0]["overdue"]} if upcoming else None,
            "products": [tp.product.name for tp in ctx.products_for(slug)],
            "stale_sections": stale.get(pb.report_slug, 0),
            "report_slug": pb.report_slug,
        }

    # Where the team overpays: every category with spend, most money first.
    overpay = sorted([r for r in rows.values() if r["spend"] > 0],
                     key=lambda r: (-r["above_per_year"], -r["spend"], r["name"]))
    all_models = [(tp, cm) for tp in ctx.portfolio for cm in tp.cost_models]
    covered = {cm.id for s in records if s in slugs for _tp, cm in ctx.category_models(s)}
    team_total = ctx.numbers_for(all_models)
    uncovered = ctx.numbers_for([(tp, cm) for tp, cm in all_models if cm.id not in covered])

    mine = sorted([r for r in rows.values() if r["mine"] and r["adopted"]],
                  key=lambda r: (-r["actions_overdue"], -r["above_per_year"], r["name"]))
    unowned = sorted([r for r in rows.values() if r["adopted"] and not r["owner"]],
                     key=lambda r: -r["spend"])
    suggested = sorted([r for r in rows.values() if not r["adopted"]],
                       key=lambda r: (-r["spend"], r["name"]))

    # Market moves: the products in my categories (else every started one).
    focus_slugs = [r["slug"] for r in mine] or [s for s in records if s in rows]
    market = []
    seen = set()
    for slug in focus_slugs:
        for tp in ctx.products_for(slug):
            for pr in sorted(pid_regions.get(tp.product.id, ())):
                read = library.get(pr)
                if not read or pr in seen:
                    continue
                seen.add(pr)
                yearly = product_spend(tp)
                move = read.get("move_pct")
                market.append({
                    **read, "product": tp.product.name,
                    "category": {"slug": slug, "name": rows[slug]["name"]},
                    "annual_spend": round(yearly, 2),
                    # The recent should-cost move, applied to a year of the
                    # team's own spend on the product: a scale, not a forecast.
                    "effect_per_year": round(yearly * move / 100, 2)
                    if move is not None and yearly else None,
                })
    market.sort(key=lambda m: -abs(m.get("move_pct") or 0))

    return {
        "team_id": team_id, "today": today, "currency": ctx.currency,
        "illustrative": ctx.illustrative, "focus": focus,
        "me": {"id": user.id, "name": user.display_name or user.email},
        "can_edit": has_permission(db, user, team_id, "strategy.edit"),
        "overpay": {
            "total": team_total, "uncovered": uncovered,
            "categories": overpay,
            "started": sum(1 for r in overpay if r["adopted"]),
        },
        "mine": mine,
        "unowned": unowned,
        "actions": action_out,
        "actions_by_week": actions_by_week(action_out, today),
        "market": market,
        "suggested": suggested,
        "this_month": (this_month(db, user, team_id, ctx, all_models, team_total,
                                  action_out, suggested) if dashboard else None),
        "markets": markets(db, ctx) if dashboard else None,
    }
