"""Market events on a team's products (profiles round, Phase A).

GET /api/journeys/home/events?team_id=&since= (services/market_events.py):
radar market signals the team may see, each with the supply lines it touches,
by the radar's own matching rule, and one next step.

The book: a supplier line priced far above should-cost (above the threshold)
and a line with no supplier and no price, each on its own cost index.
Headlines are made up; no real company is named.
"""
from __future__ import annotations

import uuid
from datetime import datetime, timedelta, timezone

import pytest
from sqlalchemy import text

from app.database import bypass_rls_var
from app.models.cost_model import CostModel, FormulaComponent, FormulaVersion
from app.models.index_data import CommodityIndex, IndexValue
from app.models.price_data import ActualPrice
from app.models.product import Product
from app.models.radar import MarketSignal, NegotiationWindow
from app.models.supplier import Supplier
from app.models.team import TeamMembership
from app.services.trigger_radar import run_radar

REGION = "Europe"


def _today():
    return datetime.now(timezone.utc).date()


def _series(db, hint):
    ci = CommodityIndex(name=f"ME-{hint}-{uuid.uuid4().hex[:8]}", currency="EUR", unit="t")
    db.add(ci)
    db.flush()
    for q in (1, 2):
        db.add(IndexValue(commodity_id=ci.id, region=REGION, year=2025, quarter=q, value=100))
    return ci


def _line(db, tenant, series, *, supplier=None, name="Product", price=None):
    product = Product(id=uuid.uuid4(), team_id=tenant["team_id"], created_by=tenant["user_id"],
                      name=f"{name}-{uuid.uuid4().hex[:4]}", unit="t")
    db.add(product)
    db.flush()
    cm = CostModel(id=uuid.uuid4(), team_id=tenant["team_id"], product_id=product.id,
                   supplier_id=supplier.id if supplier else None, created_by=tenant["user_id"],
                   region=REGION, currency="EUR", destination_country="NL")
    db.add(cm)
    db.flush()
    fv = FormulaVersion(cost_model_id=cm.id, base_price=100, base_year=2025, base_quarter=1,
                        formula_type="simple", margin_type="pct", margin_value=0)
    db.add(fv)
    db.flush()
    db.add(FormulaComponent(formula_version_id=fv.id, label=f"line-{series.name[:12]}",
                            commodity_id=series.id, weight=1.0, component_type="index"))
    if price is not None:
        db.add(ActualPrice(cost_model_id=cm.id, uploaded_by=tenant["user_id"],
                           year=2025, quarter=2, price=price))
    return cm


@pytest.fixture
def book(db, tenant_a):
    """cm_sup: supplier line, paid 200 against a should-cost of 100 (above the
    threshold). cm_idx: no supplier, no price, on its own index."""
    s_sup, s_idx = _series(db, "sup"), _series(db, "idx")
    supplier = Supplier(team_id=tenant_a["team_id"], name=f"Northwind Resins {uuid.uuid4().hex[:4]}")
    db.add(supplier)
    db.flush()
    cm_sup = _line(db, tenant_a, s_sup, supplier=supplier, name="Resin", price=200)
    cm_idx = _line(db, tenant_a, s_idx, name="Solvent")
    db.commit()
    out = {"supplier": supplier, "s_sup": s_sup, "s_idx": s_idx, "cm_sup": cm_sup, "cm_idx": cm_idx,
           "series_ids": [s_sup.id, s_idx.id], "cm_ids": [cm_sup.id, cm_idx.id]}
    try:
        yield out
    finally:
        db.rollback()
        bypass_rls_var.set(True)
        for cid in out["cm_ids"]:
            db.execute(text("DELETE FROM cost_models WHERE id = :i"), {"i": str(cid)})
        for sid in out["series_ids"]:
            db.execute(text("DELETE FROM index_values WHERE commodity_id = :i"), {"i": sid})
            db.execute(text("DELETE FROM commodity_indexes WHERE id = :i"), {"i": sid})
        db.commit()


@pytest.fixture
def platform_ids(db):
    """Platform signals have no team to cascade from: delete them by hand."""
    ids: list[uuid.UUID] = []
    yield ids
    db.rollback()
    bypass_rls_var.set(True)
    for i in ids:
        db.execute(text("DELETE FROM market_signals WHERE id = :i"), {"i": str(i)})
    db.commit()


def _signal(db, team_id, signal_type, headline, **kw) -> uuid.UUID:
    kw.setdefault("as_of_date", _today() - timedelta(days=3))
    sig = MarketSignal(team_id=team_id, origin="manual", signal_type=signal_type,
                       headline=headline, **kw)
    db.add(sig)
    db.commit()
    return sig.id


def _events(client_as, user, team_id, **params):
    r = client_as(user).get("/api/journeys/home/events", params={"team_id": str(team_id), **params})
    assert r.status_code == 200, r.text[:400]
    return r.json()


def _item(data, sig_id):
    return next((it for it in data["items"] if it["id"] == str(sig_id)), None)


# ── Matching: the radar's rule ──────────────────────────────────────────────

def test_matched_by_supplier(db, tenant_a, client_as, book):
    # It names an index too; a supplier signal matches by supplier only, as the radar does.
    sid = _signal(db, tenant_a["team_id"], "disruption", "Force majeure at a resin plant",
                  supplier_id=book["supplier"].id, commodity_id=book["s_idx"].id,
                  body="  Line two   offline\nfor four weeks. ", region=REGION,
                  source_url="https://example.com/notice")
    it = _item(_events(client_as, tenant_a, tenant_a["team_id"]), sid)
    assert it is not None
    assert [ln["cost_model_id"] for ln in it["lines"]] == [str(book["cm_sup"].id)]
    assert it["lines_total"] == 1
    ln = it["lines"][0]
    assert ln["supplier"] == book["supplier"].name and ln["site"] == "NL"
    assert ln["product"].startswith("Resin") and ln["above_threshold"] is True
    # Above the threshold: the line's negotiation brief.
    assert it["next"] == {"kind": "brief", "label": "Negotiation brief",
                          "to": f"/negotiate/{book['cm_sup'].id}"}
    assert it["body"] == "Line two offline for four weeks."
    assert it["region"] == REGION and it["source_url"] == "https://example.com/notice"
    assert it["origin"] == "manual" and it["platform"] is False
    assert it["type_label"] == "Disruption / force majeure"


def test_matched_by_index(db, tenant_a, client_as, book):
    sid = _signal(db, tenant_a["team_id"], "tariff", "Anti-dumping duty on solvent imports",
                  commodity_id=book["s_idx"].id)
    it = _item(_events(client_as, tenant_a, tenant_a["team_id"]), sid)
    assert [ln["cost_model_id"] for ln in it["lines"]] == [str(book["cm_idx"].id)]
    assert it["lines"][0]["supplier"] is None and it["lines"][0]["above_threshold"] is False
    # Not above the threshold: the product page.
    assert it["next"] == {"kind": "product", "label": "Product page",
                          "to": f"/portfolio/{book['cm_idx'].id}"}


def test_five_lines_shown_above_threshold_first(db, tenant_a, client_as, book):
    """Up to five lines and the total; a line above the threshold comes first
    and sets the next step, whatever its product name."""
    for i in range(5):
        cm = _line(db, tenant_a, book["s_sup"], supplier=book["supplier"], name=f"Additive {i}")
        book["cm_ids"].append(cm.id)
    db.commit()
    sid = _signal(db, tenant_a["team_id"], "supplier_announcement", "Producer revises its list prices",
                  supplier_id=book["supplier"].id)
    it = _item(_events(client_as, tenant_a, tenant_a["team_id"]), sid)
    assert it["lines_total"] == 6 and len(it["lines"]) == 5
    assert it["lines"][0]["cost_model_id"] == str(book["cm_sup"].id)
    assert [ln["above_threshold"] for ln in it["lines"]] == [True, False, False, False, False]
    assert it["next"]["to"] == f"/negotiate/{book['cm_sup'].id}"
    assert it["lane"] == "producers"


def test_lines_match_the_radar_windows(db, tenant_a, client_as, book):
    """One rule: the lines the panel shows are the products the radar's window
    for the same signal covers."""
    by_sup = _signal(db, tenant_a["team_id"], "capacity", "New resin capacity announced",
                     supplier_id=book["supplier"].id, commodity_id=book["s_idx"].id)
    by_idx = _signal(db, tenant_a["team_id"], "policy", "New labelling rule for solvents",
                     commodity_id=book["s_idx"].id)
    neither = _signal(db, tenant_a["team_id"], "other", "Port strike called off")
    data = _events(client_as, tenant_a, tenant_a["team_id"])
    run_radar(db, tenant_a["team_id"], today=_today())
    for sid in (by_sup, by_idx, neither):
        win = db.query(NegotiationWindow).filter(
            NegotiationWindow.team_id == tenant_a["team_id"],
            NegotiationWindow.driver_key == f"market_signal:{sid}").one()
        assert {str(p.cost_model_id) for p in win.products} == \
            {ln["cost_model_id"] for ln in _item(data, sid)["lines"]}
    assert _item(data, neither)["lines"] == []
    assert _item(data, neither)["next"]["to"] == "/monitor#radar"


# ── Who sees what ───────────────────────────────────────────────────────────

def test_a_platform_signal_is_visible(db, tenant_a, client_as, platform_ids):
    sid = _signal(db, None, "technology", "A new catalyst cuts energy use in chlor-alkali")
    platform_ids.append(sid)
    it = _item(_events(client_as, tenant_a, tenant_a["team_id"]), sid)
    assert it is not None and it["platform"] is True
    assert it["lane"] == "innovation" and it["type_label"] == "Innovation or technology"
    assert it["lines"] == [] and it["lines_total"] == 0
    assert it["next"] == {"kind": "radar", "label": "Open the radar", "to": "/monitor#radar"}


def test_another_teams_private_signal_is_not_visible(db, tenant_a, tenant_b, client_as):
    """The caller belongs to both teams, so row-level security would let the
    row through: the panel's own team filter is what keeps it out."""
    db.add(TeamMembership(user_id=tenant_a["user_id"], team_id=tenant_b["team_id"], role="member"))
    db.commit()
    sid = _signal(db, tenant_b["team_id"], "capacity", "Team B private note")
    assert _item(_events(client_as, tenant_a, tenant_a["team_id"]), sid) is None
    # The same person reading team B's panel does see it.
    assert _item(_events(client_as, tenant_a, tenant_b["team_id"]), sid) is not None


def test_expired_and_old_signals_are_hidden(db, tenant_a, client_as):
    today = _today()
    expired = _signal(db, tenant_a["team_id"], "policy", "Expired measure",
                      as_of_date=today - timedelta(days=20), expires_at=today - timedelta(days=1))
    old = _signal(db, tenant_a["team_id"], "policy", "Older than the window",
                  as_of_date=today - timedelta(days=121))
    future = _signal(db, tenant_a["team_id"], "policy", "Not live yet",
                     as_of_date=today + timedelta(days=5))
    live = _signal(db, tenant_a["team_id"], "policy", "Still in force",
                   as_of_date=today - timedelta(days=20), expires_at=today)
    edge = _signal(db, tenant_a["team_id"], "policy", "On the window's first day",
                   as_of_date=today - timedelta(days=120))
    data = _events(client_as, tenant_a, tenant_a["team_id"])
    assert _item(data, expired) is None and _item(data, old) is None and _item(data, future) is None
    assert _item(data, live) is not None and _item(data, edge) is not None


def test_a_non_member_is_refused(tenant_a, tenant_b, client_as):
    r = client_as(tenant_b).get("/api/journeys/home/events", params={"team_id": str(tenant_a["team_id"])})
    assert r.status_code in (403, 404)


# ── Lanes, counts, order, new since ─────────────────────────────────────────

LANE_OF = {
    "disruption": "supply", "capacity": "supply",
    "policy": "regulation", "tariff": "regulation",
    "supplier_announcement": "producers", "technology": "innovation", "other": "other",
}


def test_lanes_counts_and_order(db, tenant_a, client_as):
    today = _today()
    ids = {t: _signal(db, tenant_a["team_id"], t, f"Event of type {t}", as_of_date=today - timedelta(days=i))
           for i, t in enumerate(LANE_OF)}
    data = _events(client_as, tenant_a, tenant_a["team_id"])
    for t, sid in ids.items():
        assert _item(data, sid)["lane"] == LANE_OF[t]
    assert [ln["key"] for ln in data["lanes"]] == ["supply", "regulation", "producers", "innovation", "other"]
    assert data["lanes"][1]["label"] == "Regulation and tariffs"
    # The counts are the items' lanes, and the total is every item.
    assert data["total"] == len(data["items"]) == sum(data["counts"].values())
    for lane, n in data["counts"].items():
        assert n == sum(1 for it in data["items"] if it["lane"] == lane)
    mine = [it for it in data["items"] if it["id"] in {str(v) for v in ids.values()}]
    assert sum(1 for it in mine if it["lane"] == "supply") == 2
    assert sum(1 for it in mine if it["lane"] == "regulation") == 2
    # Newest first.
    dates = [it["as_of_date"] for it in data["items"]]
    assert dates == sorted(dates, reverse=True)
    assert data["new_since"] is None and data["since"] is None


def test_new_since(db, tenant_a, client_as):
    now = datetime.now(timezone.utc)
    earlier = _signal(db, tenant_a["team_id"], "capacity", "Recorded ten days ago",
                      created_at=now - timedelta(days=10))
    recent = _signal(db, tenant_a["team_id"], "capacity", "Recorded just now")
    data = _events(client_as, tenant_a, tenant_a["team_id"], since=(now - timedelta(days=1)).isoformat())
    assert _item(data, earlier)["is_new"] is False
    assert _item(data, recent)["is_new"] is True
    assert data["new_since"] == sum(1 for it in data["items"] if it["is_new"])
    assert data["new_since"] >= 1
    # A datetime with no zone is read as UTC, not refused.
    naive = (now - timedelta(days=1)).replace(tzinfo=None).isoformat()
    data = _events(client_as, tenant_a, tenant_a["team_id"], since=naive)
    assert _item(data, recent)["is_new"] is True and _item(data, earlier)["is_new"] is False


# ── The new signal types ────────────────────────────────────────────────────

@pytest.mark.parametrize("signal_type", ["tariff", "technology"])
def test_post_signal_accepts_the_new_types(tenant_a, client_as, signal_type):
    r = client_as(tenant_a).post(
        "/api/radar/signals", params={"team_id": str(tenant_a["team_id"])},
        json={"signal_type": signal_type, "headline": f"A {signal_type} event",
              "as_of_date": _today().isoformat()},
    )
    assert r.status_code == 201, r.text
    assert r.json()["signal_type"] == signal_type


def test_post_signal_still_refuses_an_unknown_type(tenant_a, client_as):
    r = client_as(tenant_a).post(
        "/api/radar/signals", params={"team_id": str(tenant_a["team_id"])},
        json={"signal_type": "rumour", "headline": "Not a type", "as_of_date": _today().isoformat()},
    )
    assert r.status_code == 422
