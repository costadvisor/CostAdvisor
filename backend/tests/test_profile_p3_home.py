"""Profiles round (Dec 2026), Portfolio strategy home: the two blocks the
"Portfolio overview" adds to GET /api/journeys/home/category.

this_month   up to five facts, each present when its data exists and left
             out when it does not: savings potential (with its change on the
             previous quarter when every line allows it), lines above the
             team's threshold, the largest index move under the portfolio,
             actions overdue, categories not started and their spend.
markets      the Library's largest cost index moves in the families the team
             buys, and the market reports on the team's product lines.

The small team is the R-HOME line (test_rhome_home_fields): base 2024Q1 = 100,
should-cost 100 in Q1 and 111 in Q2 (one index +20% at weight 0.7, one -10% at
0.3), price paid 100 in Q1 and 150 in Q2, 10 t a quarter. Spend counts the
quarters of the last four with a volume that have a price (Q1, Q2: 20 t), so
savings potential now is (150 - 111) x 20 = 780 a year; a quarter earlier the
price (100) met the should-cost (100): 0.

The category, action and markets checks run on a throwaway copy of the demo
buyer (services.demo_buyer, as test_seed_demo_buyer does), rolled back.
"""
from __future__ import annotations

import uuid

import pytest

from app.models.actual_volume import ActualVolume
from app.models.cost_model import CostModel, FormulaComponent, FormulaVersion
from app.models.index_data import CommodityIndex, IndexValue
from app.models.price_data import ActualPrice
from app.models.product import Product
from app.models.supplier import Supplier
from app.models.user import User
from app.services import journey_home_category as jhc

REGION = "Europe"
ORDER = ["savings", "above_threshold", "index_move", "actions_overdue", "not_started"]


@pytest.fixture
def line(tenant_a, db):
    suffix = uuid.uuid4().hex[:8]
    main = CommodityIndex(name=f"P3Main-{suffix}", currency="EUR", unit="t")
    energy = CommodityIndex(name=f"P3Energy-{suffix}", currency="EUR", unit="MWh")
    db.add_all([main, energy])
    db.flush()
    db.add_all([
        IndexValue(commodity_id=main.id, region=REGION, year=2024, quarter=1, value=100),
        IndexValue(commodity_id=main.id, region=REGION, year=2024, quarter=2, value=120),
        IndexValue(commodity_id=energy.id, region=REGION, year=2024, quarter=1, value=100),
        IndexValue(commodity_id=energy.id, region=REGION, year=2024, quarter=2, value=90),
    ])
    product = Product(id=uuid.uuid4(), team_id=tenant_a["team_id"], created_by=tenant_a["user_id"],
                      name=f"Coagulant P3-{suffix}", unit="t")
    supplier = Supplier(team_id=tenant_a["team_id"], name=f"Supplier P3-{suffix}", country="Finland")
    db.add_all([product, supplier])
    db.flush()
    cm = CostModel(id=uuid.uuid4(), team_id=tenant_a["team_id"], product_id=product.id,
                   supplier_id=supplier.id, created_by=tenant_a["user_id"],
                   region=REGION, currency="EUR", destination_country="NL")
    db.add(cm)
    db.flush()
    fv = FormulaVersion(cost_model_id=cm.id, base_price=100, base_year=2024, base_quarter=1,
                        formula_type="simple", margin_type="pct", margin_value=0)
    db.add(fv)
    db.flush()
    db.add_all([
        FormulaComponent(formula_version_id=fv.id, label="Main", commodity_id=main.id, weight=0.7),
        FormulaComponent(formula_version_id=fv.id, label="Energy", commodity_id=energy.id, weight=0.3),
    ])
    db.add(ActualPrice(cost_model_id=cm.id, uploaded_by=tenant_a["user_id"], year=2024, quarter=1, price=100))
    db.add(ActualPrice(cost_model_id=cm.id, uploaded_by=tenant_a["user_id"], year=2024, quarter=2, price=150))
    for y, q in [(2023, 3), (2023, 4), (2024, 1), (2024, 2)]:
        db.add(ActualVolume(cost_model_id=cm.id, uploaded_by=tenant_a["user_id"], year=y, quarter=q,
                            volume=10, unit="t"))
    db.commit()
    return {"cm": cm, "main": main, "energy": energy}


def _home(client_as, tenant):
    r = client_as(tenant).get("/api/journeys/home/category", params={"team_id": str(tenant["team_id"])})
    assert r.status_code == 200, r.text[:300]
    return r.json()


def _facts(home) -> dict:
    keys = [f["key"] for f in home["this_month"]]
    assert keys == [k for k in ORDER if k in keys], f"facts out of order: {keys}"
    return {f["key"]: f for f in home["this_month"]}


# ── This month on the small team ─────────────────────────────────────────────

def test_a_priced_line_gives_savings_threshold_and_index_move(client_as, tenant_a, line):
    home = _home(client_as, tenant_a)
    facts = _facts(home)

    s = facts["savings"]
    assert s["to"] == "/portfolio"
    assert s["value"] == pytest.approx(780, abs=0.01)
    # The same figure as the Savings potential tile.
    assert s["value"] == home["overpay"]["total"]["above_per_year"]
    assert s["previous"] == pytest.approx(0, abs=0.01)
    assert s["change"] == pytest.approx(780, abs=0.01)

    t = facts["above_threshold"]
    assert (t["count"], t["lines"]) == (1, 1)          # +35.1% over should-cost, 10% threshold
    assert t["threshold"] == {"value": 10.0, "unit": "pct"}
    assert t["to"] == "/portfolio?status=above"

    m = facts["index_move"]
    assert m["commodity_id"] == line["main"].id           # +20% beats -10%
    assert m["move_pct"] == pytest.approx(20.0)
    assert (m["from_quarter"], m["to_quarter"]) == ("Q1-24", "Q2-24")
    assert m["lines"] == 1
    assert m["to"] == "/monitor"

    # No action and no category: those facts are left out, not shown as zero.
    assert "actions_overdue" not in facts and "not_started" not in facts
    # No product in a Library family: no markets block.
    assert home["markets"] is None


def test_the_change_is_left_out_when_a_line_has_no_earlier_price(client_as, tenant_a, line, db):
    db.query(ActualPrice).filter(ActualPrice.cost_model_id == line["cm"].id,
                                 ActualPrice.year == 2024, ActualPrice.quarter == 1).delete()
    db.commit()

    s = _facts(_home(client_as, tenant_a))["savings"]

    assert s["value"] == pytest.approx(390, abs=0.01)    # (150 - 111) x Q2's 10 t
    assert s["previous"] is None and s["change"] is None


def test_without_costing_view_the_threshold_and_index_facts_are_left_out(tenant_a, line, db, monkeypatch):
    user = db.query(User).filter(User.id == tenant_a["user_id"]).one()
    monkeypatch.setattr(jhc, "has_permission", lambda _db, _u, _t, key: key != "costing.view")

    home = jhc.build(db, user, tenant_a["team_id"])

    assert [f["key"] for f in home["this_month"]] == ["savings"]


def test_a_team_with_nothing_has_no_facts_and_no_markets(client_as, tenant_a):
    home = _home(client_as, tenant_a)
    assert home["this_month"] == []
    assert home["markets"] is None


def test_savings_previous_quarter_is_none_without_lines(tenant_a, db):
    from app.services import strategy as svc
    ctx = svc.TeamContext(db, tenant_a["team_id"])
    assert jhc.savings_previous_quarter(db, ctx, []) is None


# ── Categories, actions and markets on a copy of the demo buyer ──────────────

@pytest.fixture
def demo(db, user_factory, content_loaded):
    """A throwaway demo buyer, seeded in an open transaction and rolled back."""
    from app.services import demo_buyer
    from app.services.drop.report import LoadReport
    owner = user_factory()
    email = db.query(User).filter(User.id == owner["user_id"]).one().email
    run = uuid.uuid4().hex[:10]
    colleagues = tuple(
        demo_buyer.Colleague(c.key, f"{c.key}-{run}@aquaverde.example", c.display_name,
                             c.membership_role, c.title)
        for c in demo_buyer.COLLEAGUES)
    config = demo_buyer.DemoBuyerConfig(
        team_name=f"Aquaverde P3 {run} (demo)", owner_email=email, colleagues=colleagues,
        google_id_prefix=f"demo-p3-{run}-")
    try:
        result = demo_buyer.seed(db, LoadReport(title="test"), config)
        db.expire_all()
        user = db.query(User).filter(User.id == result.owner_id).one()
        yield user, result.team_id
    finally:
        db.rollback()


def test_actions_and_categories_not_started_on_the_demo_buyer(db, demo):
    from app.services import strategy as svc
    user, team_id = demo

    home = jhc.build(db, user, team_id)
    facts = _facts({"this_month": home["this_month"]})

    assert "savings" in facts
    a = facts["actions_overdue"]
    assert a["open"] == len(home["actions"]) > 0
    assert a["overdue"] == sum(1 for x in home["actions"] if x["overdue"])
    assert a["to"] == "#actions"

    n = facts["not_started"]
    assert n["count"] == len(home["suggested"]) > 0
    assert n["to"] == "/strategy"
    # Each line counted once, even when it sits in two categories not started.
    ctx = svc.TeamContext(db, team_id)
    spend = ctx.spend()
    lines = {cm.id for r in home["suggested"] for _tp, cm in ctx.category_models(r["slug"])}
    assert n["spend"] == pytest.approx(sum(spend[i].value for i in lines if i in spend), abs=0.02)
    assert n["spend"] <= sum(r["spend"] for r in home["suggested"]) + 0.02


def test_markets_are_the_librarys_moves_in_the_teams_families(db, demo):
    from app.services.intel_catalogue import get_catalogue
    from app.services import strategy as svc
    user, team_id = demo
    listed = len(get_catalogue(db).items)

    home = jhc.build(db, user, team_id)
    mk = home["markets"]

    assert mk is not None
    ctx = svc.TeamContext(db, team_id)
    team_pids = {tp.pid for tp in ctx.portfolio if tp.pid}
    fam_names = {f["name"] for f in mk["families"]}
    assert fam_names
    assert set(mk["our_pids"]) == team_pids

    movers = mk["movers"]
    assert set(movers) >= {"up", "down", "window"}
    rows = movers["up"] + movers["down"]
    assert all(r["family"] in fam_names for r in rows)
    assert all(r["move_3m"] > 0 for r in movers["up"]) and all(r["move_3m"] < 0 for r in movers["down"])

    names = {tp.product.name for tp in ctx.portfolio}
    assert mk["reports"], "the demo buyer's lines have market reports"
    for r in mk["reports"]:
        assert set(r["our_products"]) <= names
        assert r["slug"] and r["line"]["id"]

    # The shared catalogue snapshot is read, never cut down.
    assert len(get_catalogue(db).items) == listed
