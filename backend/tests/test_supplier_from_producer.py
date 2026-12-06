""""Add as supplier" from a Library product's producers (restore round R-FLOW).

POST /api/suppliers/from-producer makes one team supplier from one catalogue
producer, already linked to it, in one call; returns the existing supplier
when the team has one for that producer; refuses a bucket, an unknown
producer, a name clash and a role without `suppliers.edit`.

Producers here are invented names with a random tag, created for the test
and deleted after it: `producers` is a platform table.
"""
from __future__ import annotations

import uuid

import pytest

from app.models.audit_log import AuditLog
from app.models.producer import Producer, ProducerFormula
from app.models.supplier import Supplier
from app.models.team import TeamMembership
from app.services import intel_reference


@pytest.fixture
def lib(db):
    """Two invented companies and one bucket, each with a Library link."""
    tag = uuid.uuid4().hex[:8]
    made = []

    def producer(name, *, bucket=False):
        p = Producer(name=name, normalized_name=name.strip().casefold(), is_bucket=bucket,
                     hq_country="Testland", source="test")
        db.add(p)
        db.flush()
        db.add(ProducerFormula(producer_id=p.id, subject_code=f"PFROM-{tag}-{len(made)}", source="test"))
        made.append(p)
        return p

    out = {
        "tag": tag,
        "maker": producer(f"Zelvaro{tag} Chemicals"),
        "other": producer(f"Tribeck{tag} Industries"),
        "bucket": producer(f"Assorted {tag} makers", bucket=True),
    }
    db.commit()
    intel_reference.reset_cache()
    yield out
    ids = [p.id for p in made]
    db.query(Supplier).filter(Supplier.producer_id.in_(ids)).update({"producer_id": None},
                                                                     synchronize_session=False)
    db.query(Producer).filter(Producer.id.in_(ids)).delete(synchronize_session=False)
    db.commit()
    intel_reference.reset_cache()


def _post(c, tenant, producer_id):
    return c.post("/api/suppliers/from-producer", params={"team_id": str(tenant["team_id"])},
                  json={"producer_id": str(producer_id) if producer_id else None})


def test_adds_a_linked_supplier_once(client_as, tenant_a, db, lib):
    c = client_as(tenant_a)
    r = _post(c, tenant_a, lib["maker"].id)
    assert r.status_code == 201, r.text
    body = r.json()
    assert body["created"] is True
    sup = body["supplier"]
    assert sup["name"] == f"Zelvaro{lib['tag']} Chemicals"
    assert sup["country"] == "Testland"
    assert sup["producer_id"] == str(lib["maker"].id)

    db.expire_all()
    row = db.get(Supplier, sup["id"])
    assert row.team_id == tenant_a["team_id"] and row.producer_id == lib["maker"].id

    # The supplier page reads it as linked.
    page = c.get(f"/api/suppliers/{sup['id']}").json()
    assert page["supplier"]["producer"]["id"] == str(lib["maker"].id)

    # A second click returns the same supplier, no duplicate.
    again = _post(c, tenant_a, lib["maker"].id)
    assert again.status_code == 200, again.text
    assert again.json() == {"created": False, "supplier": sup}
    n = db.query(Supplier).filter(Supplier.team_id == tenant_a["team_id"],
                                  Supplier.producer_id == lib["maker"].id).count()
    assert n == 1

    events = [(a.event_type, (a.new_value or {}).get("source"))
              for a in db.query(AuditLog).filter(AuditLog.entity_type == "supplier",
                                                 AuditLog.entity_id == str(sup["id"]))
              .order_by(AuditLog.timestamp)]
    assert sorted(events) == [("create", "library"), ("link_producer", "library")]


def test_an_existing_linked_supplier_is_returned(client_as, tenant_a, db, lib):
    s = Supplier(team_id=tenant_a["team_id"], name="Our own spelling", producer_id=lib["other"].id)
    db.add(s)
    db.commit()
    r = _post(client_as(tenant_a), tenant_a, lib["other"].id)
    assert r.status_code == 200, r.text
    assert r.json()["created"] is False and r.json()["supplier"]["id"] == s.id


def test_a_same_name_unlinked_supplier_is_a_conflict(client_as, tenant_a, db, lib, monkeypatch):
    # A name the resolver leaves unmatched (as for a name it reads as several
    # companies): the team links that supplier rather than keeping two.
    from app.routers import suppliers as router_mod
    monkeypatch.setattr(router_mod, "team_producer_map", lambda db, team_id: {})
    s = Supplier(team_id=tenant_a["team_id"], name=f"zelvaro{lib['tag']} chemicals")
    db.add(s)
    db.commit()
    r = _post(client_as(tenant_a), tenant_a, lib["maker"].id)
    assert r.status_code == 409, r.text
    db.expire_all()
    assert db.query(Supplier).filter(Supplier.team_id == tenant_a["team_id"],
                                     Supplier.producer_id == lib["maker"].id).count() == 0


def test_a_bucket_unknown_or_missing_producer_is_refused(client_as, tenant_a, db, lib):
    c = client_as(tenant_a)
    assert _post(c, tenant_a, lib["bucket"].id).status_code == 422
    assert _post(c, tenant_a, uuid.uuid4()).status_code == 422
    assert _post(c, tenant_a, None).status_code == 422
    assert db.query(Supplier).filter(Supplier.team_id == tenant_a["team_id"],
                                     Supplier.producer_id == lib["bucket"].id).count() == 0


def test_a_member_cannot_add(client_as, tenant_a, user_factory, db, lib):
    member = user_factory()
    db.add(TeamMembership(user_id=member["user_id"], team_id=tenant_a["team_id"], role="member"))
    db.commit()
    assert _post(client_as(member), tenant_a, lib["maker"].id).status_code == 403
    assert db.query(Supplier).filter(Supplier.producer_id == lib["maker"].id).count() == 0


def test_another_team_cannot_add_to_this_one(client_as, tenant_a, tenant_b, db, lib):
    assert _post(client_as(tenant_b), tenant_a, lib["maker"].id).status_code == 403
    assert db.query(Supplier).filter(Supplier.producer_id == lib["maker"].id).count() == 0


def test_rows_on_sourcing_requests_point_at_the_new_supplier(client_as, tenant_a, db, lib):
    """A Library producer invited to a sourcing request before it was a team
    supplier: "Add as supplier" points that request row at the new supplier, so
    the request page and the supplier record agree without a second lookup."""
    from app.database import bypass_rls_var
    from app.models.sourcing import SourcingRequestSupplier
    c = client_as(tenant_a)
    q = {"team_id": str(tenant_a["team_id"])}
    req = c.post("/api/sourcing/requests", params=q, json={"title": f"Req {lib['tag']}"}).json()
    row = c.post(f"/api/sourcing/requests/{req['id']}/suppliers", params=q,
                 json={"producer_id": str(lib["maker"].id)}).json()
    assert row["supplier_id"] is None
    sup = _post(c, tenant_a, lib["maker"].id).json()["supplier"]
    bypass_rls_var.set(True)
    db.expire_all()
    assert db.get(SourcingRequestSupplier, uuid.UUID(row["id"])).supplier_id == sup["id"]
    detail = c.get(f"/api/sourcing/requests/{req['id']}", params=q).json()
    assert detail["suppliers"][0]["supplier_id"] == sup["id"]
