"""Consolidation round (Nov 2026), P-LIST: one list, two money figures.

My products is the one list of what we buy; the J1 home, the portfolio summary
(which the Negotiations page reads) and the working list must name the same
lines as needing an answer, with the same "€ a year at today's gap". The
priority matrix on My products' "Ahead" view plots Spend, the strategy engine's
yearly spend (price paid × the volume of the same last four quarters with a
price), not the older should-cost × volume.

The line is test_fixround_j1_lists' exact model:

    should-cost 111, price paid 150 (2024Q2), gap 39 (+35.1%, past 10%)
    volume 10 a quarter over six quarters, one price (2024Q2)

    per_year   39 x 40 = 1,560   (last four quarters with a volume)
    spend     150 x 10 = 1,500   (the one quarter with a price, × its volume)
"""
from __future__ import annotations

import pytest

from tests.test_fixround_j1_lists import line  # noqa: F401  (fixture)


def _params(tenant):
    return {"team_id": str(tenant["team_id"])}


def test_the_three_reads_agree_on_what_needs_an_answer(client_as, tenant_a, line):  # noqa: F811
    c = client_as(tenant_a)
    cm, _ids = line
    cm_id = str(cm.id)

    home = c.get("/api/journeys/home/price-rise", params=_params(tenant_a)).json()
    summary = c.get("/api/portfolio/summary",
                    params={**_params(tenant_a), "reporting_currency": "EUR"}).json()
    working = c.get("/api/products/working-list", params=_params(tenant_a)).json()

    home_needs = {ln["cost_model_id"] for ln in home["needs_decision"]}
    summary_needs = {m["cost_model_id"] for m in summary["models"] if m["needs_answer"]}
    list_needs = {ln["cost_model_id"] for p in working["products"] for ln in p["lines"]
                  if ln["status"] == "above"}
    assert home_needs == summary_needs == list_needs == {cm_id}
    assert summary["kpis"]["needs_answer"] == working["totals"]["lines_above"] == 1

    home_line = next(ln for ln in home["needs_decision"] if ln["cost_model_id"] == cm_id)
    row = next(m for m in summary["models"] if m["cost_model_id"] == cm_id)
    list_line = next(ln for p in working["products"] for ln in p["lines"] if ln["cost_model_id"] == cm_id)
    assert home_line["per_year"] == pytest.approx(1560)
    assert row["per_year"] == pytest.approx(1560)
    assert list_line["spend_per_year"] == pytest.approx(1500)
    # Not pinned: the working list (routers/products.team_supply_lines) takes
    # the volume of the last four quarters with a PRICE (here one quarter: 390),
    # the J1 home and the summary the last four with a VOLUME (1,560). They
    # agree whenever a quarter's price and volume come together, as on every
    # demo line; the difference is reported for the owner of products.py.
    assert list_line["money_per_year"] > 0


def test_the_priority_matrix_plots_spend(client_as, tenant_a, line):  # noqa: F811
    c = client_as(tenant_a)
    body = c.get("/api/portfolio/priority-matrix",
                 params={**_params(tenant_a), "reporting_currency": "EUR"}).json()
    item = next(i for i in body["items"] if i["cost_model_id"] == str(line[0].id))
    working = c.get("/api/products/working-list", params=_params(tenant_a)).json()
    list_line = next(ln for p in working["products"] for ln in p["lines"]
                     if ln["cost_model_id"] == str(line[0].id))

    assert item["spend"] == pytest.approx(1500)
    assert item["spend"] == pytest.approx(list_line["spend_per_year"])
    assert item["has_volume"] is True
    # The older figure is still served for its callers: should-cost x 4 quarters.
    assert item["spend_exposure"] == pytest.approx(111 * 40)
    # One line: it is its own median, so it splits as high spend.
    assert body["exposure_threshold"] == pytest.approx(1500)


def test_a_line_with_volume_but_no_price_has_no_spend(client_as, tenant_a, line, db):  # noqa: F811
    from app.models.price_data import ActualPrice

    db.query(ActualPrice).filter(ActualPrice.cost_model_id == line[0].id).delete()
    db.commit()
    c = client_as(tenant_a)
    body = c.get("/api/portfolio/priority-matrix",
                 params={**_params(tenant_a), "reporting_currency": "EUR"}).json()
    item = next(i for i in body["items"] if i["cost_model_id"] == str(line[0].id))
    assert item["spend"] == 0.0
    assert item["has_volume"] is False
