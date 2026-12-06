"""Profiles round (Dec 2026): the Category dashboard's new fields on
GET /api/journeys/home/price-rise (services/journey_home_price.py).

    since        counts since the person's previous visit (prefs.home.lastSeenAt):
                 alerts fired, lines above threshold now, index moves past the
                 threshold (the Alerts page's rule)
    index_moves  every index that moved; `moved` stays its top five
    outlook      per index under the team's formulas: published quarters, the
                 forward line after them (a Library forecast or our trend) and
                 the buy-window signal of each line it drives, the same
                 numbers as Forecast's Buy windows
    followed     the Market overview's followed products, row for row

One small team: one product, one supplier line, two indexes over six
quarters (2025Q1-2026Q2). Caustic moves +4.3% in the last quarter (under the
10% threshold), energy -10% (at it).
"""
from __future__ import annotations

import uuid
from datetime import datetime, timedelta, timezone

import pytest

from app.models.actual_volume import ActualVolume
from app.models.alerts import AlertEvent
from app.models.cost_model import CostModel, FormulaComponent, FormulaVersion
from app.models.index_data import CommodityIndex, IndexValue
from app.models.index_layer import IndexMonthlyValue
from app.models.index_projection import IndexProjectionPoint, IndexProjectionRun
from app.models.price_data import ActualPrice
from app.models.product import Product
from app.models.supplier import Supplier
from app.models.user import User
from app.services.journey_home_price import SINCE_DEFAULT_DAYS, last_seen

REGION = "Europe"
QUARTERS = [(2025, 1), (2025, 2), (2025, 3), (2025, 4), (2026, 1), (2026, 2)]
CAUSTIC = [100, 105, 110, 112, 115, 120]
ENERGY = [100, 100, 98, 96, 100, 90]


@pytest.fixture
def team_line(tenant_a, db):
    suffix = uuid.uuid4().hex[:8]
    caustic = CommodityIndex(name=f"P1Caustic-{suffix}", currency="EUR", unit="t")
    energy = CommodityIndex(name=f"P1Energy-{suffix}", currency="EUR", unit="MWh")
    db.add_all([caustic, energy])
    db.flush()
    for (y, q), c, e in zip(QUARTERS, CAUSTIC, ENERGY):
        db.add(IndexValue(commodity_id=caustic.id, region=REGION, year=y, quarter=q, value=c))
        db.add(IndexValue(commodity_id=energy.id, region=REGION, year=y, quarter=q, value=e))
    product = Product(id=uuid.uuid4(), team_id=tenant_a["team_id"], created_by=tenant_a["user_id"],
                      name="Ferric chloride P1", unit="t")
    supplier = Supplier(team_id=tenant_a["team_id"], name="Kemira P1", country="Finland")
    db.add_all([product, supplier])
    db.flush()
    cm = CostModel(id=uuid.uuid4(), team_id=tenant_a["team_id"], product_id=product.id,
                   supplier_id=supplier.id, created_by=tenant_a["user_id"],
                   region=REGION, currency="EUR", destination_country="NL")
    db.add(cm)
    db.flush()
    fv = FormulaVersion(cost_model_id=cm.id, base_price=100, base_year=2025, base_quarter=1,
                        formula_type="simple", margin_type="pct", margin_value=0)
    db.add(fv)
    db.flush()
    db.add_all([
        FormulaComponent(formula_version_id=fv.id, label="Caustic", commodity_id=caustic.id, weight=0.7),
        FormulaComponent(formula_version_id=fv.id, label="Energy", commodity_id=energy.id, weight=0.3),
    ])
    for (y, q), p in zip(QUARTERS, [100, 104, 108, 112, 130, 150]):
        db.add(ActualPrice(cost_model_id=cm.id, uploaded_by=tenant_a["user_id"], year=y, quarter=q, price=p))
    for y, q in QUARTERS[-4:]:
        db.add(ActualVolume(cost_model_id=cm.id, uploaded_by=tenant_a["user_id"], year=y, quarter=q,
                            volume=10, unit="t"))
    db.commit()
    return {"cm": cm, "caustic": caustic, "energy": energy, "product": product}


def _home(client_as, tenant_a):
    r = client_as(tenant_a).get("/api/journeys/home/price-rise", params={"team_id": str(tenant_a["team_id"])})
    assert r.status_code == 200, r.text[:300]
    return r.json()


def _set_last_seen(db, tenant_a, value):
    u = db.query(User).filter(User.id == tenant_a["user_id"]).one()
    u.workspace_prefs = {"home": {"region": "EU", "lastSeenAt": value}} if value is not None else None
    db.commit()


def _alert(db, team_id, kind, when):
    db.add(AlertEvent(team_id=team_id, trigger_type=kind, message=f"{kind} test",
                      dedup_key=f"p1:{uuid.uuid4().hex}", triggered_at=when))


# ── 1. Since the last visit ──────────────────────────────────────────────────

def test_since_counts_alerts_after_the_previous_visit(client_as, tenant_a, team_line, db):
    now = datetime.now(timezone.utc)
    seen = now - timedelta(days=2)
    _set_last_seen(db, tenant_a, seen.isoformat().replace("+00:00", "Z"))
    _alert(db, tenant_a["team_id"], "gap", now - timedelta(days=3))          # before: not counted
    _alert(db, tenant_a["team_id"], "gap", now - timedelta(hours=20))
    _alert(db, tenant_a["team_id"], "index_move", now - timedelta(hours=1))
    db.commit()

    home = _home(client_as, tenant_a)
    s = home["since"]
    assert s is not None
    assert s["first_visit"] is False
    assert abs(datetime.fromisoformat(s["from"]) - seen) < timedelta(seconds=1)
    assert s["alerts"] == 2
    assert s["alerts_by_type"] == {"gap": 1, "index_move": 1}
    # Lines above threshold now: the home's own list.
    assert s["above_threshold"] == len(home["needs_decision"]) == 1
    # Index moves past the 10% threshold in the latest quarter: energy only.
    assert s["index_moves_past_threshold"] == 1
    assert [m["commodity_id"] for m in s["index_moves"]] == [team_line["energy"].id]
    assert s["index_quarters"] == ["Q2-26"]


def test_a_first_visit_counts_the_last_week(client_as, tenant_a, team_line, db):
    _set_last_seen(db, tenant_a, None)
    now = datetime.now(timezone.utc)
    _alert(db, tenant_a["team_id"], "gap", now - timedelta(days=SINCE_DEFAULT_DAYS + 1))
    _alert(db, tenant_a["team_id"], "buy_window", now - timedelta(days=SINCE_DEFAULT_DAYS - 1))
    db.commit()
    s = _home(client_as, tenant_a)["since"]
    assert s["first_visit"] is True and s["default_days"] == SINCE_DEFAULT_DAYS
    assert abs(datetime.fromisoformat(s["from"]) - (now - timedelta(days=SINCE_DEFAULT_DAYS))) < timedelta(minutes=1)
    assert s["alerts"] == 1 and s["alerts_by_type"] == {"buy_window": 1}


@pytest.mark.parametrize("raw", ["not a date", "", 42, "2999-01-01T00:00:00Z"])
def test_an_unreadable_or_future_visit_reads_as_a_first_visit(raw):
    now = datetime(2026, 12, 2, 12, 0, tzinfo=timezone.utc)
    u = User(workspace_prefs={"home": {"lastSeenAt": raw}})
    start, first = last_seen(u, now)
    assert first is True and start == now - timedelta(days=SINCE_DEFAULT_DAYS)


def test_a_javascript_time_is_read():
    now = datetime(2026, 12, 2, 12, 0, tzinfo=timezone.utc)
    u = User(workspace_prefs={"home": {"lastSeenAt": "2026-11-30T08:15:00.123Z", "region": "EU"}})
    start, first = last_seen(u, now)
    assert first is False
    assert start == datetime(2026, 11, 30, 8, 15, 0, 123000, tzinfo=timezone.utc)


# ── 4. Index moves under our products ────────────────────────────────────────

def test_index_moves_lists_every_move_and_moved_stays_its_top_five(client_as, tenant_a, team_line):
    home = _home(client_as, tenant_a)
    moves = home["index_moves"]
    assert home["moved"] == moves[:5]
    by_id = {m["commodity_id"]: m for m in moves}
    caustic, energy = by_id[team_line["caustic"].id], by_id[team_line["energy"].id]
    assert caustic["move_pct"] == pytest.approx(4.3, abs=0.05)
    assert energy["move_pct"] == pytest.approx(-10.0, abs=0.05)
    for m in (caustic, energy):
        assert (m["from_quarter"], m["to_quarter"]) == ("Q1-26", "Q2-26")
        assert m["line_count"] == 1 and m["lines"][0]["cost_model_id"] == str(team_line["cm"].id)
        # The €/yr effect on the line is its per-unit change × 40 t a year.
        assert m["effect_per_year"] == pytest.approx(m["lines"][0]["effect_per_unit"] * 40, abs=1)


# ── 6. Outlook ───────────────────────────────────────────────────────────────

def test_outlook_lists_each_index_with_history_and_no_invented_forward_line(client_as, tenant_a, team_line):
    out = _home(client_as, tenant_a)["outlook"]
    assert out is not None
    ids = [o["commodity_id"] for o in out]
    # One product each: the heavier weight first.
    assert ids == [team_line["caustic"].id, team_line["energy"].id]
    c = out[0]
    assert c["region"] == REGION and c["products"] == 1 and c["line_count"] == 1
    assert [p["period"] for p in c["history"]] == ["Q1-25", "Q2-25", "Q3-25", "Q4-25", "Q1-26", "Q2-26"]
    assert c["latest"] == 120 and c["latest_period"] == "Q2-26"
    # Never projected: no forward line and says so.
    assert c["status"] == "none" and c["status_label"] == "Not projected"
    assert c["forward"] == [] and c["change_pct"] is None
    assert c["to"] == f"/indexes/{team_line['caustic'].id}?region={REGION}"


def test_outlook_forward_line_is_the_stored_trend_after_the_last_published_quarter(
        client_as, tenant_a, team_line, db):
    run = IndexProjectionRun(commodity_id=team_line["caustic"].id, region=REGION, status="fitted",
                             method="ols_linear_trend", history_from_year=2025, history_from_quarter=1,
                             history_to_year=2026, history_to_quarter=2, history_points_used=6,
                             horizon_quarters=3)
    db.add(run)
    db.flush()
    db.add_all([
        # A quarter already published is dropped; the published value stands.
        IndexProjectionPoint(run_id=run.id, year=2026, quarter=2, value=119, ci_lo=117, ci_hi=121),
        IndexProjectionPoint(run_id=run.id, year=2026, quarter=3, value=123, ci_lo=120, ci_hi=126),
        IndexProjectionPoint(run_id=run.id, year=2026, quarter=4, value=126, ci_lo=122, ci_hi=130),
    ])
    db.commit()
    try:
        c = next(o for o in _home(client_as, tenant_a)["outlook"] if o["commodity_id"] == team_line["caustic"].id)
        assert c["status"] == "fitted" and c["status_label"] == "Our trend" and c["stale"] is False
        assert [(p["period"], p["value"], p["ci_lo"], p["ci_hi"]) for p in c["forward"]] == [
            ("Q3-26", 123, 120, 126), ("Q4-26", 126, 122, 130)]
        assert c["to_period"] == "Q4-26"
        assert c["change_pct"] == pytest.approx((126 - 120) / 120 * 100, abs=0.05)
    finally:
        db.delete(run)
        db.commit()


def test_outlook_shows_the_library_forecast_when_the_series_has_one(client_as, tenant_a, team_line, db):
    energy = team_line["energy"]
    rows = [IndexMonthlyValue(commodity_id=energy.id, year=2026, month=m, value=v, kind="forecast")
            for m, v in [(7, 88), (8, 87), (9, 86), (10, 85), (11, 84), (12, 83)]]
    db.add_all(rows)
    db.commit()
    try:
        e = next(o for o in _home(client_as, tenant_a)["outlook"] if o["commodity_id"] == energy.id)
        assert e["status"] == "source_forecast" and e["status_label"] == "Library forecast"
        assert [(p["period"], p["value"]) for p in e["forward"]] == [("Q3-26", 87.0), ("Q4-26", 84.0)]
        assert e["change_pct"] == pytest.approx((84 - 90) / 90 * 100, abs=0.05)
        assert e["vintage_at"]
    finally:
        for r in rows:
            db.delete(r)
        db.commit()


def test_outlook_buy_windows_are_forecasts_numbers(client_as, tenant_a, team_line):
    """Each index carries the buy-window signal of the lines it drives: the
    same rows GET /api/portfolio/buy-windows (Forecast's Buy windows) returns."""
    c = client_as(tenant_a)
    out = _home(client_as, tenant_a)["outlook"]
    forecast = c.get("/api/portfolio/buy-windows", params={"team_id": str(tenant_a["team_id"])}).json()
    want = {w["cost_model_id"]: w for w in forecast}
    cm_id = str(team_line["cm"].id)
    for ix in out:
        bw = ix["buy_window"]
        assert bw is not None
        assert sum(bw["counts"].values()) == len(bw["lines"]) == 1
        line = bw["lines"][0]
        assert line["cost_model_id"] == cm_id
        assert line["signal"] == want[cm_id]["signal"]
        assert line["deviation_pct"] == want[cm_id]["deviation_pct"]
        assert line["avg_4q"] == want[cm_id]["avg_4q"]
        assert bw["counts"][line["signal"]] == 1


# ── 7. Followed products ─────────────────────────────────────────────────────

def test_followed_products_are_the_market_overviews_rows(client_as, tenant_a, team_line, db, content_loaded):
    from app.services.intel_catalogue import get_catalogue

    cat = get_catalogue(db)
    code = next(c for c, p in cat.products.items() if p.combos and p.default_view and p.id is not None)
    followed_product = Product(id=uuid.uuid4(), team_id=tenant_a["team_id"], created_by=tenant_a["user_id"],
                               name="Followed P1", unit="t", formula_template_id=cat.products[code].id)
    db.add(followed_product)
    db.commit()

    home = _home(client_as, tenant_a)
    f = home["followed"]
    assert f is not None
    assert f["tracked_count"] == 1 and f["untracked_products"] == 1   # the team line's product has no Library formula
    row = f["markets"][0]
    assert row["product_id"] == str(followed_product.id) and row["pid"] == code
    m = row["market"]
    assert m is not None and len(m["spark"]) >= 2 and m["spark"][-1] == m["index_now"]

    market = client_as(tenant_a).get("/api/journeys/home/market",
                                     params={"team_id": str(tenant_a["team_id"])}).json()
    assert f["markets"] == market["team"]["markets"]
    assert f["tracked_count"] == market["team"]["tracked_count"]


# ── A section that fails ─────────────────────────────────────────────────────

def test_a_failing_section_shows_as_unavailable_and_the_rest_still_loads(
        client_as, tenant_a, team_line, monkeypatch):
    """A database error inside one section is rolled back to its savepoint:
    that section reads None, the sections read after it still load (Monitor
    reads this call too)."""
    from sqlalchemy import text

    from app.services import journey_home_price as jp

    def broken(db, *args, **kwargs):
        db.execute(text("SELECT 1 / 0"))

    monkeypatch.setattr(jp, "_outlook", broken)
    home = _home(client_as, tenant_a)
    assert home["outlook"] is None
    assert home["followed"] is not None and home["since"] is not None
    assert home["needs_decision"] and home["coming_up"] is not None


def test_monitor_reads_the_lines_without_the_home_only_blocks(client_as, tenant_a, team_line):
    """Monitor and Portfolio read the same call with dashboard=false: the lines
    and index moves stay, the home-only blocks (outlook, followed products)
    are left out, so those pages don't pay for them."""
    c = client_as(tenant_a)
    full = c.get("/api/journeys/home/price-rise", params={"team_id": str(tenant_a["team_id"])}).json()
    lean = c.get("/api/journeys/home/price-rise",
                 params={"team_id": str(tenant_a["team_id"]), "dashboard": "false"}).json()
    assert lean["outlook"] is None and lean["followed"] is None
    assert full["outlook"] is not None
    assert [ln["cost_model_id"] for ln in lean.get("needs_decision", [])] == \
        [ln["cost_model_id"] for ln in full.get("needs_decision", [])]
    assert lean["moved"] == full["moved"]
