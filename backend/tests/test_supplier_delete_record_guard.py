"""Deleting a supplier that has a supplier record is refused (profiles round,
Phase B, B3).

The record (approvals, documents, contacts, contact log) is the team's
history with the supplier, and it goes with the supplier by cascade. So the
delete answers 409, as it does for a supplier that cost models still name,
until those are removed. A supplier with nothing on it deletes as before, and
the sourcing requests it was on keep its row under its name.

Calls run as in the live app (no RLS bypass), so the guard's counts see what
the person sees. Suppliers here are invented names.
"""
from __future__ import annotations

import uuid
from datetime import date

import pytest

from app.database import bypass_rls_var, current_user_id_var
from app.models.sourcing import (
    SourcingRequest, SourcingRequestSupplier, SupplierApproval, SupplierContact,
    SupplierDocument, SupplierInteraction,
)
from app.models.supplier import Supplier


class _Live:
    """A TestClient whose calls carry no RLS bypass and no user id from the
    test thread (the wrapper tests/test_supplier_records.py uses)."""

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


def _q(tenant):
    return {"team_id": str(tenant["team_id"])}


def _supplier(db, tenant, name) -> Supplier:
    bypass_rls_var.set(True)
    s = Supplier(team_id=tenant["team_id"], name=name)
    db.add(s)
    db.commit()
    return s


def _exists(db, model, pk) -> bool:
    bypass_rls_var.set(True)
    db.expire_all()
    return db.get(model, pk) is not None


@pytest.mark.parametrize("kind", ["approval", "document", "contact", "interaction"])
def test_supplier_with_a_record_item_is_kept(client_as, tenant_a, db, tag, kind):
    sup = _supplier(db, tenant_a, f"Velmora {tag}")
    t = tenant_a["team_id"]
    row = {
        "approval": lambda: SupplierApproval(team_id=t, supplier_id=sup.id, pid="P", state="in_qualification"),
        "document": lambda: SupplierDocument(team_id=t, supplier_id=sup.id, doc_type="sds", status="missing"),
        "contact": lambda: SupplierContact(team_id=t, supplier_id=sup.id, name="Kim"),
        "interaction": lambda: SupplierInteraction(team_id=t, supplier_id=sup.id, kind="note",
                                                   summary="Seeded", occurred_on=date.today()),
    }[kind]()
    db.add(row)
    db.commit()
    model, pk = type(row), row.id

    r = client_as(tenant_a).delete(f"/api/suppliers/{sup.id}")
    assert r.status_code == 409, r.text
    detail = r.json()["detail"]
    assert sup.name in detail and "supplier record" in detail
    assert _exists(db, Supplier, sup.id)
    assert _exists(db, model, pk)


def test_message_counts_each_kind(client_as, tenant_a, db, tag):
    sup = _supplier(db, tenant_a, f"Quillon {tag}")
    t = tenant_a["team_id"]
    db.add_all([
        SupplierDocument(team_id=t, supplier_id=sup.id, doc_type="sds", status="missing"),
        SupplierDocument(team_id=t, supplier_id=sup.id, doc_type="tds", status="requested"),
        SupplierContact(team_id=t, supplier_id=sup.id, name="Kim"),
    ])
    db.commit()
    r = client_as(tenant_a).delete(f"/api/suppliers/{sup.id}")
    assert r.status_code == 409
    detail = r.json()["detail"]
    assert "2 documents" in detail and "1 contact" in detail
    assert "approval" not in detail and "contact log" not in detail


def test_record_removed_then_delete_keeps_request_rows(client_as, tenant_a, db, tag):
    """What the B1 cascade test protected, now in two steps: the record is
    removed through the API, then the supplier deletes, and the request it
    was on keeps its row under its name, no longer linked."""
    c = client_as(tenant_a)
    sup = _supplier(db, tenant_a, f"Tarnwell {tag}")
    sid, name = sup.id, sup.name
    base = f"/api/suppliers/{sid}"
    doc = c.post(f"{base}/documents", params=_q(tenant_a), json={"doc_type": "coa", "status": "missing"})
    assert doc.status_code == 201, doc.text
    req = c.post("/api/sourcing/requests", params=_q(tenant_a),
                 json={"title": f"Req {tag}", "suppliers": [{"supplier_id": sid}]})
    assert req.status_code == 201, req.text
    req_id = uuid.UUID(req.json()["id"])

    assert c.delete(base).status_code == 409
    assert c.delete(f"{base}/documents/{doc.json()['id']}", params=_q(tenant_a)).status_code == 200
    r = c.delete(base)
    assert r.status_code == 200, r.text

    assert not _exists(db, Supplier, sid)
    row = db.query(SourcingRequestSupplier).filter(SourcingRequestSupplier.request_id == req_id).one()
    assert row.supplier_id is None and row.name == name
    assert _exists(db, SourcingRequest, req_id)


def test_supplier_with_nothing_deletes(client_as, tenant_a, db, tag):
    sid = _supplier(db, tenant_a, f"Brisk {tag}").id
    r = client_as(tenant_a).delete(f"/api/suppliers/{sid}")
    assert r.status_code == 200, r.text
    assert not _exists(db, Supplier, sid)

