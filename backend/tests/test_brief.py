"""Scrum 15 — negotiation brief deliverable.

Covers the server-side brief generation that backs the exportable PDF (the page
the client prints). Two concerns:

  * the calculation is correct — verdict (gap), should-cost, total impact, and
    drivers ranked by cost contribution;
  * the endpoint is locked down — authentication, authorization (`briefs.view`),
    and cross-tenant isolation via RLS.

Numbers in the happy-path model are chosen so the expected output is exact:

    base price          100  (margin 0% -> should-cost == indexed cost)
    component weights    Caustic 0.7, Energy 0.3
    base period 2024Q1   both indices = 100
    current 2024Q2       Caustic = 120 (+20%), Energy = 90 (-10%)

    indexed cost @ 2024Q2 = 100*0.7*1.2 + 100*0.3*0.9 = 84 + 27 = 111
    actual price @ 2024Q2 = 150  ->  gap = 150 - 111 = 39  (+39.0%)
    volume      @ 2024Q2 = 10    ->  total impact = 39 * 10 = 390
"""
from __future__ import annotations

import uuid

import pytest

from app.models.actual_volume import ActualVolume
from app.models.cost_model import CostModel, FormulaComponent, FormulaVersion
from app.models.index_data import CommodityIndex, IndexValue
from app.models.price_data import ActualPrice
from app.models.product import Product
from app.models.rbac import Permission, Role, RolePermission, TeamMemberRole
from app.models.supplier import Supplier
from app.models.team import TeamMembership

ISOLATION_CODES = {403, 404}
REGION = "Europe"
BASE_Y, BASE_Q = 2024, 1
CUR_Y, CUR_Q = 2024, 2


@pytest.fixture
def brief_model(tenant_a, db):
    """A complete, runnable cost model for tenant_a (two indexed components,
    base + current index values, an actual price and a volume in the current
    quarter). Yields the CostModel."""
    suffix = uuid.uuid4().hex[:8]  # commodity_indexes.name is globally unique
    caustic = CommodityIndex(name=f"Caustic-{suffix}", currency="USD", unit="t")
    energy = CommodityIndex(name=f"Energy-{suffix}", currency="USD", unit="MWh")
    db.add_all([caustic, energy])
    db.flush()

    db.add_all([
        IndexValue(commodity_id=caustic.id, region=REGION, year=BASE_Y, quarter=BASE_Q, value=100),
        IndexValue(commodity_id=caustic.id, region=REGION, year=CUR_Y, quarter=CUR_Q, value=120),
        IndexValue(commodity_id=energy.id, region=REGION, year=BASE_Y, quarter=BASE_Q, value=100),
        IndexValue(commodity_id=energy.id, region=REGION, year=CUR_Y, quarter=CUR_Q, value=90),
    ])

    product = Product(
        id=uuid.uuid4(), team_id=tenant_a["team_id"], created_by=tenant_a["user_id"],
        name="Sodium Hydroxide", unit="kg",
    )
    supplier = Supplier(team_id=tenant_a["team_id"], name="Acme Chemicals", country="Germany")
    db.add_all([product, supplier])
    db.flush()

    cm = CostModel(
        id=uuid.uuid4(), team_id=tenant_a["team_id"], product_id=product.id,
        supplier_id=supplier.id, created_by=tenant_a["user_id"],
        region=REGION, currency="USD", destination_country="France",
    )
    db.add(cm)
    db.flush()

    # margin 0% keeps should-cost == indexed cost so the expected output is exact
    fv = FormulaVersion(
        cost_model_id=cm.id, base_price=100, base_year=BASE_Y, base_quarter=BASE_Q,
        formula_type="simple", margin_type="pct", margin_value=0,
    )
    db.add(fv)
    db.flush()
    db.add_all([
        FormulaComponent(formula_version_id=fv.id, label="Caustic feedstock", commodity_id=caustic.id, weight=0.7),
        FormulaComponent(formula_version_id=fv.id, label="Energy", commodity_id=energy.id, weight=0.3),
    ])
    # actual price above should-cost + a volume so total impact is computed.
    # Note: no actual at the base quarter, so base price stays the formula's 100.
    db.add(ActualPrice(cost_model_id=cm.id, uploaded_by=tenant_a["user_id"], year=CUR_Y, quarter=CUR_Q, price=150))
    db.add(ActualVolume(cost_model_id=cm.id, uploaded_by=tenant_a["user_id"], year=CUR_Y, quarter=CUR_Q, volume=10))
    db.commit()

    yield cm

    # commodity_indexes / index_values are global reference tables (no team
    # CASCADE). Drop the model first (cascades formula versions/components so no
    # FK still points at the commodities), then the reference rows. Everything
    # else cascades when user_factory drops the team.
    from sqlalchemy import text
    db.execute(text("DELETE FROM cost_models WHERE id = :id"), {"id": str(cm.id)})
    db.query(IndexValue).filter(IndexValue.commodity_id.in_([caustic.id, energy.id])).delete(synchronize_session=False)
    db.query(CommodityIndex).filter(CommodityIndex.id.in_([caustic.id, energy.id])).delete(synchronize_session=False)
    db.commit()


def test_brief_happy_path(client_as, tenant_a, brief_model):
    r = client_as(tenant_a).post("/api/costing/brief", json={"cost_model_id": str(brief_model.id)})
    assert r.status_code == 200, r.text
    b = r.json()

    assert b["product_name"] == "Sodium Hydroxide"
    assert b["supplier_name"] == "Acme Chemicals"
    assert b["currency"] == "USD"
    assert b["unit"] == "kg"

    assert b["current_should_cost"] == pytest.approx(111.0)
    assert b["current_actual_price"] == pytest.approx(150.0)
    assert b["gap"] == pytest.approx(39.0)          # verdict signal
    assert b["gap_pct"] == pytest.approx(39.0 / 111.0 * 100, abs=0.01)   # of the should-cost
    assert b["volumes_missing"] is False
    assert b["total_impact"] == pytest.approx(390.0)  # gap * volume

    assert isinstance(b["narrative"], str) and b["narrative"].strip()


def test_brief_floor_equals_should_cost_at_zero_margin(client_as, tenant_a, brief_model):
    """current_floor (cost before margin) is a new field alongside
    current_should_cost. With margin_value=0 (this fixture) there's nothing
    to strip, so the two must be identical."""
    r = client_as(tenant_a).post("/api/costing/brief", json={"cost_model_id": str(brief_model.id)})
    assert r.status_code == 200, r.text
    b = r.json()
    assert b["current_floor"] == pytest.approx(b["current_should_cost"])
    assert b["current_floor"] == pytest.approx(111.0)


def test_brief_floor_is_below_should_cost_with_real_margin(client_as, tenant_a, brief_model, db):
    """With a nonzero pct margin, _component_base strips it from base_price
    *before* indexing, so the floor scales down proportionally with the same
    index ratio (100 * 0.9 * 1.11 = 99.9) while should-cost is invariant to
    margin_value (comp_base's shrink and _apply_margin's re-inflation exactly
    cancel: 99.9 / 0.9 = 111.0, identical to the zero-margin case) — should-cost
    is anchored to reproduce base_price at the base period regardless of how
    much of it margin claims. This proves the floor isn't should-cost relabeled:
    it moves with margin_value in the economically correct direction (higher
    margin -> lower floor relative to should-cost) while should-cost doesn't."""
    fv = brief_model.current_formula
    fv.margin_value = 10  # pct margin
    db.commit()

    r = client_as(tenant_a).post("/api/costing/brief", json={"cost_model_id": str(brief_model.id)})
    assert r.status_code == 200, r.text
    b = r.json()
    assert b["current_should_cost"] == pytest.approx(111.0)  # unchanged from zero-margin
    assert b["current_floor"] == pytest.approx(99.9)
    assert b["current_floor"] < b["current_should_cost"]


def test_brief_generation_is_audited(client_as, tenant_a, brief_model, db):
    """Scrum 10 — assembling the negotiation brief (the exportable deliverable)
    writes a security-relevant audit event attributed to the acting user."""
    from app.models.audit_log import AuditLog
    r = client_as(tenant_a).post("/api/costing/brief", json={"cost_model_id": str(brief_model.id)})
    assert r.status_code == 200, r.text
    db.expire_all()
    evt = (
        db.query(AuditLog)
        .filter(AuditLog.team_id == tenant_a["team_id"],
                AuditLog.event_type == "brief_generated",
                AuditLog.entity_id == str(brief_model.id))
        .first()
    )
    assert evt is not None
    assert evt.user_id == tenant_a["user_id"]


def test_reopening_a_brief_or_prep_is_audited_once(client_as, tenant_a, brief_model, db):
    """The pages build the brief and the negotiation prep on every load (twice
    under React StrictMode), and every view wrote a row that buried real edits
    in Team > Activity. The access is still recorded, once per user, model and
    window (costing.DELIVERABLE_VIEW_WINDOW)."""
    from collections import Counter
    from app.models.audit_log import AuditLog
    c = client_as(tenant_a)
    for _ in range(3):
        r = c.post("/api/costing/brief", json={"cost_model_id": str(brief_model.id)})
        assert r.status_code == 200, r.text
        r = c.get(f"/api/negotiation-prep/{brief_model.id}/prep")
        assert r.status_code == 200, r.text
    db.expire_all()
    events = Counter(e for (e,) in db.query(AuditLog.event_type).filter(
        AuditLog.team_id == tenant_a["team_id"], AuditLog.entity_id == str(brief_model.id)))
    assert events["brief_generated"] == 1
    assert events["negotiation_prep_generated"] == 1


def test_brief_is_deterministic(client_as, tenant_a, brief_model):
    """Scrum 11 — the costing engine must produce identical output for identical
    input on repeated runs (no nondeterminism in the calc path). Compare two
    fresh calls field-by-field, excluding only the AI narrative (Ollama text)
    and who wrote it: one call can hit the AI cache while the other falls back
    to the rules."""
    c = client_as(tenant_a)
    a = c.post("/api/costing/brief", json={"cost_model_id": str(brief_model.id)}).json()
    b = c.post("/api/costing/brief", json={"cost_model_id": str(brief_model.id)}).json()
    for r in (a, b):
        r.pop("narrative", None)
        r.pop("narrative_source", None)
    assert a == b
    # And the numeric anchors are exactly what the inputs imply (regression guard)
    assert a["current_should_cost"] == pytest.approx(111.0)
    assert a["gap"] == pytest.approx(39.0)
    assert a["total_impact"] == pytest.approx(390.0)


def test_evolution_is_deterministic(client_as, tenant_a, brief_model):
    """Scrum 11 — repeated evolution calls return identical output."""
    c = client_as(tenant_a)
    a = c.post("/api/costing/evolution", json={"cost_model_id": str(brief_model.id)})
    b = c.post("/api/costing/evolution", json={"cost_model_id": str(brief_model.id)})
    assert a.status_code == 200 and b.status_code == 200, a.text
    assert a.json() == b.json()


def test_squeeze_is_deterministic(client_as, tenant_a, brief_model):
    """Scrum 11 — repeated squeeze calls return identical output."""
    c = client_as(tenant_a)
    a = c.post("/api/costing/squeeze", json={"cost_model_id": str(brief_model.id)})
    b = c.post("/api/costing/squeeze", json={"cost_model_id": str(brief_model.id)})
    assert a.status_code == 200 and b.status_code == 200, a.text
    assert a.json() == b.json()


def test_brief_drivers_ranked(client_as, tenant_a, brief_model):
    """Drivers are ranked by absolute cost contribution, each with the right
    direction and index change — the 'ranked drivers' deliverable."""
    b = client_as(tenant_a).post("/api/costing/brief", json={"cost_model_id": str(brief_model.id)}).json()
    drivers = b["drivers"]
    assert len(drivers) == 2

    # caustic (cost 84) ranks above energy (cost 27)
    assert [d["component_label"] for d in drivers] == ["Caustic feedstock", "Energy"]
    assert drivers[0]["component_cost"] == pytest.approx(84.0)
    assert drivers[0]["index_change_pct"] == pytest.approx(20.0)
    assert drivers[0]["direction"] == "up"
    assert drivers[1]["component_cost"] == pytest.approx(27.0)
    assert drivers[1]["index_change_pct"] == pytest.approx(-10.0)
    assert drivers[1]["direction"] == "down"

    costs = [abs(d["component_cost"]) for d in drivers]
    assert costs == sorted(costs, reverse=True)


def test_brief_requires_authentication(client, brief_model):
    r = client.post("/api/costing/brief", json={"cost_model_id": str(brief_model.id)})
    assert r.status_code == 401, r.text


def test_brief_cross_tenant_isolation(client_as, tenant_b, brief_model):
    """A user outside the owning team cannot generate the brief — RLS hides the
    model so the lookup 404s (or 403s at the permission layer)."""
    r = client_as(tenant_b).post("/api/costing/brief", json={"cost_model_id": str(brief_model.id)})
    assert r.status_code in ISOLATION_CODES, r.text


def test_brief_nonexistent_model(client_as, tenant_a):
    r = client_as(tenant_a).post("/api/costing/brief", json={"cost_model_id": str(uuid.uuid4())})
    assert r.status_code == 404, r.text


def test_brief_requires_briefs_view_permission(client_as, user_factory, tenant_a, brief_model, db):
    """A same-team member whose role lacks `briefs.view` is denied (403), even
    though RLS lets them see the model — isolates authz from tenant isolation."""
    member = user_factory()
    db.add(TeamMembership(user_id=member["user_id"], team_id=tenant_a["team_id"], role="member"))
    role = Role(team_id=tenant_a["team_id"], name=f"NoBriefs-{uuid.uuid4().hex[:6]}")
    db.add(role)
    db.flush()
    # give the role one unrelated permission so it's a real, non-empty role that
    # simply doesn't include briefs.view
    other = db.query(Permission).filter(Permission.key != "briefs.view").first()
    db.add(RolePermission(role_id=role.id, permission_id=other.id))
    db.add(TeamMemberRole(user_id=member["user_id"], team_id=tenant_a["team_id"], role_id=role.id))
    db.commit()

    r = client_as(member).post("/api/costing/brief", json={"cost_model_id": str(brief_model.id)})
    assert r.status_code == 403, r.text


def test_summary_prices_today_where_the_brief_does(client_as, tenant_a, brief_model, db):
    """Audit D-01: the Monitor / Negotiate lists (GET /api/portfolio/summary)
    and the brief price "today" at one quarter — the latest with data — so a
    row and the brief it opens show the same should-cost and gap. The summary
    names that quarter, and the gap alert's message names it too."""
    from app.services.alerts import _gap_trigger

    c = client_as(tenant_a)
    brief = c.post("/api/costing/brief", json={"cost_model_id": str(brief_model.id)}).json()
    summary = c.get("/api/portfolio/summary", params={"team_id": str(tenant_a["team_id"])}).json()
    row = next(m for m in summary["models"] if m["cost_model_id"] == str(brief_model.id))

    assert (row["as_of_year"], row["as_of_quarter"]) == (CUR_Y, CUR_Q)
    assert (row["latest_actual_year"], row["latest_actual_quarter"]) == (CUR_Y, CUR_Q)
    assert row["current_should_cost"] == pytest.approx(brief["current_should_cost"])
    assert row["gap"] == pytest.approx(brief["gap"])

    cm = db.query(CostModel).filter(CostModel.id == brief_model.id).one()
    trig = _gap_trigger(db, cm, 10)
    assert f"as of Q{CUR_Q} {CUR_Y}" in trig["message"]


def test_today_is_the_last_actual_month_of_a_monthly_only_recipe(tenant_a, db):
    """Audit D-01 review. Most recipe indices are monthly-only. With no invoice
    on the model, "today" was the calendar quarter (the last month carried
    forward); it is the quarter of the last actual month, never a forecast one."""
    from sqlalchemy import text
    from app.models.index_layer import IndexMonthlyValue
    from app.services.costing_engine import _current_quarter, latest_data_quarter

    ci = CommodityIndex(name=f"MonthlyOnly-{uuid.uuid4().hex[:8]}", currency="USD", unit="t")
    db.add(ci)
    db.flush()
    db.add_all([
        IndexMonthlyValue(commodity_id=ci.id, year=2025, month=m, value=100 + m, kind="actual")
        for m in (1, 2, 3, 4)
    ] + [IndexMonthlyValue(commodity_id=ci.id, year=2025, month=9, value=120, kind="forecast")])
    product = Product(id=uuid.uuid4(), team_id=tenant_a["team_id"], created_by=tenant_a["user_id"],
                      name="Monthly-only product", unit="t")
    db.add(product)
    db.flush()
    cm = CostModel(id=uuid.uuid4(), team_id=tenant_a["team_id"], product_id=product.id,
                   created_by=tenant_a["user_id"], region=REGION, currency="USD")
    db.add(cm)
    db.flush()
    fv = FormulaVersion(cost_model_id=cm.id, base_price=100, base_year=2025, base_quarter=1,
                        formula_type="simple", margin_type="pct", margin_value=0)
    db.add(fv)
    db.flush()
    db.add(FormulaComponent(formula_version_id=fv.id, label="Feed", commodity_id=ci.id, weight=1))
    db.commit()
    try:
        db.refresh(cm)
        # April is the last actual month: Q2-25. The September forecast is not data.
        assert latest_data_quarter(db, cm) == (2025, 2)
        assert latest_data_quarter(db, cm) != _current_quarter()
    finally:
        db.execute(text("DELETE FROM cost_models WHERE id = :id"), {"id": str(cm.id)})
        db.query(IndexMonthlyValue).filter(IndexMonthlyValue.commodity_id == ci.id).delete(synchronize_session=False)
        db.query(CommodityIndex).filter(CommodityIndex.id == ci.id).delete(synchronize_session=False)
        db.commit()


def test_summary_drift_is_sign_aware_and_savings_are_no_exposure(client_as, tenant_a, brief_model, db):
    """Audit D-04 / D-05 / D-06. Above: actual 150 vs should-cost 111 is +35.1%
    of the should-cost (not of the base price), drift-flagged, and 39 x 10 of
    exposure. Below: at 90 the gap is -21, flagged below should-cost, never as
    drift, and adds nothing to exposure. The threshold is the team's."""
    from app.models.team import Team

    c = client_as(tenant_a)
    params = {"team_id": str(tenant_a["team_id"])}

    def row_and_kpis():
        s = c.get("/api/portfolio/summary", params=params).json()
        return next(m for m in s["models"] if m["cost_model_id"] == str(brief_model.id)), s["kpis"]

    row, kpis = row_and_kpis()
    assert row["gap_pct"] == pytest.approx(39.0 / 111.0 * 100, abs=0.01)
    assert row["flag_price_drift"] is True and row["flag_below_should_cost"] is False
    assert kpis["total_exposure"] == pytest.approx(390.0)

    team = db.query(Team).filter(Team.id == tenant_a["team_id"]).one()
    team.default_threshold_pct = 40
    db.commit()
    row, _ = row_and_kpis()
    assert row["flag_price_drift"] is False      # 35.1% is under the team's 40%

    team.default_threshold_pct = 10
    db.query(ActualPrice).filter(ActualPrice.cost_model_id == brief_model.id).update({"price": 90})
    db.commit()
    row, kpis = row_and_kpis()
    assert row["gap"] == pytest.approx(-21.0)
    assert row["flag_price_drift"] is False and row["flag_below_should_cost"] is True
    assert kpis["total_exposure"] == pytest.approx(0.0)


def test_brief_names_its_as_of_and_base_quarters(client_as, tenant_a, brief_model):
    """Audit D-02 / D-19: a single figure is 'as of' the window's last quarter,
    and the drivers' change is measured from the formula's base quarter — the
    brief names both, and the narrative says "since" that quarter rather than
    calling the movement a share of the gap "over the period"."""
    b = client_as(tenant_a).post("/api/costing/brief", json={"cost_model_id": str(brief_model.id)}).json()
    assert b["as_of_label"] == f"Q{CUR_Q}-{str(CUR_Y)[-2:]}"
    assert (b["as_of_year"], b["as_of_quarter"]) == (CUR_Y, CUR_Q)
    assert b["base_period_label"] == f"Q{BASE_Q}-{str(BASE_Y)[-2:]}"
    # Contributions sum to the should-cost's move since the base (111 - 100),
    # which is not the supplier gap (39): the label is what changed.
    assert sum(d["contribution_to_gap"] for d in b["drivers"]) == pytest.approx(11.0)


def test_a_legacy_kg_quantity_on_a_tonne_product_counts_in_tonnes(client_as, tenant_a, brief_model, db):
    """Audit C-01: a row stored in kg before quantities were kept in the
    product's unit (10,000 kg on a per-tonne product) was read as 10,000 t, a
    1000x impact. The brief, the squeeze, the summary and the priority matrix
    read it as 10 t. Summary rows also name the supplier's id (audit C-35)."""
    product = db.query(Product).filter(Product.id == brief_model.product_id).one()
    product.unit = "t"
    av = db.query(ActualVolume).filter(ActualVolume.cost_model_id == brief_model.id).one()
    av.volume, av.unit = 10000, "kg"
    db.commit()

    c = client_as(tenant_a)
    params = {"team_id": str(tenant_a["team_id"])}
    brief = c.post("/api/costing/brief", json={"cost_model_id": str(brief_model.id)}).json()
    assert brief["total_impact"] == pytest.approx(390.0)            # 39 x 10 t
    squeeze = c.post("/api/costing/squeeze", json={"cost_model_id": str(brief_model.id)}).json()
    cur = next(p for p in squeeze["periods"] if (p["year"], p["quarter"]) == (CUR_Y, CUR_Q))
    assert cur["volume"] == pytest.approx(10.0)
    assert cur["impact"] == pytest.approx(390.0)

    row = next(m for m in c.get("/api/portfolio/summary", params=params).json()["models"]
               if m["cost_model_id"] == str(brief_model.id))
    assert row["cumulative_impact"] == pytest.approx(390.0)
    assert row["supplier_id"] == brief_model.supplier_id
    item = next(i for i in c.get("/api/portfolio/priority-matrix", params=params).json()["items"]
                if i["cost_model_id"] == str(brief_model.id))
    assert item["spend_exposure"] == pytest.approx(111.0 * 10)


def test_rule_based_narrative_uses_since_and_app_money():
    from app.services.narrative import fmt_money, generate_narrative

    assert fmt_money(-9.0152, "EUR", "t") == "-€9.02/t"
    assert fmt_money(3517.41, "EUR") == "€3,517"
    text = generate_narrative(
        "PAC", "Kemira",
        [{"component_label": "Energy", "index_name": "EU power", "index_change_pct": -8.6,
          "contribution_to_gap": -9.0152, "direction": "down"}],
        gap=47.77, gap_pct=16.4, total_impact=None, currency="EUR",
        period_label="Q3-24 to Q2-26", num_periods=8, base_period_label="Q1-23", unit="t",
    )
    assert "fell 8.6% since Q1-23, taking €9.02/t off the should-cost" in text
    assert "over the period" not in text and ".015" not in text

    # With the should-cost as scale, a per-unit figure takes its decimals, so
    # the narrative prints a gap or a driver the way the brief's table does.
    assert fmt_money(34.85, "EUR", "t", scale=3517.41) == "€35/t"
    scaled = generate_narrative(
        "PAC", "Kemira",
        [{"component_label": "Energy", "index_name": "EU power", "index_change_pct": -8.6,
          "contribution_to_gap": -9.0152, "direction": "down"}],
        gap=47.77, gap_pct=16.4, total_impact=None, currency="EUR",
        period_label="Q3-24 to Q2-26", num_periods=8, base_period_label="Q1-23", unit="t",
        scale=291.16,
    )
    assert "taking €9/t off the should-cost" in scaled
    assert "exceeds should-cost by €48/t" in scaled


def test_gap_alert_names_supplier_and_destination(tenant_a, brief_model, db):
    """Audit D-09: two cost models for one product differ by supplier or
    destination, so an alert / radar headline names both."""
    from app.services.alerts import _gap_trigger

    cm = db.query(CostModel).filter(CostModel.id == brief_model.id).one()
    assert _gap_trigger(db, cm, 10)["message"].startswith("Sodium Hydroxide (Acme Chemicals → France) is ")


def add_later_version(db, cm, base_year, base_quarter, base_price):
    """A second formula version based after the last price paid, the way
    recording an outcome adds one (the agreed price as the new starting point),
    with the same cost lines as the first."""
    first = min(cm.formula_versions, key=lambda v: (v.base_year, v.base_quarter))
    fv = FormulaVersion(
        cost_model_id=cm.id, base_price=base_price, base_year=base_year, base_quarter=base_quarter,
        formula_type="simple", margin_type="pct", margin_value=0,
    )
    db.add(fv)
    db.flush()
    db.add_all([
        FormulaComponent(formula_version_id=fv.id, label=c.label, commodity_id=c.commodity_id, weight=c.weight)
        for c in first.components
    ])
    db.commit()
    db.expire_all()
    return fv


def test_a_version_based_after_the_last_price_does_not_reprice_today(client_as, tenant_a, brief_model, db):
    """QA 2026-11 (J1, Kemira after an outcome): recording an outcome adds a
    version based in a later quarter. The brief took the newest version and
    re-priced today from the agreed price (should-cost 300 instead of 291,
    "measured from Q1-27"). Today is priced with the version in force at the
    as-of quarter, and every quarter of the window with its own version, so
    the brief and Squeeze still agree on what was overpaid."""
    add_later_version(db, brief_model, 2024, 4, 200)   # after the last price (Q2-24)

    c = client_as(tenant_a)
    b = c.post("/api/costing/brief", json={"cost_model_id": str(brief_model.id)}).json()
    assert b["as_of_label"] == f"Q{CUR_Q}-{str(CUR_Y)[-2:]}"
    assert b["base_period_label"] == f"Q{BASE_Q}-{str(BASE_Y)[-2:]}"   # not Q4-24
    assert b["current_should_cost"] == pytest.approx(111.0)             # not 222
    assert b["gap"] == pytest.approx(39.0)
    assert b["total_impact"] == pytest.approx(390.0)
    assert sum(d["contribution_to_gap"] for d in b["drivers"]) == pytest.approx(11.0)

    squeeze = c.post("/api/costing/squeeze", json={"cost_model_id": str(brief_model.id)}).json()
    assert squeeze["cumulative_impact"] == pytest.approx(b["total_impact"])


# ── The AI summary is checked against the brief's own numbers ─────────────

# The demo Kemira brief's cost lines (QA 2026-11), with neutral names: the
# real line and index names are licensed drop text and must not be committed.
_DEMO_DRIVERS = [
    {"component_label": "Acid input", "index_name": "Power index EU",
     "index_change_pct": -8.59, "contribution_to_gap": -9.0152, "component_cost": 95.98,
     "window_change_pct": -3.21, "direction": "down"},
    {"component_label": "Metal input", "index_name": "Metal index NA",
     "index_change_pct": -2.85, "contribution_to_gap": -2.7369, "component_cost": 93.26,
     "window_change_pct": 9.27, "direction": "down"},
    {"component_label": "Fixed costs LCI", "index_name": "Labour index EU",
     "index_change_pct": 14.07, "contribution_to_gap": 3.3756, "component_cost": 27.38,
     "window_change_pct": 3.7, "direction": "up"},
    {"component_label": "Power input", "index_name": "Power index EU",
     "index_change_pct": -8.59, "contribution_to_gap": -1.803, "component_cost": 19.2,
     "window_change_pct": -3.21, "direction": "down"},
]


def _demo_check(text):
    from app.services.narrative import check_ai_narrative
    facts = ("Product: Ferric chloride 40% solution\n"
             "- Acid input: index down 8.6% since Q1-23, moving the should-cost by -€9/t\n"
             "Price gap today: +€48/t (+16.4% of should-cost)\nTotal: +€67,922")
    return check_ai_narrative(text, facts=facts, drivers=_DEMO_DRIVERS, currency="EUR",
                              gap=47.7685, gap_pct=16.41, total_impact=67922.46,
                              should_cost=291.1615, actual_price=338.93)


def test_the_summary_check_rejects_what_qa_found():
    """QA 2026-11: each of these sat in the AI summary beside correct tables."""
    assert "percentage" in _demo_check("Kemira captures an excessive margin of €16.4%.")
    assert "future" in _demo_check("Over the next 8 quarters (Q3-24 to Q2-26) this adds up.")
    assert "wrong cost line" in _demo_check("The decline in power input costs (-€9/t) matters.")
    assert "not the brief's" in _demo_check("These drivers create a €12/t discrepancy.")
    assert "desqueeze" in _demo_check("The buyer can recover the desqueeze.")


def test_the_summary_check_passes_the_brief_s_own_figures():
    """Display rounding, a name's own percentage and "€68k" are the brief's figures."""
    assert _demo_check(
        "Acid input fell €9/t as Power index EU dropped 8.6% since Q1-23. "
        "Fixed costs LCI added €3.38/t on a 14.1% rise, and power input took €1.80/t off. "
        "The last price paid of €339/t sits €48/t (16.4%) above the should-cost of €291/t, "
        "and over Q3-24 to Q2-26 the team paid about €68k above it."
    ) is None


def test_a_wrong_ai_summary_is_replaced_by_the_rules(client_as, tenant_a, brief_model, monkeypatch):
    """The brief endpoint shows the model's text only when it passes the check,
    and says who wrote what it shows. The check sees cached answers too: it
    runs on whatever `ollama_generate` returns."""
    import app.services.narrative as narrative

    def reply_with(text):
        async def fake(prompt, system=None):
            return text
        return fake

    c = client_as(tenant_a)
    body = {"cost_model_id": str(brief_model.id)}

    monkeypatch.setattr(narrative, "ollama_generate",
                        reply_with("Energy added $14/kg; a $25/kg discrepancy remains."))
    b = c.post("/api/costing/brief", json=body).json()
    assert b["narrative_source"] == "rules"
    assert "$25" not in b["narrative"] and "squeeze" not in b["narrative"].lower()

    good = ("Caustic feedstock rose 20.0% since Q1-24, adding $14/kg to the should-cost. "
            "The last price paid of $150/kg is $39/kg (35.1%) above the should-cost of $111/kg.")
    monkeypatch.setattr(narrative, "ollama_generate", reply_with(good))
    b = c.post("/api/costing/brief", json=body).json()
    assert (b["narrative_source"], b["narrative"]) == ("ai", good)


def test_a_slow_model_does_not_hold_the_brief(monkeypatch):
    """A shared local model took a minute or more per brief, and the page sat
    on "Building the answer…" for it. Past NARRATIVE_WAIT_S the rule-based
    summary shows; the model's call keeps running (and caches its answer)."""
    import asyncio
    import time
    import app.services.narrative as narrative

    async def slow(prompt, system=None):
        await asyncio.sleep(1.0)
        return "late"

    monkeypatch.setattr(narrative, "ollama_generate", slow)
    monkeypatch.setattr(narrative, "NARRATIVE_WAIT_S", 0.05)
    t = time.monotonic()
    text, source = asyncio.run(narrative.generate_enhanced_narrative(
        "PAC", "Kemira", _DEMO_DRIVERS, gap=47.7685, gap_pct=16.41, total_impact=None,
        currency="EUR", period_label="Q3-24 to Q2-26", num_periods=8, base_period_label="Q1-23",
        unit="t", scale=291.1615, actual_price=338.93))
    assert source == "rules" and "late" not in text
    assert time.monotonic() - t < 0.9
