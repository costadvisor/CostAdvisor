"""Sorting and tagging news items (Wave 4, SCRUM-215 / NEWS-3).

Most of what a search brings back is not worth an editor's time. So each
``unsorted`` item gets one Claude call that reads it against its profile and
returns a structured verdict:

* relevance (0-1) on the same scale the search uses,
* event type (new plant, capacity change, new supplier, technology, closure,
  regulation, M&A, or other),
* a two-line summary in our own words,
* tags: the product lines, producers and regions it is about,
* one line saying why it got that score (so an editor can trust or correct it).

Tags are resolved to real records: product lines and regions are chosen from
our own lists (the tool only accepts those), producers through the existing
producer alias matcher. A tag that matches nothing is kept in
``unresolved_tags`` for the editor to see, never silently dropped.

The item then becomes ``to_review`` (relevance at or above the profile's
threshold, and an event type the profile keeps) or ``below_threshold``
(kept but hidden: what the profile is tuned against).

If the call fails, the item stays ``unsorted`` with the error and an attempt
count, and the next run picks it up again: nothing is ever dropped.

Cost: Haiku reads a few hundred tokens per item, so a month of news costs
cents. The Batch API (half price) would save fractions of a cent per run and
add hours of waiting, so items are sorted directly.
"""
from __future__ import annotations

import logging
import time
from dataclasses import dataclass, field
from datetime import datetime, timezone

from sqlalchemy.orm import Session

from app.config import get_settings
from app.models.dimension import normalize_value
from app.models.chemical_family import ChemicalFamily
from app.models.news import (
    ITEM_BELOW_THRESHOLD, ITEM_TO_REVIEW, ITEM_UNSORTED, NewsItem,
)
from app.models.producer import Producer
from app.models.product_line import ProductLine
from app.models.region import Region
from app.schemas.search_profile import EVENT_TYPES, EffectiveProfile
from app.services import anthropic_client as claude
from app.services.producers import resolve_raw_name
from app.services.search_profiles import ProfileNotFound, family_lines, get_effective_profile

logger = logging.getLogger(__name__)

SORT_TOOL = "classify_news"
# A generous upper estimate of one Haiku sorting call (USD), for spend checks.
WORST_CASE_PER_ITEM = 0.01
MAX_ERROR_CHARS = 500

SYSTEM_PROMPT = """You sort news items for CostAdvisor, a platform that helps industrial buyers \
understand what they should pay for chemicals and materials. You get one item (headline, source, \
date, and a short summary or teaser) and the product family it was found for. You do not browse: \
judge from what you are given.

Score relevance on this scale (be consistent):
- 0.85-1.0  a direct event for this family: a plant or line opening, closing, expanding or cutting; \
a producer bought, sold or merged; a new regulation, tariff or trade measure on it; a price or shortage event
- 0.6-0.85  clearly about this family but less direct: producer results or strategy that affect \
supply, demand shifts in its main end markets, new technology or process news
- 0.3-0.6  related but indirect: adjacent products, upstream raw materials, general market commentary
- 0-0.3     not about this family, or consumer/retail content, adverts, stock tips

Write the summary in your own words, at most two sentences, saying what happened and why a buyer \
of this family would care. Never copy the source's wording.

Tag only what the item is actually about: product lines from the list given (none if it is about \
the family in general), producers named in the item that make this family's products (as written \
in the item), and the regions where the event happens (from the list given). Then say in one line \
why you gave this score."""


@dataclass
class FamilyContext:
    """What sorting needs to know about a family, loaded once per family."""
    family_name: str
    lines: dict[str, int]                   # casefolded line name -> id
    line_names: list[str]
    watched_producers: list[str]
    regions: dict[str, str]                 # casefolded code or name -> code
    region_codes: list[str]


@dataclass
class Verdict:
    relevance: float
    event_type: str
    summary: str
    reason: str
    line_ids: list[int] = field(default_factory=list)
    producer_ids: list = field(default_factory=list)
    region_codes: list[str] = field(default_factory=list)
    unresolved: list[str] = field(default_factory=list)
    usage: claude.Usage = field(default_factory=claude.Usage)
    model: str = ""


@dataclass
class SortSummary:
    sorted: int = 0
    failed: int = 0
    to_review: int = 0
    below_threshold: int = 0
    skipped_for_budget: int = 0
    usage: claude.Usage = field(default_factory=claude.Usage)
    errors: list[dict] = field(default_factory=list)


# ── Context ──────────────────────────────────────────────────────────────────

def load_family_context(db: Session, family_id: int, profile: EffectiveProfile) -> FamilyContext:
    family = db.get(ChemicalFamily, family_id)
    lines = family_lines(db, family_id)
    regions = db.query(Region).order_by(Region.code).all()
    watched = []
    if profile.producer_ids:
        watched = [p.name for p in db.query(Producer).filter(Producer.id.in_(profile.producer_ids)).all()]
    region_map: dict[str, str] = {}
    for r in regions:
        region_map[r.code.casefold()] = r.code
        region_map.setdefault(r.name.casefold(), r.code)
    return FamilyContext(
        family_name=family.name if family else f"family {family_id}",
        lines={ln.name.casefold(): ln.id for ln in lines},
        line_names=[ln.name for ln in lines],
        watched_producers=sorted(watched),
        regions=region_map,
        region_codes=[r.code for r in regions],
    )


def tool_def(ctx: FamilyContext) -> dict:
    line_items = {"type": "string", "enum": ctx.line_names} if ctx.line_names else {"type": "string"}
    region_items = {"type": "string", "enum": ctx.region_codes} if ctx.region_codes else {"type": "string"}
    return {
        "name": SORT_TOOL,
        "description": "Record the verdict for this news item.",
        "input_schema": {
            "type": "object",
            "properties": {
                "relevance": {"type": "number", "minimum": 0, "maximum": 1},
                "event_type": {"type": "string", "enum": [*EVENT_TYPES, "other"]},
                "summary": {"type": "string", "description": "At most two sentences, in your own words."},
                "product_lines": {"type": "array", "items": line_items,
                                  "description": "Lines from the list the item is about; empty if general."},
                "producers": {"type": "array", "items": {"type": "string"},
                              "description": "Producers named in the item, as written."},
                "regions": {"type": "array", "items": region_items},
                "reason": {"type": "string", "description": "One line: why this relevance score."},
            },
            "required": ["relevance", "event_type", "summary", "product_lines", "producers", "regions", "reason"],
        },
    }


def build_prompt(item: NewsItem, profile: EffectiveProfile, ctx: FamilyContext) -> str:
    lines = [f"Product family: {ctx.family_name}"]
    if profile.search_terms:
        lines.append(f"It goes by: {', '.join(profile.search_terms)}")
    if ctx.line_names:
        lines.append(f"Product lines: {'; '.join(ctx.line_names)}")
    if ctx.watched_producers:
        lines.append(f"Producers we watch: {'; '.join(ctx.watched_producers)}")
    if profile.exclude_terms:
        lines.append(f"Not relevant for this family: {', '.join(profile.exclude_terms)}")
    lines += [
        "",
        "The item:",
        f"Headline: {item.headline}",
        f"Source: {item.source or 'unknown'} ({item.url})",
        f"Date: {item.published_date.isoformat() if item.published_date else 'unknown'}",
    ]
    if item.summary:
        lines.append(f"Summary from the search: {item.summary}")
    if item.source_excerpt:
        lines.append(f"Teaser from the source: {item.source_excerpt}")
    lines.append("\nRecord your verdict with classify_news.")
    return "\n".join(lines)


# ── Resolving tags ───────────────────────────────────────────────────────────

def _producer_id(db: Session, name: str):
    """A producer by name, through the alias matcher, then the exact name."""
    try:
        matches = resolve_raw_name(db, name, create=False)
    except Exception:  # noqa: BLE001 — the matcher must never sink a sort
        matches = []
    if len(matches) == 1:
        return matches[0].producer.id
    exact = db.query(Producer).filter(Producer.normalized_name == normalize_value(name)).first()
    return exact.id if exact else None


def resolve_tags(db: Session, raw: dict, ctx: FamilyContext) -> tuple[list[int], list, list[str], list[str]]:
    line_ids, producer_ids, region_codes, unresolved = [], [], [], []
    for name in raw.get("product_lines") or []:
        lid = ctx.lines.get(str(name).casefold())
        if lid is None:
            unresolved.append(f"product line: {name}")
        elif lid not in line_ids:
            line_ids.append(lid)
    for name in raw.get("producers") or []:
        name = str(name).strip()
        if not name:
            continue
        pid = _producer_id(db, name)
        if pid is None:
            unresolved.append(f"producer: {name}")
        elif pid not in producer_ids:
            producer_ids.append(pid)
    for code in raw.get("regions") or []:
        rc = ctx.regions.get(str(code).casefold())
        if rc is None:
            unresolved.append(f"region: {code}")
        elif rc not in region_codes:
            region_codes.append(rc)
    return line_ids, producer_ids, region_codes, unresolved


# ── Classifying one item ─────────────────────────────────────────────────────

def classify(db: Session, item: NewsItem, profile: EffectiveProfile, ctx: FamilyContext, *,
             model: str | None = None, http_client=None, timeout: float | None = None) -> Verdict:
    """One Claude call for one item. Writes nothing. Raises AnthropicError."""
    model = model or get_settings().anthropic_sort_model
    resp = claude.create_message(
        system=SYSTEM_PROMPT,
        messages=[{"role": "user", "content": build_prompt(item, profile, ctx)}],
        tools=[tool_def(ctx)],
        tool_choice={"type": "tool", "name": SORT_TOOL},
        max_tokens=600,
        model=model,
        client=http_client,
        timeout=timeout,
    )
    raw = resp.tool_input(SORT_TOOL)
    if raw is None:
        raise claude.AnthropicError("Claude did not return a verdict")
    try:
        relevance = max(0.0, min(1.0, float(raw.get("relevance"))))
    except (TypeError, ValueError) as e:
        raise claude.AnthropicError("Claude returned no usable relevance score") from e
    event_type = raw.get("event_type") if raw.get("event_type") in (*EVENT_TYPES, "other") else "other"
    line_ids, producer_ids, region_codes, unresolved = resolve_tags(db, raw, ctx)
    return Verdict(
        relevance=relevance, event_type=event_type,
        summary=str(raw.get("summary") or "").strip()[:600],
        reason=str(raw.get("reason") or "").strip()[:300],
        line_ids=line_ids, producer_ids=producer_ids, region_codes=region_codes,
        unresolved=unresolved, usage=resp.usage, model=resp.model or model,
    )


def decide_status(verdict: Verdict, profile: EffectiveProfile) -> str:
    """to_review if it clears the profile's bar and is a kind of event it keeps."""
    wanted = verdict.event_type == "other" or verdict.event_type in profile.event_types
    return ITEM_TO_REVIEW if verdict.relevance >= profile.min_relevance and wanted else ITEM_BELOW_THRESHOLD


def apply_verdict(db: Session, item: NewsItem, verdict: Verdict, profile: EffectiveProfile) -> None:
    item.relevance = round(verdict.relevance, 3)
    item.event_type = verdict.event_type
    if verdict.summary:
        item.summary = verdict.summary
    item.sort_reason = verdict.reason or None
    if verdict.event_type not in ("other", *profile.event_types):
        item.sort_reason = f"{item.sort_reason or ''} (event type not kept by the profile)".strip()
    item.tagged_lines = db.query(ProductLine).filter(ProductLine.id.in_(verdict.line_ids)).all() \
        if verdict.line_ids else []
    item.tagged_producers = db.query(Producer).filter(Producer.id.in_(verdict.producer_ids)).all() \
        if verdict.producer_ids else []
    item.tagged_regions = db.query(Region).filter(Region.code.in_(verdict.region_codes)).all() \
        if verdict.region_codes else []
    item.unresolved_tags = verdict.unresolved
    item.sort_model = verdict.model
    item.sorted_at = datetime.now(timezone.utc)
    item.sort_error = None
    item.status = decide_status(verdict, profile)


# ── Sorting many ─────────────────────────────────────────────────────────────

def unsorted_items(db: Session, family_ids: list[int] | None = None, limit: int | None = None) -> list[NewsItem]:
    q = db.query(NewsItem).filter(NewsItem.status == ITEM_UNSORTED)
    if family_ids is not None:
        q = q.filter(NewsItem.family_id.in_(family_ids or [-1]))
    q = q.order_by(NewsItem.found_at, NewsItem.id)
    return q.limit(limit).all() if limit else q.all()


def sort_items(db: Session, items: list[NewsItem], *, spend_left: float | None = None,
               time_budget: float | None = None, model: str | None = None,
               http_client=None) -> SortSummary:
    """Sort these items one by one, committing each, so progress survives anything.

    Stops before going over ``spend_left`` (USD) or ``time_budget`` (seconds);
    whatever is not reached stays unsorted for next time.
    """
    out = SortSummary()
    started = time.monotonic()
    profiles: dict[tuple, EffectiveProfile | None] = {}
    contexts: dict[int, FamilyContext] = {}

    for n, item in enumerate(items):
        if spend_left is not None and out.usage.cost_usd + WORST_CASE_PER_ITEM > spend_left:
            out.skipped_for_budget = len(items) - n
            break
        remaining = None if time_budget is None else time_budget - (time.monotonic() - started)
        if remaining is not None and remaining < 10:
            break
        key = (item.family_id, item.product_line_id)
        if key not in profiles:
            try:
                profiles[key] = get_effective_profile(db, item.family_id, item.product_line_id)
            except ProfileNotFound:
                profiles[key] = None
        profile = profiles[key]
        if profile is None:
            item.sort_attempts += 1
            item.sort_error = "This family has no search profile any more."
            out.failed += 1
            db.commit()
            continue
        if item.family_id not in contexts:
            contexts[item.family_id] = load_family_context(db, item.family_id, profile)
        try:
            verdict = classify(db, item, profile, contexts[item.family_id], model=model,
                               http_client=http_client, timeout=remaining)
        except claude.AnthropicError as e:
            item.sort_attempts += 1
            item.sort_error = str(e)[:MAX_ERROR_CHARS]
            out.failed += 1
            out.errors.append({"label": f"sorting: {item.headline[:80]}", "message": str(e)[:MAX_ERROR_CHARS]})
            db.commit()
            continue
        item.sort_attempts += 1
        apply_verdict(db, item, verdict, profile)
        out.usage.add(verdict.usage)
        out.sorted += 1
        if item.status == ITEM_TO_REVIEW:
            out.to_review += 1
        else:
            out.below_threshold += 1
        db.commit()
    return out
