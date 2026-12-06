"""P-RECIPE (consolidation C3): one recipe list for the Library's Recipe tab
and the Cost Model Builder's picker, and one variant per region.

- `GET /api/formulas/?code=` is the picker's list narrowed to one chemical:
  the catalogue templates with those codes (listed or not, like a by-id read)
  and the caller's team's own recipes made from them, never another team's.
- `GET /api/formulas/{id}/resolve` answers one variant of a region priced
  twice, instead of both line sets at once.
- A team copy (fork) keeps each line's variant, so a two-variant region forks.
"""
import uuid

import pytest

from app.models.formula_template import (
    FormulaRegionCoverage, FormulaTemplate, FormulaTemplateComponent,
)


def _cleanup(db, ids):
    forks = [t.id for t in db.query(FormulaTemplate).filter(FormulaTemplate.origin_id.in_(ids)).all()]
    every = list(ids) + forks
    for m in (FormulaRegionCoverage, FormulaTemplateComponent):
        db.query(m).filter(m.template_id.in_(every)).delete(synchronize_session=False)
    db.query(FormulaTemplate).filter(FormulaTemplate.id.in_(forks)).delete(synchronize_session=False)
    db.query(FormulaTemplate).filter(FormulaTemplate.id.in_(ids)).delete(synchronize_session=False)
    db.commit()


@pytest.fixture
def unlisted_card(db, tenant_a):
    """A platform card the grid does not list (an absorbed group member):
    kind `absorbed`, one Europe recipe."""
    code = f"T-REC-{uuid.uuid4().hex[:6].upper()}"
    t = FormulaTemplate(team_id=None, created_by=tenant_a["user_id"], name=f"Recipe {code}",
                        code=code, card_kind="absorbed", catalog_meta={"source": "FORMULA_COMBOS"})
    db.add(t)
    db.flush()
    db.add(FormulaTemplateComponent(template_id=t.id, name="Base", component_type="fixed",
                                    region="Europe", weight_pct=100, sort_order=0))
    db.add(FormulaRegionCoverage(template_id=t.id, region="Europe", margin_pct=10))
    db.commit()
    yield t
    _cleanup(db, [t.id])


@pytest.fixture
def two_variant_card(db, tenant_a):
    """A platform card priced twice in NA (as bentonite is): `natural` first
    in the catalogue's order, then `activated`; Europe has one recipe."""
    code = f"T-VAR-{uuid.uuid4().hex[:6].upper()}"
    t = FormulaTemplate(
        team_id=None, created_by=tenant_a["user_id"], name=f"Recipe {code}", code=code,
        card_kind="product",
        catalog_meta={"source": "FORMULA_COMBOS", "combos": [
            {"id": f"{code}·EU", "region": "EU", "variant": ""},
            {"id": f"{code}·NAT·NA", "region": "NA", "variant": "natural"},
            {"id": f"{code}·ACT·NA", "region": "NA", "variant": "activated"},
        ]},
    )
    db.add(t)
    db.flush()
    for variant, lines in (("natural", (("Clay", 88), ("Margin", 12))),
                           ("activated", (("Clay", 60), ("Acid", 25), ("Margin", 15)))):
        for i, (name, weight) in enumerate(lines):
            db.add(FormulaTemplateComponent(template_id=t.id, name=name, component_type="fixed",
                                            region="NA", variant=variant, weight_pct=weight,
                                            sort_order=i))
        db.add(FormulaRegionCoverage(template_id=t.id, region="NA", variant=variant,
                                     margin_pct=12 if variant == "natural" else 15))
    db.add(FormulaTemplateComponent(template_id=t.id, name="Base", component_type="fixed",
                                    region="Europe", weight_pct=100, sort_order=0))
    db.add(FormulaRegionCoverage(template_id=t.id, region="Europe", margin_pct=8))
    db.commit()
    yield t
    _cleanup(db, [t.id])


def _team(tenant):
    return {"team_id": str(tenant["team_id"])}


# ── One list ─────────────────────────────────────────────────────────────────

def test_code_filter_answers_the_card_and_our_own_copy_only(client_as, tenant_a, tenant_b, unlisted_card):
    a, b = client_as(tenant_a), client_as(tenant_b)
    assert a.post(f"/api/formulas/{unlisted_card.id}/fork", json=_team(tenant_a)).status_code == 201
    assert b.post(f"/api/formulas/{unlisted_card.id}/fork", json=_team(tenant_b)).status_code == 201

    r = a.get("/api/formulas/", params={**_team(tenant_a), "code": unlisted_card.code})
    assert r.status_code == 200, r.text
    rows = r.json()
    # The catalogue card first (unlisted, still answered by code), then ours.
    assert [row["team_id"] for row in rows] == [None, str(tenant_a["team_id"])]
    assert rows[0]["id"] == str(unlisted_card.id)
    assert rows[1]["origin_id"] == str(unlisted_card.id)


def test_code_filter_takes_several_codes_and_ignores_blanks(client_as, tenant_a, unlisted_card, two_variant_card):
    a = client_as(tenant_a)
    r = a.get("/api/formulas/", params=[("team_id", str(tenant_a["team_id"])),
                                         ("code", unlisted_card.code), ("code", two_variant_card.code),
                                         ("code", "  ")])
    assert r.status_code == 200, r.text
    assert {row["code"] for row in r.json()} == {unlisted_card.code, two_variant_card.code}
    # Only blanks: nothing, not the whole list.
    r = a.get("/api/formulas/", params={**_team(tenant_a), "code": ""})
    assert r.status_code == 200 and r.json() == []


def test_unfiltered_list_is_unchanged(client_as, tenant_a, unlisted_card):
    """The picker's whole list keeps the visibility rule: the unlisted card is
    not in it, the team's own copy is."""
    a = client_as(tenant_a)
    fork = a.post(f"/api/formulas/{unlisted_card.id}/fork", json=_team(tenant_a)).json()
    ids = {row["id"] for row in a.get("/api/formulas/", params=_team(tenant_a)).json()}
    assert str(unlisted_card.id) not in ids
    assert fork["id"] in ids


def test_code_filter_needs_the_team_right(client_as, tenant_a, tenant_b, unlisted_card):
    r = client_as(tenant_b).get("/api/formulas/", params={**_team(tenant_a), "code": unlisted_card.code})
    assert r.status_code == 403


# ── One variant per region ───────────────────────────────────────────────────

def _resolve(client, tenant, template_id, region, **extra):
    return client.get(f"/api/formulas/{template_id}/resolve",
                      params={**_team(tenant), "region": region, **extra})


def test_resolve_answers_the_catalogues_first_variant_by_default(client_as, tenant_a, two_variant_card):
    r = _resolve(client_as(tenant_a), tenant_a, two_variant_card.id, "NA")
    assert r.status_code == 200, r.text
    body = r.json()
    assert [l["name"] for l in body["lines"]] == ["Clay", "Margin"]
    assert sum(l["effective_weight_pct"] for l in body["lines"]) == pytest.approx(100)
    assert float(body["coverage"]["margin_pct"]) == 12


def test_resolve_answers_the_asked_variant(client_as, tenant_a, two_variant_card):
    body = _resolve(client_as(tenant_a), tenant_a, two_variant_card.id, "NA", variant="activated").json()
    assert [l["name"] for l in body["lines"]] == ["Clay", "Acid", "Margin"]
    assert sum(l["effective_weight_pct"] for l in body["lines"]) == pytest.approx(100)
    assert float(body["coverage"]["margin_pct"]) == 15


def test_resolve_unknown_variant_is_404(client_as, tenant_a, two_variant_card):
    r = _resolve(client_as(tenant_a), tenant_a, two_variant_card.id, "NA", variant="treated")
    assert r.status_code == 404
    assert "activated" in r.json()["detail"]


def test_resolve_single_recipe_region_is_untouched(client_as, tenant_a, two_variant_card):
    """A region with one recipe ignores the variant parameter."""
    for extra in ({}, {"variant": "activated"}):
        body = _resolve(client_as(tenant_a), tenant_a, two_variant_card.id, "Europe", **extra).json()
        assert [l["name"] for l in body["lines"]] == ["Base"]


def test_fork_keeps_each_variant(client_as, tenant_a, two_variant_card):
    a = client_as(tenant_a)
    r = a.post(f"/api/formulas/{two_variant_card.id}/fork", json=_team(tenant_a))
    assert r.status_code == 201, r.text
    fork_id = r.json()["id"]
    cov = a.get(f"/api/formulas/{fork_id}/coverage", params=_team(tenant_a)).json()
    assert sorted((c["region"], float(c["margin_pct"])) for c in cov) == [
        ("Europe", 8.0), ("NA", 12.0), ("NA", 15.0)]
    body = _resolve(a, tenant_a, fork_id, "NA", variant="activated").json()
    assert [l["name"] for l in body["lines"]] == ["Clay", "Acid", "Margin"]
