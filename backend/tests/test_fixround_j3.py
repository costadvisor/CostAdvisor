"""J3 fix round (journeys build, Nov 2026): "Understand a market, then make it ours".

* Search answers most relevant first: the J3 home search and the /start
  type-ahead both read GET /api/intel/products?q=, and "methanol" (the home's
  own example) must open Methanol, not the 13th of 28 matches. The catalogue
  grid sends `sort=family` and keeps its family order.
* A team supplier named exactly like a producer's canonical name is that
  producer, even when the alias table only spells it longer ("Methanex" vs
  "Methanex Corporation"), so the maker Track it picked reads "our supplier".
"""
from __future__ import annotations

import uuid

import pytest
from sqlalchemy import text

from app.database import bypass_rls_var
from app.models.supplier import Supplier
from app.services.producers import get_or_create_producer, upsert_alias
from app.services.supplier_trust import team_producer_map


@pytest.fixture
def api(content_loaded, tenant_a, client_as):
    return client_as(tenant_a)


def _search(api, q, **params):
    r = api.get("/api/intel/products", params={"q": q, **params})
    assert r.status_code == 200, r.text[:300]
    return r.json()


# ── Search relevance ─────────────────────────────────────────────────────────

def test_methanol_finds_methanol_first(api):
    body = _search(api, "methanol", limit=8)
    assert body["total"] > 1, "the search should match more than the chemical itself"
    assert body["items"][0]["name"].casefold() == "methanol"


@pytest.mark.parametrize("q", ["caustic soda", "hydrochloric acid"])
def test_a_name_that_starts_with_the_search_beats_one_that_only_mentions_it(api, q):
    items = _search(api, q)["items"]
    names = [i["name"].casefold() for i in items]
    starts = [n.startswith(q) for n in names]
    assert any(starts), f"no card is named {q!r}"
    # Every card named "<q> …" comes before any card that only mentions it.
    assert starts == sorted(starts, reverse=True)
    # Among those, the shortest name first (the plain grade, not a niche one
    # whose long full name repeats the search).
    first = [n for n, s in zip(names, starts) if s]
    assert first == sorted(first, key=len)


def test_the_grid_keeps_the_catalogue_order_with_sort_family(api):
    ranked = _search(api, "methanol")["items"]
    grid = _search(api, "methanol", sort="family")["items"]
    assert {i["pid"] for i in ranked} == {i["pid"] for i in grid}
    families = [(i["family"] or {}).get("name") or "" for i in grid]
    # Family groups are contiguous in the grid's order.
    seen, last = set(), None
    for f in families:
        if f != last:
            assert f not in seen, f"family {f!r} split into two groups"
            seen.add(f)
            last = f


def test_an_unknown_sort_is_refused(api):
    r = api.get("/api/intel/products", params={"q": "methanol", "sort": "price"})
    assert r.status_code == 422


# ── Our supplier: a canonical name match ─────────────────────────────────────

def _supplier(db, team_id, name) -> Supplier:
    s = Supplier(team_id=team_id, name=name)
    db.add(s)
    db.commit()
    return s


def _drop(db, supplier_ids=(), producer_ids=()):
    bypass_rls_var.set(True)
    for sid in supplier_ids:
        db.execute(text("DELETE FROM suppliers WHERE id = :i"), {"i": sid})
    for pid in producer_ids:
        db.execute(text("DELETE FROM producer_aliases WHERE producer_id = :i"), {"i": str(pid)})
        db.execute(text("DELETE FROM producers WHERE id = :i"), {"i": str(pid)})
    db.commit()


def test_a_supplier_spelled_as_the_canonical_name_is_that_producer(db, tenant_a):
    """The alias table holds only the long spelling; the team typed the short,
    canonical one. Matched exactly, case and spaces aside, and nothing minted."""
    name = f"Methanex-{uuid.uuid4().hex[:6]}"
    pr, _ = get_or_create_producer(db, name, source="test")
    upsert_alias(db, pr, f"{name} Corporation", source="test")
    db.commit()
    short = _supplier(db, tenant_a["team_id"], f"  {name.upper()} ")
    long = _supplier(db, tenant_a["team_id"], f"{name} Corporation")
    both = _supplier(db, tenant_a["team_id"], f"{name} / Someone Else")
    try:
        from app.models.producer import Producer
        before = db.query(Producer).count()
        pmap = team_producer_map(db, tenant_a["team_id"])
        assert pmap.get(short.id) == pr.id
        assert pmap.get(long.id) == pr.id
        assert both.id not in pmap, "a name asserting two companies is never attributed"
        assert db.query(Producer).count() == before, "the map must not mint producers"
    finally:
        _drop(db, supplier_ids=[short.id, long.id, both.id], producer_ids=[pr.id])


def test_the_workspace_tags_the_supplier_track_it_made(db, api, tenant_a):
    """The success moment: right after Track it adds the maker under its short
    name, the chemical's /workspace lists it among our producers."""
    from app.services.intel_catalogue import get_catalogue
    cat = get_catalogue(db)
    # A listed card with a counted maker (canonical producer names).
    pick = next(((i["pid"], name) for i in cat.items
                 for name in sorted(cat.suppliers_of.get(i["pid"], ())) if " / " not in name), None)
    assert pick, "the loaded catalogue names no maker"
    code, producer_name = pick
    s = _supplier(db, tenant_a["team_id"], producer_name.upper())
    try:
        r = api.get(f"/api/intel/products/{code}/workspace", params={"team_id": str(tenant_a["team_id"])})
        assert r.status_code == 200, r.text[:300]
        body = r.json()
        assert any(sup["id"] == s.id and sup["producer_id"] for sup in body["team_suppliers"])
        assert any(producer_name.upper() in names for names in body["our_producers"].values())
    finally:
        _drop(db, supplier_ids=[s.id])


# ── Your actions on the J3 home, and the member's way on ─────────────────────

def _action(db, team_id, assignee, slug, title, status="Not started", due=None):
    from app.models.strategy import StrategyAction
    a = StrategyAction(team_id=team_id, playbook_slug=slug, title=title, status=status,
                       assignee_user_id=assignee, due_date=due, pct_complete=0)
    db.add(a)
    db.commit()
    return a


def _a_playbook(db) -> str:
    from app.models.strategy import Playbook
    slug = db.query(Playbook.slug).order_by(Playbook.slug).limit(1).scalar()
    assert slug, "the test database holds no playbook"
    return slug


def test_the_market_home_lists_my_open_actions_overdue_first(db, content_loaded, tenant_a, client_as):
    from datetime import date, timedelta
    slug = _a_playbook(db)
    tid, uid = tenant_a["team_id"], tenant_a["user_id"]
    later = _action(db, tid, uid, slug, "Ask for a quote", due=date.today() + timedelta(days=6))
    late = _action(db, tid, uid, slug, "Chase the late quote", status="In progress",
                   due=date.today() - timedelta(days=3))
    done = _action(db, tid, uid, slug, "Already done", status="Done")
    other = _action(db, tid, None, slug, "Nobody's")
    try:
        r = client_as(tenant_a).get("/api/journeys/home/market", params={"team_id": str(tid)})
        assert r.status_code == 200, r.text[:300]
        mine = r.json()["my_actions"]
        assert [a["title"] for a in mine] == ["Chase the late quote", "Ask for a quote"]
        assert mine[0]["overdue"] is True
        assert all(a["open"] and a["open"]["href"] for a in mine)
        assert mine[0]["category"]["slug"] == slug
    finally:
        bypass_rls_var.set(True)
        for a in (later, late, done, other):
            db.execute(text("DELETE FROM strategy_actions WHERE id = :i"), {"i": str(a.id)})
        db.commit()


def test_a_member_learns_who_can_track_and_sees_the_open_actions(db, api, tenant_a, tenant_b, client_as):
    from app.models.team import TeamMembership
    from app.services.intel_catalogue import get_catalogue
    slug = _a_playbook(db)
    tid = tenant_a["team_id"]
    db.add(TeamMembership(user_id=tenant_b["user_id"], team_id=tid, role="member"))
    db.commit()
    act = _action(db, tid, tenant_b["user_id"], slug, "Check the makers")
    code = next(iter(get_catalogue(db).products))
    try:
        r = client_as(tenant_b).get(f"/api/intel/products/{code}/workspace", params={"team_id": str(tid)})
        assert r.status_code == 200, r.text[:300]
        body = r.json()
        assert body["team"]["can_track"] is False
        assert [t["role"] for t in body["team"]["trackers"]] == ["owner"]
        assert body["open_actions"][0]["title"] == "Check the makers"
        assert body["open_actions"][0]["mine"] is True
        # The owner may track: no trackers list is sent.
        owner = api.get(f"/api/intel/products/{code}/workspace", params={"team_id": str(tid)}).json()
        assert owner["team"]["can_track"] is True and "trackers" not in owner["team"]
    finally:
        bypass_rls_var.set(True)
        db.execute(text("DELETE FROM strategy_actions WHERE id = :i"), {"i": str(act.id)})
        db.execute(text("DELETE FROM team_memberships WHERE team_id = :t AND user_id = :u"),
                   {"t": str(tid), "u": str(tenant_b["user_id"])})
        db.commit()


def test_a_bucket_is_never_matched_by_its_canonical_name(db, tenant_a):
    name = f"Various makers-{uuid.uuid4().hex[:6]}"
    pr, _ = get_or_create_producer(db, name, source="test")
    pr.is_bucket = True
    db.commit()
    s = _supplier(db, tenant_a["team_id"], name)
    try:
        assert s.id not in team_producer_map(db, tenant_a["team_id"])
    finally:
        _drop(db, supplier_ids=[s.id], producer_ids=[pr.id])
