"""New sourcing (profiles round, Phase B): sourcing requests.

Requests, invites, quotes on a delivered basis, decisions and award shares,
the prefill from the team's should-cost, the home's summary; tenancy (app
layer and RLS), rights, and the audit trail.

Producers and suppliers here are invented names with a random tag. The one
Library product used by the prefill test is picked from the loaded catalogue
at run time.
"""
from __future__ import annotations

import uuid
from datetime import date, timedelta

import pytest
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError

from app.database import SessionLocal, bypass_rls_var, current_user_id_var
from app.models.audit_log import AuditLog
from app.models.cost_model import CostModel, FormulaComponent, FormulaVersion
from app.models.producer import Producer
from app.models.product import Product
from app.models.rbac import Permission, Role, RolePermission, TeamMemberRole
from app.models.sourcing import (
    APPROVAL_STATE_LABELS, STAGE_LABELS, SourcingRequest, SourcingRequestSupplier,
    SupplierApproval, SupplierDocument, SupplierInteraction,
)
from app.models.supplier import Supplier
from app.models.team import TeamMembership
from app.services import sourcing as svc

TABLES = ("sourcing_requests", "sourcing_request_suppliers", "supplier_approvals",
          "supplier_documents", "supplier_contacts", "supplier_interactions")


# ── Fixtures and helpers ─────────────────────────────────────────────────────

class _Live:
    """A TestClient whose calls run as they do in the live app: no RLS bypass
    and no user id carried in from the test thread. Without it, the bypass
    the fixtures set reaches the app, and a read after commit that answers
    500 in the live app passes here."""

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
    """Two invented companies and one bucket in the Library's producer table."""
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
    db.query(SourcingRequestSupplier).filter(SourcingRequestSupplier.producer_id.in_(ids)).update(
        {"producer_id": None}, synchronize_session=False)
    db.query(Producer).filter(Producer.id.in_(ids)).delete(synchronize_session=False)
    db.commit()


def _supplier(db, tenant, name, producer_id=None) -> Supplier:
    bypass_rls_var.set(True)
    s = Supplier(team_id=tenant["team_id"], name=name, producer_id=producer_id)
    db.add(s)
    db.commit()
    return s


def _product(db, tenant, name, template_id=None, unit="t") -> Product:
    bypass_rls_var.set(True)
    p = Product(id=uuid.uuid4(), team_id=tenant["team_id"], created_by=tenant["user_id"],
                name=name, unit=unit, formula_template_id=template_id)
    db.add(p)
    db.commit()
    return p


def _flat_line(db, tenant, product, *, base_price=300.0, region="Europe", currency="EUR",
               incoterm=None, place=None, supplier_id=None) -> CostModel:
    """A cost model whose should-cost does not move (one fixed line, no margin)."""
    bypass_rls_var.set(True)
    cm = CostModel(team_id=tenant["team_id"], product_id=product.id, supplier_id=supplier_id,
                   region=region, currency=currency, incoterm=incoterm, created_by=tenant["user_id"])
    db.add(cm)
    db.flush()
    fv = FormulaVersion(cost_model_id=cm.id, base_price=base_price, base_year=2024, base_quarter=1,
                        margin_type="pct", margin_value=0, formula_type="simple", named_place=place)
    db.add(fv)
    db.flush()
    db.add(FormulaComponent(formula_version_id=fv.id, label="Fixed", commodity_id=None,
                            weight=1.0, component_type="fixed"))
    db.commit()
    return cm


def _member(db, user_factory, tenant, role="member") -> dict:
    m = user_factory()
    bypass_rls_var.set(True)
    db.add(TeamMembership(user_id=m["user_id"], team_id=tenant["team_id"], role=role))
    db.commit()
    return m


def _custom_role(db, user_factory, tenant, keys) -> dict:
    """A member holding one custom role with exactly these permissions."""
    m = _member(db, user_factory, tenant)
    role = Role(team_id=tenant["team_id"], name=f"Sourcing-{uuid.uuid4().hex[:6]}")
    db.add(role)
    db.flush()
    for k in keys:
        perm = db.query(Permission).filter(Permission.key == k).one()
        db.add(RolePermission(role_id=role.id, permission_id=perm.id))
    db.add(TeamMemberRole(user_id=m["user_id"], team_id=tenant["team_id"], role_id=role.id))
    db.commit()
    return m


def _q(tenant):
    return {"team_id": str(tenant["team_id"])}


def _create(c, tenant, **body):
    body.setdefault("title", "Ferric salt, bulk")
    r = c.post("/api/sourcing/requests", params=_q(tenant), json=body)
    assert r.status_code == 201, r.text
    return r.json()


def _invite(c, tenant, req_id, **body):
    return c.post(f"/api/sourcing/requests/{req_id}/suppliers", params=_q(tenant), json=body)


def _patch_row(c, tenant, req_id, row_id, **body):
    return c.patch(f"/api/sourcing/requests/{req_id}/suppliers/{row_id}", params=_q(tenant), json=body)


def _audit(db, entity_id, event=None):
    bypass_rls_var.set(True)
    db.expire_all()
    q = db.query(AuditLog).filter(AuditLog.entity_id == str(entity_id))
    if event:
        q = q.filter(AuditLog.event_type == event)
    return q.order_by(AuditLog.timestamp, AuditLog.id).all()


def _as_user(user_id):
    """A session with RLS on, acting as this user."""
    bypass_rls_var.set(False)
    current_user_id_var.set(str(user_id))
    return SessionLocal()


# ── Schema ───────────────────────────────────────────────────────────────────

def test_the_six_tables_are_strict_tenant_with_forced_rls(db):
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


def test_vocabulary_keeps_the_owner_words(client_as, tenant_a):
    v = client_as(tenant_a).get("/api/sourcing/vocabulary").json()
    assert [s["label"] for s in v["approval_states"]] == [
        "Not engaged", "In qualification", "Conditionally approved", "Approved", "Rejected"]
    assert [s["code"] for s in v["stages"]] == list(STAGE_LABELS)
    assert [s["code"] for s in v["request_statuses"]] == [
        "draft", "open", "comparing", "decided", "closed", "cancelled"]
    assert [s["label"] for s in v["document_types"]][:3] == ["SDS", "TDS", "CoA"]
    assert {s["code"] for s in v["decisions"]} == {"shortlisted", "awarded", "not_awarded"}
    assert list(APPROVAL_STATE_LABELS) == [s["code"] for s in v["approval_states"]]


# ── Requests ─────────────────────────────────────────────────────────────────

def test_create_list_and_read_a_request(client_as, tenant_a, db, tag):
    c = client_as(tenant_a)
    prod = _product(db, tenant_a, f"Ferric chloride {tag}")
    body = _create(c, tenant_a, title=None, product_id=str(prod.id), region="EU", grade="40% solution",
                   quantity=120, quantity_unit="t", incoterm="dap", destination="Lyon",
                   needed_by="2027-03-01", target_price=291, target_currency="eur")
    assert body["title"] == prod.name                 # defaults to the product
    assert body["status"] == "draft"
    assert body["region"] == "Europe"                 # stored as the app's region code
    assert body["incoterm"] == "DAP" and body["target_currency"] == "EUR"
    assert body["product_name"] == prod.name
    assert body["stage_counts"] == {k: 0 for k in STAGE_LABELS}
    assert body["suppliers"] == [] and body["rights"] == {"edit": True}
    assert [a["event"] for a in body["activity"]] == ["create"]

    listed = c.get("/api/sourcing/requests", params=_q(tenant_a)).json()
    assert [r["id"] for r in listed["requests"]] == [body["id"]]
    assert listed["requests"][0]["mine"] is True
    only_closed = c.get("/api/sourcing/requests", params={**_q(tenant_a), "status": "closed"}).json()
    assert only_closed["requests"] == []

    got = c.get(f"/api/sourcing/requests/{body['id']}", params=_q(tenant_a)).json()
    assert got["quantity"] == 120 and got["needed_by"] == "2027-03-01"
    assert len(_audit(db, body["id"], "create")) == 1


def test_request_validation(client_as, tenant_a, tenant_b, db):
    c = client_as(tenant_a)
    post = lambda **b: c.post("/api/sourcing/requests", params=_q(tenant_a), json=b)  # noqa: E731
    assert post().status_code == 422                                  # no title, no product
    assert post(title="x", status="pending").status_code == 422
    assert post(title="x", incoterm="XYZ").status_code == 422
    assert post(title="x", target_currency="EURO").status_code == 422
    assert post(title="x", quantity=0).status_code == 422
    assert post(title="x", quantity=1e11).status_code == 422          # more than the column holds
    assert post(title="x", target_price=1e10).status_code == 422
    assert post(title="x", unknown_field=1).status_code == 422
    other = _product(db, tenant_b, "Their product")
    assert post(title="x", product_id=str(other.id)).status_code == 404

    req = _create(c, tenant_a)
    patch = lambda **b: c.patch(f"/api/sourcing/requests/{req['id']}", params=_q(tenant_a), json=b)  # noqa: E731
    assert patch(status="bogus").status_code == 422
    assert patch(title=None).status_code == 422
    assert patch(status=None).status_code == 422
    assert patch(product_id=str(other.id)).status_code == 404
    r = patch(status="comparing", notes="Three quotes in")
    assert r.status_code == 200, r.text
    assert r.json()["status"] == "comparing" and r.json()["notes"] == "Three quotes in"
    r = patch(notes=None)
    assert r.json()["notes"] is None
    status_rows = _audit(db, req["id"], "status")
    assert [(a.previous_value, a.new_value) for a in status_rows] == [
        ({"status": "draft"}, {"status": "comparing"})]


def test_invite_by_producer_links_the_existing_team_supplier(client_as, tenant_a, db, lib, tag):
    c = client_as(tenant_a)
    ours = _supplier(db, tenant_a, f"Our spelling {tag}", producer_id=lib["maker"].id)
    req = _create(c, tenant_a)

    r = _invite(c, tenant_a, req["id"], producer_id=str(lib["maker"].id))
    assert r.status_code == 201, r.text
    row = r.json()
    assert row["supplier_id"] == ours.id and row["producer_id"] == str(lib["maker"].id)
    assert row["name"] == ours.name and row["stage"] == "invited"

    # The same company again, by producer or by supplier, is refused.
    assert _invite(c, tenant_a, req["id"], producer_id=str(lib["maker"].id)).status_code == 409
    assert _invite(c, tenant_a, req["id"], supplier_id=ours.id).status_code == 409

    # A producer the team does not buy from: a producer row, no team supplier.
    r = _invite(c, tenant_a, req["id"], producer_id=str(lib["other"].id))
    assert r.status_code == 201, r.text
    assert r.json()["supplier_id"] is None and r.json()["name"] == lib["other"].name

    # A team supplier with no Library link, and a name in neither.
    plain = _supplier(db, tenant_a, f"Plain {tag}")
    assert _invite(c, tenant_a, req["id"], supplier_id=plain.id).status_code == 201
    assert _invite(c, tenant_a, req["id"], name=f"Quillet {tag} Salts").status_code == 201
    assert _invite(c, tenant_a, req["id"], name=f"  quillet {tag}  salts").status_code == 409

    # A group of makers, an unknown producer, nothing named.
    assert _invite(c, tenant_a, req["id"], producer_id=str(lib["bucket"].id)).status_code == 422
    assert _invite(c, tenant_a, req["id"], producer_id=str(uuid.uuid4())).status_code == 422
    assert _invite(c, tenant_a, req["id"]).status_code == 422

    got = c.get(f"/api/sourcing/requests/{req['id']}", params=_q(tenant_a)).json()
    assert got["supplier_count"] == 4 and got["stage_counts"]["invited"] == 4
    assert len(_audit(db, req["id"], "invite")) == 4


def test_invite_by_producer_finds_the_team_supplier_by_name_like_the_library(client_as, tenant_a, db, lib, tag):
    """A team supplier with no stored Library link but the producer's own name
    is that producer for the Library's "Our supplier" tag and for "Add as
    supplier" (supplier_trust.team_producer_map). Inviting the producer links
    that supplier too, instead of adding a second row for the same company."""
    c = client_as(tenant_a)
    named = _supplier(db, tenant_a, lib["other"].name)  # no producer_id stored
    req = _create(c, tenant_a)
    r = _invite(c, tenant_a, req["id"], producer_id=str(lib["other"].id))
    assert r.status_code == 201, r.text
    assert r.json()["supplier_id"] == named.id
    assert _invite(c, tenant_a, req["id"], supplier_id=named.id).status_code == 409


def test_create_with_suppliers_invites_them_in_one_call(client_as, tenant_a, db, lib):
    c = client_as(tenant_a)
    body = _create(c, tenant_a, pid="ANY-PID", suppliers=[{"producer_id": str(lib["maker"].id)}])
    assert [s["name"] for s in body["suppliers"]] == [lib["maker"].name]
    assert [a["event"] for a in body["activity"]] == ["invite", "create"]


def test_quotes_compare_on_the_delivered_basis(client_as, tenant_a, db, tag):
    c = client_as(tenant_a)
    req = _create(c, tenant_a, quantity=120, quantity_unit="t", incoterm="DAP", destination="Lyon",
                  target_price=290, target_currency="EUR")
    rows = [_invite(c, tenant_a, req["id"], name=f"Maker {n} {tag}").json()["id"] for n in range(4)]

    # Same Incoterm and place (case and spacing aside): delivered = price.
    r = _patch_row(c, tenant_a, req["id"], rows[0], stage="quote_received", quote_price=300,
                   quote_currency="eur", quote_unit="t", quote_incoterm="dap", quote_named_place=" lyon ")
    assert r.status_code == 200, r.text
    cmp0 = r.json()["comparison"]
    assert cmp0 == {"has_quote": True, "basis_differs": False, "delivered_price": 300.0,
                    "delivered_price_source": "quote_price", "vs_target": 10.0, "vs_target_pct": 3.45}

    # Another basis: delivered stays as entered (none yet), and is flagged.
    r = _patch_row(c, tenant_a, req["id"], rows[1], quote_price=270, quote_currency="EUR",
                   quote_unit="t", quote_incoterm="FCA", quote_named_place="Rotterdam")
    cmp1 = r.json()["comparison"]
    assert cmp1["basis_differs"] is True and cmp1["delivered_price"] is None and cmp1["vs_target"] is None
    r = _patch_row(c, tenant_a, req["id"], rows[1], delivered_price=305)
    cmp1 = r.json()["comparison"]
    assert (cmp1["delivered_price"], cmp1["delivered_price_source"], cmp1["basis_differs"]) == (305.0, "entered", True)
    assert cmp1["vs_target"] == 15.0

    # A quote with no Incoterm or place is not on the requirement's basis.
    r = _patch_row(c, tenant_a, req["id"], rows[2], quote_price=280, quote_currency="EUR", quote_unit="t")
    assert r.json()["comparison"]["basis_differs"] is True

    # Another currency or unit: no gap to the target.
    r = _patch_row(c, tenant_a, req["id"], rows[3], quote_price=0.31, quote_currency="USD", quote_unit="kg",
                   quote_incoterm="DAP", quote_named_place="Lyon")
    cmp3 = r.json()["comparison"]
    assert cmp3["delivered_price"] == 0.31 and cmp3["vs_target"] is None

    # Every quote field is optional, one at a time.
    r = _patch_row(c, tenant_a, req["id"], rows[3], quote_lead_time_days=21)
    assert r.status_code == 200 and r.json()["quote"]["lead_time_days"] == 21
    assert r.json()["quote"]["price"] == 0.31

    # No quote: nothing to compare, no flag.
    fresh = _invite(c, tenant_a, req["id"], name=f"Silent {tag}").json()
    assert fresh["comparison"]["has_quote"] is False and fresh["comparison"]["basis_differs"] is False

    # Bad stage, cleared stage, bad Incoterm, negative price.
    assert _patch_row(c, tenant_a, req["id"], rows[0], stage="quoted").status_code == 422
    assert _patch_row(c, tenant_a, req["id"], rows[0], stage=None).status_code == 422
    assert _patch_row(c, tenant_a, req["id"], rows[0], quote_incoterm="ABC").status_code == 422
    assert _patch_row(c, tenant_a, req["id"], rows[0], quote_price=-1).status_code == 422
    # Larger than the columns hold: refused, not a failed save.
    assert _patch_row(c, tenant_a, req["id"], rows[0], quote_price=1e10).status_code == 422
    assert _patch_row(c, tenant_a, req["id"], rows[0], quote_moq=1e11).status_code == 422
    assert _patch_row(c, tenant_a, req["id"], rows[0], quote_lead_time_days=4000).status_code == 422
    assert _patch_row(c, tenant_a, req["id"], rows[2], quote_price=9_999_999_999.5).status_code == 200

    got = c.get(f"/api/sourcing/requests/{req['id']}", params=_q(tenant_a)).json()
    assert got["quoted_count"] == 4 and got["stage_counts"]["quote_received"] == 1


def test_award_shares_add_up_to_at_most_100(client_as, tenant_a, db, tag):
    c = client_as(tenant_a)
    req = _create(c, tenant_a)
    a, b, d = [_invite(c, tenant_a, req["id"], name=f"Maker {n} {tag}").json()["id"] for n in range(3)]

    assert _patch_row(c, tenant_a, req["id"], a, decision="awarded", award_share_pct=60).status_code == 200
    r = _patch_row(c, tenant_a, req["id"], b, decision="awarded", award_share_pct=50)
    assert r.status_code == 422 and "110" in r.json()["detail"]
    assert _patch_row(c, tenant_a, req["id"], b, decision="awarded", award_share_pct=40).status_code == 200
    assert _patch_row(c, tenant_a, req["id"], a, award_share_pct=61).status_code == 422
    assert _patch_row(c, tenant_a, req["id"], d, decision="shortlisted", award_share_pct=1).status_code == 422
    assert _patch_row(c, tenant_a, req["id"], d, award_share_pct=0).status_code == 422
    assert _patch_row(c, tenant_a, req["id"], d, award_share_pct=101).status_code == 422
    assert _patch_row(c, tenant_a, req["id"], d, decision="shortlisted").status_code == 200

    got = c.get(f"/api/sourcing/requests/{req['id']}", params=_q(tenant_a)).json()
    assert got["award_total_pct"] == 100 and got["awarded_count"] == 2

    # Moving off Awarded clears the share and frees it for another supplier.
    r = _patch_row(c, tenant_a, req["id"], a, decision="not_awarded")
    assert r.json()["award_share_pct"] is None
    assert _patch_row(c, tenant_a, req["id"], d, decision="awarded", award_share_pct=60).status_code == 200

    events = [(x.event_type, x.new_value["decision"], x.new_value["award_share_pct"])
              for x in _audit(db, req["id"]) if x.event_type in ("award", "decision")]
    # Two writes can share a timestamp and the row id is random: compare as a multiset.
    assert sorted(events, key=str) == sorted([("award", "awarded", 60.0), ("award", "awarded", 40.0),
                                              ("decision", "shortlisted", None), ("decision", "not_awarded", None),
                                              ("award", "awarded", 60.0)], key=str)


def test_remove_a_supplier_from_a_request(client_as, tenant_a, db, tag):
    c = client_as(tenant_a)
    req = _create(c, tenant_a)
    other = _create(c, tenant_a, title="Another")
    row = _invite(c, tenant_a, req["id"], name=f"Maker {tag}").json()
    assert c.delete(f"/api/sourcing/requests/{other['id']}/suppliers/{row['id']}",
                    params=_q(tenant_a)).status_code == 404
    assert c.delete(f"/api/sourcing/requests/{req['id']}/suppliers/{row['id']}",
                    params=_q(tenant_a)).status_code == 200
    assert c.get(f"/api/sourcing/requests/{req['id']}", params=_q(tenant_a)).json()["suppliers"] == []
    assert len(_audit(db, req["id"], "remove")) == 1


# ── Rights and tenancy ───────────────────────────────────────────────────────

def _endpoints(req_id, row_id):
    """(method, path, body) for every request endpoint that writes."""
    return [
        ("post", "/api/sourcing/requests", {"title": "x"}),
        ("patch", f"/api/sourcing/requests/{req_id}", {"notes": "x"}),
        ("post", f"/api/sourcing/requests/{req_id}/suppliers", {"name": "x"}),
        ("patch", f"/api/sourcing/requests/{req_id}/suppliers/{row_id}", {"stage": "declined"}),
        ("delete", f"/api/sourcing/requests/{req_id}/suppliers/{row_id}", None),
    ]


def _reads(req_id):
    return [f"/api/sourcing/requests", f"/api/sourcing/requests/{req_id}", "/api/sourcing/summary"]


def _call(c, method, path, params, body):
    kw = {"params": params}
    if body is not None:
        kw["json"] = body
    return getattr(c, method)(path, **kw)


@pytest.mark.parametrize("who", ["member", "viewer_role"])
def test_a_reader_can_read_but_not_write(client_as, tenant_a, user_factory, db, tag, who):
    owner = client_as(tenant_a)
    req = _create(owner, tenant_a)
    row = _invite(owner, tenant_a, req["id"], name=f"Maker {tag}").json()
    reader = (_member(db, user_factory, tenant_a) if who == "member"
              else _custom_role(db, user_factory, tenant_a, ["suppliers.view"]))
    c = client_as(reader)
    for path in _reads(req["id"]):
        r = c.get(path, params=_q(tenant_a))
        assert r.status_code == 200, (path, r.text)
    assert c.get(f"/api/sourcing/requests/{req['id']}", params=_q(tenant_a)).json()["rights"] == {"edit": False}
    for method, path, body in _endpoints(req["id"], row["id"]):
        assert _call(c, method, path, _q(tenant_a), body).status_code == 403, (method, path)
    bypass_rls_var.set(True)
    db.expire_all()
    assert db.query(SourcingRequestSupplier).filter(SourcingRequestSupplier.request_id == req["id"]).count() == 1


def test_another_team_can_neither_read_nor_write(client_as, tenant_a, tenant_b, db, tag):
    a = client_as(tenant_a)
    req = _create(a, tenant_a)
    row = _invite(a, tenant_a, req["id"], name=f"Maker {tag}").json()
    b = client_as(tenant_b)
    # Naming team A: refused by rights.
    for path in _reads(req["id"]) + ["/api/sourcing/prefill"]:
        assert b.get(path, params={**_q(tenant_a), "pid": "X"}).status_code == 403, path
    for method, path, body in _endpoints(req["id"], row["id"]):
        assert _call(b, method, path, _q(tenant_a), body).status_code == 403, (method, path)
    # Naming their own team with A's ids: not found.
    assert b.get(f"/api/sourcing/requests/{req['id']}", params=_q(tenant_b)).status_code == 404
    for method, path, body in _endpoints(req["id"], row["id"])[1:]:
        assert _call(b, method, path, _q(tenant_b), body).status_code == 404, (method, path)
    assert b.get("/api/sourcing/requests", params=_q(tenant_b)).json()["requests"] == []
    bypass_rls_var.set(True)
    db.expire_all()
    got = db.get(SourcingRequest, uuid.UUID(req["id"]))
    assert got.notes is None and len(got.suppliers) == 1 and got.suppliers[0].stage == "invited"


def test_someone_in_both_teams_cannot_cross_wire_them(client_as, tenant_a, tenant_b, user_factory, db, lib, tag):
    """RLS lets a member of two teams see both; the API still refuses an id
    from one team inside the other."""
    both = _member(db, user_factory, tenant_a, role="admin")
    bypass_rls_var.set(True)
    db.add(TeamMembership(user_id=both["user_id"], team_id=tenant_b["team_id"], role="admin"))
    db.commit()
    a_supplier = _supplier(db, tenant_a, f"A-side {tag}")
    a_product = _product(db, tenant_a, f"A product {tag}")
    c = client_as(both)
    req_b = _create(c, tenant_b)
    assert _invite(c, tenant_b, req_b["id"], supplier_id=a_supplier.id).status_code == 404
    r = c.post("/api/sourcing/requests", params=_q(tenant_b), json={"title": "x", "product_id": str(a_product.id)})
    assert r.status_code == 404
    r = c.post("/api/sourcing/requests", params=_q(tenant_b),
               json={"title": "x", "suppliers": [{"supplier_id": a_supplier.id}]})
    assert r.status_code == 404
    # A producer is Library data: inviting it into team B links nothing of A's.
    _supplier(db, tenant_a, f"A linked {tag}", producer_id=lib["maker"].id)
    row = _invite(c, tenant_b, req_b["id"], producer_id=str(lib["maker"].id)).json()
    assert row["supplier_id"] is None
    req_a = _create(c, tenant_a)
    assert c.get(f"/api/sourcing/requests/{req_a['id']}", params=_q(tenant_b)).status_code == 404


def test_rls_hides_and_refuses_other_team_rows(tenant_a, tenant_b, db):
    bypass_rls_var.set(True)
    req = SourcingRequest(team_id=tenant_a["team_id"], created_by=tenant_a["user_id"], title="A only")
    db.add(req)
    db.flush()
    db.add(SourcingRequestSupplier(team_id=tenant_a["team_id"], request_id=req.id, name="A row"))
    db.commit()
    req_id = req.id

    s = _as_user(tenant_b["user_id"])
    try:
        assert s.query(SourcingRequest).filter(SourcingRequest.id == req_id).count() == 0
        assert s.query(SourcingRequestSupplier).filter(SourcingRequestSupplier.request_id == req_id).count() == 0
        assert s.query(SourcingRequest).filter(SourcingRequest.id == req_id).update(
            {"title": "hijack"}, synchronize_session=False) == 0
        s.commit()
        s.add(SourcingRequest(team_id=tenant_a["team_id"], created_by=tenant_b["user_id"], title="planted"))
        with pytest.raises(DBAPIError):
            s.commit()
        s.rollback()
    finally:
        s.close()

    s = _as_user(tenant_a["user_id"])
    try:
        assert s.query(SourcingRequest).filter(SourcingRequest.id == req_id).one().title == "A only"
    finally:
        s.close()
        bypass_rls_var.set(True)


# ── Prefill ──────────────────────────────────────────────────────────────────

def test_prefill_without_a_cost_model(client_as, tenant_a, db, tag):
    c = client_as(tenant_a)
    prod = _product(db, tenant_a, f"Caustic {tag}", unit="t")
    r = c.get("/api/sourcing/prefill", params={**_q(tenant_a), "product_id": str(prod.id), "region": "EU"})
    assert r.status_code == 200, r.text
    p = r.json()
    assert p["product_name"] == prod.name and p["product_id"] == str(prod.id)
    assert p["region"] == "Europe" and p["quantity_unit"] == "t"
    assert p["target_price"] is None and p["target_source"] is None and p["has_cost_model"] is False
    assert p["incoterm"] is None
    assert c.get("/api/sourcing/prefill", params=_q(tenant_a)).status_code == 422
    assert c.get("/api/sourcing/prefill", params={**_q(tenant_a), "pid": f"NOPE-{tag}"}).status_code == 404
    assert c.get("/api/sourcing/prefill", params={**_q(tenant_a), "product_id": str(uuid.uuid4())}).status_code == 404


def test_prefill_reads_the_team_should_cost(client_as, tenant_a, user_factory, db, tag):
    from app.services.costing_engine import calculate_should_cost, latest_data_quarter
    c = client_as(tenant_a)
    prod = _product(db, tenant_a, f"Ferric {tag}")
    sup = _supplier(db, tenant_a, f"Current maker {tag}")
    high = _flat_line(db, tenant_a, prod, base_price=320, incoterm="FCA", place="Antwerp", supplier_id=sup.id)
    low = _flat_line(db, tenant_a, prod, base_price=300, incoterm="DAP", place="Lyon")
    _flat_line(db, tenant_a, prod, base_price=150, region="NA", currency="USD")

    bypass_rls_var.set(True)
    db.expire_all()
    cm = db.get(CostModel, low.id)
    y, q = latest_data_quarter(db, cm)
    expected = calculate_should_cost(db, cm, target_year=y, target_quarter=q).should_cost

    p = c.get("/api/sourcing/prefill", params={**_q(tenant_a), "product_id": str(prod.id), "region": "Europe"}).json()
    assert p["target_price"] == pytest.approx(expected) and p["target_price"] > 0
    assert p["target_currency"] == "EUR" and p["target_unit"] == "t"
    assert p["target_source"]["cost_model_id"] == str(low.id)       # the lowest of the region's lines
    assert p["target_source"]["period"] == f"Q{q} {y}"
    assert (p["incoterm"], p["named_place"]) == ("DAP", "Lyon")      # the target line's basis
    assert p["lines"] == 2 and p["has_cost_model"] is True
    assert str(high.id) != p["target_source"]["cost_model_id"]

    # "EU" is Europe; a region with no line gives no target, never another region's.
    p_eu = c.get("/api/sourcing/prefill", params={**_q(tenant_a), "product_id": str(prod.id), "region": "EU"}).json()
    assert p_eu["target_price"] == p["target_price"]
    p_cn = c.get("/api/sourcing/prefill", params={**_q(tenant_a), "product_id": str(prod.id), "region": "CN"}).json()
    assert p_cn["region"] == "China" and p_cn["target_price"] is None and p_cn["has_cost_model"] is False

    # Without costing.view nothing is read from the cost models.
    blind = _custom_role(db, user_factory, tenant_a, ["suppliers.view", "products.view"])
    p_blind = client_as(blind).get(
        "/api/sourcing/prefill", params={**_q(tenant_a), "product_id": str(prod.id), "region": "Europe"}).json()
    assert p_blind["product_name"] == prod.name and p_blind["costing_visible"] is False
    assert (p_blind["target_price"], p_blind["target_source"], p_blind["incoterm"], p_blind["named_place"],
            p_blind["has_cost_model"], p_blind["lines"]) == (None, None, None, None, None, None)
    # Without products.view a team product is not named.
    no_products = _custom_role(db, user_factory, tenant_a, ["suppliers.view"])
    r = client_as(no_products).get("/api/sourcing/prefill", params={**_q(tenant_a), "product_id": str(prod.id)})
    assert r.status_code == 403


def test_prefill_from_a_library_product(client_as, tenant_a, user_factory, db, tag, content_loaded):
    from app.services.intel_catalogue import REDIRECT_KINDS, get_catalogue
    bypass_rls_var.set(True)
    cat = get_catalogue(db)
    code, card = next((k, p) for k, p in cat.products.items()
                      if p.id is not None and p.kind not in REDIRECT_KINDS and not p.group_members)
    c = client_as(tenant_a)

    # Not bought yet: the card's name and pid, no target.
    p = c.get("/api/sourcing/prefill", params={**_q(tenant_a), "pid": code, "region": "EU"}).json()
    assert (p["pid"], p["product_name"], p["target_price"], p["team_products"]) == (code, card.name, None, [])

    # Bought on the card's own recipe: the team's product and its should-cost.
    prod = _product(db, tenant_a, f"Ours {tag}", template_id=card.id)
    line = _flat_line(db, tenant_a, prod, base_price=410)
    p = c.get("/api/sourcing/prefill", params={**_q(tenant_a), "pid": code, "region": "EU"}).json()
    assert p["product_id"] == str(prod.id) and p["pid"] == code
    assert p["target_source"]["cost_model_id"] == str(line.id) and p["target_price"] > 0

    # Someone who may not read the team's products gets the Library card only.
    reader = _custom_role(db, user_factory, tenant_a, ["suppliers.view"])
    p = client_as(reader).get("/api/sourcing/prefill", params={**_q(tenant_a), "pid": code, "region": "EU"}).json()
    assert (p["product_name"], p["product_id"], p["team_products"], p["target_price"]) == (card.name, None, [], None)


# ── Summary (the home) ───────────────────────────────────────────────────────

def test_summary_lists_open_requests_and_what_the_team_waits_on(client_as, tenant_a, user_factory, db, tag):
    today = date.today()
    c = client_as(tenant_a)
    colleague = _member(db, user_factory, tenant_a, role="admin")
    mine = _create(c, tenant_a, title=f"Mine {tag}", needed_by=(today + timedelta(days=90)).isoformat())
    _invite(c, tenant_a, mine["id"], name=f"Maker {tag}")
    theirs = _create(client_as(colleague), tenant_a, title=f"Theirs {tag}",
                     needed_by=(today + timedelta(days=10)).isoformat())
    closed = _create(c, tenant_a, title=f"Closed {tag}", status="closed")
    cancelled = _create(c, tenant_a, title=f"Cancelled {tag}", status="cancelled")
    decided = _create(c, tenant_a, title=f"Decided {tag}", status="decided")

    sup = _supplier(db, tenant_a, f"Waiting {tag}")
    bypass_rls_var.set(True)
    t = tenant_a["team_id"]

    def approval(state, review=None, cond=None, site=None):
        a = SupplierApproval(team_id=t, supplier_id=sup.id, pid=f"P-{tag}", site=site, state=state,
                             review_date=review, condition=cond)
        db.add(a)
        return a

    qual = approval("in_qualification", site="1")
    cond_dated = approval("conditionally_approved", review=today + timedelta(days=30), cond="Lab retest", site="2")
    approval("conditionally_approved", cond="Cap 100 t", site="3")          # no review date: not waiting
    approval("approved", site="4")

    def doc(doc_type, status, expires=None):
        d = SupplierDocument(team_id=t, supplier_id=sup.id, doc_type=doc_type, status=status, expires=expires)
        db.add(d)
        return d

    missing = doc("sds", "missing")
    requested = doc("tds", "requested")
    at_60 = doc("iso_9001", "received", today + timedelta(days=60))
    doc("iso_14001", "received", today + timedelta(days=61))                # further out: not waiting
    expired = doc("reach", "received", today - timedelta(days=1))
    doc("coa", "received")                                                  # no date: not waiting

    def follow(due, owner, done=False, text_="Call back"):
        i = SupplierInteraction(team_id=t, supplier_id=sup.id, kind="call", summary="Spoke",
                                occurred_on=today, follow_up=text_, due_date=due, owner_id=owner,
                                done_at=svc.now() if done else None, created_by=tenant_a["user_id"])
        db.add(i)
        return i

    theirs_due = follow(today + timedelta(days=1), colleague["user_id"])
    mine_14 = follow(today + timedelta(days=14), tenant_a["user_id"])
    mine_overdue = follow(today - timedelta(days=3), tenant_a["user_id"])
    follow(today + timedelta(days=15), tenant_a["user_id"])                 # too far ahead
    follow(today, tenant_a["user_id"], done=True)                           # done
    follow(None, tenant_a["user_id"])                                       # no date
    db.commit()

    s = c.get("/api/sourcing/summary", params=_q(tenant_a)).json()
    ids = [r["id"] for r in s["open_requests"]]
    assert set(ids) == {mine["id"], theirs["id"], decided["id"]}
    assert closed["id"] not in ids and cancelled["id"] not in ids
    assert ids[0] in (mine["id"], decided["id"]) and ids[-1] == theirs["id"]   # own first
    strip = next(r for r in s["open_requests"] if r["id"] == mine["id"])["stage_counts"]
    assert strip["invited"] == 1 and list(strip) == list(STAGE_LABELS)

    w = s["waiting_on"]
    assert [a["id"] for a in w["approvals"]] == [str(cond_dated.id), str(qual.id)]  # dated first
    assert w["approvals"][0]["supplier_name"] == sup.name
    docs = {d["id"]: d for d in w["documents"]}
    assert set(docs) == {str(missing.id), str(requested.id), str(at_60.id), str(expired.id)}
    assert docs[str(expired.id)]["expiry_warning"] == "expired"
    assert docs[str(at_60.id)]["expiry_warning"] == "within_60_days"
    assert docs[str(missing.id)]["expiry_warning"] is None
    assert w["documents"][0]["id"] == str(expired.id)
    assert [f["id"] for f in w["follow_ups"]] == [str(mine_overdue.id), str(mine_14.id), str(theirs_due.id)]
    assert [f["mine"] for f in w["follow_ups"]] == [True, True, False]
    assert w["follow_ups"][0]["overdue"] is True and w["follow_ups"][1]["overdue"] is False
    assert s["counts"] == {"open_requests": 3, "approvals": 2, "documents": 4, "follow_ups": 3}

    # The colleague sees their own follow-up and request first.
    s2 = client_as(colleague).get("/api/sourcing/summary", params=_q(tenant_a)).json()
    assert s2["waiting_on"]["follow_ups"][0]["id"] == str(theirs_due.id)
    assert s2["open_requests"][0]["id"] == theirs["id"]


def test_expiry_warning_boundaries():
    today = date(2026, 12, 2)
    assert svc.expiry_warning(None, today) is None
    assert svc.expiry_warning(today - timedelta(days=1), today) == "expired"
    assert svc.expiry_warning(today, today) == "within_60_days"
    assert svc.expiry_warning(today + timedelta(days=60), today) == "within_60_days"
    assert svc.expiry_warning(today + timedelta(days=61), today) is None


def test_approvals_for_a_product_carry_the_producer(client_as, tenant_a, db, lib, tag):
    sup = _supplier(db, tenant_a, f"Linked {tag}", producer_id=lib["maker"].id)
    bypass_rls_var.set(True)
    db.add(SupplierApproval(team_id=tenant_a["team_id"], supplier_id=sup.id, pid=f"P-{tag}",
                            state="approved"))
    db.commit()
    c = client_as(tenant_a)
    out = c.get("/api/sourcing/approvals", params={**_q(tenant_a), "pid": f"P-{tag}"}).json()["approvals"]
    assert [(a["supplier_name"], a["producer_id"], a["state"]) for a in out] == [
        (sup.name, str(lib["maker"].id), "approved")]
    assert c.get("/api/sourcing/approvals", params=_q(tenant_a)).status_code == 422
