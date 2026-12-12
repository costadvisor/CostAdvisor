"""SCRUM-216 (NEWS-4), part 2: an accepted item reaches the report and the radar.

The ticket's acceptance criteria:
  * accept a fiberglass item: a recent developments draft with the item and
    link; publish it, and it's on the product page with its date,
  * the same accept creates a market signal that shows in the radar,
  * reject one: it's gone, and the reason is counted on the profile
    (tests/test_news_sort_queue.py).
"""
from __future__ import annotations

import uuid
from datetime import date, timedelta

import pytest
from sqlalchemy import text

from app.models.audit_log import AuditLog
from app.models.chemical_family import ChemicalFamily
from app.models.editorial import EditorialBlock
from app.models.formula_template import FormulaTemplate
from app.models.news import NewsItem
from app.models.product_line import ProductLine
from app.models.radar import MarketSignal
from app.models.region import Region
from app.schemas.search_profile import ProfileFields
from app.services.intel_catalogue import _blocks
from app.services.search_profiles import save_profile

NEWS_DATE = date.today() - timedelta(days=5)


@pytest.fixture(autouse=True)
def news_on(monkeypatch):
    from app.config import get_settings
    monkeypatch.setattr(get_settings(), "news_preview_emails", "*")


@pytest.fixture
def editor_user(user_factory):
    return user_factory(is_super_admin=True)


@pytest.fixture
def editor(editor_user, client_as):
    return client_as(editor_user)


@pytest.fixture
def world(db, editor_user):
    tag = uuid.uuid4().hex[:6]
    fam = ChemicalFamily(code=f"P{tag}", name=f"Fiberglass {tag}")
    db.add(fam); db.flush()
    roving = ProductLine(family_id=fam.id, platform=f"PP-{tag}-R", line_key=f"P {tag}|||Roving", name="E-glass roving")
    mat = ProductLine(family_id=fam.id, platform=f"PP-{tag}-M", line_key=f"P {tag}|||Mat", name="Chopped strand mat")
    eu = Region(code=f"E{tag}", name=f"Europe {tag}")
    db.add_all([roving, mat, eu]); db.flush()
    creator = editor_user["user_id"]
    p1 = FormulaTemplate(name="Direct roving 2400 tex", code=f"R1{tag}", family_id=fam.id,
                         product_line_id=roving.id, created_by=creator)
    p2 = FormulaTemplate(name="Assembled roving", code=f"R2{tag}", family_id=fam.id,
                         product_line_id=roving.id, created_by=creator)
    p3 = FormulaTemplate(name="Powder-bound mat", code=f"M1{tag}", family_id=fam.id,
                         product_line_id=mat.id, created_by=creator)
    db.add_all([p1, p2, p3]); db.flush()
    save_profile(db, fam.id, ProfileFields(terms=["fiberglass"]), is_active=True)
    db.commit()
    yield dict(fam=fam.id, roving=roving.id, region=eu.code, p1=p1.code, p2=p2.code, p3=p3.code, tag=tag)
    db.execute(text("DELETE FROM market_signals WHERE news_item_id IN "
                    "(SELECT id FROM news_items WHERE family_id = :f)"), {"f": fam.id})
    db.execute(text("DELETE FROM editorial_blocks WHERE subject_code IN (:a, :b, :c)"),
               {"a": p1.code, "b": p2.code, "c": p3.code})
    db.execute(text("DELETE FROM formula_templates WHERE family_id = :f"), {"f": fam.id})
    db.execute(text("DELETE FROM chemical_families WHERE id = :f"), {"f": fam.id})
    db.execute(text("DELETE FROM regions WHERE code = :c"), {"c": eu.code})
    db.commit()


def _waiting(db, world, *, headline="Glass-fibre maker opens 60 kt furnace in Poland", relevance=0.9,
             event_type="new_plant", date_source="reported", line=True):
    item = NewsItem(family_id=world["fam"], url=f"https://trade.example/{uuid.uuid4().hex[:8]}",
                    url_norm=f"https://trade.example/{uuid.uuid4().hex}", headline=headline,
                    headline_key=headline.lower(), source="CompositesWorld", origin="web_search",
                    summary="A new 60 kt/yr furnace adds EU capacity from Q1.", status="to_review",
                    relevance=relevance, event_type=event_type, published_date=NEWS_DATE,
                    date_source=date_source)
    db.add(item); db.flush()
    if line:
        item.tagged_lines = [db.get(ProductLine, world["roving"])]
    item.tagged_regions = [db.query(Region).filter_by(code=world["region"]).one()]
    db.commit()
    return item


# ── Acceptance: the report ───────────────────────────────────────────────────

def test_accept_drafts_recent_developments_then_publishing_puts_it_on_the_product_page(
        editor, editor_user, world, db):
    item = _waiting(db, world)
    targets = editor.get(f"/api/news/items/{item.id}/targets").json()
    assert [t["code"] for t in targets if t["suggested"]] == [world["p2"], world["p1"]]   # the roving products
    assert [t["code"] for t in targets if not t["suggested"]] == [world["p3"]]

    r = editor.post(f"/api/news/items/{item.id}/accept", json={"products": [world["p1"]]})
    assert r.status_code == 200, r.text
    assert r.json()["report_codes"] == [world["p1"]] and r.json()["signal_id"]

    # The draft: a new current_events block version with the item, its link and its date.
    block = db.query(EditorialBlock).filter_by(subject_code=world["p1"], block_type="current_events",
                                               team_id=None).one()
    body = block.current_version.body_text
    assert item.url in body and "A new 60 kt/yr furnace adds EU capacity from Q1." in body
    assert f"**{NEWS_DATE.strftime('%d %b %Y')}**" in body
    assert block.provenance == "human_edited" and block.approved_at is None      # not yet published
    assert block.as_of_date == NEWS_DATE
    assert "News accepted from the monthly search" in block.current_version.change_note

    # It is in the approvals queue ("everything not yet signed off")...
    team = editor_user["team_id"]
    pending = editor.get("/api/editorial/blocks", params={"team_id": str(team),
                                                          "provenance": ["human_edited"]}).json()
    assert str(block.id) in {b["id"] for b in pending}
    # ...an approver publishes it...
    r = editor.post(f"/api/editorial/blocks/{block.id}/approve", params={"team_id": str(team)})
    assert r.status_code == 200, r.text
    # ...and it is what the product page serves, with its date.
    db.expire_all()
    served = _blocks(db, "formula", [world["p1"]], ("current_events",))[world["p1"]]["current_events"]
    assert item.url in served["body"] and served["provenance"] == "human_approved"
    assert served["as_of"] == NEWS_DATE


def test_accept_adds_to_the_top_of_existing_developments_and_keeps_history(editor, world, db):
    first = _waiting(db, world, headline="Older news: plant restarts")
    editor.post(f"/api/news/items/{first.id}/accept", json={"products": [world["p1"]]})
    second = _waiting(db, world, headline="Newer news: tariff announced", event_type="regulation")
    second.summary = "A new tariff on imported roving takes effect."
    db.commit()
    editor.post(f"/api/news/items/{second.id}/accept", json={"products": [world["p1"]]})
    block = db.query(EditorialBlock).filter_by(subject_code=world["p1"], block_type="current_events").one()
    body = block.current_version.body_text
    assert body.index("A new tariff") < body.index("A new 60 kt/yr furnace")      # newest first
    assert block.current_version.version_no == 2                                 # history kept


def test_accept_without_choosing_takes_the_suggested_products(editor, world, db):
    item = _waiting(db, world)
    r = editor.post(f"/api/news/items/{item.id}/accept", json={})
    assert sorted(r.json()["report_codes"]) == sorted([world["p1"], world["p2"]])


def test_accept_with_no_products_still_makes_the_signal(editor, world, db):
    item = _waiting(db, world)
    r = editor.post(f"/api/news/items/{item.id}/accept", json={"products": []})
    assert r.json()["report_codes"] == [] and r.json()["signal_id"]
    assert db.query(EditorialBlock).filter(EditorialBlock.subject_code.in_(
        [world["p1"], world["p2"], world["p3"]])).count() == 0


def test_a_product_of_another_family_is_refused_and_nothing_changes(editor, world, db):
    item = _waiting(db, world)
    r = editor.post(f"/api/news/items/{item.id}/accept", json={"products": ["NOT-OURS"]})
    assert r.status_code == 422
    db.expire_all()
    assert db.get(NewsItem, item.id).status == "to_review"
    assert db.query(MarketSignal).filter_by(news_item_id=item.id).count() == 0


# ── Acceptance: the radar ────────────────────────────────────────────────────

def test_the_same_accept_puts_a_signal_on_the_radar(editor, editor_user, user_factory, client_as, world, db):
    item = _waiting(db, world, relevance=0.9)
    editor.post(f"/api/news/items/{item.id}/accept", json={"products": [world["p1"]]})

    # Any team sees it on their radar: it is a platform signal.
    buyer = user_factory()
    signals = client_as(buyer).get("/api/radar/signals", params={"team_id": str(buyer["team_id"])}).json()
    sig = next(s for s in signals if s.get("news_item_id") == str(item.id))
    assert sig["origin"] == "connector" and sig["team_id"] is None
    assert sig["signal_type"] == "capacity" and sig["severity"] == "high"
    assert sig["source_url"] == item.url and sig["headline"] == item.headline
    assert sig["region"] == world["region"] and sig["as_of_date"] == NEWS_DATE.isoformat()
    assert sig["expires_at"] == (NEWS_DATE + timedelta(days=90)).isoformat()
    assert sig["as_of_inferred"] is False                    # the date was read from the article


def test_signal_details_follow_the_item(editor, world, db):
    from app.services.news_queue import SIGNAL_TYPE_FOR, severity_for
    assert [severity_for(r) for r in (0.9, 0.75, 0.6)] == ["high", "medium", "low"]
    assert SIGNAL_TYPE_FOR["m_and_a"] == "supplier_announcement" and SIGNAL_TYPE_FOR["closure"] == "disruption"
    item = _waiting(db, world, relevance=0.72, event_type="closure", date_source="search_result")
    editor.post(f"/api/news/items/{item.id}/accept", json={"products": []})
    sig = db.query(MarketSignal).filter_by(news_item_id=item.id).one()
    assert (sig.signal_type, sig.severity, sig.as_of_inferred) == ("disruption", "medium", True)


def test_one_item_never_makes_two_signals(editor, world, db):
    from app.models.user import User
    from app.services.news_queue import make_signal
    item = _waiting(db, world)
    editor.post(f"/api/news/items/{item.id}/accept", json={"products": []})
    db.expire_all()
    item = db.get(NewsItem, item.id)
    again = make_signal(db, item, db.query(User).first())
    assert again.id == item.signal_id
    assert db.query(MarketSignal).filter_by(news_item_id=item.id).count() == 1


def test_manual_signals_can_carry_a_severity(user_factory, client_as):
    analyst = user_factory()
    c = client_as(analyst)
    body = {"signal_type": "disruption", "headline": "Force majeure at a furnace",
            "as_of_date": date.today().isoformat()}
    r = c.post("/api/radar/signals", params={"team_id": str(analyst["team_id"])}, json={**body, "severity": "huge"})
    assert r.status_code == 422
    r = c.post("/api/radar/signals", params={"team_id": str(analyst["team_id"])}, json={**body, "severity": "high"})
    assert r.status_code == 201 and r.json()["severity"] == "high"


def test_tagged_to_a_line_without_products_suggests_the_familys(editor, world, db):
    item = _waiting(db, world, line=False)
    mat_less = ProductLine(family_id=world["fam"], platform=f"PP-{world['tag']}-X",
                           line_key=f"P {world['tag']}|||Empty", name="A line with no products")
    db.add(mat_less); db.flush()
    item.tagged_lines = [mat_less]
    db.commit()
    targets = editor.get(f"/api/news/items/{item.id}/targets").json()
    assert all(t["suggested"] for t in targets) and len(targets) == 3


# ── The queue card: "Proposed for" and "change tags" (SCRUM-216 mockup) ──────

def _mat_line(db, world):
    return db.query(ProductLine).filter_by(family_id=world["fam"], name="Chopped strand mat").one()


def test_queue_shows_what_an_accept_would_propose(editor, world, db):
    item = _waiting(db, world)                                  # tagged to E-glass roving
    q = editor.get("/api/news/queue", params={"family_id": world["fam"]}).json()
    card = next(i for i in q["items"] if i["id"] == str(item.id))
    assert card["proposed_for"] == ["Assembled roving", "Direct roving 2400 tex"]


def test_change_tags_retargets_the_accept_and_the_signal(editor, world, db):
    from app.models.producer import Producer
    item = _waiting(db, world)
    item.unresolved_tags = ["producer: Imaginary Glass Ltd"]
    db.commit()
    maker = Producer(name=f"Real Glass {world['tag']}", normalized_name=f"real glass {world['tag']}")
    other_region = Region(code=f"A{world['tag']}", name=f"Asia {world['tag']}")
    db.add_all([maker, other_region]); db.commit()
    mat = _mat_line(db, world)
    try:
        r = editor.put(f"/api/news/items/{item.id}/tags", json={
            "product_line_ids": [mat.id], "producer_ids": [str(maker.id)], "region_codes": [other_region.code]})
        assert r.status_code == 200, r.text
        out = r.json()
        assert [t["name"] for t in out["tagged_lines"]] == ["Chopped strand mat"]
        assert [t["name"] for t in out["tagged_producers"]] == [maker.name]
        assert out["unresolved_tags"] == [] and out["proposed_for"] == ["Powder-bound mat"]
        # The accept now proposes the mat product, and the signal carries the new region.
        r = editor.post(f"/api/news/items/{item.id}/accept", json={})
        assert r.json()["report_codes"] == [world["p3"]]
        sig = db.query(MarketSignal).filter_by(news_item_id=item.id).one()
        assert sig.region == other_region.code
        log = db.query(AuditLog).filter_by(entity_type="news_item", entity_id=str(item.id), event_type="retag").one()
        assert log.previous_value["unresolved"] == ["producer: Imaginary Glass Ltd"]
    finally:
        db.execute(text("DELETE FROM market_signals WHERE news_item_id = :i"), {"i": str(item.id)})
        db.execute(text("DELETE FROM producers WHERE id = :p"), {"p": str(maker.id)})
        db.execute(text("DELETE FROM regions WHERE code = :c"), {"c": other_region.code})
        db.commit()


def test_change_tags_refuses_bad_tags_and_decided_items(editor, world, db):
    item = _waiting(db, world)
    other_fam = ChemicalFamily(code=f"O{world['tag']}", name=f"Other {world['tag']}")
    db.add(other_fam); db.flush()
    stranger = ProductLine(family_id=other_fam.id, platform=f"PO-{world['tag']}", line_key=f"O {world['tag']}|||X",
                           name="Someone else's line")
    db.add(stranger); db.commit()
    try:
        url = f"/api/news/items/{item.id}/tags"
        assert editor.put(url, json={"product_line_ids": [stranger.id]}).status_code == 422
        assert editor.put(url, json={"producer_ids": [str(uuid.uuid4())]}).status_code == 422
        assert editor.put(url, json={"region_codes": ["NOWHERE-XX"]}).status_code == 422
        db.expire_all()
        assert [ln.id for ln in db.get(NewsItem, item.id).tagged_lines] == [world["roving"]]   # unchanged
        assert editor.put(url, json={}).status_code == 200                                    # clearing is fine
        editor.post(f"/api/news/items/{item.id}/reject", json={"reason": "old_news"})
        assert editor.put(url, json={}).status_code == 409                                    # already decided
        assert editor.put(f"/api/news/items/{uuid.uuid4()}/tags", json={}).status_code == 404
    finally:
        db.execute(text("DELETE FROM chemical_families WHERE id = :f"), {"f": other_fam.id})
        db.commit()
