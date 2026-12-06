"""Profiles round (Dec 2026), New sourcing home: the blocks GET
/api/journeys/home/market adds for it (services/journey_home_market.py).

* Products looked up recently: read from the person's prefs
  (`prefs.home.recent`), newest first, one per product, at most eight kept and
  six shown; a pid the Library does not answer is skipped. Makers are named,
  never counted (the Library's house rule).
* Single-source products: a product's suppliers are the distinct suppliers on
  its supply lines (two lines from one supplier are one supplier); a line with
  no supplier counts for none, and a product with no supplier at all is left
  out. Spend is the strategy engine's yearly spend.
* The Market overview's own fields are all still there.

Pids come from the loaded catalogue at run time.
"""
from __future__ import annotations

import uuid
from types import SimpleNamespace

import pytest

from app.models.actual_volume import ActualVolume
from app.models.cost_model import CostModel
from app.models.price_data import ActualPrice
from app.models.product import Product
from app.models.supplier import Supplier
from app.models.user import User
from app.services import journey_home_market as svc

REGION = "Europe"   # app region; its drop code is EU


def _codes(db, n):
    from app.services.intel_catalogue import get_catalogue
    cat = get_catalogue(db)
    codes = [i["pid"] for i in cat.items
             if cat.products[i["pid"]].default_view and cat.products[i["pid"]].combos][:n]
    assert len(codes) == n, "the test database holds too few verified products"
    return cat, codes


def _entry(pid, region="EU", at="2026-12-01T10:00:00Z"):
    return {"pid": pid, "name": f"name of {pid}", "region": region, "at": at}


def _set_prefs(db, user_id, prefs):
    u = db.query(User).filter(User.id == user_id).first()
    u.workspace_prefs = prefs
    db.commit()


# ── Products looked up recently ──────────────────────────────────────────────

def test_recent_lookups_keep_order_drop_repeats_and_malformed_rows_and_cap_at_eight():
    rows = [_entry("A"), "junk", {"name": "no pid"}, {"pid": 7}, _entry("B"), _entry("A", at="older")]
    rows += [_entry(f"P{i}") for i in range(10)]
    out = svc.recent_lookups({"home": {"recent": rows, "focus": "overpay"}})
    assert [r["pid"] for r in out] == ["A", "B", "P0", "P1", "P2", "P3", "P4", "P5"]
    assert len(out) == svc.RECENT_KEEP == 8
    # The newest copy of a repeated pid wins.
    assert out[0]["at"] == "2026-12-01T10:00:00Z"
    assert set(out[0]) == {"pid", "name", "region", "at"}


@pytest.mark.parametrize("prefs", [None, {}, {"home": None}, {"home": {"recent": "x"}}, [1, 2]])
def test_recent_lookups_never_raise_on_odd_prefs(prefs):
    assert svc.recent_lookups(prefs) == []


def test_recent_cards_follow_prefs_order_skip_unknown_pids_and_show_six(db, content_loaded):
    cat, codes = _codes(db, 8)
    unknown = f"NOPE-{uuid.uuid4().hex[:6]}"
    prefs = {"home": {"recent": [_entry(codes[1]), _entry(unknown), _entry(codes[0], region="ZZ")]
                      + [_entry(c) for c in codes[2:]]}}
    user = SimpleNamespace(workspace_prefs=prefs)
    our = {codes[0]: {"product_id": "p", "cost_model_id": "cm"}}
    cards = svc.recent_cards(db, cat, user, our)
    # Unknown skipped; prefs order kept; six shown though eight are kept.
    assert [c["pid"] for c in cards] == [codes[1], codes[0], *codes[2:6]]
    assert len(cards) == svc.RECENT_SHOWN == 6
    first, ours = cards[0], cards[1]
    assert ours["in_portfolio"] is True and ours["cost_model_id"] == "cm"
    assert first["in_portfolio"] is False
    # A region the product has no formula in falls back to its own default.
    assert ours["region"] == cat.products[codes[0]].default_region()
    for c in cards:
        assert isinstance(c["verified_regions"], list)
        assert len(c["makers_here"]) <= svc.NAMES_SHOWN
        # Names and regions, never a count of makers.
        assert not any("count" in k for k in c)
        if c["market"]:
            assert c["market"]["move_3m_dir"] in (None, "up", "down", "flat")


def test_the_home_reads_recent_from_the_callers_prefs(db, content_loaded, tenant_a, client_as):
    _cat, codes = _codes(db, 3)
    _set_prefs(db, tenant_a["user_id"], {"home": {"recent": [_entry(codes[2]), _entry("NOPE-X"),
                                                            _entry(codes[0])]}})
    api = client_as(tenant_a)
    for params in ({}, {"team_id": str(tenant_a["team_id"])}):
        r = api.get("/api/journeys/home/market", params=params)
        assert r.status_code == 200, r.text[:300]
        assert [c["pid"] for c in r.json()["recent"]] == [codes[2], codes[0]]


# ── Single-source products ───────────────────────────────────────────────────

def _verified_eu_card(db, cat):
    """A Library card with a verified maker that states EU, and that maker's
    producer id."""
    from app.services.intel_catalogue import suppliers as maker_rows
    for item in cat.items:
        for row in maker_rows(db, item["pid"]):
            producers = [p for p in row["producers"] if not p["is_bucket"]]
            if (row["evidence"]["code"] == "verified" and "EU" in (row["regions"] or [])
                    and not row["region_uncertain"] and len(producers) == 1):
                return item["pid"], producers[0]["producer_id"]
    pytest.skip("no verified EU maker in the test database")


@pytest.fixture
def portfolio(db, content_loaded, tenant_a):
    """P1: two lines, one supplier (S1, which is the card's verified EU maker),
    linked to a Library card. P2: S1 and S2. P3: S1, S2, S3. P4: one line with
    no supplier. P5: S2 and a line with no supplier."""
    from app.services.intel_catalogue import get_catalogue
    cat = get_catalogue(db)
    code, producer_id = _verified_eu_card(db, cat)
    tid, uid = tenant_a["team_id"], tenant_a["user_id"]
    tag = uuid.uuid4().hex[:6]
    s1 = Supplier(team_id=tid, name=f"P2 home supplier one {tag}", country="DE", producer_id=producer_id)
    s2 = Supplier(team_id=tid, name=f"P2 home supplier two {tag}", country="FR")
    s3 = Supplier(team_id=tid, name=f"P2 home supplier three {tag}", country="NL")
    db.add_all([s1, s2, s3])
    db.flush()
    plan = {"P1": [s1, s1], "P2": [s1, s2], "P3": [s1, s2, s3], "P4": [None], "P5": [s2, None]}
    products, models = {}, {}
    for name, sups in plan.items():
        p = Product(id=uuid.uuid4(), team_id=tid, created_by=uid, name=f"{name} {tag}", unit="t",
                    formula_template_id=cat.products[code].id if name == "P1" else None)
        db.add(p)
        db.flush()
        products[name] = p
        models[name] = []
        for s in sups:
            cm = CostModel(id=uuid.uuid4(), team_id=tid, product_id=p.id,
                           supplier_id=s.id if s else None, created_by=uid,
                           region=REGION, currency="EUR", destination_country="DE")
            db.add(cm)
            models[name].append(cm)
    db.flush()
    # P1: each line 100 EUR/t, 10 t a quarter over four quarters = 4,000 a line.
    for cm in models["P1"]:
        for y, q in [(2025, 3), (2025, 4), (2026, 1), (2026, 2)]:
            db.add(ActualPrice(cost_model_id=cm.id, uploaded_by=uid, year=y, quarter=q, price=100))
            db.add(ActualVolume(cost_model_id=cm.id, uploaded_by=uid, year=y, quarter=q, volume=10, unit="t"))
    db.commit()
    return {"code": code, "producer_id": producer_id, "tag": tag, "s1": s1, "s2": s2}


def _team(client_as, tenant_a):
    r = client_as(tenant_a).get("/api/journeys/home/market", params={"team_id": str(tenant_a["team_id"])})
    assert r.status_code == 200, r.text[:300]
    return r.json()["team"]


def test_single_source_counts_distinct_suppliers_not_lines(portfolio, tenant_a, client_as):
    team = _team(client_as, tenant_a)
    tag = portfolio["tag"]
    single = {r["name"]: r for r in team["single_source"]}
    # P1 (two lines, one supplier) and P5 (one supplier plus a line with none).
    assert set(single) == {f"P1 {tag}", f"P5 {tag}"}
    p1 = single[f"P1 {tag}"]
    assert p1["line_count"] == 2 and p1["supplier"] == portfolio["s1"].name
    assert p1["region"] == "EU"
    assert single[f"P5 {tag}"]["supplier"] == portfolio["s2"].name
    # P4 has no supplier on any line: in no bucket.
    spread = {b["key"]: b for b in team["supplier_spread"]}
    assert [b["key"] for b in team["supplier_spread"]] == ["one", "two", "three_plus"]
    assert (spread["one"]["products"], spread["two"]["products"], spread["three_plus"]["products"]) == (2, 1, 1)


def test_single_source_spend_is_the_last_four_quarters(portfolio, tenant_a, client_as):
    team = _team(client_as, tenant_a)
    tag = portfolio["tag"]
    single = {r["name"]: r for r in team["single_source"]}
    assert team["spend_currency"] == "EUR"
    assert single[f"P1 {tag}"]["spend"] == pytest.approx(8000)
    assert single[f"P5 {tag}"]["spend"] is None          # no volume on record
    # Highest spend first; the bucket adds its products' spend.
    assert team["single_source"][0]["name"] == f"P1 {tag}"
    spread = {b["key"]: b for b in team["supplier_spread"]}
    assert spread["one"]["spend"] == pytest.approx(8000)
    assert spread["two"]["spend"] == 0 and spread["three_plus"]["spend"] == 0


def test_single_source_alternatives_are_verified_makers_other_than_the_supplier(
        db, portfolio, tenant_a, client_as):
    team = _team(client_as, tenant_a)
    tag = portfolio["tag"]
    single = {r["name"]: r for r in team["single_source"]}
    p1, p5 = single[f"P1 {tag}"], single[f"P5 {tag}"]
    assert p5["alternatives"] is None                    # no Library product
    assert p1["pid"] == portfolio["code"]
    alts = p1["alternatives"]
    assert isinstance(alts, list) and len(alts) <= svc.NAMES_SHOWN
    makers = svc._verified_makers(db, portfolio["code"])
    allowed = {m["name"] for m in makers
               if portfolio["producer_id"] not in m["producer_ids"] and svc._makes_in(m, "EU")}
    theirs = {m["name"] for m in makers if portfolio["producer_id"] in m["producer_ids"]}
    assert {a["name"] for a in alts} <= allowed
    assert bool(alts) == bool(allowed)                   # "none found yet" only when there is none
    assert theirs and not {a["name"] for a in alts} & theirs   # the supplier itself is no alternative
    assert all(set(a) <= {"name", "region_uncertain", "ours"} for a in alts)
    assert "EU" not in p1["alternatives_elsewhere"]


# ── The Market overview's fields are unchanged ───────────────────────────────

MARKET_TOP = {"library", "team", "my_actions", "today"}
MARKET_LIBRARY = {"data_month", "data_month_label", "base", "counts", "families", "movers"}
MARKET_TEAM = {"id", "name", "role", "can", "can_track", "our_pids", "markets", "index_moves",
               "reports", "makers_to_know", "untracked_products", "notes", "tracked_count"}


def test_the_market_overview_fields_are_all_still_served(portfolio, tenant_a, client_as):
    r = client_as(tenant_a).get("/api/journeys/home/market", params={"team_id": str(tenant_a["team_id"])})
    body = r.json()
    assert MARKET_TOP <= set(body)
    assert MARKET_LIBRARY <= set(body["library"])
    assert {"up", "down", "window"} <= set(body["library"]["movers"])
    assert MARKET_TEAM <= set(body["team"])
    # P1 is linked to a Library card: it is a followed product, as before.
    assert portfolio["code"] in body["team"]["our_pids"]
    assert body["team"]["tracked_count"] == 1 and body["team"]["untracked_products"] == 4
    # Without a team: the Library block, no team block.
    alone = client_as(tenant_a).get("/api/journeys/home/market").json()
    assert MARKET_TOP <= set(alone) and alone["team"] is None


def test_a_role_without_products_sees_empty_sourcing_blocks(db, content_loaded, tenant_a):
    from app.services.intel_catalogue import get_catalogue
    team = {"id": str(tenant_a["team_id"]), "name": "t", "role": "member", "can_track": False,
            "can": {k: False for k in ("products.view", "products.edit", "cost_models.view",
                                       "cost_models.edit", "costing.view", "suppliers.view",
                                       "suppliers.edit", "prices.view", "prices.edit", "volumes.view",
                                       "strategy.view", "strategy.edit")}}
    out = svc._team_block(db, get_catalogue(db), team)
    assert out["single_source"] == [] and out["supplier_spread"] == [] and out["spend_currency"] is None
