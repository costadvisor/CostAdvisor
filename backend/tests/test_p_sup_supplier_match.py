"""A team supplier records which catalogue producer it is (consolidation C2).

The matcher suggests (with a confidence and a reason), owners and admins set
or clear the link, members read it, the backfill writes high-confidence links
only, and the supplier page and "You buy from them" read the stored link.

Producers here are invented names with a random tag, created for the test
and deleted after it: `producers` is a platform table.
"""
from __future__ import annotations

import importlib.util
import pathlib
import uuid

import pytest

from app.models.audit_log import AuditLog
from app.models.producer import Producer, ProducerAlias, ProducerFormula
from app.models.supplier import Supplier
from app.models.team import TeamMembership
from app.services import intel_reference
from app.services.supplier_match import HIGH, LOW, MEDIUM, match_supplier_name, search_producers


@pytest.fixture
def lib(db):
    """Three invented companies and one bucket, each with a Library link."""
    tag = uuid.uuid4().hex[:8]
    made = []

    def producer(name, *, bucket=False, aliases=()):
        p = Producer(name=name, normalized_name=name.strip().casefold(), is_bucket=bucket, hq_country="Testland",
                     source="test")
        db.add(p)
        db.flush()
        db.add(ProducerFormula(producer_id=p.id, subject_code=f"PSUP-{tag}-{len(made)}", source="test"))
        for a in aliases:
            db.add(ProducerAlias(producer_id=p.id, raw_value=a, normalized=a.casefold(),
                                 match_key=a.casefold(), source="test"))
        made.append(p)
        return p

    out = {
        "tag": tag,
        "base": producer(f"Quorvex{tag}", aliases=[f"QVX{tag} Holdings"]),
        "chem": producer(f"Quorvex{tag} Chemical"),
        "other": producer(f"Brennic{tag} Materials"),
        "bucket": producer(f"Various {tag} makers", bucket=True),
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


def _supplier(db, tenant, name, producer_id=None):
    s = Supplier(team_id=tenant["team_id"], name=name, producer_id=producer_id)
    db.add(s)
    db.commit()
    return s


# ── the matcher ─────────────────────────────────────────────────────────────

def test_exact_name_is_high(db, lib):
    r = match_supplier_name(db, f"quorvex{lib['tag']}")
    assert r.best and r.best.producer_id == str(lib["base"].id)
    assert (r.best.confidence, r.best.method) == (HIGH, "exact")
    assert r.best.reason


def test_recorded_spelling_is_high(db, lib):
    r = match_supplier_name(db, f"QVX{lib['tag']} Holdings")
    assert r.best and r.best.producer_id == str(lib["base"].id)
    assert (r.best.confidence, r.best.method) == (HIGH, "alias")


def test_company_form_is_medium_and_never_collapses_two_companies(db, lib):
    r = match_supplier_name(db, f"Quorvex{lib['tag']} GmbH")
    assert r.best and r.best.producer_id == str(lib["base"].id)
    assert (r.best.confidence, r.best.method) == (MEDIUM, "company_form")
    # "Quorvex Chemical Corporation" is Quorvex Chemical, not Quorvex.
    r = match_supplier_name(db, f"Quorvex{lib['tag']} Chemical Corporation")
    assert r.best and r.best.producer_id == str(lib["chem"].id)


def test_descriptor_match_is_low_and_two_fits_mean_no_best(db, lib):
    r = match_supplier_name(db, f"Quorvex{lib['tag']} Group")
    assert r.best is None
    assert {c.producer_id for c in r.candidates} == {str(lib["base"].id), str(lib["chem"].id)}
    assert all(c.confidence == LOW for c in r.candidates)
    assert "2 producers" in r.note


def test_a_bucket_is_never_a_candidate(db, lib):
    r = match_supplier_name(db, f"Various {lib['tag']} makers")
    assert str(lib["bucket"].id) not in {c.producer_id for c in r.candidates}
    assert r.best is None
    assert str(lib["bucket"].id) not in {c.producer_id for c in search_producers(db, f"various {lib['tag']}")}


def test_a_name_listing_several_companies_has_no_best(db, lib):
    r = match_supplier_name(db, f"Quorvex{lib['tag']} / Brennic{lib['tag']} Materials")
    assert r.best is None
    assert {c.producer_id for c in r.candidates} == {str(lib["base"].id), str(lib["other"].id)}
    assert "several companies" in r.note


def test_search_finds_by_any_word(db, lib):
    found = [c.producer_id for c in search_producers(db, f"brennic{lib['tag']}")]
    assert found == [str(lib["other"].id)]


# ── the link: suggest, set, clear, read ─────────────────────────────────────

def test_owner_links_and_clears_and_it_is_logged(client_as, tenant_a, db, lib):
    s = _supplier(db, tenant_a, f"Quorvex{lib['tag']}")
    c = client_as(tenant_a)
    team = {"team_id": str(tenant_a["team_id"])}

    # Not stored yet: suggested, not linked.
    row = next(x for x in c.get("/api/suppliers/overview", params=team).json()["suppliers"] if x["id"] == s.id)
    assert row["producer"] is None
    assert row["producer_link"]["state"] == "suggested"
    assert row["producer_link"]["suggestion"]["producer_id"] == str(lib["base"].id)

    m = c.get(f"/api/suppliers/{s.id}/producer-match").json()
    assert m["linked"] is None and m["best"]["confidence"] == HIGH

    r = c.put(f"/api/suppliers/{s.id}/producer", json={"producer_id": str(lib["base"].id)})
    assert r.status_code == 200, r.text
    assert r.json()["producer"]["id"] == str(lib["base"].id)
    db.expire_all()
    assert db.get(Supplier, s.id).producer_id == lib["base"].id

    row = next(x for x in c.get("/api/suppliers/overview", params=team).json()["suppliers"] if x["id"] == s.id)
    assert row["producer_link"]["state"] == "linked" and row["producer"]["name"] == f"Quorvex{lib['tag']}"
    mine = c.get(f"/api/suppliers/by-producer/{lib['base'].id}", params=team).json()["suppliers"]
    assert [x["id"] for x in mine] == [s.id]

    r = c.put(f"/api/suppliers/{s.id}/producer", json={"producer_id": None})
    assert r.status_code == 200 and r.json()["producer"] is None
    db.expire_all()
    assert db.get(Supplier, s.id).producer_id is None
    assert c.get(f"/api/suppliers/by-producer/{lib['base'].id}", params=team).json()["suppliers"] == []

    events = [a.event_type for a in db.query(AuditLog).filter(AuditLog.entity_type == "supplier",
                                                               AuditLog.entity_id == str(s.id))
              .order_by(AuditLog.timestamp)]
    # Both rows can carry the same timestamp in a fast run, so their order is
    # not fixed: check that each was logged once.
    assert sorted(events) == ["link_producer", "unlink_producer"]


def test_a_bucket_or_unknown_producer_is_refused(client_as, tenant_a, db, lib):
    s = _supplier(db, tenant_a, "Anything")
    c = client_as(tenant_a)
    assert c.put(f"/api/suppliers/{s.id}/producer", json={"producer_id": str(lib["bucket"].id)}).status_code == 422
    assert c.put(f"/api/suppliers/{s.id}/producer", json={"producer_id": str(uuid.uuid4())}).status_code == 422
    db.expire_all()
    assert db.get(Supplier, s.id).producer_id is None


def test_a_member_reads_the_link_but_cannot_set_it(client_as, tenant_a, user_factory, db, lib):
    s = _supplier(db, tenant_a, f"Quorvex{lib['tag']}", producer_id=lib["base"].id)
    member = user_factory()
    db.add(TeamMembership(user_id=member["user_id"], team_id=tenant_a["team_id"], role="member"))
    db.commit()
    c = client_as(member)

    page = c.get(f"/api/suppliers/{s.id}")
    assert page.status_code == 200, page.text
    body = page.json()
    assert body["supplier"]["producer"]["id"] == str(lib["base"].id)
    assert body["rights"]["link"] is False and body["grade"] is None
    assert c.get(f"/api/suppliers/{s.id}/producer-match").status_code == 200
    assert c.get(f"/api/suppliers/by-producer/{lib['base'].id}",
                 params={"team_id": str(tenant_a["team_id"])}).json()["suppliers"][0]["id"] == s.id
    assert c.put(f"/api/suppliers/{s.id}/producer", json={"producer_id": None}).status_code == 403
    db.expire_all()
    assert db.get(Supplier, s.id).producer_id == lib["base"].id


def test_another_team_cannot_read_or_set(client_as, tenant_a, tenant_b, db, lib):
    s = _supplier(db, tenant_a, f"Quorvex{lib['tag']}")
    c = client_as(tenant_b)
    assert c.get(f"/api/suppliers/{s.id}").status_code in (403, 404)
    assert c.get(f"/api/suppliers/{s.id}/producer-match").status_code in (403, 404)
    assert c.put(f"/api/suppliers/{s.id}/producer",
                 json={"producer_id": str(lib["base"].id)}).status_code in (403, 404)
    assert c.get(f"/api/suppliers/by-producer/{lib['base'].id}",
                 params={"team_id": str(tenant_a["team_id"])}).status_code == 403
    db.expire_all()
    assert db.get(Supplier, s.id).producer_id is None


def test_the_page_and_the_literal_routes_both_answer(client_as, tenant_a, db, lib):
    s = _supplier(db, tenant_a, f"Brennic{lib['tag']} Materials")
    c = client_as(tenant_a)
    page = c.get(f"/api/suppliers/{s.id}")
    assert page.status_code == 200, page.text
    body = page.json()
    assert body["supplier"]["id"] == s.id and body["team_id"] == str(tenant_a["team_id"])
    assert body["rights"]["link"] is True
    # /{supplier_id} is registered last, so the literal paths still resolve.
    team = {"team_id": str(tenant_a["team_id"])}
    for path in ("/api/suppliers/overview", "/api/suppliers/trust-scores", "/api/suppliers/benchmark"):
        assert c.get(path, params=team).status_code == 200, path
    assert c.get("/api/suppliers/999999999").status_code == 404


def test_creating_a_supplier_does_not_link_it(client_as, tenant_a, db, lib):
    r = client_as(tenant_a).post(f"/api/suppliers/?team_id={tenant_a['team_id']}",
                                 json={"name": f"Quorvex{lib['tag']}"})
    assert r.status_code == 201, r.text
    assert r.json()["producer_id"] is None


# ── the backfill ────────────────────────────────────────────────────────────

def _backfill():
    path = pathlib.Path(__file__).resolve().parent.parent / "scripts" / "backfill_supplier_producers.py"
    spec = importlib.util.spec_from_file_location("_backfill_supplier_producers", path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def test_backfill_dry_runs_by_default_and_applies_high_only(tenant_a, db, lib):
    tag = lib["tag"]
    exact = _supplier(db, tenant_a, f"Quorvex{tag}")
    medium = _supplier(db, tenant_a, f"Brennic{tag} Materials GmbH")
    loose = _supplier(db, tenant_a, f"Quorvex{tag} Group")
    kept = _supplier(db, tenant_a, f"QVX{tag} Holdings", producer_id=lib["other"].id)
    bf = _backfill()
    lines: list[str] = []

    counts = bf.run([tenant_a["team_id"]], apply=False, out=lines.append)[str(tenant_a["team_id"])]
    assert counts == {"linked": 0, "would_link": 1, "kept": 1, "left": 2}
    db.expire_all()
    assert db.get(Supplier, exact.id).producer_id is None

    counts = bf.run([tenant_a["team_id"]], apply=True, out=lines.append)[str(tenant_a["team_id"])]
    assert counts == {"linked": 1, "would_link": 0, "kept": 1, "left": 2}
    db.expire_all()
    assert db.get(Supplier, exact.id).producer_id == lib["base"].id
    assert db.get(Supplier, medium.id).producer_id is None      # medium: a person confirms it
    assert db.get(Supplier, loose.id).producer_id is None
    assert db.get(Supplier, kept.id).producer_id == lib["other"].id  # a stored link is never overwritten

    # Idempotent: a second run finds nothing new to write.
    counts = bf.run([tenant_a["team_id"]], apply=True, out=lines.append)[str(tenant_a["team_id"])]
    assert counts == {"linked": 0, "would_link": 0, "kept": 2, "left": 2}
    audit = db.query(AuditLog).filter(AuditLog.entity_type == "supplier",
                                      AuditLog.entity_id == str(exact.id)).all()
    assert [(a.event_type, a.new_value["source"]) for a in audit] == [("link_producer", "backfill")]
