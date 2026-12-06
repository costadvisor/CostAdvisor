"""Journeys fix round (Nov 2026): one "needs an answer" rule and one money
figure across the J1 home, My products, My suppliers, Alerts and the
portfolio summary that Dashboard, Monitor, Forecast and Negotiations read.

The rule: a line needs an answer when it is priced past the team's threshold
and its negotiation is not Agreed. A recorded outcome takes the line out of
the queue everywhere; a line in negotiation stays in it.

The money figure: "€ a year at today's gap" = (last price paid − should-cost
today) × the volume of the last four quarters with a volume. The old
`cumulative_impact` / `total_exposure` (gap × ALL volume) are unchanged.

The model below is exact:

    base 2024Q1          both indices = 100, base price 100, margin 0%
    2024Q2               Caustic 120, Energy 90 -> should-cost 111
    price paid 2024Q2    150 -> gap 39 (+35.1%, past the team's 10%)
    volume               10 a quarter over six quarters (2023Q1..2024Q2)

    per_year             39 x 40 = 1,560   (last four quarters with a volume)
    cumulative_impact    39 x 60 = 2,340   (every quarter on record)
"""
from __future__ import annotations

import uuid

import pytest
from sqlalchemy import text

from app.models.actual_volume import ActualVolume
from app.models.cost_model import CostModel, FormulaComponent, FormulaVersion
from app.models.index_data import CommodityIndex, IndexValue
from app.models.price_data import ActualPrice
from app.models.product import Product
from app.models.supplier import Supplier
from app.routers.portfolio import line_status, needs_answer

REGION = "Europe"
VOLUME_QUARTERS = [(2023, 1), (2023, 2), (2023, 3), (2023, 4), (2024, 1), (2024, 2)]


@pytest.fixture
def line(tenant_a, db):
    """One supply line priced 35% over should-cost, with six quarters of volume."""
    suffix = uuid.uuid4().hex[:8]
    caustic = CommodityIndex(name=f"FxCaustic-{suffix}", currency="EUR", unit="t")
    energy = CommodityIndex(name=f"FxEnergy-{suffix}", currency="EUR", unit="MWh")
    db.add_all([caustic, energy])
    db.flush()
    db.add_all([
        IndexValue(commodity_id=caustic.id, region=REGION, year=2024, quarter=1, value=100),
        IndexValue(commodity_id=caustic.id, region=REGION, year=2024, quarter=2, value=120),
        IndexValue(commodity_id=energy.id, region=REGION, year=2024, quarter=1, value=100),
        IndexValue(commodity_id=energy.id, region=REGION, year=2024, quarter=2, value=90),
    ])
    product = Product(id=uuid.uuid4(), team_id=tenant_a["team_id"], created_by=tenant_a["user_id"],
                      name="Ferric chloride test", unit="t")
    supplier = Supplier(team_id=tenant_a["team_id"], name="Kemira test", country="Finland")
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
    db.add(ActualPrice(cost_model_id=cm.id, uploaded_by=tenant_a["user_id"], year=2024, quarter=2, price=150))
    for y, q in VOLUME_QUARTERS:
        db.add(ActualVolume(cost_model_id=cm.id, uploaded_by=tenant_a["user_id"], year=y, quarter=q,
                            volume=10, unit="t"))
    db.commit()
    ids = {"caustic": caustic.id, "energy": energy.id}

    yield cm, ids

    db.execute(text("DELETE FROM cost_models WHERE id = :id"), {"id": str(cm.id)})
    db.query(IndexValue).filter(IndexValue.commodity_id.in_(list(ids.values()))).delete(synchronize_session=False)
    db.query(CommodityIndex).filter(CommodityIndex.id.in_(list(ids.values()))).delete(synchronize_session=False)
    db.commit()


def _set_state(db, cm, state):
    db.execute(text("UPDATE cost_models SET negotiation_state = :s WHERE id = :id"),
               {"s": state, "id": str(cm.id)})
    db.commit()


def _record_outcome(db, cm, ids, price=120.0, year=2025, quarter=1):
    """An agreed price from a quarter after the last price paid: a new
    starting point (formula version), the way the Outcome panel records it."""
    fv = FormulaVersion(cost_model_id=cm.id, base_price=price, base_year=year, base_quarter=quarter,
                        formula_type="simple", margin_type="pct", margin_value=0)
    db.add(fv)
    db.flush()
    db.add_all([
        FormulaComponent(formula_version_id=fv.id, label="Caustic", commodity_id=ids["caustic"], weight=0.7),
        FormulaComponent(formula_version_id=fv.id, label="Energy", commodity_id=ids["energy"], weight=0.3),
    ])
    db.commit()


# ── the rule itself ──────────────────────────────────────────────────────────

def test_the_rule_agreed_is_never_needs_an_answer():
    assert needs_answer(True, "none") is True
    assert needs_answer(True, None) is True
    assert needs_answer(True, "in_negotiation") is True       # stays in the queue on purpose
    assert needs_answer(True, "under_review") is True
    assert needs_answer(True, "agreed") is False
    assert needs_answer(False, "none") is False

    def st(**kw):
        base = {"has_price": True, "flag_price_drift": False, "flag_below": False, "gap": 0.0,
                "negotiation_state": "none"}
        return line_status(**{**base, **kw})

    assert st(flag_price_drift=True, gap=39) == "above"
    assert st(flag_price_drift=True, gap=39, negotiation_state="in_negotiation") == "above"
    assert st(flag_price_drift=True, gap=39, negotiation_state="agreed") == "agreed"
    assert st(gap=3) == "watch"
    assert st(gap=0) == "on_target"
    assert st(flag_below=True, gap=-20) == "below"
    assert st(has_price=False, negotiation_state="agreed") == "no_price"


# ── the summary: one money figure, the pinned exposure untouched ─────────────

def test_summary_per_year_is_the_last_four_quarters_and_exposure_is_unchanged(client_as, tenant_a, line):
    cm, _ = line
    s = client_as(tenant_a).get("/api/portfolio/summary",
                                params={"team_id": str(tenant_a["team_id"]), "reporting_currency": "EUR"}).json()
    row = next(m for m in s["models"] if m["cost_model_id"] == str(cm.id))
    assert row["gap"] == pytest.approx(39.0)
    assert row["per_year"] == pytest.approx(39.0 * 40)          # last four quarters with a volume
    assert row["cumulative_impact"] == pytest.approx(39.0 * 60)  # unchanged: every quarter on record
    assert row["volume_4q"] == pytest.approx(40.0)
    assert s["kpis"]["total_per_year"] == pytest.approx(1560.0)
    assert s["kpis"]["total_exposure"] == pytest.approx(2340.0)
    assert row["status"] == "above" and row["needs_answer"] is True
    assert s["kpis"]["needs_answer"] == 1


def test_a_line_under_should_cost_adds_nothing_to_the_year(client_as, tenant_a, line, db):
    cm, _ = line
    db.query(ActualPrice).filter(ActualPrice.cost_model_id == cm.id).update({"price": 90})
    db.commit()
    s = client_as(tenant_a).get("/api/portfolio/summary",
                                params={"team_id": str(tenant_a["team_id"]), "reporting_currency": "EUR"}).json()
    row = next(m for m in s["models"] if m["cost_model_id"] == str(cm.id))
    assert row["per_year"] == pytest.approx(-21.0 * 40)          # signed on the row
    assert s["kpis"]["total_per_year"] == pytest.approx(0.0)    # never netted into the total
    assert row["status"] == "below"


# ── one rule on every page ───────────────────────────────────────────────────

def _pages(c, team_id, cm_id):
    p = {"team_id": team_id}
    summary = c.get("/api/portfolio/summary", params={**p, "reporting_currency": "EUR"})
    working = c.get("/api/products/working-list", params=p)
    suppliers = c.get("/api/suppliers/overview", params=p)
    alerts = c.get("/api/alerts/now", params=p)
    home = c.get("/api/journeys/home/price-rise", params=p)
    for r in (summary, working, suppliers, alerts, home):
        assert r.status_code == 200, r.text
    summary, working, suppliers, alerts, home = (r.json() for r in (summary, working, suppliers, alerts, home))
    return {
        "summary_row": next(m for m in summary["models"] if m["cost_model_id"] == cm_id),
        "summary_kpis": summary["kpis"],
        "working_line": next(ln for p in working["products"] for ln in p["lines"] if ln["cost_model_id"] == cm_id),
        "working_totals": working["totals"],
        "supplier": next(s for s in suppliers["suppliers"] if any(ln["cost_model_id"] == cm_id for ln in s["lines"])),
        "gap_alerts": [a for a in alerts["items"]
                       if a["trigger_type"] == "gap" and (a.get("detail") or {}).get("cost_model_id") == cm_id],
        "home": home,
    }


def test_in_negotiation_stays_in_the_queue_with_its_negotiation_step(client_as, tenant_a, line, db):
    cm, _ = line
    _set_state(db, cm, "in_negotiation")
    v = _pages(client_as(tenant_a), str(tenant_a["team_id"]), str(cm.id))
    assert v["summary_row"]["status"] == "above"
    assert v["working_line"]["status"] == "above"
    assert v["working_totals"]["lines_above"] == 1
    assert v["supplier"]["lines_above"] == 1
    assert len(v["gap_alerts"]) == 1
    home = v["home"]
    assert [n["cost_model_id"] for n in home["needs_decision"]] == [str(cm.id)]
    assert home["counts"]["needs_decision"] == 1
    assert home["totals"]["needs_decision_per_year"] == 1560
    # One next step per line: the Needs card carries the negotiation's step.
    neg = next(n for n in home["negotiations"] if n["cost_model_id"] == str(cm.id))
    assert home["needs_decision"][0]["next"] == neg["next"]
    assert neg["next"]["label"] == "Prepare negotiation brief"


def test_an_agreed_line_leaves_every_queue(client_as, tenant_a, line, db):
    cm, ids = line
    _set_state(db, cm, "agreed")
    _record_outcome(db, cm, ids, price=120.0, year=2025, quarter=1)
    v = _pages(client_as(tenant_a), str(tenant_a["team_id"]), str(cm.id))

    # Summary, My products, My suppliers, Alerts.
    assert v["summary_row"]["status"] == "agreed" and v["summary_row"]["needs_answer"] is False
    assert v["summary_kpis"]["needs_answer"] == 0
    assert v["working_line"]["status"] == "agreed"
    assert v["working_totals"]["lines_above"] == 0
    assert v["working_totals"]["lines_agreed"] == 1
    assert v["supplier"]["lines_above"] == 0
    assert v["gap_alerts"] == []

    # The row carries the recorded outcome: 150 paid, 120 agreed from Q1-25.
    out = v["working_line"]["outcome"]
    assert out["agreed_price"] == pytest.approx(120.0)
    assert out["from_label"] == "Q1-25"
    assert out["reduction_per_unit"] == pytest.approx(30.0)
    assert out["reduction_per_year"] == pytest.approx(30.0 * 40)

    # The J1 home: not in "Needs a decision", the headline total follows, and
    # the agreed card has reached step 4 with the outcome and its link.
    home = v["home"]
    assert home["needs_decision"] == []
    assert home["counts"]["needs_decision"] == 0
    assert home["totals"]["needs_decision_per_year"] == 0
    assert home["counts"]["agreed"] == 1
    neg = next(n for n in home["negotiations"] if n["cost_model_id"] == str(cm.id))
    assert neg["step_reached"] == 4
    assert neg["outcome"]["agreed_price"] == pytest.approx(120.0)
    assert neg["next"] == {"label": "Agreed price", "to": f"/portfolio/{cm.id}#outcome"}


def test_an_agreed_flag_without_a_price_says_so(client_as, tenant_a, line, db):
    cm, _ = line
    _set_state(db, cm, "agreed")
    home = client_as(tenant_a).get("/api/journeys/home/price-rise",
                                   params={"team_id": str(tenant_a["team_id"])}).json()
    neg = next(n for n in home["negotiations"] if n["cost_model_id"] == str(cm.id))
    assert neg["outcome"] is None
    assert neg["step_reached"] == 4
    assert neg["next"] == {"label": "Record agreed price", "to": f"/portfolio/{cm.id}#outcome"}


def test_next_steps_land_on_the_section_they_name(client_as, tenant_a, line):
    cm, _ = line
    c = client_as(tenant_a)
    home = c.get("/api/journeys/home/price-rise", params={"team_id": str(tenant_a["team_id"])}).json()
    assert home["needs_decision"][0]["next"] == {"label": "Analyse price change",
                                                 "to": f"/portfolio/{cm.id}#price-check"}
    alerts = c.get("/api/alerts/now", params={"team_id": str(tenant_a["team_id"])}).json()
    gap = next(a for a in alerts["items"] if a["trigger_type"] == "gap")
    assert gap["next_step"]["to"] == f"/portfolio/{cm.id}#price-check"


def test_my_suppliers_names_the_money_weighted_last_four_quarters(client_as, tenant_a, line):
    cm, _ = line
    s = client_as(tenant_a).get("/api/suppliers/overview", params={"team_id": str(tenant_a["team_id"])}).json()
    sup = next(x for x in s["suppliers"] if x["id"] == cm.supplier_id)
    # The figure "Where we stand" shows: the share of spend paid above
    # should-cost, (150 - 111) x 40 / (150 x 40) (J2 fix round definition).
    assert sup["gap_pct_4q"] == pytest.approx(round((150 - 111) / 150 * 100, 1))
