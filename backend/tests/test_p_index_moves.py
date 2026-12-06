"""P-INDEX: the one "index moved" rule (C5), the outlook and the index-move
alert on monthly series (C11), and the index page (GET /api/indexes/{id}/page).
"""
from __future__ import annotations

import uuid

import pytest
from sqlalchemy import text

from app.database import bypass_rls_var
from app.models.cost_model import CostModel, FormulaComponent, FormulaVersion
from app.models.index_data import CommodityIndex, IndexValue
from app.models.index_layer import IndexMonthlyValue
from app.models.product import Product
from app.services.alerts import _index_move_trigger, next_step
from app.services.index_projection import (
    SOURCE_FORECAST, latest_projection, project_all_series, run_projection,
)
from app.services.trigger_radar import index_move, move_crosses


def _series(db, *, quarterly=(), monthly=(), forecast=()) -> CommodityIndex:
    ci = CommodityIndex(name=f"p-index-{uuid.uuid4().hex[:8]}", unit="t", currency="USD")
    db.add(ci)
    db.flush()
    for region, y, q, v in quarterly:
        db.add(IndexValue(commodity_id=ci.id, region=region, year=y, quarter=q, value=v))
    for y, m, v in monthly:
        db.add(IndexMonthlyValue(commodity_id=ci.id, year=y, month=m, value=v, kind="actual"))
    for y, m, v in forecast:
        db.add(IndexMonthlyValue(commodity_id=ci.id, year=y, month=m, value=v, kind="forecast"))
    db.commit()
    return ci


def _drop(db, *ids, cost_models=()):
    db.rollback()
    bypass_rls_var.set(True)
    for cm in cost_models:
        db.execute(text("DELETE FROM cost_models WHERE id = :i"), {"i": str(cm)})
    for i in ids:
        db.execute(text("DELETE FROM index_projection_points WHERE run_id IN "
                        "(SELECT id FROM index_projection_runs WHERE commodity_id = :i)"), {"i": i})
        db.execute(text("DELETE FROM index_projection_runs WHERE commodity_id = :i"), {"i": i})
        db.execute(text("DELETE FROM index_monthly_values WHERE commodity_id = :i"), {"i": i})
        db.execute(text("DELETE FROM index_values WHERE commodity_id = :i"), {"i": i})
        db.execute(text("DELETE FROM commodity_indexes WHERE id = :i"), {"i": i})
    db.commit()


# ── the rule ────────────────────────────────────────────────────────────────

def test_a_monthly_series_moves_on_its_quarter_means_never_its_forecast(db):
    s = _series(db, monthly=[(2026, 1, 100), (2026, 2, 100), (2026, 3, 100),
                             (2026, 4, 110), (2026, 5, 120)],
                forecast=[(2026, 6, 500), (2026, 7, 500)])
    try:
        m = index_move(db, s.id)
        assert (m.from_year, m.from_quarter, m.to_year, m.to_quarter) == (2026, 1, 2026, 2)
        assert m.store == "monthly"
        assert m.move_pct == pytest.approx(15.0)       # (110+120)/2 vs 100; June's forecast ignored
        assert m.crosses(15.0) and not m.crosses(15.01)
    finally:
        _drop(db, s.id)


def test_the_region_asked_is_read_then_global_then_all_regions(db):
    s = _series(db, quarterly=[("Europe", 2026, 1, 100), ("Europe", 2026, 2, 120),
                               ("GLOBAL", 2026, 1, 100), ("GLOBAL", 2026, 2, 101),
                               ("Asia", 2026, 1, 100), ("Asia", 2026, 2, 140)])
    try:
        assert index_move(db, s.id, "Europe").move_pct == pytest.approx(20.0)
        assert index_move(db, s.id, "India").move_pct == pytest.approx(1.0)       # no India: GLOBAL
        assert index_move(db, s.id).move_pct == pytest.approx((361 / 300 - 1) * 100)   # all averaged
    finally:
        _drop(db, s.id)


def test_the_threshold_test_is_on_the_unrounded_move():
    assert not move_crosses(9.96, 10)
    assert move_crosses(-10.0, 10)
    assert not move_crosses(None, 10)


def test_the_index_move_alert_now_fires_on_a_monthly_series(db):
    """C11: the alert read the quarterly store only, so no series from the
    content records could ever raise it."""
    s = _series(db, monthly=[(2026, 1, 100), (2026, 2, 100), (2026, 3, 100),
                             (2026, 4, 130), (2026, 5, 130), (2026, 6, 130)])
    try:
        t = _index_move_trigger(db, s.id, 10)
        assert t is not None
        assert t["dedup"] == f"index_move:{s.id}:2026Q2:up"
        assert t["detail"]["move_pct"] == pytest.approx(30.0)
        assert next_step("index_move", t["detail"])["to"] == f"/indexes/{s.id}"
    finally:
        _drop(db, s.id)


# ── the outlook (C11) ───────────────────────────────────────────────────────

def test_a_series_with_source_forecast_months_shows_that_forecast(db):
    s = _series(db, monthly=[(2026, m, 100 + m) for m in range(1, 7)],
                forecast=[(2026, 7, 110), (2026, 8, 112), (2026, 9, 114), (2026, 10, 90)])
    try:
        run = latest_projection(db, s.id, "Europe")
        assert run.method == SOURCE_FORECAST and run.id is None
        assert [(p.year, p.quarter) for p in run.points] == [(2026, 3), (2026, 4)]
        assert run.points[0].value == pytest.approx(112.0)
        assert run.points[1].value == pytest.approx(90.0)
    finally:
        _drop(db, s.id)


def test_a_monthly_series_without_one_is_fitted_and_answers_any_region(db):
    s = _series(db, monthly=[(y, m, 100 + i * 2) for i, (y, m) in
                             enumerate([(2025, m) for m in range(1, 13)] + [(2026, m) for m in range(1, 7)])])
    try:
        run = run_projection(db, s.id, "GLOBAL", horizon_quarters=2)
        assert run.status == "fitted" and run.history_points_used == 6
        assert "monthly" in (run.notes or "")
        assert latest_projection(db, s.id, "Europe").id == run.id
    finally:
        _drop(db, s.id)


def test_project_all_covers_monthly_series_but_not_forecast_ones(db):
    plain = _series(db, monthly=[(2026, m, 100 + m) for m in range(1, 7)])
    with_fc = _series(db, monthly=[(2026, m, 100) for m in range(1, 7)], forecast=[(2026, 7, 101)])
    before = db.execute(text("SELECT coalesce(max(id), 0) FROM index_projection_runs")).scalar()
    try:
        out = project_all_series(db, horizon_quarters=1)
        assert out["monthly_series_projected"] >= 1
        assert latest_projection(db, plain.id, "GLOBAL").method != SOURCE_FORECAST
        assert latest_projection(db, with_fc.id, "GLOBAL").method == SOURCE_FORECAST
    finally:
        # project_all_series fits every series in the test database: remove
        # every run it made, not just ours, so no other test sees them.
        db.rollback()
        bypass_rls_var.set(True)
        db.execute(text("DELETE FROM index_projection_points WHERE run_id > :b"), {"b": before})
        db.execute(text("DELETE FROM index_projection_runs WHERE id > :b"), {"b": before})
        db.commit()
        _drop(db, plain.id, with_fc.id)


# ── the page ────────────────────────────────────────────────────────────────

def _cost_model(db, tenant, series, weight=0.4):
    product = Product(id=uuid.uuid4(), team_id=tenant["team_id"], created_by=tenant["user_id"],
                      name=f"P-{uuid.uuid4().hex[:4]}", unit="kg")
    db.add(product)
    db.flush()
    cm = CostModel(id=uuid.uuid4(), team_id=tenant["team_id"], product_id=product.id,
                   created_by=tenant["user_id"], region="Europe", currency="USD")
    db.add(cm)
    db.flush()
    fv = FormulaVersion(cost_model_id=cm.id, base_price=100, base_year=2026, base_quarter=1,
                        formula_type="simple", margin_type="pct", margin_value=0)
    db.add(fv)
    db.flush()
    db.add(FormulaComponent(formula_version_id=fv.id, label="energy", commodity_id=series.id,
                            weight=weight, component_type="index"))
    db.add(FormulaComponent(formula_version_id=fv.id, label="fixed", commodity_id=None,
                            weight=1 - weight, component_type="fixed"))
    db.commit()
    return cm


def test_the_page_shows_without_a_team_and_names_what_is_not_recorded(client_as, tenant_a, db):
    s = _series(db, monthly=[(2026, m, 100 + m) for m in range(1, 7)], forecast=[(2026, 7, 120)])
    try:
        body = client_as(tenant_a).get(f"/api/indexes/{s.id}/page").json()
        assert body["team"] is None
        assert body["outlook"]["source"] == "library"
        # The same outlook through the projection endpoint the Forecast screen
        # and the Ahead view read: his forecast is not a stored run, so no id.
        out = client_as(tenant_a).get(f"/api/indexes/{s.id}/projections/latest",
                                      params={"region": "Europe"})
        assert out.status_code == 200, out.text
        assert out.json()["id"] is None and out.json()["method"] == "source_forecast"
        assert out.json()["points"][0]["value"] == pytest.approx(120.0)
        assert body["move"]["to_quarter"] == "Q2 2026"
        assert body["source"]["line"] == "Source not recorded yet"
        assert [p["kind"] for p in body["series"]["points"]][-1] == "forecast"
    finally:
        _drop(db, s.id)


def test_the_team_block_lists_the_products_that_use_it(client_as, tenant_a, tenant_b, db):
    s = _series(db, quarterly=[("Europe", 2026, 1, 100), ("Europe", 2026, 2, 130)])
    cm = _cost_model(db, tenant_a, s)
    try:
        body = client_as(tenant_a).get(f"/api/indexes/{s.id}/page",
                                       params={"team_id": str(tenant_a["team_id"])}).json()
        team = body["team"]
        assert team["can_view"] is True
        assert [p["cost_model_id"] for p in team["products"]] == [str(cm.id)]
        assert team["products"][0]["share_pct"] == pytest.approx(40.0)
        assert body["move"]["crosses"] is True             # +30% past the 10% default
        assert body["outlook"]["source"] is None            # never projected
        # Another team's products never show to an outsider.
        other = client_as(tenant_b).get(f"/api/indexes/{s.id}/page",
                                        params={"team_id": str(tenant_a["team_id"])}).json()
        assert other["team"]["can_view"] is False and other["team"]["products"] == []
    finally:
        _drop(db, s.id, cost_models=[cm.id])


def test_an_unknown_index_is_a_404(client_as, tenant_a):
    assert client_as(tenant_a).get("/api/indexes/987654321/page").status_code == 404
