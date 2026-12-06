"""Restore round R-HOME (Nov 2026): the fields the three home dashboards chart.

J1 Price review   savings_by_product (bars) adds up to totals.open_per_year,
                  which is above threshold + within threshold; trend (price
                  paid vs should-cost by quarter) is the Evolution engine's own
                  numbers and meets the line's price and should-cost; the
                  per-line reasons are facts, not coaching.
J2 Category overview  actions_by_week puts every open action in one bucket.
J3 Market overview    each followed product's cost index trend ends on the
                  index the row shows, and is a copy of the snapshot series.

The J1 model is the one in test_fixround_j1_lists: base 2024Q1 = 100, should-
cost 111 in 2024Q2, price paid 150, 10 t a quarter -> 39 x 40 = 1,560 a year.
"""
from __future__ import annotations

import uuid
from datetime import date

import pytest

from app.models.actual_volume import ActualVolume
from app.models.cost_model import CostModel, FormulaComponent, FormulaVersion
from app.models.index_data import CommodityIndex, IndexValue
from app.models.price_data import ActualPrice
from app.models.product import Product
from app.models.supplier import Supplier
from app.services.journey_home_category import actions_by_week
from app.services.journey_home_price import _savings_by_product

REGION = "Europe"


@pytest.fixture
def line(tenant_a, db):
    suffix = uuid.uuid4().hex[:8]
    caustic = CommodityIndex(name=f"RhCaustic-{suffix}", currency="EUR", unit="t")
    energy = CommodityIndex(name=f"RhEnergy-{suffix}", currency="EUR", unit="MWh")
    db.add_all([caustic, energy])
    db.flush()
    db.add_all([
        IndexValue(commodity_id=caustic.id, region=REGION, year=2024, quarter=1, value=100),
        IndexValue(commodity_id=caustic.id, region=REGION, year=2024, quarter=2, value=120),
        IndexValue(commodity_id=energy.id, region=REGION, year=2024, quarter=1, value=100),
        IndexValue(commodity_id=energy.id, region=REGION, year=2024, quarter=2, value=90),
    ])
    product = Product(id=uuid.uuid4(), team_id=tenant_a["team_id"], created_by=tenant_a["user_id"],
                      name="Ferric chloride R-HOME", unit="t")
    supplier = Supplier(team_id=tenant_a["team_id"], name="Kemira R-HOME", country="Finland")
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
        FormulaComponent(formula_version_id=fv.id, label="Caustic", commodity_id=caustic.id, weight=0.7),
        FormulaComponent(formula_version_id=fv.id, label="Energy", commodity_id=energy.id, weight=0.3),
    ])
    db.add(ActualPrice(cost_model_id=cm.id, uploaded_by=tenant_a["user_id"], year=2024, quarter=1, price=100))
    db.add(ActualPrice(cost_model_id=cm.id, uploaded_by=tenant_a["user_id"], year=2024, quarter=2, price=150))
    for y, q in [(2023, 3), (2023, 4), (2024, 1), (2024, 2)]:
        db.add(ActualVolume(cost_model_id=cm.id, uploaded_by=tenant_a["user_id"], year=y, quarter=q,
                            volume=10, unit="t"))
    db.commit()
    return cm


def _home(client_as, tenant_a):
    r = client_as(tenant_a).get("/api/journeys/home/price-rise", params={"team_id": str(tenant_a["team_id"])})
    assert r.status_code == 200, r.text[:300]
    return r.json()


# ── J1 ───────────────────────────────────────────────────────────────────────

def test_savings_by_product_adds_up_to_the_open_total(client_as, tenant_a, line):
    home = _home(client_as, tenant_a)
    rows = home["savings_by_product"]
    mine = next(r for r in rows if r["product_id"] == str(line.product_id))
    assert mine["per_year"] == 1560
    assert mine["lines"] == 1 and mine["above_threshold"] is True
    assert mine["cost_model_id"] == str(line.id)
    t = home["totals"]
    assert sum(r["per_year"] for r in rows) == pytest.approx(t["open_per_year"], abs=len(rows))
    assert t["open_per_year"] == pytest.approx(t["needs_decision_per_year"] + t["within_per_year"], abs=1)
    # The within-threshold KPI counts lines under the threshold, agreed left out.
    assert home["counts"]["within"] == sum(
        1 for ln in home["watch"] if ln["negotiation_state"] != "agreed") + sum(
        1 for n in home["negotiations"]
        if n["negotiation_state"] != "agreed" and (n["gap"] or 0) > 0 and n["cost_model_id"] not in
        {ln["cost_model_id"] for ln in home["needs_decision"]})


def test_savings_by_product_leaves_agreed_lines_out_and_merges_suppliers():
    def ln(pid, cm, sup, v, verdict="challenge", stage="decide"):
        return {"product_id": pid, "product": pid.upper(), "cost_model_id": cm, "supplier": sup,
                "per_year_reporting": v, "verdict": verdict, "stage": stage}
    rows = _savings_by_product([
        ln("a", "1", "Kemira", 100.0),
        ln("a", "2", "Feralco", 300.0, verdict="watch", stage="watch"),
        ln("b", "3", "SNF", 500.0, stage="agreed"),        # agreed: out
        ln("c", "4", "INEOS", -20.0, verdict="fine", stage="fine"),  # under should-cost: out
        ln("d", "5", "Olin", 50.0, verdict="watch", stage="negotiating"),
    ])
    assert [r["product_id"] for r in rows] == ["a", "d"]
    a = rows[0]
    assert a["per_year"] == 400 and a["lines"] == 2
    assert a["suppliers"] == ["Kemira", "Feralco"]
    assert a["above_threshold"] is True
    assert a["cost_model_id"] == "2"   # the line with the most money
    assert rows[1]["above_threshold"] is False


def test_trend_is_the_evolution_engine_and_meets_the_line(client_as, tenant_a, line):
    home = _home(client_as, tenant_a)
    tr = next(t for t in home["trend"] if t["cost_model_id"] == str(line.id))
    by_q = {p["period"]: p for p in tr["points"]}
    assert by_q["Q2-24"]["price"] == pytest.approx(150.0)
    assert by_q["Q2-24"]["should_cost"] == pytest.approx(111.0)
    assert by_q["Q1-24"]["should_cost"] == pytest.approx(100.0)
    # The line's own figures sit on the chart at their own quarters.
    assert by_q[tr["price_quarter"]]["price"] == pytest.approx(tr["price"])
    assert by_q[tr["should_cost_quarter"]]["should_cost"] == pytest.approx(tr["should_cost"], abs=0.01)
    assert tr["points"][-1]["period"] in (tr["price_quarter"], tr["should_cost_quarter"])
    assert len(tr["points"]) <= 8


def test_reasons_are_facts_and_labels_use_the_vocabulary(client_as, tenant_a, line):
    home = _home(client_as, tenant_a)
    row = next(r for r in home["needs_decision"] if r["cost_model_id"] == str(line.id))
    why = row["why"]
    assert why.startswith("Price +35.1% over should-cost")
    assert "threshold" in why
    for word in (" you", "your ", "Past your", "line,"):
        assert word not in why, why
    assert row["next"]["label"] == "Analyse price change"
    assert "Savings potential" in home["money_definition"]


# ── J2 ───────────────────────────────────────────────────────────────────────

def test_actions_by_week_puts_every_open_action_in_one_bucket():
    today = date(2026, 11, 25)          # a Wednesday; the week starts Mon 23 Nov
    acts = [
        {"due_date": date(2026, 11, 20), "overdue": True, "mine": True},
        {"due_date": date(2026, 11, 26), "overdue": False, "mine": False},
        {"due_date": "2026-11-29", "overdue": False, "mine": True},      # Sunday, still this week
        {"due_date": date(2026, 11, 30), "overdue": False, "mine": False},
        {"due_date": date(2027, 3, 1), "overdue": False, "mine": False},  # past eight weeks
        {"due_date": None, "overdue": False, "mine": True},
    ]
    b = {x["key"]: x for x in actions_by_week(acts, today)}
    assert b["overdue"]["count"] == 1 and b["overdue"]["mine"] == 1
    assert b["w0"]["label"] == "This week" and b["w0"]["count"] == 2 and b["w0"]["mine"] == 1
    assert b["w0"]["start"] == date(2026, 11, 23) and b["w0"]["end"] == date(2026, 11, 29)
    assert b["w1"]["label"] == "30 Nov" and b["w1"]["count"] == 1
    assert b["later"]["count"] == 1 and b["nodate"]["count"] == 1
    assert sum(x["count"] for x in b.values()) == len(acts)
    assert len([k for k in b if k.startswith("w")]) == 8


def test_the_category_home_carries_actions_by_week(client_as, tenant_a):
    r = client_as(tenant_a).get("/api/journeys/home/category", params={"team_id": str(tenant_a["team_id"])})
    assert r.status_code == 200, r.text[:300]
    home = r.json()
    weeks = home["actions_by_week"]
    assert [w["key"] for w in weeks][:2] == ["overdue", "w0"]
    assert sum(w["count"] for w in weeks) == len(home["actions"])


# ── J3 ───────────────────────────────────────────────────────────────────────

def test_followed_product_trend_ends_on_its_index(db, content_loaded):
    from app.services.intel_catalogue import get_catalogue
    from app.services.journey_home_market import SPARK_MONTHS, _market_numbers

    cat = get_catalogue(db)
    code = next(c for c, p in cat.products.items() if p.combos and p.default_view)
    nums = _market_numbers(cat, code, None)
    assert nums is not None
    spark = nums["spark"]
    assert 2 <= len(spark) <= SPARK_MONTHS
    assert spark[-1] == nums["index_now"]
    assert nums["spark_to"] and nums["spark_from"]
    # A copy: changing it leaves the next read as it was.
    spark[-1] = -1
    assert _market_numbers(cat, code, None)["spark"][-1] == nums["index_now"]
