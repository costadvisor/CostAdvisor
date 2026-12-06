"""New sourcing (profiles round, Phase B): the supplier record.

Approvals by product and site, the documents checklist with its expiry
warning, contacts, the contact log with follow-ups; tenancy (app layer and
RLS), rights, the audit trail on approval states, and what deleting a
supplier does to its record. Suppliers here are invented names.
"""
from __future__ import annotations

import uuid
from datetime import date, timedelta

import pytest
from sqlalchemy.exc import DBAPIError

from app.database import SessionLocal, bypass_rls_var, current_user_id_var
from app.models.audit_log import AuditLog
from app.models.producer import Producer
from app.models.product import Product
from app.models.sourcing import (
    SourcingRequest, SourcingRequestSupplier, SupplierApproval, SupplierContact,
    SupplierDocument, SupplierInteraction,
)
from app.models.supplier import Supplier
from app.models.team import TeamMembership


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


def _supplier(db, tenant, name) -> Supplier:
    bypass_rls_var.set(True)
    s = Supplier(team_id=tenant["team_id"], name=name)
    db.add(s)
    db.commit()
    return s


def _product(db, tenant, name) -> Product:
    bypass_rls_var.set(True)
    p = Product(id=uuid.uuid4(), team_id=tenant["team_id"], created_by=tenant["user_id"], name=name, unit="t")
    db.add(p)
    db.commit()
    return p


def _member(db, user_factory, tenant, role="member") -> dict:
    m = user_factory()
    bypass_rls_var.set(True)
    db.add(TeamMembership(user_id=m["user_id"], team_id=tenant["team_id"], role=role))
    db.commit()
    return m


def _q(tenant):
    return {"team_id": str(tenant["team_id"])}


def _base(sid):
    return f"/api/suppliers/{sid}"


def _audit(db, entity_id, event=None):
    bypass_rls_var.set(True)
    db.expire_all()
    q = db.query(AuditLog).filter(AuditLog.entity_id == str(entity_id))
    if event:
        q = q.filter(AuditLog.event_type == event)
    return q.order_by(AuditLog.timestamp, AuditLog.id).all()


# ── Approvals ────────────────────────────────────────────────────────────────

def test_approvals_by_product_and_site(client_as, tenant_a, tenant_b, db, tag):
    c = client_as(tenant_a)
    sup = _supplier(db, tenant_a, f"Orvane {tag}")
    prod = _product(db, tenant_a, f"Ferric {tag}")
    url = f"{_base(sup.id)}/approvals"

    r = c.post(url, params=_q(tenant_a), json={"product_id": str(prod.id), "site": "Plant 1",
                                               "state": "in_qualification"})
    assert r.status_code == 201, r.text
    a = r.json()
    assert a["state"] == "in_qualification" and a["product_name"] == prod.name
    assert a["decided_by"] is None and a["decided_at"] is None

    # Same product and site again: one approval each.
    assert c.post(url, params=_q(tenant_a), json={"product_id": str(prod.id), "site": " plant  1"}).status_code == 409
    # Another site is another approval; a Library product the team has no product for is fine.
    assert c.post(url, params=_q(tenant_a), json={"product_id": str(prod.id), "site": "Plant 2"}).status_code == 201
    assert c.post(url, params=_q(tenant_a), json={"pid": f"P-{tag}"}).status_code == 201
    # Nothing named, a state not in the list, another team's product.
    assert c.post(url, params=_q(tenant_a), json={"site": "x"}).status_code == 422
    assert c.post(url, params=_q(tenant_a), json={"pid": "Q", "state": "pending"}).status_code == 422
    other = _product(db, tenant_b, f"Theirs {tag}")
    assert c.post(url, params=_q(tenant_a), json={"product_id": str(other.id)}).status_code == 404

    # A conditional approval needs its condition.
    item = f"{url}/{a['id']}"
    assert c.patch(item, params=_q(tenant_a), json={"state": "conditionally_approved"}).status_code == 422
    assert c.patch(item, params=_q(tenant_a), json={"state": "conditionally_approved",
                                                    "condition": "   "}).status_code == 422
    assert c.post(url, params=_q(tenant_a), json={"pid": "Z", "state": "conditionally_approved"}).status_code == 422
    r = c.patch(item, params=_q(tenant_a), json={
        "state": "conditionally_approved", "condition": "Lab retest of three lots",
        "review_date": "2027-03-01", "order_cap": 100, "order_cap_unit": "t"})
    assert r.status_code == 200, r.text
    a = r.json()
    assert a["state"] == "conditionally_approved" and a["order_cap"] == 100 and a["review_date"] == "2027-03-01"
    assert a["decided_by"]["id"] == str(tenant_a["user_id"]) and a["decided_at"]
    # Clearing the condition while conditional is refused.
    assert c.patch(item, params=_q(tenant_a), json={"condition": None}).status_code == 422
    assert c.patch(item, params=_q(tenant_a), json={"state": None}).status_code == 422

    r = c.patch(item, params=_q(tenant_a), json={"state": "approved"})
    assert r.json()["state"] == "approved"
    r = c.patch(item, params=_q(tenant_a), json={"notes": "Audit passed"})   # no state change
    assert r.json()["notes"] == "Audit passed"

    # Two writes can share a timestamp, and the row id is random, so the
    # trail is checked as a set of transitions (each names its previous state).
    trail = [((x.previous_value or {}).get("state"), x.new_value["state"])
             for x in _audit(db, a["id"], "approval_state")]
    assert sorted(trail, key=str) == sorted([(None, "in_qualification"),
                                             ("in_qualification", "conditionally_approved"),
                                             ("conditionally_approved", "approved")], key=str)

    assert c.delete(item, params=_q(tenant_a)).status_code == 200
    assert c.delete(item, params=_q(tenant_a)).status_code == 404


# ── Documents ────────────────────────────────────────────────────────────────

def test_documents_checklist_and_expiry(client_as, tenant_a, db, tag):
    c = client_as(tenant_a)
    sup = _supplier(db, tenant_a, f"Docs {tag}")
    url = f"{_base(sup.id)}/documents"
    today = date.today()

    r = c.post(url, params=_q(tenant_a), json={"doc_type": "sds"})
    assert r.status_code == 201, r.text
    sds = r.json()
    assert sds["status"] == "missing" and sds["requested_at"] is None and sds["expiry_warning"] is None

    # Request: stamped now.
    r = c.patch(f"{url}/{sds['id']}", params=_q(tenant_a), json={"status": "requested"})
    assert r.json()["status"] == "requested" and r.json()["requested_at"]
    # Received with dates: the warning is worked out from the expiry date.
    r = c.patch(f"{url}/{sds['id']}", params=_q(tenant_a), json={
        "status": "received", "issued": (today - timedelta(days=300)).isoformat(),
        "expires": (today + timedelta(days=30)).isoformat(), "reference": "SDS-2026-14"})
    assert (r.json()["expiry_warning"], r.json()["days_to_expiry"]) == ("within_60_days", 30)

    r = c.post(url, params=_q(tenant_a), json={"doc_type": "iso_9001", "status": "received",
                                               "expires": (today - timedelta(days=2)).isoformat()})
    assert r.json()["expiry_warning"] == "expired"
    r = c.post(url, params=_q(tenant_a), json={"doc_type": "reach", "status": "received",
                                               "expires": (today + timedelta(days=200)).isoformat()})
    assert r.json()["expiry_warning"] is None
    r = c.post(url, params=_q(tenant_a), json={"doc_type": "halal", "status": "requested"})
    assert r.json()["requested_at"]

    assert c.post(url, params=_q(tenant_a), json={"doc_type": "passport"}).status_code == 422
    assert c.post(url, params=_q(tenant_a), json={"doc_type": "coa", "status": "lost"}).status_code == 422
    assert c.post(url, params=_q(tenant_a), json={"doc_type": "coa", "issued": "2026-05-01",
                                                  "expires": "2026-04-01"}).status_code == 422
    assert c.patch(f"{url}/{sds['id']}", params=_q(tenant_a), json={"status": None}).status_code == 422

    rec = c.get(f"{_base(sup.id)}/record", params=_q(tenant_a)).json()
    assert [d["doc_type"] for d in rec["documents"]] == ["sds", "iso_9001", "reach", "halal"]  # checklist order
    assert c.delete(f"{url}/{sds['id']}", params=_q(tenant_a)).status_code == 200


# ── Contacts and the contact log ─────────────────────────────────────────────

def test_contacts(client_as, tenant_a, db, tag):
    c = client_as(tenant_a)
    sup = _supplier(db, tenant_a, f"People {tag}")
    url = f"{_base(sup.id)}/contacts"
    r = c.post(url, params=_q(tenant_a), json={"name": "  Ana Ruiz ", "role": "Key account", "email": "ana@example.com"})
    assert r.status_code == 201 and r.json()["name"] == "Ana Ruiz"
    cid = r.json()["id"]
    assert c.post(url, params=_q(tenant_a), json={"name": "  "}).status_code == 422
    assert c.patch(f"{url}/{cid}", params=_q(tenant_a), json={"name": None}).status_code == 422
    r = c.patch(f"{url}/{cid}", params=_q(tenant_a), json={"phone": "+34 600 000 000", "email": None})
    assert (r.json()["phone"], r.json()["email"]) == ("+34 600 000 000", None)
    assert c.delete(f"{url}/{cid}", params=_q(tenant_a)).status_code == 200
    assert c.get(f"{_base(sup.id)}/record", params=_q(tenant_a)).json()["contacts"] == []


def test_contact_log_and_follow_ups(client_as, tenant_a, tenant_b, user_factory, db, tag):
    c = client_as(tenant_a)
    sup = _supplier(db, tenant_a, f"Log {tag}")
    url = f"{_base(sup.id)}/interactions"
    colleague = _member(db, user_factory, tenant_a, role="admin")
    stranger = user_factory()
    req = c.post("/api/sourcing/requests", params=_q(tenant_a), json={"title": f"Req {tag}"}).json()
    other_req = client_as(tenant_b).post("/api/sourcing/requests", params=_q(tenant_b),
                                         json={"title": "Theirs"}).json()
    today = date.today()

    r = c.post(url, params=_q(tenant_a), json={"kind": "call", "summary": "Discussed lead times",
                                               "occurred_on": (today - timedelta(days=5)).isoformat()})
    assert r.status_code == 201, r.text
    first = r.json()
    assert first["follow_up_open"] is False and first["owner"] is None
    # A follow-up added later with no owner is the editor's.
    r = c.patch(f"{url}/{first['id']}", params=_q(tenant_a), json={"follow_up": "Send the TDS"})
    assert r.json()["owner"]["id"] == str(tenant_a["user_id"]) and r.json()["follow_up_open"] is True

    # A follow-up with no owner is the author's.
    r = c.post(url, params=_q(tenant_a), json={"kind": "email", "summary": "Sent spec",
                                               "follow_up": "Chase the CoA", "request_id": req["id"],
                                               "due_date": (today - timedelta(days=1)).isoformat()})
    second = r.json()
    assert second["owner"]["id"] == str(tenant_a["user_id"]) and second["mine"] is True
    assert second["overdue"] is True and second["occurred_on"] == today.isoformat()
    assert second["request_id"] == req["id"]

    r = c.post(url, params=_q(tenant_a), json={"kind": "meeting", "summary": "Site visit",
                                               "owner_id": str(colleague["user_id"]),
                                               "due_date": (today + timedelta(days=7)).isoformat()})
    assert r.json()["owner"]["id"] == str(colleague["user_id"]) and r.json()["mine"] is False

    # The owner must be in the team; the request must be the team's; kinds are a list.
    assert c.post(url, params=_q(tenant_a), json={"kind": "call", "summary": "x",
                                                  "owner_id": str(stranger["user_id"])}).status_code == 422
    assert c.post(url, params=_q(tenant_a), json={"kind": "call", "summary": "x",
                                                  "request_id": other_req["id"]}).status_code == 404
    assert c.post(url, params=_q(tenant_a), json={"kind": "fax", "summary": "x"}).status_code == 422
    assert c.post(url, params=_q(tenant_a), json={"kind": "note", "summary": " "}).status_code == 422

    # Done closes the follow-up; not done reopens it.
    r = c.patch(f"{url}/{second['id']}", params=_q(tenant_a), json={"done": True})
    assert r.json()["done_at"] and r.json()["follow_up_open"] is False and r.json()["overdue"] is False
    r = c.patch(f"{url}/{second['id']}", params=_q(tenant_a), json={"done": False})
    assert r.json()["done_at"] is None and r.json()["follow_up_open"] is True
    assert c.patch(f"{url}/{second['id']}", params=_q(tenant_a), json={"summary": None}).status_code == 422

    rec = c.get(f"{_base(sup.id)}/record", params=_q(tenant_a)).json()
    # Newest first: by date, then by entry.
    assert [i["summary"] for i in rec["interactions"]] == ["Site visit", "Sent spec", "Discussed lead times"]
    assert c.delete(f"{url}/{first['id']}", params=_q(tenant_a)).status_code == 200


def test_record_shape_and_the_requests_a_supplier_is_on(client_as, tenant_a, db, tag):
    c = client_as(tenant_a)
    sup = _supplier(db, tenant_a, f"Shape {tag}")
    req = c.post("/api/sourcing/requests", params=_q(tenant_a),
                 json={"title": f"Req {tag}", "suppliers": [{"supplier_id": sup.id}]}).json()
    rec = c.get(f"{_base(sup.id)}/record", params=_q(tenant_a)).json()
    assert set(rec) == {"supplier", "approvals", "documents", "contacts", "interactions",
                        "requests", "rights", "today"}
    assert rec["supplier"]["name"] == sup.name and rec["rights"] == {"edit": True}
    assert [(x["request_id"], x["stage"]) for x in rec["requests"]] == [(req["id"], "invited")]
    # The existing supplier page still answers on the same prefix.
    assert c.get(_base(sup.id)).status_code == 200


def test_a_producer_invited_before_it_was_a_supplier_shows_on_its_record(client_as, tenant_a, db, tag):
    bypass_rls_var.set(True)
    maker = Producer(name=f"Pellwick{tag} Chemicals", normalized_name=f"pellwick{tag} chemicals",
                     hq_country="Testland", source="test")
    db.add(maker)
    db.commit()
    try:
        c = client_as(tenant_a)
        req = c.post("/api/sourcing/requests", params=_q(tenant_a),
                     json={"title": f"Req {tag}", "suppliers": [{"producer_id": str(maker.id)}]}).json()
        assert req["suppliers"][0]["supplier_id"] is None
        later = Supplier(team_id=tenant_a["team_id"], name=f"Pellwick {tag}", producer_id=maker.id)
        bypass_rls_var.set(True)
        db.add(later)
        db.commit()
        rec = c.get(f"{_base(later.id)}/record", params=_q(tenant_a)).json()
        assert [(x["request_id"], x["stage"]) for x in rec["requests"]] == [(req["id"], "invited")]
    finally:
        bypass_rls_var.set(True)
        db.query(Supplier).filter(Supplier.producer_id == maker.id).update(
            {"producer_id": None}, synchronize_session=False)
        db.query(Producer).filter(Producer.id == maker.id).delete(synchronize_session=False)
        db.commit()


# ── Rights and tenancy ───────────────────────────────────────────────────────

def _seed_record(db, tenant, sup):
    bypass_rls_var.set(True)
    t = tenant["team_id"]
    rows = {
        "approvals": SupplierApproval(team_id=t, supplier_id=sup.id, pid="P", state="in_qualification"),
        "documents": SupplierDocument(team_id=t, supplier_id=sup.id, doc_type="sds", status="missing"),
        "contacts": SupplierContact(team_id=t, supplier_id=sup.id, name="Kim"),
        "interactions": SupplierInteraction(team_id=t, supplier_id=sup.id, kind="note", summary="Seeded",
                                            occurred_on=date.today()),
    }
    db.add_all(rows.values())
    db.commit()
    return {k: str(v.id) for k, v in rows.items()}


_BODIES = {"approvals": {"pid": "Q"}, "documents": {"doc_type": "tds"},
           "contacts": {"name": "Lee"}, "interactions": {"kind": "note", "summary": "x"}}
_PATCH = {"approvals": {"notes": "x"}, "documents": {"reference": "x"},
          "contacts": {"role": "x"}, "interactions": {"summary": "y"}}


def _writes(sid, ids):
    out = []
    for kind, item in ids.items():
        out += [("post", f"{_base(sid)}/{kind}", _BODIES[kind]),
                ("patch", f"{_base(sid)}/{kind}/{item}", _PATCH[kind]),
                ("delete", f"{_base(sid)}/{kind}/{item}", None)]
    return out


def _call(c, method, path, params, body):
    kw = {"params": params}
    if body is not None:
        kw["json"] = body
    return getattr(c, method)(path, **kw)


def _intact(db, ids):
    bypass_rls_var.set(True)
    db.expire_all()
    for model, key in ((SupplierApproval, "approvals"), (SupplierDocument, "documents"),
                       (SupplierContact, "contacts"), (SupplierInteraction, "interactions")):
        row = db.get(model, uuid.UUID(ids[key]))
        assert row is not None, key
    assert db.get(SupplierApproval, uuid.UUID(ids["approvals"])).notes is None
    assert db.get(SupplierContact, uuid.UUID(ids["contacts"])).role is None


def test_a_member_reads_the_record_but_cannot_change_it(client_as, tenant_a, user_factory, db, tag):
    sup = _supplier(db, tenant_a, f"Read only {tag}")
    ids = _seed_record(db, tenant_a, sup)
    member = client_as(_member(db, user_factory, tenant_a))
    rec = member.get(f"{_base(sup.id)}/record", params=_q(tenant_a))
    assert rec.status_code == 200 and rec.json()["rights"] == {"edit": False}
    assert len(rec.json()["approvals"]) == 1
    for method, path, body in _writes(sup.id, ids):
        assert _call(member, method, path, _q(tenant_a), body).status_code == 403, (method, path)
    _intact(db, ids)


def test_another_team_can_neither_read_nor_write_the_record(client_as, tenant_a, tenant_b, db, tag):
    sup = _supplier(db, tenant_a, f"Private {tag}")
    ids = _seed_record(db, tenant_a, sup)
    b = client_as(tenant_b)
    assert b.get(f"{_base(sup.id)}/record", params=_q(tenant_a)).status_code == 403
    assert b.get(f"{_base(sup.id)}/record", params=_q(tenant_b)).status_code == 404
    for method, path, body in _writes(sup.id, ids):
        assert _call(b, method, path, _q(tenant_a), body).status_code == 403, (method, path)
        assert _call(b, method, path, _q(tenant_b), body).status_code == 404, (method, path)
    _intact(db, ids)


def test_someone_in_both_teams_cannot_move_rows_across(client_as, tenant_a, tenant_b, user_factory, db, tag):
    both = _member(db, user_factory, tenant_a, role="admin")
    bypass_rls_var.set(True)
    db.add(TeamMembership(user_id=both["user_id"], team_id=tenant_b["team_id"], role="admin"))
    db.commit()
    sup_a = _supplier(db, tenant_a, f"A {tag}")
    sup_b = _supplier(db, tenant_b, f"B {tag}")
    prod_a = _product(db, tenant_a, f"A product {tag}")
    ids_a = _seed_record(db, tenant_a, sup_a)
    c = client_as(both)
    # A's supplier under team B, A's product on B's supplier, A's row through B's supplier.
    assert c.post(f"{_base(sup_a.id)}/contacts", params=_q(tenant_b), json={"name": "x"}).status_code == 404
    assert c.post(f"{_base(sup_b.id)}/approvals", params=_q(tenant_b),
                  json={"product_id": str(prod_a.id)}).status_code == 404
    assert c.patch(f"{_base(sup_b.id)}/contacts/{ids_a['contacts']}", params=_q(tenant_b),
                   json={"role": "x"}).status_code == 404
    req_a = c.post("/api/sourcing/requests", params=_q(tenant_a), json={"title": "A"}).json()
    assert c.post(f"{_base(sup_b.id)}/interactions", params=_q(tenant_b),
                  json={"kind": "note", "summary": "x", "request_id": req_a["id"]}).status_code == 404
    _intact(db, ids_a)


def test_rls_hides_and_refuses_other_team_record_rows(tenant_a, tenant_b, db, tag):
    sup = _supplier(db, tenant_a, f"Rls {tag}")
    ids = _seed_record(db, tenant_a, sup)
    bypass_rls_var.set(False)
    current_user_id_var.set(str(tenant_b["user_id"]))
    s = SessionLocal()
    try:
        for model, key in ((SupplierApproval, "approvals"), (SupplierDocument, "documents"),
                           (SupplierContact, "contacts"), (SupplierInteraction, "interactions")):
            assert s.query(model).filter(model.id == uuid.UUID(ids[key])).count() == 0, key
            assert s.query(model).filter(model.supplier_id == sup.id).delete(synchronize_session=False) == 0
        s.commit()
        for row in (SupplierContact(team_id=tenant_a["team_id"], supplier_id=sup.id, name="planted"),
                    SupplierDocument(team_id=tenant_a["team_id"], supplier_id=sup.id, doc_type="sds")):
            s.add(row)
            with pytest.raises(DBAPIError):
                s.commit()
            s.rollback()
    finally:
        s.close()
        bypass_rls_var.set(True)
    _intact(db, ids)


# ── Deleting a supplier ──────────────────────────────────────────────────────

def test_deleting_a_supplier_with_a_record_is_refused_and_keeps_everything(client_as, tenant_a, db, tag):
    """A supplier with a record (approvals, documents, contacts, contact log)
    can't be deleted: the delete refuses (409) and nothing is removed. The
    case where the record is removed first, and the request row keeps the
    name, is in test_supplier_delete_record_guard.py."""
    c = client_as(tenant_a)
    sup = _supplier(db, tenant_a, f"Leaving {tag}")
    name = sup.name
    ids = _seed_record(db, tenant_a, sup)
    req = c.post("/api/sourcing/requests", params=_q(tenant_a),
                 json={"title": f"Req {tag}", "suppliers": [{"supplier_id": sup.id}]}).json()
    assert c.delete(_base(sup.id)).status_code == 409
    bypass_rls_var.set(True)
    db.expire_all()
    assert db.get(SupplierContact, uuid.UUID(ids["contacts"])) is not None
    assert db.get(SupplierApproval, uuid.UUID(ids["approvals"])) is not None
    row = db.query(SourcingRequestSupplier).filter(
        SourcingRequestSupplier.request_id == uuid.UUID(req["id"])).one()
    assert row.supplier_id == sup.id and row.name == name
    assert db.get(SourcingRequest, uuid.UUID(req["id"])) is not None
