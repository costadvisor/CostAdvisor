"""SCRUM-215 (sort and tag) and the first part of SCRUM-216 (editor queue).

SCRUM-215 acceptance criteria are the first two tests:
  * after a run every kept item has a type, a summary and tags,
  * when the API is down, items stay unsorted and get picked up next run.

Claude is a fake that answers search calls and sorting calls differently, so
nothing here touches the network or costs money.
"""
from __future__ import annotations

import uuid
from datetime import datetime, timedelta, timezone

import pytest
from sqlalchemy import text

from app.models.audit_log import AuditLog
from app.models.chemical_family import ChemicalFamily
from app.models.news import NewsItem, NewsRun
from app.models.producer import Producer, ProducerAlias
from app.models.product_line import ProductLine
from app.models.region import Region
from app.schemas.search_profile import ProfileFields
from app.services import anthropic_client as claude
from app.services import news_sort, news_sweep
from app.services.search_profiles import save_profile

TODAY = datetime.now(timezone.utc).date()
RECENT = (TODAY - timedelta(days=3)).isoformat()


@pytest.fixture(autouse=True)
def news_on(monkeypatch):
    from app.config import get_settings
    monkeypatch.setattr(get_settings(), "news_preview_emails", "*")
    monkeypatch.setattr(claude, "is_configured", lambda: True)


@pytest.fixture
def world(db):
    tag = uuid.uuid4().hex[:6]
    fam = ChemicalFamily(code=f"S{tag}", name=f"Fiberglass {tag}")
    db.add(fam); db.flush()
    line = ProductLine(family_id=fam.id, platform=f"PS-{tag}", line_key=f"S {tag}|||Roving",
                       name=f"E-glass roving {tag}")
    owens = Producer(name=f"Owens Corning {tag}", normalized_name=f"owens corning {tag}")
    eu = Region(code=f"E{tag}", name=f"Europe {tag}")
    db.add_all([line, owens, eu]); db.flush()
    db.add(ProducerAlias(producer_id=owens.id, raw_value=f"OC {tag}", normalized=f"oc {tag}",
                         match_key=f"oc {tag}"))
    save_profile(db, fam.id, ProfileFields(terms=["fiberglass"], producer_ids=[owens.id],
                                           region_codes=[eu.code], min_relevance=0.6,
                                           event_types=["new_plant", "capacity_change", "m_and_a"]),
                 is_active=True)
    db.execute(text("UPDATE news_runs SET status = 'completed' WHERE status = 'running'"))
    db.execute(text("UPDATE search_profiles SET is_active = false WHERE family_id <> :f"), {"f": fam.id})
    db.commit()
    yield dict(fam=fam.id, fam_name=fam.name, line=line.id, line_name=line.name, owens=owens.id,
               owens_name=owens.name, region=eu.code, region_name=eu.name, tag=tag)
    db.execute(text("DELETE FROM news_runs WHERE family_id = :f OR family_id IS NULL"), {"f": fam.id})
    db.execute(text("DELETE FROM chemical_families WHERE id = :f"), {"f": fam.id})
    db.execute(text("DELETE FROM producers WHERE id = :p"), {"p": str(owens.id)})
    db.execute(text("DELETE FROM regions WHERE code = :c"), {"c": eu.code})
    db.commit()


@pytest.fixture
def editor(user_factory, client_as):
    return client_as(user_factory(is_super_admin=True))


def _verdict(relevance=0.9, event_type="new_plant", lines=(), producers=(), regions=(),
             summary="Our two-line summary.", reason="A new furnace adds capacity."):
    return ([{"type": "tool_use", "id": "c1", "name": "classify_news", "input": {
        "relevance": relevance, "event_type": event_type, "summary": summary,
        "product_lines": list(lines), "producers": list(producers), "regions": list(regions),
        "reason": reason}}], "tool_use", {"input_tokens": 400, "output_tokens": 80})


def _search(items):
    return ([{"type": "server_tool_use", "id": "s1", "name": "web_search", "input": {"query": "q"}},
             {"type": "web_search_tool_result", "tool_use_id": "s1",
              "content": [{"type": "web_search_result", "url": u} for u, _ in items]},
             {"type": "tool_use", "id": "r1", "name": "report_news", "input": {"notes": "n", "items": [
                 {"headline": h, "url": u, "source": "Trade press", "summary": "From the search.",
                  "event_type": "new_plant", "relevance": 0.8, "published_date": RECENT}
                 for u, h in items]}}],
            "tool_use", {"input_tokens": 3000, "output_tokens": 300, "server_tool_use": {"web_search_requests": 1}})


class FakeClaude:
    """Search calls get ``search``; sorting calls get ``sort(prompt)`` (or raise)."""

    def __init__(self, search=None, sort=None):
        self.search, self.sort, self.calls = search, sort, []

    def __call__(self, **kw):
        self.calls.append(kw)
        tools = [t.get("name") for t in kw.get("tools") or []]
        prompt = kw["messages"][0]["content"]
        content, stop, usage = (self.sort(prompt) if "classify_news" in tools else self.search)
        return claude.ClaudeResponse(content=content, stop_reason=stop, model=kw.get("model") or "m",
                                     usage=claude.usage_from_api(kw.get("model") or "claude-haiku-5-5", usage))


def _down(prompt):
    raise claude.AnthropicError("Claude API error 529: overloaded")


def _item(db, world, headline, url, **kw):
    item = NewsItem(family_id=world["fam"], url=url, url_norm=url, headline=headline,
                    headline_key=headline.lower(), source="Trade press", origin="web_search",
                    summary="From the search.", status="unsorted", **kw)
    db.add(item); db.commit()
    return item


# ── Acceptance criteria ──────────────────────────────────────────────────────

def test_after_a_run_every_kept_item_has_a_type_summary_and_tags(world, monkeypatch, db):
    def sort(prompt):
        if "Poland" in prompt:
            return _verdict(0.88, "new_plant", lines=[world["line_name"]], producers=[f"OC {world['tag']}"],
                            regions=[world["region_name"]])
        return _verdict(0.35, "other", regions=[world["region"]], summary="Minor price list news.")
    monkeypatch.setattr(claude, "create_message", FakeClaude(
        search=_search([("https://t.example/poland", "Furnace opens in Poland"),
                        ("https://t.example/minor", "Distributor updates price list")]), sort=sort))
    run = news_sweep.run_sweep(db, trigger="manual", family_id=world["fam"])

    assert run.status == "completed" and run.items_sorted == 2 and run.items_sort_failed == 0
    assert run.sort_cost_usd > 0 and run.cost_usd > run.sort_cost_usd
    items = {i.headline: i for i in db.query(NewsItem).filter_by(run_id=run.id).all()}
    assert not [i for i in items.values() if i.status == "unsorted"]
    for i in items.values():                         # every item: a type, a summary, tags
        assert i.event_type and i.summary and (i.tagged_lines or i.tagged_producers or i.tagged_regions)
        assert i.sorted_at and i.sort_model and i.sort_reason
    poland = items["Furnace opens in Poland"]
    assert poland.status == "to_review" and poland.relevance == 0.88
    assert [l.id for l in poland.tagged_lines] == [world["line"]]
    assert [p.id for p in poland.tagged_producers] == [world["owens"]]     # through the alias
    assert [r.code for r in poland.tagged_regions] == [world["region"]]    # by name
    assert poland.summary == "Our two-line summary."
    assert items["Distributor updates price list"].status == "below_threshold"   # kept, hidden


def test_api_down_items_stay_unsorted_and_next_run_picks_them_up(world, monkeypatch, db):
    search = _search([("https://t.example/a", "Plant expansion in Spain"),
                      ("https://t.example/b", "Fiberglass capacity cut")])
    monkeypatch.setattr(claude, "create_message", FakeClaude(search=search, sort=_down))
    first = news_sweep.run_sweep(db, trigger="manual", family_id=world["fam"])
    assert first.status == "completed" and first.items_new == 2
    assert first.items_sorted == 0 and first.items_sort_failed == 2
    waiting = db.query(NewsItem).filter_by(family_id=world["fam"]).all()
    assert {i.status for i in waiting} == {"unsorted"}                      # never dropped
    assert all(i.sort_attempts == 1 and "overloaded" in i.sort_error for i in waiting)
    assert any("overloaded" in e["message"] for e in first.errors)

    monkeypatch.setattr(claude, "create_message", FakeClaude(
        search=search, sort=lambda p: _verdict(0.8, regions=[world["region"]])))
    second = news_sweep.run_sweep(db, trigger="manual", family_id=world["fam"])
    assert second.items_new == 0 and second.items_sorted == 2               # last run's leftovers
    db.expire_all()
    for i in db.query(NewsItem).filter_by(family_id=world["fam"]).all():
        assert i.status == "to_review" and i.sort_error is None and i.sort_attempts == 2


# ── Sorting details ──────────────────────────────────────────────────────────

def test_unknown_tags_are_kept_visible_not_dropped(world, monkeypatch, db):
    item = _item(db, world, "Imaginary Glass buys a plant", "https://t.example/x")
    monkeypatch.setattr(claude, "create_message", FakeClaude(sort=lambda p: _verdict(
        0.9, "m_and_a", lines=["Not a line"], producers=["Imaginary Glass Ltd", world["owens_name"]],
        regions=["Atlantis"])))
    out = news_sort.sort_items(db, [item])
    db.refresh(item)
    assert out.sorted == 1 and [p.id for p in item.tagged_producers] == [world["owens"]]
    assert set(item.unresolved_tags) == {"product line: Not a line", "producer: Imaginary Glass Ltd",
                                          "region: Atlantis"}


def test_event_types_the_profile_does_not_keep_are_hidden(world, monkeypatch, db):
    item = _item(db, world, "New tariff on glass fibre", "https://t.example/tariff")
    monkeypatch.setattr(claude, "create_message", FakeClaude(sort=lambda p: _verdict(0.95, "regulation")))
    news_sort.sort_items(db, [item])
    db.refresh(item)
    assert item.status == "below_threshold" and "not kept by the profile" in item.sort_reason


def test_the_tool_only_offers_our_lines_and_regions(world, db):
    from app.services.search_profiles import get_effective_profile
    profile = get_effective_profile(db, world["fam"])
    ctx = news_sort.load_family_context(db, world["fam"], profile)
    props = news_sort.tool_def(ctx)["input_schema"]["properties"]
    assert props["product_lines"]["items"]["enum"] == [world["line_name"]]
    assert world["region"] in props["regions"]["items"]["enum"]
    item = _item(db, world, "Some headline", "https://t.example/p")
    prompt = news_sort.build_prompt(item, profile, ctx)
    assert world["owens_name"] in prompt and "From the search." in prompt


def test_sorting_uses_the_sort_model(world, monkeypatch, db):
    from app.config import get_settings
    item = _item(db, world, "Headline", "https://t.example/m")
    fake = FakeClaude(sort=lambda p: _verdict(0.7))
    monkeypatch.setattr(claude, "create_message", fake)
    news_sort.sort_items(db, [item])
    assert fake.calls[0]["model"] == get_settings().anthropic_sort_model == "claude-haiku-5-5"


def test_sorting_stops_at_the_cap_and_leaves_the_rest(world, monkeypatch, db):
    def costly(prompt):              # each sort costs $0.10 here (1M Haiku input tokens)
        content, stop, _ = _verdict(0.7)
        return content, stop, {"input_tokens": 1_000_000, "output_tokens": 0}
    monkeypatch.setattr(claude, "create_message", FakeClaude(
        search=_search(list(zip([f"https://t.example/{n}" for n in range(6)], [
            "Furnace opens in Poland", "Jushi expands Egyptian capacity", "Tariff on Chinese roving",
            "Owens Corning sells reinforcements unit", "Glass fibre prices climb in Q4",
            "Wind blade demand slows in Europe"]))), sort=costly))
    # The search fits (a profile can cost up to $0.18, the cap is $0.215); after it,
    # about $0.20 is left: two sorts at $0.10, then the third would go over.
    run = news_sweep.run_sweep(db, trigger="manual", family_id=world["fam"], spend_cap=0.215)
    assert run.items_new == 6 and run.items_sorted == 2
    assert run.status == "stopped_at_cap" and run.cost_usd <= run.spend_cap_usd
    assert any("Stopped sorting at the $0.21 cap: 4 items" in e["message"] for e in run.errors)
    assert db.query(NewsItem).filter_by(family_id=world["fam"], status="unsorted").count() == 4


def test_sort_now_and_counts(editor, world, monkeypatch, db):
    for n in range(3):
        _item(db, world, f"Waiting item {n}", f"https://t.example/w{n}")
    monkeypatch.setattr(claude, "create_message", FakeClaude(sort=lambda p: _verdict(0.75)))
    r = editor.post("/api/news/items/sort", json={"family_id": world["fam"], "limit": 2})
    assert r.status_code == 200, r.text
    assert r.json()["sorted"] == 2 and r.json()["still_unsorted"] == 1
    counts = editor.get("/api/news/items/counts", params={"family_id": world["fam"]}).json()
    assert counts == {"to_review": 2, "unsorted": 1}
    items = editor.get("/api/news/items", params={"family_id": world["fam"], "status": "to_review"}).json()
    assert items[0]["event_type"] == "new_plant" and items[0]["relevance"] == 0.75


# ── The editor queue (SCRUM-216, first part) ─────────────────────────────────

def _queued(db, world, headline, url, relevance=0.8):
    return _item(db, world, headline, url, relevance=relevance, event_type="new_plant")


def _to_review(db, item):
    item.status = "to_review"; db.commit()
    return item


def test_queue_accept_with_edited_summary(editor, world, db):
    a = _to_review(db, _queued(db, world, "Furnace opens", "https://t.example/q1", 0.9))
    _to_review(db, _queued(db, world, "Line restarts", "https://t.example/q2", 0.7))
    q = editor.get("/api/news/queue").json()
    fam = next(f for f in q["families"] if f["family_id"] == world["fam"])
    assert fam["waiting"] == 2
    mine = [i for i in q["items"] if i["family_id"] == world["fam"]]
    assert [i["headline"] for i in mine] == ["Furnace opens", "Line restarts"]   # most relevant first

    r = editor.post(f"/api/news/items/{a.id}/accept", json={"summary": "  Edited by the editor.  "})
    assert r.status_code == 200, r.text
    out = r.json()
    assert out["status"] == "accepted" and out["summary"] == "Edited by the editor."
    assert out["reviewed_by_name"] and out["reviewed_at"]
    assert db.query(AuditLog).filter_by(entity_type="news_item", entity_id=str(a.id),
                                        event_type="accept").count() == 1
    assert editor.post(f"/api/news/items/{a.id}/accept", json={}).status_code == 409   # already decided


def test_queue_reject_with_reason_counts_on_the_profile(editor, world, db):
    a = _to_review(db, _queued(db, world, "Boat show", "https://t.example/r1"))
    b = _to_review(db, _queued(db, world, "Kayak sale", "https://t.example/r2"))
    c = _to_review(db, _queued(db, world, "Old plant news", "https://t.example/r3"))
    assert editor.post(f"/api/news/items/{a.id}/reject", json={"reason": "nope"}).status_code == 422
    for item, reason in ((a, "consumer_content"), (b, "consumer_content"), (c, "old_news")):
        r = editor.post(f"/api/news/items/{item.id}/reject", json={"reason": reason, "note": "boats again"})
        assert r.status_code == 200 and r.json()["status"] == "rejected"
    stats = editor.get(f"/api/news/profiles/{world['fam']}/rejections").json()
    assert stats["rejected"] == 3 and stats["reviewed"] == 3
    assert stats["reasons"][0] == {"reason": "consumer_content", "label": "Consumer / retail content", "count": 2}
    assert "boats again" in stats["recent_notes"]
    reasons = editor.get("/api/news/reject-reasons").json()
    assert {"reason": "old_news", "label": "Old news"} in reasons


def test_only_waiting_items_can_be_decided(editor, world, db):
    hidden = _queued(db, world, "Below the bar", "https://t.example/h")   # still unsorted
    assert editor.post(f"/api/news/items/{hidden.id}/accept", json={}).status_code == 409
    assert editor.post(f"/api/news/items/{uuid.uuid4()}/accept", json={}).status_code == 404


def test_queue_is_behind_the_preview_flag(editor, monkeypatch):
    from app.config import get_settings
    monkeypatch.setattr(get_settings(), "news_preview_emails", "")
    assert editor.get("/api/news/queue").status_code == 404
    assert editor.post("/api/news/items/sort", json={}).status_code == 404
