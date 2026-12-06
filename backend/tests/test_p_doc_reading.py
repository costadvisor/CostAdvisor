"""One "Read a supplier document" flow (consolidation C4, package P-DOC).

/supplier-documents reads a PDF once (POST /api/quotes/read), shows what it
says, then asks "prices we paid, or a quote to check?". The answer's branch
builds its draft from the sealed reading:

    prices -> POST /api/price-lists/from-reading -> the price-list draft
    quote  -> POST /api/quotes/from-reading      -> the quote draft

What matters here:
- the file is read once across read + continue, and the read stores nothing;
- each branch lands the same draft its older /extract endpoint would;
- a sealed reading is bound to its team and person, cannot be altered, lapses,
  and can never pass as a sign-in token (nor a sign-in token as a reading);
- permissions and a cross-team supplier are refused as on /extract.

`extract_quote` is mocked at the router boundary, as in the quote and
price-list tests, so nothing here depends on PDF rendering.
"""
from __future__ import annotations

import uuid
from datetime import timedelta

import pytest
from sqlalchemy import text

from app.database import bypass_rls_var
from app.models.cost_model import CostModel
from app.models.price_data import ActualPrice
from app.models.product import Product
from app.models.supplier import Supplier
from app.models.team import TeamMembership
from app.services import quote_extraction as qe


def _field(value, conf=0.9, snippet="x"):
    return {"value": value, "confidence": conf, "locator": {"page": 1, "snippet": snippet}}


LINES = [
    {"product_reference": _field("Ferric chloride 40% solution"), "price": _field(339.0),
     "currency": _field("EUR"), "unit": _field("t"), "quote_date": _field("2026-04-15")},
    {"product_reference": _field("Something we do not buy"), "price": _field(120.5),
     "currency": _field("EUR")},
]


@pytest.fixture
def read_counter(monkeypatch):
    """Counts reads of the file across both routers."""
    calls = []

    def fake(content, filename):
        calls.append(filename)
        return {"extracted_text": "mock text", "lines": LINES}

    monkeypatch.setattr("app.routers.quotes.extract_quote", fake)
    monkeypatch.setattr("app.routers.price_lists.extract_quote", fake)
    return calls


def _read(c, team_id, name="kemira-q2.pdf"):
    return c.post(
        f"/api/quotes/read?team_id={team_id}",
        files={"file": (name, b"%PDF-fake", "application/pdf")},
    )


def _cleanup(db, quote_runs=(), price_runs=(), cost_models=(), products=(), suppliers=()):
    bypass_rls_var.set(True)
    for rid in quote_runs:
        db.execute(text("DELETE FROM quote_extraction_runs WHERE id = :i"), {"i": str(rid)})
    for rid in price_runs:
        db.execute(text("DELETE FROM price_list_runs WHERE id = :i"), {"i": str(rid)})
    for cid in cost_models:
        db.execute(text("DELETE FROM actual_prices WHERE cost_model_id = :i"), {"i": str(cid)})
        db.execute(text("DELETE FROM cost_models WHERE id = :i"), {"i": str(cid)})
    for pid in products:
        db.execute(text("DELETE FROM products WHERE id = :i"), {"i": str(pid)})
    for sid in suppliers:
        db.execute(text("DELETE FROM suppliers WHERE id = :i"), {"i": sid})
    db.commit()


def _count(db, table, team_id):
    bypass_rls_var.set(True)
    return db.execute(text(f"SELECT count(*) FROM {table} WHERE team_id = :t"), {"t": str(team_id)}).scalar()


# ── the read ─────────────────────────────────────────────────────────────────

def test_read_returns_lines_and_stores_nothing(db, tenant_a, client_as, read_counter):
    c = client_as(tenant_a)
    r = _read(c, tenant_a["team_id"])
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["filename"] == "kemira-q2.pdf"
    assert body["lines"] == LINES
    assert body["text_found"] is True
    assert isinstance(body["reading"], str) and body["reading"]
    assert read_counter == ["kemira-q2.pdf"]
    assert _count(db, "quote_extraction_runs", tenant_a["team_id"]) == 0
    assert _count(db, "price_list_runs", tenant_a["team_id"]) == 0


def test_unreadable_file_is_a_400_with_the_reason(tenant_a, client_as, monkeypatch):
    def broken(content, filename):
        raise ValueError(f"Could not read '{filename}' as a PDF: bad bytes")

    monkeypatch.setattr("app.routers.quotes.extract_quote", broken)
    r = _read(client_as(tenant_a), tenant_a["team_id"], name="scan.pdf")
    assert r.status_code == 400
    assert "scan.pdf" in r.json()["detail"]


# ── the two branches ─────────────────────────────────────────────────────────

def test_quote_branch_builds_the_quote_draft_without_reading_again(db, tenant_a, client_as, read_counter):
    c = client_as(tenant_a)
    tid = tenant_a["team_id"]
    run_id = None
    try:
        reading = _read(c, tid).json()["reading"]
        r = c.post(f"/api/quotes/from-reading?team_id={tid}", json={"reading": reading})
        assert r.status_code == 201, r.text
        run = r.json()
        run_id = run["id"]
        assert run["filename"] == "kemira-q2.pdf"
        assert run["extracted_text"] == "mock text"
        assert [line["fields"] for line in run["lines"]] == LINES
        assert all(line["status"] == "pending" for line in run["lines"])
        # One read of the file across read + continue.
        assert read_counter == ["kemira-q2.pdf"]
        # The draft is the same one /quotes lists and reopens.
        listed = c.get("/api/quotes/runs", params={"team_id": str(tid)}).json()
        assert [x["id"] for x in listed] == [run_id]
        assert c.get("/api/quotes/records", params={"team_id": str(tid)}).json() == []
    finally:
        _cleanup(db, quote_runs=[run_id] if run_id else [])


def test_prices_branch_builds_the_matched_price_list_draft(db, tenant_a, client_as, read_counter):
    c = client_as(tenant_a)
    tid, uid = tenant_a["team_id"], tenant_a["user_id"]
    bypass_rls_var.set(True)
    sup = Supplier(team_id=tid, name="Kemira")
    db.add(sup)
    db.flush()
    prod = Product(id=uuid.uuid4(), team_id=tid, created_by=uid, name="Ferric chloride 40% solution",
                   formula="FeCl3", unit="t")
    db.add(prod)
    db.flush()
    cm = CostModel(id=uuid.uuid4(), team_id=tid, product_id=prod.id, created_by=uid,
                   supplier_id=sup.id, region="Europe", currency="EUR")
    db.add(cm)
    db.commit()
    sup_id, cm_id, prod_id = sup.id, cm.id, prod.id
    run_id = None
    try:
        reading = _read(c, tid).json()["reading"]
        r = c.post(f"/api/price-lists/from-reading?team_id={tid}",
                   json={"reading": reading, "supplier_id": sup_id})
        assert r.status_code == 201, r.text
        run = r.json()
        run_id = run["id"]
        assert run["supplier_id"] == sup_id
        assert run["filename"] == "kemira-q2.pdf"
        first, second = run["rows"]
        assert first["matched_cost_model_id"] == str(cm_id)
        assert first["match_confidence"] == "exact"
        assert (first["period_year"], first["period_quarter"]) == (2026, 2)
        assert second["matched_cost_model_id"] is None
        assert read_counter == ["kemira-q2.pdf"]
        # A draft only: nothing reaches prices paid before an explicit commit.
        assert db.query(ActualPrice).filter(ActualPrice.cost_model_id == cm_id).count() == 0

        # The rest of the back half is the existing one, unchanged.
        r = c.post(f"/api/price-lists/runs/{run_id}/commit", json={"rows": [{"row_id": first["id"]}]})
        assert r.status_code == 200, r.text
        assert r.json()["committed"] == 1
        db.expire_all()
        ap = db.query(ActualPrice).filter(ActualPrice.cost_model_id == cm_id).one()
        assert float(ap.price) == 339.0 and (ap.year, ap.quarter) == (2026, 2)
        assert ap.source_file == "kemira-q2.pdf"
    finally:
        _cleanup(db, price_runs=[run_id] if run_id else [], cost_models=[cm_id],
                 products=[prod_id], suppliers=[sup_id])


def test_prices_branch_refuses_another_teams_supplier(db, tenant_a, tenant_b, client_as, read_counter):
    bypass_rls_var.set(True)
    other = Supplier(team_id=tenant_b["team_id"], name="Not yours")
    db.add(other)
    db.commit()
    other_id = other.id
    try:
        c = client_as(tenant_a)
        reading = _read(c, tenant_a["team_id"]).json()["reading"]
        r = c.post(f"/api/price-lists/from-reading?team_id={tenant_a['team_id']}",
                   json={"reading": reading, "supplier_id": other_id})
        assert r.status_code == 400
        assert _count(db, "price_list_runs", tenant_a["team_id"]) == 0
    finally:
        _cleanup(db, suppliers=[other_id])


# ── the sealed reading ───────────────────────────────────────────────────────

def test_altered_reading_is_refused(db, tenant_a, client_as, read_counter):
    c = client_as(tenant_a)
    tid = tenant_a["team_id"]
    reading = _read(c, tid).json()["reading"]
    head, payload, sig = reading.split(".")
    altered = f"{head}.{payload[:-4]}AAAA.{sig}"
    for url in (f"/api/quotes/from-reading?team_id={tid}", f"/api/price-lists/from-reading?team_id={tid}"):
        r = c.post(url, json={"reading": altered})
        assert r.status_code == 400, url
        assert "Drop the file again" in r.json()["detail"]
    assert _count(db, "quote_extraction_runs", tid) == 0
    assert _count(db, "price_list_runs", tid) == 0


def test_reading_is_bound_to_its_team_and_person():
    team, user = uuid.uuid4(), uuid.uuid4()
    sealed = qe.seal_reading({"extracted_text": "t", "lines": LINES}, "a.pdf", team, user)
    opened = qe.open_reading(sealed, team, user)
    assert opened == {"filename": "a.pdf", "extracted_text": "t", "lines": LINES}
    with pytest.raises(qe.ReadingError):
        qe.open_reading(sealed, uuid.uuid4(), user)
    with pytest.raises(qe.ReadingError):
        qe.open_reading(sealed, team, uuid.uuid4())


def test_reading_lapses(monkeypatch):
    team, user = uuid.uuid4(), uuid.uuid4()
    monkeypatch.setattr(qe, "READING_TTL", timedelta(seconds=-5))
    sealed = qe.seal_reading({"extracted_text": "", "lines": []}, "a.pdf", team, user)
    with pytest.raises(qe.ReadingError, match="expired"):
        qe.open_reading(sealed, team, user)


def test_reading_never_passes_as_a_sign_in_token_nor_the_reverse(tenant_a, client, read_counter, client_as):
    reading = _read(client_as(tenant_a), tenant_a["team_id"]).json()["reading"]
    client.cookies.set("ca_token", reading)
    assert client.get("/auth/me").status_code == 401
    with pytest.raises(qe.ReadingError):
        qe.open_reading(tenant_a["token"], tenant_a["team_id"], tenant_a["user_id"])


def test_another_team_cannot_use_a_reading(db, tenant_a, tenant_b, client_as, read_counter):
    reading = _read(client_as(tenant_a), tenant_a["team_id"]).json()["reading"]
    c_b = client_as(tenant_b)
    r = c_b.post(f"/api/quotes/from-reading?team_id={tenant_b['team_id']}", json={"reading": reading})
    assert r.status_code == 400
    # And tenant B cannot post into tenant A's team at all.
    r = c_b.post(f"/api/quotes/from-reading?team_id={tenant_a['team_id']}", json={"reading": reading})
    assert r.status_code == 403
    assert _count(db, "quote_extraction_runs", tenant_b["team_id"]) == 0
    assert _count(db, "quote_extraction_runs", tenant_a["team_id"]) == 0


# ── permissions ──────────────────────────────────────────────────────────────

def test_a_member_without_import_rights_cannot_read(db, tenant_a, user_factory, client_as, read_counter):
    member = user_factory()
    bypass_rls_var.set(True)
    db.add(TeamMembership(user_id=member["user_id"], team_id=tenant_a["team_id"], role="member"))
    db.commit()
    try:
        r = _read(client_as(member), tenant_a["team_id"])
        assert r.status_code == 403
        assert read_counter == []
    finally:
        bypass_rls_var.set(True)
        db.execute(text("DELETE FROM team_memberships WHERE user_id = :u AND team_id = :t"),
                   {"u": str(member["user_id"]), "t": str(tenant_a["team_id"])})
        db.commit()


# ── the reader: wrapped table cells ──────────────────────────────────────────

def test_wrapped_table_cells_read_as_one_line():
    """A narrow column wraps its text and the PDF keeps the break. A wrapped
    date must still parse, and a wrapped product name must read as one name."""
    pages = [{"page": 1, "text": "", "tables": [[
        ["Product", "Unit\nprice", "Currency", "Delivery\nterms", "Date"],
        ["Ferric chloride 40%\nsolution", "339.00", "EUR", "DAP\nRotterdam", "2026-\n04-01"],
    ]]}]
    (line,) = qe._lines_from_tables(pages)
    assert line["product_reference"]["value"] == "Ferric chloride 40% solution"
    assert line["price"]["value"] == 339.0
    assert line["quote_date"]["value"] == "2026-04-01"
    assert (line["incoterm"]["value"], line["named_place"]["value"]) == ("DAP", "Rotterdam")
