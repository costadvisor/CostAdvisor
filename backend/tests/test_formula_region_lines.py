"""PUT /api/formulas/{id}/components?region=&variant=: a team copy's regional lines.

A copy of a default formula keeps its lines per region (and per variant where a
region is priced twice). The region-aware PUT replaces exactly one of those
sets; it is the set /resolve (and so the cost model builder) reads first there.
"""
import uuid

import pytest

from app.models.formula_template import FormulaRegionCoverage, FormulaTemplate, FormulaTemplateComponent
from app.models.index_data import CommodityIndex
from app.models.index_layer import TypeCode
from app.models.team import TeamMembership

FTC = FormulaTemplateComponent


@pytest.fixture
def refs(db):
    idx = [r[0] for r in db.query(CommodityIndex.id).order_by(CommodityIndex.id).limit(2).all()]
    tc = db.query(TypeCode.id).order_by(TypeCode.id).first()
    if len(idx) < 2 or tc is None:
        pytest.skip("needs two commodity indexes and a type code in the test database")
    return {"idx1": idx[0], "idx2": idx[1], "type_code": tc[0]}


@pytest.fixture
def default_formula(db, tenant_a, refs):
    """A default (platform) formula priced per region: Europe once, NA in two variants."""
    t = FormulaTemplate(team_id=None, created_by=tenant_a["user_id"],
                        name=f"RegionLines-{uuid.uuid4().hex[:6]}", code=f"RL{uuid.uuid4().hex[:6]}")
    db.add(t)
    db.flush()
    db.add_all([
        FTC(template_id=t.id, region="Europe", variant="", name="Feed line", component_type="index",
            commodity_id=refs["idx1"], type_code_id=refs["type_code"], line_proxy_status="direct",
            cost_category="feedstock", weight_pct=60, sort_order=0),
        FTC(template_id=t.id, region="Europe", variant="", name="Margin line", component_type="fixed",
            cost_category="margin", weight_pct=40, sort_order=1),
        FTC(template_id=t.id, region="NA", variant="alpha", name="Alpha line", component_type="fixed",
            cost_category="fixed", weight_pct=100, sort_order=0),
        FTC(template_id=t.id, region="NA", variant="beta", name="Beta line", component_type="fixed",
            cost_category="fixed", weight_pct=100, sort_order=0),
    ])
    db.add_all([
        FormulaRegionCoverage(template_id=t.id, region="Europe", variant="", base_price=1000, currency="EUR",
                              margin_pct=8, base_year=2024, base_quarter=1),
        FormulaRegionCoverage(template_id=t.id, region="NA", variant="alpha", base_price=900, currency="USD",
                              margin_pct=8, base_year=2024, base_quarter=1),
        FormulaRegionCoverage(template_id=t.id, region="NA", variant="beta", base_price=950, currency="USD",
                              margin_pct=8, base_year=2024, base_quarter=1),
    ])
    db.commit()
    yield t
    ids = [t.id] + [f.id for f in db.query(FormulaTemplate).filter(FormulaTemplate.origin_id == t.id).all()]
    for m in (FormulaRegionCoverage, FTC):
        db.query(m).filter(m.template_id.in_(ids)).delete(synchronize_session=False)
    db.query(FormulaTemplate).filter(FormulaTemplate.origin_id == t.id).delete(synchronize_session=False)
    db.query(FormulaTemplate).filter(FormulaTemplate.id == t.id).delete(synchronize_session=False)
    db.commit()


@pytest.fixture
def copy_id(client_as, tenant_a, default_formula):
    r = client_as(tenant_a).post(f"/api/formulas/{default_formula.id}/fork",
                                 json={"team_id": str(tenant_a["team_id"])})
    assert r.status_code == 201, r.text
    return r.json()["id"]


def _tp(tenant):
    return {"team_id": str(tenant["team_id"])}


def _lines(c, tenant, fid, region, variant=None):
    params = {**_tp(tenant), "region": region}
    if variant is not None:
        params["variant"] = variant
    r = c.get(f"/api/formulas/{fid}/components", params=params)
    assert r.status_code == 200, r.text
    return r.json()


def _as_payload(rows, **overrides):
    """GET rows → PUT lines (id kept, hidden fields left to the server)."""
    out = []
    for row in rows:
        line = {"id": row["id"], "name": row["name"], "component_type": row["component_type"],
                "commodity_id": row["commodity_id"], "input_template_id": row["input_template_id"],
                "weight_pct": row["weight_pct"], "is_proxy": row["is_proxy"], "sort_order": row["sort_order"]}
        line.update(overrides.get(row["name"], {}))
        out.append(line)
    return {"components": out}


def _resolve(c, tenant, fid, region, variant=None):
    params = {**_tp(tenant), "region": region}
    if variant:
        params["variant"] = variant
    r = c.get(f"/api/formulas/{fid}/resolve", params=params)
    assert r.status_code == 200, r.text
    return r.json()


def test_edit_a_region_is_what_resolve_reads(client_as, tenant_a, copy_id):
    c = client_as(tenant_a)
    rows = _lines(c, tenant_a, copy_id, "Europe")
    body = _as_payload(rows, **{"Feed line": {"weight_pct": 70}, "Margin line": {"weight_pct": 30}})
    r = c.put(f"/api/formulas/{copy_id}/components", params={"region": "Europe"}, json=body)
    assert r.status_code == 200, r.text
    assert {l["name"]: l["weight_pct"] for l in r.json()} == {"Feed line": 70.0, "Margin line": 30.0}
    assert all(l["region"] == "Europe" for l in r.json())

    res = _resolve(c, tenant_a, copy_id, "Europe")
    assert res["region_resolved"] == "Europe"
    assert {l["name"]: l["effective_weight_pct"] for l in res["lines"]} == {"Feed line": 70.0, "Margin line": 30.0}
    assert {l["line_region"] for l in res["lines"]} == {"Europe"}


def test_hidden_fields_travel_with_the_line(client_as, tenant_a, copy_id, refs):
    c = client_as(tenant_a)
    rows = _lines(c, tenant_a, copy_id, "Europe")
    r = c.put(f"/api/formulas/{copy_id}/components", params={"region": "Europe"},
              json=_as_payload(rows, **{"Feed line": {"weight_pct": 55}, "Margin line": {"weight_pct": 45}}))
    assert r.status_code == 200, r.text
    by = {l["name"]: l for l in r.json()}
    # The margin line is still the margin line (the costing engine reads it).
    assert by["Margin line"]["cost_category"] == "margin"
    # Same index: the type code and the line's proxy reading stay.
    assert by["Feed line"]["type_code_id"] == refs["type_code"]
    assert by["Feed line"]["line_proxy_status"] == "direct"
    assert by["Feed line"]["cost_category"] == "feedstock"

    # A line moved to another index drops the old type code; a category can be set.
    rows = _lines(c, tenant_a, copy_id, "Europe")
    r = c.put(f"/api/formulas/{copy_id}/components", params={"region": "Europe"},
              json=_as_payload(rows, **{"Feed line": {"commodity_id": refs["idx2"], "cost_category": "utility"}}))
    assert r.status_code == 200, r.text
    feed = next(l for l in r.json() if l["name"] == "Feed line")
    assert feed["commodity_id"] == refs["idx2"]
    assert feed["type_code_id"] is None and feed["line_proxy_status"] is None
    assert feed["cost_category"] == "utility"


def test_new_line_without_id(client_as, tenant_a, copy_id):
    c = client_as(tenant_a)
    rows = _lines(c, tenant_a, copy_id, "Europe")
    body = _as_payload(rows, **{"Margin line": {"weight_pct": 30}})
    body["components"].append({"name": "Freight line", "component_type": "fixed", "weight_pct": 10,
                               "cost_category": "fixed"})
    r = c.put(f"/api/formulas/{copy_id}/components", params={"region": "Europe"}, json=body)
    assert r.status_code == 200, r.text
    assert sorted(l["name"] for l in r.json()) == ["Feed line", "Freight line", "Margin line"]


def test_default_formula_and_other_regions_untouched(client_as, tenant_a, copy_id, default_formula, db):
    c = client_as(tenant_a)
    rows = _lines(c, tenant_a, copy_id, "Europe")
    assert c.put(f"/api/formulas/{copy_id}/components", params={"region": "Europe"},
                 json=_as_payload(rows, **{"Feed line": {"weight_pct": 10}, "Margin line": {"weight_pct": 90}})
                 ).status_code == 200

    origin = {(r.region, r.variant, r.name): float(r.weight_pct)
              for r in db.query(FTC).filter(FTC.template_id == default_formula.id).all()}
    assert origin == {("Europe", "", "Feed line"): 60.0, ("Europe", "", "Margin line"): 40.0,
                      ("NA", "alpha", "Alpha line"): 100.0, ("NA", "beta", "Beta line"): 100.0}
    na = _lines(c, tenant_a, copy_id, "NA")
    assert sorted(l["name"] for l in na) == ["Alpha line", "Beta line"]


def test_variants_are_edited_one_at_a_time(client_as, tenant_a, copy_id):
    c = client_as(tenant_a)
    alpha = _lines(c, tenant_a, copy_id, "NA", "alpha")
    assert [l["name"] for l in alpha] == ["Alpha line"]

    # A region priced twice: the edit must say which variant.
    r = c.put(f"/api/formulas/{copy_id}/components", params={"region": "NA"}, json=_as_payload(alpha))
    assert r.status_code == 400
    r = c.put(f"/api/formulas/{copy_id}/components", params={"region": "NA", "variant": "gamma"},
              json=_as_payload(alpha))
    assert r.status_code == 400

    body = _as_payload(alpha, **{"Alpha line": {"weight_pct": 80}})
    body["components"].append({"name": "Alpha extra", "component_type": "fixed", "weight_pct": 20})
    r = c.put(f"/api/formulas/{copy_id}/components", params={"region": "NA", "variant": "alpha"}, json=body)
    assert r.status_code == 200, r.text
    assert {l["variant"] for l in r.json()} == {"alpha"}

    assert sorted(l["name"] for l in _resolve(c, tenant_a, copy_id, "NA", "alpha")["lines"]) == ["Alpha extra", "Alpha line"]
    assert [l["name"] for l in _resolve(c, tenant_a, copy_id, "NA", "beta")["lines"]] == ["Beta line"]

    # A line of another variant's set cannot be passed off as this one's.
    beta = _lines(c, tenant_a, copy_id, "NA", "beta")
    r = c.put(f"/api/formulas/{copy_id}/components", params={"region": "NA", "variant": "alpha"},
              json=_as_payload(beta))
    assert r.status_code == 400

    # A region priced once takes no variant.
    eu = _lines(c, tenant_a, copy_id, "Europe")
    r = c.put(f"/api/formulas/{copy_id}/components", params={"region": "Europe", "variant": "alpha"},
              json=_as_payload(eu))
    assert r.status_code == 400


def test_region_without_its_own_lines_gets_a_set(client_as, tenant_a, copy_id):
    c = client_as(tenant_a)
    # Latam has no lines of its own: it resolves to Europe's.
    assert _resolve(c, tenant_a, copy_id, "Latam")["lines"][0]["line_region"] == "Europe"
    r = c.put(f"/api/formulas/{copy_id}/components", params={"region": "Latam"},
              json={"components": [{"name": "Local line", "component_type": "fixed", "weight_pct": 100}]})
    assert r.status_code == 200, r.text
    latam = _resolve(c, tenant_a, copy_id, "Latam")["lines"]
    assert [(l["name"], l["line_region"]) for l in latam] == [("Local line", "Latam")]
    assert sorted(l["name"] for l in _resolve(c, tenant_a, copy_id, "Europe")["lines"]) == ["Feed line", "Margin line"]


def test_long_catalogue_names_round_trip(client_as, tenant_a, copy_id):
    c = client_as(tenant_a)
    long_name = "L" * 202
    rows = _lines(c, tenant_a, copy_id, "Europe")
    r = c.put(f"/api/formulas/{copy_id}/components", params={"region": "Europe"},
              json=_as_payload(rows, **{"Margin line": {"name": long_name}}))
    assert r.status_code == 200, r.text
    assert long_name in [l["name"] for l in _lines(c, tenant_a, copy_id, "Europe")]

    # The template-level set keeps its own contract (names up to 64).
    r = c.put(f"/api/formulas/{copy_id}/components",
              json={"components": [{"name": "N" * 100, "component_type": "fixed", "weight_pct": 100}]})
    assert r.status_code == 422


def test_refusals(client_as, tenant_a, copy_id, user_factory, db):
    c = client_as(tenant_a)
    rows = _lines(c, tenant_a, copy_id, "Europe")

    r = c.put(f"/api/formulas/{copy_id}/components", params={"region": "Atlantis"}, json=_as_payload(rows))
    assert r.status_code == 400
    r = c.put(f"/api/formulas/{copy_id}/components", params={"region": "Europe"}, json={"components": []})
    assert r.status_code == 400
    r = c.put(f"/api/formulas/{copy_id}/components", params={"region": "Europe"},
              json=_as_payload(rows, **{"Feed line": {"weight_pct": 10}}))
    assert r.status_code == 422  # weights no longer sum to 100

    member = user_factory()
    db.add(TeamMembership(user_id=member["user_id"], team_id=tenant_a["team_id"], role="member"))
    db.commit()
    r = client_as(member).put(f"/api/formulas/{copy_id}/components", params={"region": "Europe"},
                              json=_as_payload(rows))
    assert r.status_code == 403


def test_default_formula_regions_are_not_edited_here(client_as, user_factory, default_formula):
    staff = user_factory(is_super_admin=True)
    c = client_as(staff)
    r = c.put(f"/api/formulas/{default_formula.id}/components", params={"region": "Europe"},
              json={"components": [{"name": "X", "component_type": "fixed", "weight_pct": 100}]})
    assert r.status_code == 400
