"""Strategic options across the portfolio: GET /api/strategy/options (profiles
round, Dec 2026, C2).

What is pinned:

* per started category, the levers the team worked on (a saved team value,
  actions, or a custom lever) and no others, each with the status, applies,
  impact and ease the Opportunities tab shows, and "chosen" by the journeys
  build's one rule (Approved or Actioned by the team, or actions);
* open and overdue actions per lever and per category (overdue = due before
  today and not Done);
* the summary: counts by status, chosen, the top chosen levers by impact;
* rights: no `strategy.view` -> 403 (also for another team's member); no
  `costing.view` -> every money field is null;
* another team's categories, scores and custom levers never appear;
* no new numbers: on a seeded demo buyer, spend, savings potential, chosen
  and action counts per category equal the Portfolio overview's.

Expected lever values are read from `playbook_levers` at run time; nothing
here repeats a lever's text or a figure from the content drop.
"""
from __future__ import annotations

import uuid
from datetime import date, timedelta

import pytest

from app.models.rbac import Permission, Role, RolePermission, TeamMemberRole
from app.models.strategy import LEVER_STATUSES, Playbook, PlaybookLever
from app.models.team import TeamMembership
from app.models.user import User
from app.services import strategy as svc

pytestmark = pytest.mark.usefixtures("content_loaded")

SLUG_A = "coagulants"


def _url(path: str, team_id) -> str:
    sep = "&" if "?" in path else "?"
    return f"/api/strategy{path}{sep}team_id={team_id}"


def _second_slug(db) -> str:
    """A second published playbook with levers (read at run time)."""
    for (slug,) in db.query(Playbook.slug).filter(Playbook.slug != SLUG_A).order_by(Playbook.slug):
        pb = db.get(Playbook, slug)
        has_levers = db.query(PlaybookLever.id).filter(PlaybookLever.playbook_slug == slug).first()
        if has_levers and not svc.playbook_unpublished(db, pb):
            return slug
    pytest.fail("no second published playbook with levers: rebuild the test database")


def _levers(db, slug: str, n: int) -> list[PlaybookLever]:
    rows = db.query(PlaybookLever).filter(PlaybookLever.playbook_slug == slug).order_by(
        PlaybookLever.sort_order, PlaybookLever.id).limit(n).all()
    assert len(rows) == n, f"{slug} has fewer than {n} levers"
    return rows


def _options(client, team_id) -> dict:
    r = client.get(_url("/options", team_id))
    assert r.status_code == 200, r.text[:300]
    return r.json()


def _cat(payload: dict, slug: str) -> dict:
    return next(c for c in payload["categories"] if c["slug"] == slug)


@pytest.fixture
def seeded(client_as, tenant_a, db):
    """Team A starts two categories and works on some levers through the
    Strategy API; one lever in A is left untouched."""
    c, team = client_as(tenant_a), tenant_a["team_id"]
    slug_b = _second_slug(db)
    for slug in (SLUG_A, slug_b):
        assert c.post(_url(f"/categories/{slug}/adopt", team)).status_code == 200
    l1, l2, l3, l4, l5 = _levers(db, SLUG_A, 5)
    (l6,) = _levers(db, slug_b, 1)
    today = date.today()

    def put(lever, body):
        r = c.put(_url(f"/levers/{lever.id}", team), json=body)
        assert r.status_code == 200, r.text[:300]

    def action(slug, due, status, **link):
        body = {"title": f"Action {uuid.uuid4().hex[:6]}", "due_date": due.isoformat(),
                "status": status, **link}
        r = c.post(_url(f"/categories/{slug}/actions", team), json=body)
        assert r.status_code == 201, r.text[:300]

    put(l1, {"status": "Approved", "ease": 5, "savings_score": 4})   # chosen
    put(l2, {"status": "Under evaluation"})                          # later
    put(l3, {"applies": False})                                      # no
    action(SLUG_A, today - timedelta(days=10), "In progress", lever_id=l4.id)   # chosen by action, overdue
    action(SLUG_A, today + timedelta(days=5), "Not started", lever_id=l1.id)    # open
    action(SLUG_A, today - timedelta(days=20), "Done", lever_id=l1.id)          # done: never overdue
    action(SLUG_A, today - timedelta(days=3), "Blocked")                         # no lever, overdue
    put(l6, {"status": "Rejected"})
    r = c.post(_url(f"/categories/{slug_b}/levers", team), json={
        "gemstone": "PC", "title": "Test custom option", "applies": True,
        "ease": 2, "savings_score": 5, "status": "Approved"})
    assert r.status_code == 201, r.text[:300]
    return {"slug_b": slug_b, "levers": (l1, l2, l3, l4, l5, l6),
            "custom_id": r.json()["custom_lever_id"]}


# ── Options per category ─────────────────────────────────────────────────────

def test_only_the_levers_the_team_worked_on_are_listed(client_as, tenant_a, seeded):
    l1, l2, l3, l4, l5, l6 = seeded["levers"]
    out = _options(client_as(tenant_a), tenant_a["team_id"])

    assert {c["slug"] for c in out["categories"]} == {SLUG_A, seeded["slug_b"]}
    a = _cat(out, SLUG_A)
    assert {r["key"] for r in a["levers"]} == {f"a{l.id}" for l in (l1, l2, l3, l4)}
    assert f"a{l5.id}" not in {r["key"] for c in out["categories"] for r in c["levers"]}
    assert a["listed"] == 4 and a["chosen"] == 2
    assert a["lever_count"] > a["listed"]          # the playbook's untouched levers stay out
    assert all(r["category_slug"] == SLUG_A for r in a["levers"])

    b = _cat(out, seeded["slug_b"])
    assert {r["key"] for r in b["levers"]} == {f"a{l6.id}", f"c{seeded['custom_id']}"}
    assert b["chosen"] == 1


def test_status_impact_and_ease_are_the_team_values_else_the_playbooks(client_as, tenant_a, seeded):
    l1, l2, l3, l4, _l5, l6 = seeded["levers"]
    rows = {r["key"]: r for c in _options(client_as(tenant_a), tenant_a["team_id"])["categories"]
            for r in c["levers"]}

    r1 = rows[f"a{l1.id}"]
    assert (r1["status"], r1["impact"], r1["ease"], r1["chosen"], r1["plotted"]) == \
        ("Approved", 4, 5, True, True)
    assert r1["lever_id"] == l1.id and r1["custom_lever_id"] is None and r1["code"] == l1.lever_code

    r2 = rows[f"a{l2.id}"]
    assert (r2["status"], r2["impact"], r2["ease"]) == \
        ("Under evaluation", l2.savings_score, l2.default_ease)
    assert (r2["decision"], r2["chosen"]) == ("later", False)

    r3 = rows[f"a{l3.id}"]
    assert (r3["applies"], r3["decision"], r3["chosen"], r3["plotted"]) == (False, "no", False, False)
    assert r3["status"] == l3.default_status

    r4 = rows[f"a{l4.id}"]                         # no saved value: chosen by its action
    assert (r4["status"], r4["impact"], r4["ease"]) == (l4.default_status, l4.savings_score, l4.default_ease)
    assert (r4["decision"], r4["chosen"]) == ("yes", True)

    r6 = rows[f"a{l6.id}"]
    assert (r6["status"], r6["chosen"]) == ("Rejected", False)

    rc = rows[f"c{seeded['custom_id']}"]
    assert (rc["custom"], rc["status"], rc["impact"], rc["ease"], rc["chosen"]) == \
        (True, "Approved", 5, 2, True)
    assert rc["lever_id"] is None


def test_open_and_overdue_actions_per_lever_and_per_category(client_as, tenant_a, seeded):
    l1, l2, _l3, l4, _l5, _l6 = seeded["levers"]
    out = _options(client_as(tenant_a), tenant_a["team_id"])
    a = _cat(out, SLUG_A)
    rows = {r["key"]: r for r in a["levers"]}

    assert rows[f"a{l1.id}"]["actions"] == {"total": 2, "open": 1, "overdue": 0}
    assert rows[f"a{l4.id}"]["actions"] == {"total": 1, "open": 1, "overdue": 1}
    assert rows[f"a{l2.id}"]["actions"] == {"total": 0, "open": 0, "overdue": 0}
    # The category counts its action with no lever too; Done is not open.
    assert (a["actions_open"], a["actions_overdue"]) == (3, 2)
    assert (_cat(out, seeded["slug_b"])["actions_open"], _cat(out, seeded["slug_b"])["actions_overdue"]) == (0, 0)
    assert (out["summary"]["actions_open"], out["summary"]["actions_overdue"]) == (3, 2)


def test_summary_counts_by_status_and_top_chosen_by_impact(client_as, tenant_a, seeded):
    l1, l2, l3, l4, _l5, l6 = seeded["levers"]
    out = _options(client_as(tenant_a), tenant_a["team_id"])
    s = out["summary"]

    assert (s["categories"], s["levers"], s["chosen"]) == (2, 6, 3)
    expected = {st: 0 for st in LEVER_STATUSES}
    for st in ("Approved", "Under evaluation", l3.default_status, l4.default_status,
               "Rejected", "Approved"):
        expected[st] += 1
    assert {x["status"]: x["count"] for x in s["by_status"]} == expected
    assert [x["status"] for x in s["by_status"]][:len(LEVER_STATUSES)] == list(LEVER_STATUSES)
    # Each category's counts add up to its listed levers.
    for c in out["categories"]:
        assert sum(x["count"] for x in c["by_status"]) == c["listed"]

    # Chosen only, highest impact first, then ease.
    top = s["top_chosen"]
    assert {t["key"] for t in top} == {f"c{seeded['custom_id']}", f"a{l1.id}", f"a{l4.id}"}
    assert top[0]["key"] == f"c{seeded['custom_id']}"            # impact 5, the only one
    scores = [(t["impact"] or 0, t["ease"] or 0) for t in top]
    assert scores == sorted(scores, reverse=True)
    assert all(t["chosen"] and t["category_name"] for t in top)


def test_a_team_with_no_started_category_has_no_options(client_as, tenant_a):
    out = _options(client_as(tenant_a), tenant_a["team_id"])
    assert out["categories"] == []
    assert out["summary"]["levers"] == 0 and out["summary"]["top_chosen"] == []


# ── Rights ───────────────────────────────────────────────────────────────────

def _member_with(user_factory, tenant_a, db, keys: list[str]) -> dict:
    """A member of team A whose one custom role holds exactly `keys`."""
    m = user_factory()
    db.add(TeamMembership(user_id=m["user_id"], team_id=tenant_a["team_id"], role="member"))
    role = Role(team_id=tenant_a["team_id"], name=f"C2-{uuid.uuid4().hex[:6]}")
    db.add(role)
    db.flush()
    for key in keys:
        perm = db.query(Permission).filter(Permission.key == key).one()
        db.add(RolePermission(role_id=role.id, permission_id=perm.id))
    db.add(TeamMemberRole(user_id=m["user_id"], team_id=tenant_a["team_id"], role_id=role.id))
    db.commit()
    return m


def test_owner_sees_money(client_as, tenant_a, seeded):
    out = _options(client_as(tenant_a), tenant_a["team_id"])
    assert out["money"] is True and out["currency"]
    for c in out["categories"]:
        assert c["spend"] == 0 and c["above_per_year"] == 0      # team A buys nothing


def test_without_strategy_view_the_answer_is_403(client_as, user_factory, tenant_a, tenant_b, db, seeded):
    assert client_as(tenant_b).get(_url("/options", tenant_a["team_id"])).status_code == 403
    m = _member_with(user_factory, tenant_a, db, ["costing.view"])
    assert client_as(m).get(_url("/options", tenant_a["team_id"])).status_code == 403


def test_without_costing_view_there_is_no_money(client_as, user_factory, tenant_a, db, seeded):
    m = _member_with(user_factory, tenant_a, db, ["strategy.view"])
    out = _options(client_as(m), tenant_a["team_id"])

    assert out["money"] is False and out["currency"] is None
    assert len(out["categories"]) == 2
    for c in out["categories"]:
        assert c["spend"] is None and c["above_per_year"] is None and c["gap_pct"] is None
        assert all(r["savings_value"] is None for r in c["levers"])
    # The options themselves are the same as the owner's.
    owner = _options(client_as(tenant_a), tenant_a["team_id"])
    assert out["summary"]["by_status"] == owner["summary"]["by_status"]
    assert out["can_edit"] is False


def test_another_teams_categories_never_appear(client_as, tenant_a, tenant_b, db, seeded):
    _l1, _l2, _l3, _l4, l5, _l6 = seeded["levers"]
    cb, team_b = client_as(tenant_b), tenant_b["team_id"]
    assert cb.post(_url(f"/categories/{SLUG_A}/adopt", team_b)).status_code == 200
    assert cb.put(_url(f"/levers/{l5.id}", team_b), json={"status": "Approved"}).status_code == 200
    r = cb.post(_url(f"/categories/{SLUG_A}/levers", team_b), json={
        "gemstone": "VC", "title": "Team B option", "ease": 3, "savings_score": 3})
    assert r.status_code == 201
    b_custom = r.json()["custom_lever_id"]

    a = _options(client_as(tenant_a), tenant_a["team_id"])
    keys_a = {r["key"] for c in a["categories"] for r in c["levers"]}
    assert f"a{l5.id}" not in keys_a and f"c{b_custom}" not in keys_a
    assert _cat(a, SLUG_A)["listed"] == 4

    b = _options(cb, team_b)
    assert [c["slug"] for c in b["categories"]] == [SLUG_A]
    assert {r["key"] for r in b["categories"][0]["levers"]} == {f"a{l5.id}", f"c{b_custom}"}
    assert b["summary"]["actions_open"] == 0


# ── No new numbers: the Portfolio overview's figures ─────────────────────────

@pytest.fixture
def demo(db, user_factory):
    """A throwaway demo buyer, seeded in an open transaction and rolled back
    (as tests/test_profile_p3_home.py does)."""
    from app.services import demo_buyer
    from app.services.drop.report import LoadReport
    owner = user_factory()
    email = db.query(User).filter(User.id == owner["user_id"]).one().email
    run = uuid.uuid4().hex[:10]
    colleagues = tuple(
        demo_buyer.Colleague(c.key, f"{c.key}-{run}@aquaverde.example", c.display_name,
                             c.membership_role, c.title)
        for c in demo_buyer.COLLEAGUES)
    config = demo_buyer.DemoBuyerConfig(
        team_name=f"Aquaverde C2 {run} (demo)", owner_email=email, colleagues=colleagues,
        google_id_prefix=f"demo-c2-{run}-")
    try:
        result = demo_buyer.seed(db, LoadReport(title="test"), config)
        db.expire_all()
        user = db.query(User).filter(User.id == result.owner_id).one()
        yield user, result.team_id
    finally:
        db.rollback()


def test_money_and_counts_are_the_portfolio_overviews(db, demo):
    from app.services import journey_home_category as jhc
    from app.services import strategy_options
    user, team_id = demo

    out = strategy_options.build(db, user, team_id)
    home = jhc.build(db, user, team_id, dashboard=False)
    overview = {r["slug"]: r for r in home["overpay"]["categories"]}

    assert out["categories"], "the demo buyer has started categories"
    assert out["summary"]["chosen"] > 0
    compared = 0
    for c in out["categories"]:
        assert c["chosen"] == sum(1 for r in c["levers"] if r["decision"] == "yes")
        if c["slug"] not in overview:
            continue                                  # no spend: not in the ranking
        o = overview[c["slug"]]
        compared += 1
        assert c["spend"] == pytest.approx(o["spend"], abs=0.01)
        assert c["above_per_year"] == pytest.approx(o["above_per_year"], abs=0.01)
        assert c["chosen"] == o["chosen_levers"]
        assert (c["actions_open"], c["actions_overdue"]) == (o["actions_open"], o["actions_overdue"])
    assert compared > 0
    assert out["currency"] == home["currency"]
