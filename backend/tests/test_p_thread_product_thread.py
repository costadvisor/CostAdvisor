"""Consolidation C9 (P-THREAD): one thread on the product page.

GET /api/cost-models/:id/thread read-merges what already exists, in date
order: the negotiation status changes (activity log), the supplier's claims,
team notes with their replies, the recorded outcome and the Strategy actions
that name the line (and their status changes). One "save the outcome" writes
the version, the flag and a note within seconds; they read as one outcome
entry. Rights follow the endpoints that own each write.

Also C6 on the product page: `line_answer` carries the spend beside the
signed "a year at today's gap".
"""
from __future__ import annotations

import uuid
from datetime import datetime, timedelta, timezone

import pytest
from sqlalchemy import text

from app.models.actual_volume import ActualVolume
from app.models.collaboration import CostModelNote
from app.models.cost_model import CostModel
from app.models.price_data import ActualPrice
from app.models.product import Product
from app.models.team import TeamMembership
from app.services import product_home

SLUG = "coagulants"


def _line(client, db, tenant, *, price=339.0, volume=500.0):
    """A product line with a one-line formula (base 300, Q1-25), a price paid
    and a volume in Q2-26."""
    p = Product(id=uuid.uuid4(), team_id=tenant["team_id"], created_by=tenant["user_id"],
                name=f"Thread {uuid.uuid4().hex[:6]}", unit="t")
    db.add(p)
    db.commit()
    r = client.post(f"/api/cost-models?team_id={tenant['team_id']}", json={
        "product_id": str(p.id), "region": "Europe", "currency": "EUR",
        "formula": {"base_price": 300, "base_year": 2025, "base_quarter": 1,
                    "margin_type": "pct", "margin_value": 0,
                    "components": [{"label": "Feed", "weight": 1.0, "component_type": "fixed"}]},
    })
    assert r.status_code == 201, r.text
    cm_id = uuid.UUID(r.json()["id"])
    db.add(ActualPrice(cost_model_id=cm_id, uploaded_by=tenant["user_id"], year=2026, quarter=2, price=price))
    db.add(ActualVolume(cost_model_id=cm_id, uploaded_by=tenant["user_id"], year=2026, quarter=2,
                        volume=volume, unit="t"))
    db.commit()
    return p, cm_id


def _cleanup(db, product_id):
    db.execute(text("DELETE FROM cost_models WHERE product_id = :p"), {"p": str(product_id)})
    db.execute(text("DELETE FROM products WHERE id = :p"), {"p": str(product_id)})
    db.commit()


def _kinds(thread):
    return [e["kind"] for e in thread["entries"]]


@pytest.mark.usefixtures("content_loaded")
def test_the_thread_merges_every_source_in_date_order(client_as, tenant_a, db):
    c = client_as(tenant_a)
    p, cm_id = _line(c, db, tenant_a)
    try:
        assert c.put(f"/api/cost-models/{cm_id}/flag", json={"negotiation_state": "in_negotiation"}).status_code == 200
        # Same state again is no change: it does not show.
        assert c.put(f"/api/cost-models/{cm_id}/flag", json={"negotiation_state": "in_negotiation"}).status_code == 200
        r = c.post(f"/api/negotiation-prep/{cm_id}/claims", json={
            "said": "Feed costs are up 12%", "year": 2026, "quarter": 2,
            "driver_label": "Feed", "claimed_change_pct": 12})
        assert r.status_code == 201, r.text
        note = c.post(f"/api/cost-models/{cm_id}/notes", json={"body": "Asked for their breakdown."}).json()
        c.post(f"/api/cost-models/{cm_id}/notes", json={"body": "Received.", "parent_note_id": note["id"]})
        act = c.post(f"/api/strategy/categories/{SLUG}/actions?team_id={tenant_a['team_id']}", json={
            "title": "Ask for an index-linked price", "cost_model_id": str(cm_id)})
        assert act.status_code == 201, act.text
        up = c.put(f"/api/strategy/actions/{act.json()['id']}?team_id={tenant_a['team_id']}",
                   json={"status": "In progress"})
        assert up.status_code == 200, up.text

        r = c.get(f"/api/cost-models/{cm_id}/thread")
        assert r.status_code == 200, r.text
        t = r.json()
        assert _kinds(t) == ["status", "claim", "note", "action", "action_status"]
        ats = [e["at"] for e in t["entries"]]
        assert ats == sorted(ats)

        status, claim, note_e, action, action_status = t["entries"]
        assert (status["from"], status["to"], status["to_label"]) == ("none", "in_negotiation", "In negotiation")
        assert status["by"]
        assert claim["said"] == "Feed costs are up 12%" and claim["driver_label"] == "Feed"
        assert claim["claimed_change_pct"] == 12 and claim["period_label"] == "Q2-26"
        assert note_e["body"] == "Asked for their breakdown." and note_e["can_delete"] is True
        assert [x["body"] for x in note_e["replies"]] == ["Received."]
        assert action["title"] == "Ask for an index-linked price" and action["status"] == "In progress"
        assert (action_status["from"], action_status["to"]) == ("Not started", "In progress")

        assert t["negotiation_state"] == "in_negotiation"
        assert t["state_since"]["by"] == status["by"]
        # The claim is logged for the quarter today's figures are for; the
        # picker offers the formula's lines.
        assert t["claim_period"]["label"] == "Q2-26"
        assert t["claim_drivers"] == ["Feed"]
        assert t["can"] == {"note": True, "claim": True, "status": True, "outcome": True,
                            "action": bool(t["action_categories"]), "strategy": True}
    finally:
        _cleanup(db, p.id)


def test_one_outcome_save_reads_as_one_entry(client_as, tenant_a, db):
    c = client_as(tenant_a)
    p, cm_id = _line(c, db, tenant_a)
    try:
        # A note written just before the save is not part of it.
        before = c.post(f"/api/cost-models/{cm_id}/notes", json={"body": "Call at 3pm."}).json()
        db.query(CostModelNote).filter(CostModelNote.id == uuid.UUID(before["id"])).update(
            {"created_at": datetime.now(timezone.utc) - timedelta(seconds=30)})
        db.commit()
        # What the outcome form sends: the agreed price from the next quarter,
        # the flag, the buyer's note.
        r = c.post(f"/api/cost-models/{cm_id}/renegotiate", json={
            "base_price": 305, "base_year": 2026, "base_quarter": 3, "margin_type": "pct", "margin_value": 0,
            "components": [{"label": "Feed", "weight": 1.0, "component_type": "fixed"}]})
        assert r.status_code == 201, r.text
        assert c.put(f"/api/cost-models/{cm_id}/flag", json={"negotiation_state": "agreed"}).status_code == 200
        c.post(f"/api/cost-models/{cm_id}/notes", json={"body": "Index-linked from Q3-26."})
        # A note written a day later is its own entry.
        later = c.post(f"/api/cost-models/{cm_id}/notes", json={"body": "First invoice at the new price."}).json()
        db.query(CostModelNote).filter(CostModelNote.id == uuid.UUID(later["id"])).update(
            {"created_at": datetime.now(timezone.utc) + timedelta(days=1)})
        db.commit()

        t = c.get(f"/api/cost-models/{cm_id}/thread").json()
        assert _kinds(t) == ["note", "outcome", "note"]
        first, out, note = t["entries"]
        assert first["body"] == "Call at 3pm."
        assert out["agreed_price"] == 305.0 and out["from_label"] == "Q3-26"
        assert out["last_paid"] == 339.0 and out["reduction_vs_last_paid"] == 34.0
        assert out["reduction_per_year"] == 34.0 * 500
        assert [x["kind"] for x in out["parts"]] == ["status", "note"]
        assert out["parts"][0]["to"] == "agreed"
        assert out["parts"][1]["body"] == "Index-linked from Q3-26."
        assert note["body"] == "First invoice at the new price."
        assert t["state_since"]["by"] == out["by"]
    finally:
        _cleanup(db, p.id)


def test_a_member_reads_and_adds_notes_but_not_the_status(client_as, tenant_a, tenant_b, user_factory, db):
    c = client_as(tenant_a)
    p, cm_id = _line(c, db, tenant_a)
    member = user_factory()
    db.add(TeamMembership(user_id=member["user_id"], team_id=tenant_a["team_id"], role="member"))
    db.commit()
    try:
        c.post(f"/api/cost-models/{cm_id}/notes", json={"body": "Owner's note."})
        m = client_as(member)
        t = m.get(f"/api/cost-models/{cm_id}/thread").json()
        assert t["can"]["note"] and t["can"]["claim"]
        assert not t["can"]["status"] and not t["can"]["outcome"]
        # Another member's note: only its author or an editor may delete it.
        assert t["entries"][0]["can_delete"] is False
        assert m.post(f"/api/cost-models/{cm_id}/notes", json={"body": "Member's note."}).status_code == 201
        assert m.put(f"/api/cost-models/{cm_id}/flag", json={"negotiation_state": "agreed"}).status_code == 403
        # Another team sees nothing.
        assert client_as(tenant_b).get(f"/api/cost-models/{cm_id}/thread").status_code in (403, 404)
    finally:
        _cleanup(db, p.id)


def test_line_answer_carries_the_spend_beside_the_gap(client_as, tenant_a, db):
    c = client_as(tenant_a)
    p, cm_id = _line(c, db, tenant_a, price=290.0, volume=400.0)
    try:
        cm = db.get(CostModel, cm_id)
        a = product_home.line_answer(db, cm)
        assert a["paid"] == 290.0 and a["volume_4q"] == 400.0
        assert a["spend"] == 290.0 * 400
        # Signed for the lists; a page shows max(0, per_year).
        assert a["per_year"] == round(a["gap"] * 400)
    finally:
        _cleanup(db, p.id)
