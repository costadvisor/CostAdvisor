"""Consolidation fix round (Nov 2026), FIX-M: one Spend, one next step.

I1  Spend has one definition everywhere a line's Spend shows: what was paid
    over the last four quarters with a volume (the quarters "€ a year at
    today's gap" counts), each quarter's price x that quarter's volume. The
    product page and the brief read it from product_home.line_answer; My
    products, My suppliers, the supplier page and the categories from the
    strategy engine (TeamContext.spend). Both call product_home.paid_in_window.

    The line below tells the old rules apart:

        quarter   price   volume
        2025Q2     100      10
        2025Q3     110      20
        2025Q4     120      30
        2026Q1     130      40
        2026Q2     140      50
        2026Q3     150      --     (a newer price, no volume yet)

        Spend now        110x20 + 120x30 + 130x40 + 140x50 = 18,000
        old product page 150 x (20+30+40+50)                = 21,000
        old lists        last four PRICED quarters, Q3-26 skipped = 15,800

I2  The AI summary is never handed the period total.

I5  The product page header and every list show the same next step for a
    line (product_home.next_step).
"""
from __future__ import annotations

import asyncio
import uuid

import pytest
from sqlalchemy import text

from app.models.actual_volume import ActualVolume
from app.models.cost_model import CostModel, FormulaComponent, FormulaVersion
from app.models.index_data import CommodityIndex, IndexValue
from app.models.price_data import ActualPrice
from app.models.product import Product
from app.models.supplier import Supplier
from app.models.team import TeamMembership
from app.services.product_home import next_step, paid_in_window, year_window

REGION = "Europe"
PRICES = {(2025, 2): 100.0, (2025, 3): 110.0, (2025, 4): 120.0, (2026, 1): 130.0,
          (2026, 2): 140.0, (2026, 3): 150.0}
VOLUMES = {(2025, 2): 10.0, (2025, 3): 20.0, (2025, 4): 30.0, (2026, 1): 40.0, (2026, 2): 50.0}
SPEND = 110 * 20 + 120 * 30 + 130 * 40 + 140 * 50          # 18,000


@pytest.fixture
def line(tenant_a, db):
    suffix = uuid.uuid4().hex[:8]
    idx = CommodityIndex(name=f"FixM-{suffix}", currency="EUR", unit="t")
    db.add(idx)
    db.flush()
    for y, q in [(2025, 1), *PRICES]:
        db.add(IndexValue(commodity_id=idx.id, region=REGION, year=y, quarter=q, value=100))
    product = Product(id=uuid.uuid4(), team_id=tenant_a["team_id"], created_by=tenant_a["user_id"],
                      name="Ferric chloride FIX-M", unit="t")
    supplier = Supplier(team_id=tenant_a["team_id"], name="Kemira FIX-M", country="Finland")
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
    db.add(FormulaComponent(formula_version_id=fv.id, label="Iron", commodity_id=idx.id, weight=1.0))
    for (y, q), p in PRICES.items():
        db.add(ActualPrice(cost_model_id=cm.id, uploaded_by=tenant_a["user_id"], year=y, quarter=q, price=p))
    for (y, q), v in VOLUMES.items():
        db.add(ActualVolume(cost_model_id=cm.id, uploaded_by=tenant_a["user_id"], year=y, quarter=q,
                            volume=v, unit="t"))
    db.commit()

    yield cm

    db.execute(text("DELETE FROM cost_models WHERE id = :id"), {"id": str(cm.id)})
    db.query(IndexValue).filter(IndexValue.commodity_id == idx.id).delete(synchronize_session=False)
    db.query(CommodityIndex).filter(CommodityIndex.id == idx.id).delete(synchronize_session=False)
    db.commit()


def _reads(c, team_id, cm):
    home = c.get(f"/api/portfolio/product-home/{cm.id}").json()
    working = c.get("/api/products/working-list", params={"team_id": str(team_id)}).json()
    list_line = next(ln for p in working["products"] for ln in p["lines"]
                     if ln["cost_model_id"] == str(cm.id))
    sup = c.get(f"/api/suppliers/{cm.supplier_id}").json()["supplier"]
    sup_line = next(ln for ln in sup["lines"] if ln["cost_model_id"] == str(cm.id))
    return home, list_line, sup, sup_line


# ── I1: one Spend ───────────────────────────────────────────────────────────

def test_the_window_is_the_last_four_quarters_with_a_volume():
    assert year_window(VOLUMES) == [(2026, 2), (2026, 1), (2025, 4), (2025, 3)]
    terms = paid_in_window(PRICES, VOLUMES)
    assert sum(p * q for _k, p, q in terms) == SPEND
    # A quarter in the year with a volume and no price adds nothing.
    no_q4 = {k: v for k, v in PRICES.items() if k != (2025, 4)}
    assert sum(p * q for _k, p, q in paid_in_window(no_q4, VOLUMES)) == SPEND - 120 * 30


def test_product_page_list_and_supplier_page_show_one_spend(client_as, tenant_a, line):
    c = client_as(tenant_a)
    home, list_line, sup, sup_line = _reads(c, tenant_a["team_id"], line)

    a = home["answer"]
    assert a["volume_4q"] == pytest.approx(140.0)          # the same year as "a year at today's gap"
    assert a["spend"] == pytest.approx(SPEND)              # not 150 x 140 = 21,000
    assert list_line["spend_per_year"] == pytest.approx(SPEND)   # not 15,800
    assert sup_line["spend_per_year"] == pytest.approx(SPEND)
    assert sup["spend_per_year"] == pytest.approx(SPEND)
    # "A year at today's gap" over the same volume, on every read.
    assert list_line["volume_4q"] == pytest.approx(a["volume_4q"])
    assert list_line["money_per_year"] == pytest.approx(a["per_year"])

    matrix = c.get("/api/portfolio/priority-matrix",
                   params={"team_id": str(tenant_a["team_id"]), "reporting_currency": "EUR"}).json()
    item = next(i for i in matrix["items"] if i["cost_model_id"] == str(line.id))
    assert item["spend"] == pytest.approx(SPEND)


# ── I5: one next step ───────────────────────────────────────────────────────

def test_the_next_step_rule():
    base = {"negotiation_state": "none", "has_price": True, "past_threshold": False, "gap": 0.0}
    assert next_step(**{**base, "negotiation_state": "agreed", "past_threshold": True}) == "back_home"
    assert next_step(**{**base, "negotiation_state": "in_negotiation", "past_threshold": True}) == "prepare"
    assert next_step(**{**base, "negotiation_state": "under_review"}) == "prepare"
    assert next_step(**{**base, "has_price": False}) == "add_price"
    assert next_step(**{**base, "past_threshold": True, "gap": 50}) == "build_answer"
    assert next_step(**{**base, "gap": 3}) == "check_rise"         # a little above, inside the line
    assert next_step(**{**base, "gap": -3}) == "fine"
    # A role that may not record prices or outcomes reads the brief instead.
    assert next_step(**{**base, "past_threshold": True, "gap": 50, "can_act": False}) == "read_brief"
    assert next_step(**{**base, "negotiation_state": "in_negotiation", "can_act": False}) == "read_brief"
    assert next_step(**{**base, "has_price": False, "can_act": False}) == "ask_for_price"


def test_product_page_and_lists_show_the_same_next_step(client_as, tenant_a, line, db, user_factory):
    c = client_as(tenant_a)
    home, list_line, _sup, sup_line = _reads(c, tenant_a["team_id"], line)
    assert home["next_step"] == list_line["next_step"] == sup_line["next_step"] == "build_answer"

    # In negotiation: "Prepare the call" everywhere, not "Build my answer" on the lists.
    db.execute(text("UPDATE cost_models SET negotiation_state = 'in_negotiation' WHERE id = :id"),
               {"id": str(line.id)})
    db.commit()
    home, list_line, _sup, sup_line = _reads(c, tenant_a["team_id"], line)
    assert list_line["status"] == "above"                  # still needs an answer
    assert home["next_step"] == list_line["next_step"] == sup_line["next_step"] == "prepare"

    # A member reads the brief, on the page and on the lists alike.
    member = user_factory()
    db.add(TeamMembership(user_id=member["user_id"], team_id=tenant_a["team_id"], role="member"))
    db.commit()
    m_home, m_list, _s, m_sup = _reads(client_as(member), tenant_a["team_id"], line)
    assert m_home["next_step"] == m_list["next_step"] == m_sup["next_step"] == "read_brief"


# ── I2: no period total handed to the model ─────────────────────────────────

def test_the_ai_prompt_carries_no_period_total(monkeypatch):
    import app.services.narrative as narrative

    seen = {}

    async def fake(prompt, system):
        seen["prompt"] = prompt
        return None

    monkeypatch.setattr(narrative, "_model_answer", fake)
    drivers = [{"component_label": "Acid input", "index_name": "Power index EU",
                "index_change_pct": -8.59, "contribution_to_gap": -9.0152, "component_cost": 95.98,
                "window_change_pct": -3.21, "direction": "down"}]
    asyncio.run(narrative.generate_enhanced_narrative(
        "PAC", "Kemira", drivers, gap=47.7685, gap_pct=16.41, total_impact=67922.46,
        currency="EUR", period_label="Q3-24 to Q2-26", num_periods=8, base_period_label="Q1-23",
        unit="t", scale=291.1615, actual_price=338.93))
    prompt = seen["prompt"]
    assert "67,922" not in prompt and "67922" not in prompt
    assert "Total paid above" not in prompt
    # The per-unit gap is still there.
    assert "+€48/t" in prompt
