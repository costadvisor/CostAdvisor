"""Fix round (journeys build, Nov 2026): the cost-model save and the product
home's outcome.

1. A recipe line name longer than formula_components.label (VARCHAR 64) used to
   500 every save: the guided start, Track it and the builder. The API now fits
   the label to the column, and keeps the labels of one formula distinct, since
   the price-rise home and the call prep key the lines by label.
2. Anything else the database cannot store answers 422 with a reason.
3. The outcome names the last price paid (no ask is stored) and keeps the old
   keys as aliases for the pages that read them.
"""
from __future__ import annotations

import uuid

from sqlalchemy import text

from app.models.cost_model import CostModel, FormulaVersion
from app.models.product import Product
from app.schemas.cost_model import FormulaVersionCreate, LABEL_MAX
from app.services import product_home

LONG = "Sodium aluminate liquid, food and water treatment grade, delivered in bulk"  # 74
LONGER = LONG + " tank"                                                             # 79


def _product(db, tenant):
    p = Product(id=uuid.uuid4(), team_id=tenant["team_id"], created_by=tenant["user_id"],
                name=f"Fixround {uuid.uuid4().hex[:6]}", unit="t")
    db.add(p)
    db.commit()
    return p


def _payload(product_id, labels, weight=None):
    w = weight if weight is not None else round(1 / len(labels), 4)
    return {
        "product_id": str(product_id), "region": "Europe", "currency": "EUR",
        "formula": {
            "base_price": 300, "base_year": 2025, "base_quarter": 1,
            "margin_type": "pct", "margin_value": 0,
            "components": [{"label": lab, "weight": w, "component_type": "fixed"} for lab in labels],
        },
    }


def _cleanup(db, product_id):
    db.execute(text("DELETE FROM cost_models WHERE product_id = :p"), {"p": str(product_id)})
    db.execute(text("DELETE FROM products WHERE id = :p"), {"p": str(product_id)})
    db.commit()


def test_a_long_line_name_saves_and_fits_the_column(client_as, tenant_a, db):
    p = _product(db, tenant_a)
    try:
        c = client_as(tenant_a)
        assert len(LONGER) > LABEL_MAX
        r = c.post(f"/api/cost-models?team_id={tenant_a['team_id']}", json=_payload(p.id, [LONGER, "Margin"]))
        assert r.status_code == 201, r.text
        labels = [x["label"] for x in r.json()["formula_versions"][0]["components"]]
        assert all(len(lab) <= LABEL_MAX for lab in labels)
        assert labels[0] == LONGER[:LABEL_MAX - 1].rstrip() + "\u2026"   # cut, and says so
        # The stored row reads back the same (the create echo is built before commit).
        got = c.get(f"/api/cost-models/{r.json()['id']}").json()
        assert [x["label"] for x in got["formula_versions"][0]["components"]] == labels
    finally:
        _cleanup(db, p.id)


def test_labels_that_collide_after_shortening_stay_distinct(client_as, tenant_a, db):
    p = _product(db, tenant_a)
    try:
        c = client_as(tenant_a)
        # Same first 64 characters, different endings.
        a, b = LONG + " (EU)", LONG + " (NA)"
        assert a[:LABEL_MAX] == b[:LABEL_MAX]
        r = c.post(f"/api/cost-models?team_id={tenant_a['team_id']}", json=_payload(p.id, [a, b, "Margin"]))
        assert r.status_code == 201, r.text
        cm_id = r.json()["id"]
        labels = [x["label"] for x in c.get(f"/api/cost-models/{cm_id}").json()["formula_versions"][0]["components"]]
        assert len(set(labels)) == 3
        assert all(len(lab) <= LABEL_MAX for lab in labels)
        assert labels[1].endswith(" (2)")

        # Renegotiate (the outcome and the starting-point editor) goes through
        # the same schema: a re-save of the stored labels changes nothing.
        body = _payload(p.id, labels)["formula"] | {"base_year": 2026, "base_quarter": 3}
        r2 = c.post(f"/api/cost-models/{cm_id}/renegotiate", json=body)
        assert r2.status_code == 201, r2.text
        assert [x["label"] for x in r2.json()["components"]] == labels
    finally:
        _cleanup(db, p.id)


def test_dedupe_is_a_no_op_on_distinct_labels_and_suffixes_repeats():
    fv = FormulaVersionCreate(base_price=1, base_year=2025, base_quarter=1, components=[
        {"label": "  Caustic soda  ", "weight": 0.5},
        {"label": "Caustic soda", "weight": 0.3},
        {"label": "Caustic soda (2)", "weight": 0.1},
        {"label": "x" * 80, "weight": 0.05},
        {"label": "x" * 70, "weight": 0.05},
    ])
    labels = [c.label for c in fv.components]
    assert labels[0] == "Caustic soda"            # stripped
    assert labels[1] == "Caustic soda (2)"
    assert labels[2] not in labels[:2]            # a later explicit "(2)" still stays distinct
    assert len(set(labels)) == len(labels)
    assert all(len(lab) <= LABEL_MAX for lab in labels)
    assert labels[4].endswith(" (2)") and len(labels[4]) == LABEL_MAX


def test_a_value_the_database_cannot_store_answers_422(client_as, tenant_a, db):
    p = _product(db, tenant_a)
    try:
        c = client_as(tenant_a)
        # weight is NUMERIC(6,4): 1000 overflows it at the flush.
        r = c.post(f"/api/cost-models?team_id={tenant_a['team_id']}", json=_payload(p.id, ["Feed"], weight=1000))
        assert r.status_code == 422, r.text
        assert "Could not save" in r.json()["detail"]
        assert db.query(CostModel).filter(CostModel.product_id == p.id).count() == 0
    finally:
        _cleanup(db, p.id)


def test_outcome_names_the_last_price_paid_and_keeps_the_old_keys(tenant_a, db):
    p = _product(db, tenant_a)
    try:
        cm = CostModel(id=uuid.uuid4(), team_id=tenant_a["team_id"], product_id=p.id,
                       created_by=tenant_a["user_id"], region="Europe", currency="EUR",
                       negotiation_state="agreed")
        db.add(cm)
        db.flush()
        db.add_all([
            FormulaVersion(cost_model_id=cm.id, base_price=300, base_year=2025, base_quarter=1,
                           formula_type="simple", margin_type="pct", margin_value=0),
            FormulaVersion(cost_model_id=cm.id, base_price=300, base_year=2027, base_quarter=1,
                           formula_type="simple", margin_type="pct", margin_value=0),
        ])
        db.commit()
        db.refresh(cm)
        answer = {"paid": 339.0, "paid_year": 2026, "paid_quarter": 2, "paid_label": "Q2-26", "volume_4q": 2300.0}
        out = product_home._outcome(cm, answer)
        assert out["last_paid"] == 339.0 and out["last_paid_label"] == "Q2-26"
        assert out["reduction_vs_last_paid"] == 39.0
        assert out["reduction_per_year"] == 89700
        # Aliases for the pages that still read the first names.
        assert (out["ask"], out["ask_label"], out["held_below_ask"], out["held_per_year"]) == (339.0, "Q2-26", 39.0, 89700)
        assert out["agreed_price"] == 300.0 and out["from_label"] == "Q1-27"
        assert out["version_id"] == cm.current_formula.id
    finally:
        _cleanup(db, p.id)


def test_contract_notice_and_pending_start_on_the_product_home(tenant_a, user_factory, db):
    from datetime import date, timedelta

    from app.models.contract import Contract, ContractCostModel
    from app.models.team import TeamMembership
    from app.models.user import User

    p = _product(db, tenant_a)
    member = user_factory()
    try:
        cm = CostModel(id=uuid.uuid4(), team_id=tenant_a["team_id"], product_id=p.id,
                       created_by=tenant_a["user_id"], region="Europe", currency="EUR",
                       negotiation_state="in_negotiation")
        db.add(cm)
        db.flush()
        db.add_all([
            FormulaVersion(cost_model_id=cm.id, base_price=300, base_year=2025, base_quarter=1,
                           formula_type="simple", margin_type="pct", margin_value=0),
            FormulaVersion(cost_model_id=cm.id, base_price=305, base_year=2026, base_quarter=4,
                           formula_type="simple", margin_type="pct", margin_value=0),
        ])
        c = Contract(team_id=tenant_a["team_id"], reference="FIX1-C",
                     term_end=date.today() + timedelta(days=200), notice_days=90)
        c.refresh_notice_deadline()
        db.add(c)
        db.flush()
        db.add(ContractCostModel(team_id=tenant_a["team_id"], contract_id=c.id, cost_model_id=cm.id))
        db.add(TeamMembership(user_id=member["user_id"], team_id=tenant_a["team_id"], role="member"))
        db.commit()
        db.refresh(cm)

        owner = db.get(User, tenant_a["user_id"])
        got = product_home._contract(db, owner, cm)
        assert got["can_edit"] is True
        assert got["covered"]["id"] == str(c.id)
        assert got["covered"]["days_to_notice"] == (c.notice_deadline - date.today()).days
        # A plain member may not read contracts: nothing, so the page asks for nothing.
        assert product_home._contract(db, db.get(User, member["user_id"]), cm) is None

        # Re-flagged after an agreement: the outcome reads None, but the later
        # starting point is still reported, so a new outcome replaces it.
        answer = {"paid": 339.0, "paid_year": 2026, "paid_quarter": 2, "paid_label": "Q2-26", "volume_4q": None}
        assert product_home._outcome(cm, answer) is None
        ps = product_home._pending_start(cm, answer)
        assert (ps["label"], ps["price"]) == ("Q4-26", 305.0)
        # A starting point at or before the last price paid is never offered.
        assert product_home._pending_start(cm, answer | {"paid_year": 2026, "paid_quarter": 4}) is None
    finally:
        db.execute(text("DELETE FROM contracts WHERE reference = 'FIX1-C' AND team_id = :t"),
                   {"t": str(tenant_a["team_id"])})
        db.execute(text("DELETE FROM team_memberships WHERE user_id = :u AND team_id = :t"),
                   {"u": str(member["user_id"]), "t": str(tenant_a["team_id"])})
        db.commit()
        _cleanup(db, p.id)
