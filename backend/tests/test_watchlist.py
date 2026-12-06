"""Company watchlist (profiles round, Phase C1).

Following Library producers and companies added by name, their events, the
feed (events newest first, plus radar signals on the team suppliers they
are), the link to the team's suppliers and products; tenancy (app layer and
RLS), rights (`suppliers.edit` or `strategy.edit` to write), validation and
duplicates.

Producers, suppliers and companies here are invented names with a random tag.
The one Library product used to test "products it makes that the team buys"
is picked from the loaded catalogue at run time.
"""
from __future__ import annotations

import uuid
from datetime import date, timedelta

import pytest
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError, IntegrityError

from app.database import SessionLocal, bypass_rls_var, current_user_id_var
from app.models.audit_log import AuditLog
from app.models.producer import Producer, ProducerFormula
from app.models.product import Product
from app.models.radar import MarketSignal
from app.models.rbac import Permission, Role, RolePermission, TeamMemberRole
from app.models.supplier import Supplier
from app.models.team import TeamMembership
from app.models.watchlist import EVENT_TYPE_LABELS, KIND_LABELS, WatchedCompany, WatchedCompanyEvent

TABLES = ("watched_companies", "watched_company_events")
URL = "/api/watchlist"


# ── Fixtures and helpers ─────────────────────────────────────────────────────

class _Live:
    """A TestClient whose calls run as they do in the live app: no RLS bypass
    and no user id carried in from the test thread (a read after the commit
    that answers 500 in the live app would pass without it)."""

    def __init__(self, c):
        self._c = c

    def __getattr__(self, name):
        attr = getattr(self._c, name)
        if name not in ("get", "post", "put", "patch", "delete"):
            return attr

        def call(*args, **kwargs):
            bypass, uid = bypass_rls_var.get(), current_user_id_var.get()
            bypass_rls_var.set(False)
            current_user_id_var.set(None)
            try:
                return attr(*args, **kwargs)
            finally:
                bypass_rls_var.set(bypass)
                current_user_id_var.set(uid)
        return call


@pytest.fixture
def client_as(client_as):
    return lambda user: _Live(client_as(user))


@pytest.fixture
def tag():
    return uuid.uuid4().hex[:8]


@pytest.fixture
def lib(db, tag):
    """Two invented companies and one group of makers in the Library's producer table."""
    made = []

    def producer(name, *, bucket=False):
        p = Producer(name=name, normalized_name=name.strip().casefold(), is_bucket=bucket,
                     hq_country="Testland", source="test")
        db.add(p)
        db.flush()
        made.append(p)
        return p

    out = {"maker": producer(f"Zelvaro{tag} Chemicals"),
           "other": producer(f"Tribeck{tag} Industries"),
           "bucket": producer(f"Assorted {tag} makers", bucket=True)}
    db.commit()
    yield out
    bypass_rls_var.set(True)
    ids = [p.id for p in made]
    db.query(Supplier).filter(Supplier.producer_id.in_(ids)).update(
        {"producer_id": None}, synchronize_session=False)
    db.query(WatchedCompany).filter(WatchedCompany.producer_id.in_(ids)).update(
        {"producer_id": None}, synchronize_session=False)
    db.query(Producer).filter(Producer.id.in_(ids)).delete(synchronize_session=False)
    db.commit()


@pytest.fixture
def platform_signals(db):
    """Platform market signals (team_id NULL) made by a test, deleted after it:
    no team cascade reaches them."""
    made: list[uuid.UUID] = []
    yield made
    bypass_rls_var.set(True)
    if made:
        db.query(MarketSignal).filter(MarketSignal.id.in_(made)).delete(synchronize_session=False)
        db.commit()


def _supplier(db, tenant, name, producer_id=None) -> Supplier:
    bypass_rls_var.set(True)
    s = Supplier(team_id=tenant["team_id"], name=name, producer_id=producer_id)
    db.add(s)
    db.commit()
    return s


def _member(db, user_factory, tenant, role="member") -> dict:
    m = user_factory()
    bypass_rls_var.set(True)
    db.add(TeamMembership(user_id=m["user_id"], team_id=tenant["team_id"], role=role))
    db.commit()
    return m


def _custom_role(db, user_factory, tenant, keys) -> dict:
    """A member holding one custom role with exactly these permissions."""
    m = _member(db, user_factory, tenant)
    role = Role(team_id=tenant["team_id"], name=f"Watch-{uuid.uuid4().hex[:6]}")
    db.add(role)
    db.flush()
    for k in keys:
        perm = db.query(Permission).filter(Permission.key == k).one()
        db.add(RolePermission(role_id=role.id, permission_id=perm.id))
    db.add(TeamMemberRole(user_id=m["user_id"], team_id=tenant["team_id"], role_id=role.id))
    db.commit()
    return m


def _q(tenant, **extra):
    return {"team_id": str(tenant["team_id"]), **extra}


def _follow(c, tenant, **body):
    return c.post(URL, params=_q(tenant), json=body)


def _add(c, tenant, **body):
    r = _follow(c, tenant, **body)
    assert r.status_code == 201, r.text
    return r.json()


def _event(c, tenant, company_id, **body):
    body.setdefault("event_date", date.today().isoformat())
    body.setdefault("event_type", "capacity")
    body.setdefault("headline", "Line two restarted")
    return c.post(f"{URL}/{company_id}/events", params=_q(tenant), json=body)


def _record(c, tenant, company_id, **body):
    r = _event(c, tenant, company_id, **body)
    assert r.status_code == 201, r.text
    return r.json()


def _as_user(user_id):
    """A session with RLS on, acting as this user."""
    bypass_rls_var.set(False)
    current_user_id_var.set(str(user_id))
    return SessionLocal()


def _audit(db, entity_id, event=None):
    bypass_rls_var.set(True)
    db.expire_all()
    q = db.query(AuditLog).filter(AuditLog.entity_id == str(entity_id))
    if event:
        q = q.filter(AuditLog.event_type == event)
    return q.all()


# ── Schema ───────────────────────────────────────────────────────────────────

def test_the_two_tables_are_strict_tenant_with_forced_rls(db):
    for table in TABLES:
        flags = db.execute(text("SELECT relrowsecurity, relforcerowsecurity FROM pg_class "
                                "WHERE relname = :t AND relkind = 'r'"), {"t": table}).first()
        assert flags == (True, True), table
        qual, check = db.execute(text(
            "SELECT qual, with_check FROM pg_policies WHERE tablename = :t "
            "AND policyname = 'tenant_isolation'"), {"t": table}).first()
        assert "team_memberships" in qual and "app.bypass_rls" in qual, table
        assert "team_id IS NULL" not in qual, table
        assert check and "team_memberships" in check, table
        nullable = db.execute(text("SELECT is_nullable FROM information_schema.columns "
                                   "WHERE table_name = :t AND column_name = 'team_id'"), {"t": table}).scalar()
        assert nullable == "NO", table


def test_vocabulary(client_as, tenant_a):
    v = client_as(tenant_a).get(f"{URL}/vocabulary").json()
    assert [k["code"] for k in v["kinds"]] == ["producer", "competitor", "startup", "other"]
    assert [t["label"] for t in v["event_types"]] == [
        "New plant", "Capacity change", "Closure", "Merger or acquisition", "Funding",
        "Product or technology", "Regulation", "Other"]
    # Every news-engine type reads as a watchlist type.
    from app.schemas.search_profile import EVENT_TYPES
    assert set(EVENT_TYPES) <= set(v["news_event_types"])
    assert set(v["news_event_types"].values()) <= set(EVENT_TYPE_LABELS)


# ── Companies ────────────────────────────────────────────────────────────────

def test_follow_a_library_producer_and_add_companies_by_name(client_as, tenant_a, db, lib, tag):
    c = client_as(tenant_a)
    followed = _add(c, tenant_a, producer_id=str(lib["maker"].id))
    assert followed["name"] == lib["maker"].name                # the Library's name
    assert followed["kind"] == "producer" and followed["kind_label"] == "Producer"
    assert followed["producer_id"] == str(lib["maker"].id)
    assert followed["events"] == [] and followed["latest_event"] is None
    assert followed["counts"]["events"] == 0
    assert followed["rights"] == {"edit": True}

    startup = _add(c, tenant_a, name=f"  Lumen{tag}  Iron Salts ", kind="startup",
                   website="https://example.com/lumen", notes="Seed round")
    assert startup["name"] == f"Lumen{tag}  Iron Salts"          # trimmed, inner text kept
    assert startup["producer_id"] is None and startup["kind"] == "startup"
    assert startup["website"] == "https://example.com/lumen"
    peer = _add(c, tenant_a, name=f"Peer{tag} Utility", kind="competitor")
    # A Library producer can be followed as a competitor.
    other = _add(c, tenant_a, producer_id=str(lib["other"].id), kind="competitor")
    assert other["kind"] == "competitor"

    listed = c.get(URL, params=_q(tenant_a)).json()
    # Grouped by kind in the vocabulary's order; within a kind, the latest
    # event first, then by name ("Peer…" before "Tribeck…").
    assert [x["id"] for x in listed["companies"]] == [followed["id"], peer["id"], other["id"], startup["id"]]
    assert listed["rights"] == {"edit": True}

    # The Follow control's lookup: that producer's row only, without the enrichment.
    one = c.get(URL, params=_q(tenant_a, producer_id=str(lib["maker"].id))).json()["companies"]
    assert [x["id"] for x in one] == [followed["id"]] and "products" not in one[0]
    assert c.get(URL, params=_q(tenant_a, producer_id=str(uuid.uuid4()))).json()["companies"] == []

    r = c.patch(f"{URL}/{peer['id']}", params=_q(tenant_a), json={"kind": "other", "notes": "Same region"})
    assert r.status_code == 200, r.text
    assert (r.json()["kind"], r.json()["notes"]) == ("other", "Same region")
    r = c.patch(f"{URL}/{peer['id']}", params=_q(tenant_a), json={"notes": None, "website": None})
    assert r.json()["notes"] is None
    assert len(_audit(db, followed["id"], "follow")) == 1


def test_company_validation(client_as, tenant_a, lib, tag):
    c = client_as(tenant_a)
    assert _follow(c, tenant_a).status_code == 422                              # nothing named
    assert _follow(c, tenant_a, name="   ", kind="startup").status_code == 422
    assert _follow(c, tenant_a, name=f"Nokind {tag}").status_code == 422        # by name: kind needed
    assert _follow(c, tenant_a, name=f"X {tag}", kind="supplier").status_code == 422
    assert _follow(c, tenant_a, name=f"X {tag}", kind="startup", website="example.com").status_code == 422
    assert _follow(c, tenant_a, name=f"X {tag}", kind="startup", website="javascript:alert(1)").status_code == 422
    assert _follow(c, tenant_a, name=f"X {tag}", kind="startup", website="https://a b.com").status_code == 422
    assert _follow(c, tenant_a, name="x" * 201, kind="startup").status_code == 422
    assert _follow(c, tenant_a, name=f"X {tag}", kind="startup", colour="red").status_code == 422
    assert _follow(c, tenant_a, producer_id=str(uuid.uuid4())).status_code == 422      # not in the Library
    assert _follow(c, tenant_a, producer_id=str(lib["bucket"].id)).status_code == 422  # a group of makers

    co = _add(c, tenant_a, name=f"Valid {tag}", kind="other")
    patch = lambda **b: c.patch(f"{URL}/{co['id']}", params=_q(tenant_a), json=b)  # noqa: E731
    assert patch(name=None).status_code == 422
    assert patch(name="  ").status_code == 422
    assert patch(kind=None).status_code == 422
    assert patch(kind="bogus").status_code == 422
    assert patch(website="ftp://x.org").status_code == 422
    assert patch(producer_id=str(lib["maker"].id)).status_code == 422   # not editable
    assert c.patch(f"{URL}/{uuid.uuid4()}", params=_q(tenant_a), json={"notes": "x"}).status_code == 404


def test_duplicates_are_refused(client_as, tenant_a, tenant_b, db, lib, tag):
    c = client_as(tenant_a)
    _add(c, tenant_a, producer_id=str(lib["maker"].id))
    r = _follow(c, tenant_a, producer_id=str(lib["maker"].id), kind="competitor")
    assert r.status_code == 409 and lib["maker"].name in r.json()["detail"]
    # The same name, case and spacing aside, is the same company.
    assert _follow(c, tenant_a, name=f"  zelvaro{tag}   CHEMICALS", kind="competitor").status_code == 409

    first = _add(c, tenant_a, name=f"Quillet {tag} Salts", kind="startup")
    assert _follow(c, tenant_a, name=f"quillet {tag} salts", kind="other").status_code == 409
    second = _add(c, tenant_a, name=f"Brenno {tag}", kind="startup")
    r = c.patch(f"{URL}/{second['id']}", params=_q(tenant_a), json={"name": f"QUILLET {tag} SALTS"})
    assert r.status_code == 409
    # Renaming a company to its own name in another case is not a clash.
    r = c.patch(f"{URL}/{first['id']}", params=_q(tenant_a), json={"name": f"Quillet {tag} salts"})
    assert r.status_code == 200, r.text

    # Another team follows the same producer and name freely.
    b = client_as(tenant_b)
    assert _follow(b, tenant_b, producer_id=str(lib["maker"].id)).status_code == 201
    assert _follow(b, tenant_b, name=f"Quillet {tag} Salts", kind="startup").status_code == 201

    # The database refuses a duplicate the API did not see (two clicks at once).
    bypass_rls_var.set(True)
    db.add(WatchedCompany(team_id=tenant_a["team_id"], producer_id=lib["maker"].id,
                          name=f"Other spelling {tag}", name_key=f"other spelling {tag}", kind="producer"))
    with pytest.raises(IntegrityError):
        db.commit()
    db.rollback()
    db.add(WatchedCompany(team_id=tenant_a["team_id"], name="x", name_key=f"brenno {tag}", kind="other"))
    with pytest.raises(IntegrityError):
        db.commit()
    db.rollback()
    db.add(WatchedCompany(team_id=tenant_a["team_id"], name="x", name_key=f"k {tag}", kind="supplier"))
    with pytest.raises(IntegrityError):                       # the CHECK on kind
        db.commit()
    db.rollback()


def test_unfollow_deletes_the_company_and_its_events(client_as, tenant_a, db, tag):
    c = client_as(tenant_a)
    co = _add(c, tenant_a, name=f"Gone {tag}", kind="startup")
    _record(c, tenant_a, co["id"])
    _record(c, tenant_a, co["id"], event_type="funding", headline="Series A")
    r = c.delete(f"{URL}/{co['id']}", params=_q(tenant_a))
    assert r.status_code == 200 and r.json() == {"status": "deleted", "events_deleted": 2}
    bypass_rls_var.set(True)
    db.expire_all()
    assert db.query(WatchedCompany).filter(WatchedCompany.id == co["id"]).count() == 0
    assert db.query(WatchedCompanyEvent).filter(WatchedCompanyEvent.company_id == co["id"]).count() == 0
    rows = _audit(db, co["id"], "unfollow")
    assert len(rows) == 1 and rows[0].previous_value["events"] == 2
    assert c.get(f"{URL}/{co['id']}", params=_q(tenant_a)).status_code == 404


# ── Events ───────────────────────────────────────────────────────────────────

def test_events_record_edit_delete_and_validation(client_as, tenant_a, db, tag):
    c = client_as(tenant_a)
    co = _add(c, tenant_a, name=f"Lumen{tag} Iron Salts (illustrative)", kind="startup")
    today = date.today()
    old = _record(c, tenant_a, co["id"], event_date=(today - timedelta(days=400)).isoformat(),
                  event_type="new_plant", headline="  Pilot   plant opened ")
    assert old["headline"] == "Pilot plant opened" and old["type_label"] == "New plant"
    assert old["source"] == "watchlist" and old["company_name"] == co["name"]
    new = _record(c, tenant_a, co["id"], event_date=(today - timedelta(days=3)).isoformat(),
                  event_type="funding", headline="Seed round", source_url="https://example.com/n/1",
                  notes="Amount not stated")
    assert new["source_url"] == "https://example.com/n/1" and new["created_by"]["id"]

    got = c.get(f"{URL}/{co['id']}", params=_q(tenant_a)).json()
    assert [e["id"] for e in got["events"]] == [new["id"], old["id"]]          # newest first
    assert got["latest_event"]["id"] == new["id"]
    assert got["counts"]["events"] == 2 and got["counts"]["events_12m"] == 1
    assert c.get(f"{URL}/{co['id']}/events", params=_q(tenant_a)).json()["events"][0]["id"] == new["id"]

    post = lambda **b: _event(c, tenant_a, co["id"], **b)  # noqa: E731
    assert post(event_date=(today + timedelta(days=5)).isoformat()).status_code == 422
    assert post(event_date="1850-01-01").status_code == 422
    assert post(event_type="rumour").status_code == 422
    assert post(headline="   ").status_code == 422
    assert post(headline="x" * 301).status_code == 422
    assert post(source_url="www.example.com").status_code == 422
    assert c.post(f"{URL}/{co['id']}/events", params=_q(tenant_a),
                  json={"event_type": "other", "headline": "No date"}).status_code == 422
    assert _event(c, tenant_a, uuid.uuid4()).status_code == 404

    path = f"{URL}/{co['id']}/events/{new['id']}"
    r = c.patch(path, params=_q(tenant_a), json={"event_type": "product_technology", "notes": None})
    assert r.status_code == 200, r.text
    assert (r.json()["event_type"], r.json()["type_label"], r.json()["notes"]) == (
        "product_technology", "Product or technology", None)
    assert c.patch(path, params=_q(tenant_a), json={"headline": None}).status_code == 422
    assert c.patch(path, params=_q(tenant_a), json={"headline": "  "}).status_code == 422
    assert c.patch(path, params=_q(tenant_a), json={"event_date": None}).status_code == 422
    assert c.patch(path, params=_q(tenant_a),
                   json={"event_date": (today + timedelta(days=9)).isoformat()}).status_code == 422
    assert c.patch(f"{URL}/{co['id']}/events/{uuid.uuid4()}", params=_q(tenant_a),
                   json={"notes": "x"}).status_code == 404

    assert c.delete(path, params=_q(tenant_a)).status_code == 200
    got = c.get(f"{URL}/{co['id']}", params=_q(tenant_a)).json()
    assert [e["id"] for e in got["events"]] == [old["id"]]
    assert len(_audit(db, new["id"], "delete")) == 1

    # The CHECK on event_type holds in the database too.
    bypass_rls_var.set(True)
    db.add(WatchedCompanyEvent(team_id=tenant_a["team_id"], company_id=uuid.UUID(co["id"]),
                               event_date=today, event_type="rumour", headline="x"))
    with pytest.raises(IntegrityError):
        db.commit()
    db.rollback()


def test_an_event_belongs_to_its_company(client_as, tenant_a, tag):
    c = client_as(tenant_a)
    one = _add(c, tenant_a, name=f"One {tag}", kind="startup")
    two = _add(c, tenant_a, name=f"Two {tag}", kind="startup")
    ev = _record(c, tenant_a, one["id"])
    assert c.patch(f"{URL}/{two['id']}/events/{ev['id']}", params=_q(tenant_a),
                   json={"notes": "x"}).status_code == 404
    assert c.delete(f"{URL}/{two['id']}/events/{ev['id']}", params=_q(tenant_a)).status_code == 404


# ── Linking: team suppliers, products, radar signals ─────────────────────────

def test_a_followed_producer_shows_the_team_suppliers_it_is(client_as, tenant_a, db, lib, tag):
    """By the Library's own rule (supplier_trust.team_producer_map): a stored
    link, then the producer's own name."""
    c = client_as(tenant_a)
    linked = _supplier(db, tenant_a, f"Our spelling {tag}", producer_id=lib["maker"].id)
    by_name = _supplier(db, tenant_a, lib["other"].name)          # no stored link
    _supplier(db, tenant_a, f"Unrelated {tag}")
    _add(c, tenant_a, producer_id=str(lib["maker"].id))
    _add(c, tenant_a, producer_id=str(lib["other"].id))
    startup = _add(c, tenant_a, name=f"Lumen{tag} (illustrative)", kind="startup")
    rows = {x["name"]: x for x in c.get(URL, params=_q(tenant_a)).json()["companies"]}
    assert rows[lib["maker"].name]["suppliers"] == [{"id": linked.id, "name": linked.name}]
    assert rows[lib["other"].name]["suppliers"] == [{"id": by_name.id, "name": by_name.name}]
    assert rows[startup["name"]]["suppliers"] == [] and rows[startup["name"]]["products"] == []


def test_products_it_makes_that_the_team_buys(client_as, tenant_a, user_factory, db, lib, tag, content_loaded):
    from app.services.intel_reference import get_snapshot
    bypass_rls_var.set(True)
    snap = get_snapshot(db)
    cards = [t for t in snap.templates.values() if t.visible and not t.is_group and t.id is not None]
    bought, not_bought = cards[0], cards[1]
    # The producer makes both cards (one twice, in two regions); the team buys one.
    for code, tid, region in ((bought.code, bought.id, "EU"), (bought.code, bought.id, "NA"),
                              (not_bought.code, not_bought.id, "EU")):
        db.add(ProducerFormula(producer_id=lib["maker"].id, subject_code=code, template_id=tid,
                               region=region, role="producer", counts_toward_floor=True, source="test"))
    db.add(Product(id=uuid.uuid4(), team_id=tenant_a["team_id"], created_by=tenant_a["user_id"],
                   name=f"Our grade {tag}", unit="t", formula_template_id=bought.id))
    db.commit()

    c = client_as(tenant_a)
    _add(c, tenant_a, producer_id=str(lib["maker"].id))
    row = c.get(URL, params=_q(tenant_a)).json()["companies"][0]
    assert [(p["pid"], p["name"]) for p in row["products"]] == [(bought.code, bought.name)]
    assert [tp["name"] for tp in row["products"][0]["team_products"]] == [f"Our grade {tag}"]
    assert row["products"][0]["counted"] is True and row["products"][0]["distributor_only"] is False

    # Someone who may not read the team's products gets the rest.
    reader = _custom_role(db, user_factory, tenant_a, ["suppliers.view"])
    row = client_as(reader).get(URL, params=_q(tenant_a)).json()["companies"][0]
    assert row["products"] == [] and row["counts"]["radar_signals"] is None


def _signal(db, team_id, supplier_id, as_of, headline, signal_type="capacity", **kw):
    bypass_rls_var.set(True)
    s = MarketSignal(team_id=team_id, supplier_id=supplier_id, as_of_date=as_of, headline=headline,
                     signal_type=signal_type, origin="manual", **kw)
    db.add(s)
    db.commit()
    return s


def test_feed_is_newest_first_with_radar_signals_on_linked_suppliers(
        client_as, tenant_a, tenant_b, user_factory, db, lib, tag, platform_signals):
    today = date.today()
    c = client_as(tenant_a)
    ours = _supplier(db, tenant_a, f"Ours {tag}", producer_id=lib["maker"].id)
    unfollowed = _supplier(db, tenant_a, f"Not followed {tag}", producer_id=lib["other"].id)
    theirs = _supplier(db, tenant_b, f"Theirs {tag}", producer_id=lib["maker"].id)
    maker = _add(c, tenant_a, producer_id=str(lib["maker"].id))
    startup = _add(c, tenant_a, name=f"Lumen{tag} (illustrative)", kind="startup")

    e_old = _record(c, tenant_a, startup["id"], event_date=(today - timedelta(days=40)).isoformat(),
                    event_type="funding", headline="Seed round")
    e_same_1 = _record(c, tenant_a, maker["id"], event_date=(today - timedelta(days=10)).isoformat(),
                       event_type="new_plant", headline="Plant announced")
    e_same_2 = _record(c, tenant_a, startup["id"], event_date=(today - timedelta(days=10)).isoformat(),
                       event_type="product_technology", headline="Pilot line")
    e_ancient = _record(c, tenant_a, startup["id"], event_date=(today - timedelta(days=500)).isoformat(),
                        event_type="funding", headline="Grant")

    s_team = _signal(db, tenant_a["team_id"], ours.id, today - timedelta(days=5), f"Turnaround {tag}")
    s_platform = _signal(db, None, ours.id, today - timedelta(days=20), f"Platform {tag}",
                         signal_type="supplier_announcement", source_url="https://example.com/s")
    platform_signals.append(s_platform.id)
    _signal(db, tenant_a["team_id"], unfollowed.id, today - timedelta(days=1), f"Unfollowed {tag}")
    _signal(db, tenant_b["team_id"], theirs.id, today - timedelta(days=1), f"Other team {tag}")
    _signal(db, tenant_a["team_id"], ours.id, today + timedelta(days=30), f"Future {tag}")

    f = c.get(f"{URL}/feed", params=_q(tenant_a)).json()
    got = [(it["source"], it["headline"]) for it in f["items"]]
    assert got == [
        ("radar", f"Turnaround {tag}"),
        ("watchlist", "Pilot line"),             # same date: the later recorded first
        ("watchlist", "Plant announced"),
        ("radar", f"Platform {tag}"),
        ("watchlist", "Seed round"),
        ("watchlist", "Grant"),
    ]
    radar = f["items"][0]
    assert radar["source_label"] == "Radar signal" and radar["company_id"] == maker["id"]
    assert radar["supplier"] == {"id": ours.id, "name": ours.name}
    assert radar["type_label"] == "Capacity change"
    assert f["company_count"] == 2 and f["radar_shown"] is True
    by_type = {t["code"]: t["count"] for t in f["by_type_12m"]}
    assert by_type == {**{k: 0 for k in EVENT_TYPE_LABELS}, "funding": 1, "new_plant": 1, "product_technology": 1}

    assert [it["id"] for it in c.get(f"{URL}/feed", params=_q(tenant_a, limit=2)).json()["items"]] == [
        str(s_team.id), e_same_2["id"]]
    no_radar = c.get(f"{URL}/feed", params=_q(tenant_a, include_radar="false")).json()
    assert [it["id"] for it in no_radar["items"]] == [e_same_2["id"], e_same_1["id"], e_old["id"], e_ancient["id"]]
    assert c.get(f"{URL}/feed", params=_q(tenant_a, limit=0)).status_code == 422

    # The company carries its signals and counts them.
    detail = c.get(f"{URL}/{maker['id']}", params=_q(tenant_a)).json()
    assert [s["headline"] for s in detail["radar_signals"]] == [f"Turnaround {tag}", f"Platform {tag}"]
    assert detail["counts"]["radar_signals"] == 2

    # Without the radar's right (indexes.view), only the recorded events.
    reader = _custom_role(db, user_factory, tenant_a, ["suppliers.view"])
    f = client_as(reader).get(f"{URL}/feed", params=_q(tenant_a)).json()
    assert {it["source"] for it in f["items"]} == {"watchlist"} and f["radar_shown"] is False
    assert client_as(reader).get(f"{URL}/{maker['id']}", params=_q(tenant_a)).json()["radar_signals"] == []

    # The other team's feed holds none of this.
    other = client_as(tenant_b).get(f"{URL}/feed", params=_q(tenant_b)).json()
    assert other["items"] == [] and other["company_count"] == 0


# ── Rights ───────────────────────────────────────────────────────────────────

def _writes(company_id, event_id):
    return [
        ("post", URL, {"name": "Anything", "kind": "startup"}),
        ("patch", f"{URL}/{company_id}", {"notes": "x"}),
        ("delete", f"{URL}/{company_id}", None),
        ("post", f"{URL}/{company_id}/events",
         {"event_date": date.today().isoformat(), "event_type": "other", "headline": "x"}),
        ("patch", f"{URL}/{company_id}/events/{event_id}", {"notes": "x"}),
        ("delete", f"{URL}/{company_id}/events/{event_id}", None),
    ]


def _reads(company_id):
    return [URL, f"{URL}/feed", f"{URL}/{company_id}", f"{URL}/{company_id}/events"]


def _call(c, method, path, params, body):
    kw = {"params": params}
    if body is not None:
        kw["json"] = body
    return getattr(c, method)(path, **kw)


@pytest.mark.parametrize("who", ["member", "viewer_role"])
def test_a_reader_can_read_but_not_write(client_as, tenant_a, user_factory, db, tag, who):
    owner = client_as(tenant_a)
    co = _add(owner, tenant_a, name=f"Read only {tag}", kind="startup")
    ev = _record(owner, tenant_a, co["id"])
    reader = (_member(db, user_factory, tenant_a) if who == "member"
              else _custom_role(db, user_factory, tenant_a, ["suppliers.view", "strategy.view"]))
    c = client_as(reader)
    for path in _reads(co["id"]):
        r = c.get(path, params=_q(tenant_a))
        assert r.status_code == 200, (path, r.text)
    assert c.get(URL, params=_q(tenant_a)).json()["rights"] == {"edit": False}
    for method, path, body in _writes(co["id"], ev["id"]):
        assert _call(c, method, path, _q(tenant_a), body).status_code == 403, (method, path)
    bypass_rls_var.set(True)
    db.expire_all()
    assert db.query(WatchedCompanyEvent).filter(WatchedCompanyEvent.company_id == co["id"]).count() == 1


@pytest.mark.parametrize("right", ["strategy.edit", "suppliers.edit"])
def test_either_edit_right_may_write(client_as, tenant_a, user_factory, db, tag, right):
    """A strategy member follows companies without editing suppliers."""
    m = _custom_role(db, user_factory, tenant_a, ["suppliers.view", right])
    c = client_as(m)
    co = _add(c, tenant_a, name=f"Followed by {right} {tag}", kind="competitor")
    assert co["rights"] == {"edit": True}
    ev = _record(c, tenant_a, co["id"])
    assert c.patch(f"{URL}/{co['id']}/events/{ev['id']}", params=_q(tenant_a),
                   json={"notes": "checked"}).status_code == 200
    assert c.patch(f"{URL}/{co['id']}", params=_q(tenant_a), json={"kind": "other"}).status_code == 200
    assert c.delete(f"{URL}/{co['id']}/events/{ev['id']}", params=_q(tenant_a)).status_code == 200
    assert c.delete(f"{URL}/{co['id']}", params=_q(tenant_a)).status_code == 200


def test_without_suppliers_view_nothing_is_readable(client_as, tenant_a, user_factory, db, tag):
    owner = client_as(tenant_a)
    co = _add(owner, tenant_a, name=f"Hidden {tag}", kind="startup")
    m = _custom_role(db, user_factory, tenant_a, ["strategy.view"])
    c = client_as(m)
    for path in _reads(co["id"]):
        assert c.get(path, params=_q(tenant_a)).status_code == 403, path


# ── Tenancy ──────────────────────────────────────────────────────────────────

def test_another_team_can_neither_read_nor_write(client_as, tenant_a, tenant_b, db, tag):
    a = client_as(tenant_a)
    co = _add(a, tenant_a, name=f"A's company {tag}", kind="startup")
    ev = _record(a, tenant_a, co["id"])
    b = client_as(tenant_b)
    # Naming team A: refused by rights.
    for path in _reads(co["id"]):
        assert b.get(path, params=_q(tenant_a)).status_code == 403, path
    for method, path, body in _writes(co["id"], ev["id"]):
        assert _call(b, method, path, _q(tenant_a), body).status_code == 403, (method, path)
    # Naming their own team with A's ids: not found.
    assert b.get(f"{URL}/{co['id']}", params=_q(tenant_b)).status_code == 404
    assert b.get(f"{URL}/{co['id']}/events", params=_q(tenant_b)).status_code == 404
    for method, path, body in _writes(co["id"], ev["id"])[1:]:
        assert _call(b, method, path, _q(tenant_b), body).status_code == 404, (method, path)
    assert b.get(URL, params=_q(tenant_b)).json()["companies"] == []
    bypass_rls_var.set(True)
    db.expire_all()
    got = db.get(WatchedCompany, uuid.UUID(co["id"]))
    assert got.notes is None and len(got.events) == 1 and got.events[0].notes is None


def test_someone_in_both_teams_cannot_cross_wire_them(client_as, tenant_a, tenant_b, user_factory, db, tag):
    """RLS lets a member of two teams see both; the API still refuses an id
    from one team inside the other."""
    both = _member(db, user_factory, tenant_a, role="admin")
    bypass_rls_var.set(True)
    db.add(TeamMembership(user_id=both["user_id"], team_id=tenant_b["team_id"], role="admin"))
    db.commit()
    c = client_as(both)
    co_a = _add(c, tenant_a, name=f"A side {tag}", kind="startup")
    ev_a = _record(c, tenant_a, co_a["id"])
    assert _event(c, tenant_b, co_a["id"]).status_code == 404
    assert c.patch(f"{URL}/{co_a['id']}", params=_q(tenant_b), json={"notes": "x"}).status_code == 404
    assert c.get(f"{URL}/{co_a['id']}", params=_q(tenant_b)).status_code == 404
    assert c.delete(f"{URL}/{co_a['id']}/events/{ev_a['id']}", params=_q(tenant_b)).status_code == 404
    assert c.get(URL, params=_q(tenant_b)).json()["companies"] == []
    assert c.get(f"{URL}/feed", params=_q(tenant_b)).json()["items"] == []
    # The same name in team B is its own company.
    co_b = _add(c, tenant_b, name=f"A side {tag}", kind="startup")
    assert co_b["id"] != co_a["id"]


def test_rls_hides_and_refuses_other_team_rows(tenant_a, tenant_b, db, tag):
    bypass_rls_var.set(True)
    co = WatchedCompany(team_id=tenant_a["team_id"], created_by=tenant_a["user_id"], name=f"A only {tag}",
                        name_key=f"a only {tag}", kind="startup")
    db.add(co)
    db.flush()
    db.add(WatchedCompanyEvent(team_id=tenant_a["team_id"], company_id=co.id, event_date=date.today(),
                               event_type="other", headline="A event"))
    db.commit()
    co_id = co.id

    s = _as_user(tenant_b["user_id"])
    try:
        assert s.query(WatchedCompany).filter(WatchedCompany.id == co_id).count() == 0
        assert s.query(WatchedCompanyEvent).filter(WatchedCompanyEvent.company_id == co_id).count() == 0
        assert s.query(WatchedCompany).filter(WatchedCompany.id == co_id).update(
            {"notes": "hijack"}, synchronize_session=False) == 0
        assert s.query(WatchedCompanyEvent).filter(WatchedCompanyEvent.company_id == co_id).delete(
            synchronize_session=False) == 0
        s.commit()
        s.add(WatchedCompany(team_id=tenant_a["team_id"], name="planted", name_key=f"planted {tag}",
                             kind="other"))
        with pytest.raises(DBAPIError):
            s.commit()
        s.rollback()
        s.add(WatchedCompanyEvent(team_id=tenant_a["team_id"], company_id=co_id, event_date=date.today(),
                                  event_type="other", headline="planted"))
        with pytest.raises(DBAPIError):
            s.commit()
        s.rollback()
    finally:
        s.close()

    s = _as_user(tenant_a["user_id"])
    try:
        got = s.query(WatchedCompany).filter(WatchedCompany.id == co_id).one()
        assert got.notes is None and len(got.events) == 1
    finally:
        s.close()
        bypass_rls_var.set(True)
