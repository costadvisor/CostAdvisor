"""Scrum 16 — self-serve onboarding: load-example-data (for ANY team, not just the
hardcoded staminachem one) + the onboarding-status checklist signals."""
import pytest


def test_load_example_data_works_for_a_new_team(client_as, tenant_a, db):
    c = client_as(tenant_a)
    r = c.post(f"/api/teams/{tenant_a['team_id']}/load-example-data")
    assert r.status_code == 200, r.text

    from app.models.product import Product
    from app.models.cost_model import CostModel
    n_products = db.query(Product).filter(Product.team_id == tenant_a["team_id"]).count()
    n_models = db.query(CostModel).filter(CostModel.team_id == tenant_a["team_id"]).count()
    assert n_products == 5
    assert n_models == 10


def test_load_example_data_is_idempotent(client_as, tenant_a, db):
    c = client_as(tenant_a)
    assert c.post(f"/api/teams/{tenant_a['team_id']}/load-example-data").status_code == 200
    assert c.post(f"/api/teams/{tenant_a['team_id']}/load-example-data").status_code == 200

    from app.models.product import Product
    n_products = db.query(Product).filter(Product.team_id == tenant_a["team_id"]).count()
    assert n_products == 5  # not 10 — re-run creates no duplicates


def test_load_example_data_requires_edit_permission(client_as, tenant_a, user_factory, db):
    from app.models.team import TeamMembership
    member = user_factory()
    db.add(TeamMembership(user_id=member["user_id"], team_id=tenant_a["team_id"], role="member"))
    db.commit()
    r = client_as(member).post(f"/api/teams/{tenant_a['team_id']}/load-example-data")
    assert r.status_code == 403


def test_onboarding_status_reflects_real_progress(client_as, tenant_a, db):
    c = client_as(tenant_a)
    status = c.get(f"/api/teams/{tenant_a['team_id']}/onboarding-status").json()
    # The four original signals; the journeys build added per-journey progress
    # (status["journeys"]), rights and deep-link targets beside them.
    assert {k: status[k] for k in ("has_product", "has_priced_model", "has_actual_price", "has_brief")} == {
        "has_product": False, "has_priced_model": False,
        "has_actual_price": False, "has_brief": False,
    }
    assert set(status["journeys"]) == {"manage_products", "buy_new", "strategic_view"}

    c.post(f"/api/teams/{tenant_a['team_id']}/load-example-data")
    status = c.get(f"/api/teams/{tenant_a['team_id']}/onboarding-status").json()
    assert status["has_product"] is True
    assert status["has_priced_model"] is True
    assert status["has_actual_price"] is True
    assert status["has_brief"] is False  # no brief has been generated yet


def test_onboarding_status_non_member_forbidden(client_as, tenant_a, tenant_b):
    r = client_as(tenant_b).get(f"/api/teams/{tenant_a['team_id']}/onboarding-status")
    assert r.status_code == 403


def test_added_product_needs_a_cost_model_not_just_a_product(client_as, tenant_a, db):
    """'Add a product to Portfolio' ticks on a catalogue-linked product with a
    working cost model, not on a product left behind by a failed cost model."""
    import uuid
    from app.models.formula_template import FormulaTemplate
    from app.models.product import Product
    from app.models.cost_model import CostModel, FormulaVersion

    c = client_as(tenant_a)
    url = f"/api/teams/{tenant_a['team_id']}/onboarding-status"
    tpl = FormulaTemplate(
        team_id=tenant_a["team_id"], created_by=tenant_a["user_id"],
        name=f"tpl-{uuid.uuid4().hex[:6]}", code=f"C-{uuid.uuid4().hex[:6]}", expression=None,
    )
    db.add(tpl)
    db.flush()
    product = Product(id=uuid.uuid4(), team_id=tenant_a["team_id"], created_by=tenant_a["user_id"],
                      name="Linked product", unit="t", formula_template_id=tpl.id)
    db.add(product)
    db.commit()

    status = c.get(url).json()
    assert status["journeys"]["manage_products"]["has_catalogue_product"] is False
    # The chemical to open is still the linked one.
    assert status["targets"]["chemical"]["pid"] == tpl.code

    cm = CostModel(id=uuid.uuid4(), team_id=tenant_a["team_id"], product_id=product.id,
                   created_by=tenant_a["user_id"], region="Europe", currency="EUR")
    db.add(cm)
    db.flush()
    db.add(FormulaVersion(cost_model_id=cm.id, base_price=100, base_year=2025, base_quarter=2,
                          formula_type="simple", margin_type="pct", margin_value=0))
    db.commit()

    status = c.get(url).json()
    assert status["journeys"]["manage_products"]["has_catalogue_product"] is True


def test_buy_new_ticks_on_a_library_supplier_and_a_quote(client_as, tenant_a, db):
    """Buy something new: a supplier added from the Library's producers, then a
    recorded quote. Plain suppliers and an empty team tick neither."""
    import uuid
    from app.models.producer import Producer
    from app.models.quote import QuoteRecord
    from app.models.supplier import Supplier

    c = client_as(tenant_a)
    url = f"/api/teams/{tenant_a['team_id']}/onboarding-status"
    s = c.get(url).json()["journeys"]["buy_new"]
    assert s["has_library_supplier"] is False and s["has_quote"] is False

    db.add(Supplier(team_id=tenant_a["team_id"], name="Plain supplier"))
    db.commit()
    assert c.get(url).json()["journeys"]["buy_new"]["has_library_supplier"] is False

    tag = uuid.uuid4().hex[:6]
    producer = Producer(id=uuid.uuid4(), name=f"Producer {tag}", normalized_name=f"producer {tag}")
    db.add(producer)
    db.flush()
    db.add(Supplier(team_id=tenant_a["team_id"], name="From the Library",
                    producer_id=producer.id))
    db.add(QuoteRecord(team_id=tenant_a["team_id"], created_by=tenant_a["user_id"], filename="quote.pdf"))
    db.commit()
    s = c.get(url).json()["journeys"]["buy_new"]
    assert s["has_library_supplier"] is True and s["has_quote"] is True
    db.delete(producer)  # platform-level row: don't leave it behind
    db.commit()


def test_a_november_journey_reads_as_its_profile(client_as, tenant_a, db):
    """People who chose a November journey keep their choice: the old key is
    accepted, stored and served as the profile that took over its job."""
    c = client_as(tenant_a)
    for old, new in (("price_challenge", "manage_products"), ("market_watch", "manage_products"),
                     ("category_strategy", "strategic_view")):
        r = c.put("/auth/me/journey", json={"journey": old})
        assert r.status_code == 200 and r.json()["journey"] == new
    for key in ("manage_products", "buy_new", "strategic_view"):
        assert c.put("/auth/me/journey", json={"journey": key}).json()["journey"] == key
    assert c.put("/auth/me/journey", json={"journey": "nope"}).status_code == 400
    assert c.put("/auth/me/journey", json={"journey": None}).json()["journey"] is None

    # A value stored before this round (written straight to the row) is served as its profile too.
    from app.models.user import User
    user = db.get(User, tenant_a["user_id"])
    user.journey = "category_strategy"
    db.commit()
    assert c.get("/auth/me").json()["journey"] == "strategic_view"
