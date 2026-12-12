"""The editor queue: where a person decides (Wave 4, SCRUM-216 / NEWS-4) — first part.

Sorted items that cleared their profile's bar (``to_review``) wait here,
grouped by family. An editor accepts an item (optionally editing its summary
first) or rejects it with a reason. Every decision records who and when, and
goes to the audit log; rejection reasons are counted per family so the
profile can be tuned ("8 rejected as consumer content: add an exclusion").

What an accept does (part 2):

* **The report.** For each product the editor picks (default: the products in
  the lines the item is tagged to), a dated line with our summary and the
  source link is added at the top of that product's recent developments
  (``current_events`` block), as a new version through the editorial flow:
  marked ``human_edited``, so the product page shows it with the usual "not
  yet approved" caveat and it appears in Curation > Editorial approvals; an
  approver's sign-off publishes it. The block's ``as_of_date`` becomes the
  news' date. The block's history keeps every earlier version.
* **The radar.** A platform MarketSignal (origin ``connector``) with the
  headline, our summary, the source URL, a severity from the relevance, the
  first tagged region, and the news' date; it expires after 90 days. One per
  item (unique), so nothing is ever signalled twice. SCRUM-184 folds in here.
"""
from __future__ import annotations

import uuid
from collections import Counter
from datetime import date, datetime, timedelta, timezone

from sqlalchemy import func
from sqlalchemy.orm import Session

from app.constants.trust import PROVENANCE_HUMAN_EDITED
from app.models.editorial import EditorialBlock
from app.models.formula_template import FormulaTemplate
from app.models.news import (
    ITEM_ACCEPTED, ITEM_REJECTED, ITEM_TO_REVIEW, REJECT_REASONS, NewsItem,
)
from app.models.radar import MarketSignal
from app.models.user import User
from app.services.audit import log_event, log_platform_event

DEVELOPMENTS_BLOCK = "current_events"
SIGNAL_LIFETIME = timedelta(days=90)
# Our event types -> the radar's signal types.
SIGNAL_TYPE_FOR = {
    "new_plant": "capacity", "capacity_change": "capacity", "closure": "disruption",
    "new_supplier": "supplier_announcement", "m_and_a": "supplier_announcement",
    "regulation": "policy", "technology": "other", "other": "other",
}


class QueueError(ValueError):
    """A decision that cannot be made (not in the queue, unknown reason...)."""


def queue_items(db: Session, family_id: int | None = None, limit: int = 300) -> list[NewsItem]:
    """What is waiting for a person, most relevant first within each family."""
    q = db.query(NewsItem).filter(NewsItem.status == ITEM_TO_REVIEW)
    if family_id is not None:
        q = q.filter(NewsItem.family_id == family_id)
    return (q.order_by(NewsItem.family_id, NewsItem.relevance.desc().nullslast(),
                       NewsItem.published_date.desc().nullslast())
            .limit(limit).all())


def queue_counts(db: Session) -> dict[int, int]:
    """Items waiting, per family."""
    rows = (db.query(NewsItem.family_id, func.count(NewsItem.id))
            .filter(NewsItem.status == ITEM_TO_REVIEW).group_by(NewsItem.family_id).all())
    return dict(rows)


def _pending(db: Session, item_id: uuid.UUID) -> NewsItem:
    item = db.get(NewsItem, item_id)
    if item is None:
        raise QueueError("not found")
    if item.status != ITEM_TO_REVIEW:
        raise QueueError(f"this item is not waiting for review (it is {item.status.replace('_', ' ')})")
    return item


def family_products(db: Session, family_id: int) -> list[FormulaTemplate]:
    """The family's platform products (formula templates), by name."""
    return (db.query(FormulaTemplate)
            .filter(FormulaTemplate.family_id == family_id, FormulaTemplate.team_id.is_(None))
            .order_by(FormulaTemplate.name).all())


def report_targets(db: Session, item: NewsItem, products: list[FormulaTemplate] | None = None) -> list[dict]:
    """The products whose recent developments this item could go into: the
    family's platform products, those in the item's tagged lines first and
    marked ``suggested`` (all of them when it has no line tag).

    ``products``: the family's products, when the caller already has them
    (the queue lists many items of the same family)."""
    tagged = {ln.id for ln in item.tagged_lines}
    if item.product_line_id:
        tagged.add(item.product_line_id)
    rows = products if products is not None else family_products(db, item.family_id)
    out = [{"code": t.code, "name": t.name,
            "suggested": (t.product_line_id in tagged) if tagged else True} for t in rows]
    if not any(r["suggested"] for r in out):
        # Tagged to lines without products: suggest the family's, not nothing,
        # so an accept never quietly skips the report.
        for r in out:
            r["suggested"] = True
    return sorted(out, key=lambda r: (not r["suggested"], r["name"]))


def development_line(item: NewsItem) -> str:
    """One dated line for a recent-developments text: our words and the source."""
    when = item.published_date or datetime.now(timezone.utc).date()
    summary = (item.summary or item.headline).strip()
    source = (item.source or "source").replace("[", "(").replace("]", ")")
    return f"**{when.strftime('%d %b %Y')}**: {summary} Source: [{source}]({item.url})"


def add_development(db: Session, code: str, item: NewsItem, author: User) -> EditorialBlock:
    """Add the item at the top of this product's recent developments, as a new
    (unapproved) version. Creates the block if the product has none yet."""
    from app.services.editorial import add_version, create_block

    line = development_line(item)
    as_of = item.published_date or datetime.now(timezone.utc).date()
    block = (db.query(EditorialBlock)
             .filter(EditorialBlock.team_id.is_(None), EditorialBlock.subject_type == "formula",
                     EditorialBlock.subject_code == code, EditorialBlock.block_type == DEVELOPMENTS_BLOCK,
                     EditorialBlock.region.is_(None)).first())
    note = f"News accepted from the monthly search: {item.headline[:200]}"
    if block is None:
        block = create_block(db, team_id=None, subject_type="formula", subject_code=code,
                             block_type=DEVELOPMENTS_BLOCK, region=None, body_text=line, body_json=None,
                             body_format="text", provenance=PROVENANCE_HUMAN_EDITED,
                             source_note=note, author=author)
        block.current_version.change_note = note
    else:
        current = block.current_version.body_text if block.current_version else None
        if current and current.strip() and block.body_format == "text":
            body = f"{line}\n\n{current.strip()}"
        else:
            body = line
        add_version(db, block, body_text=body, body_json=None, body_format="text",
                    provenance=PROVENANCE_HUMAN_EDITED, change_note=note, author=author)
    if block.as_of_date is None or as_of > block.as_of_date:
        block.as_of_date = as_of
    db.flush()
    log_platform_event(db, author.id, "update", "editorial_block", str(block.id),
                       new_value={"news_item": str(item.id), "as_of_date": as_of.isoformat(), "subject": code})
    return block


def severity_for(relevance: float | None) -> str:
    r = relevance or 0
    return "high" if r >= 0.85 else "medium" if r >= 0.7 else "low"


def make_signal(db: Session, item: NewsItem, author: User) -> MarketSignal:
    """The radar entry for an accepted item (one per item)."""
    existing = db.query(MarketSignal).filter(MarketSignal.news_item_id == item.id).first()
    if existing is not None:
        return existing
    as_of = item.published_date or datetime.now(timezone.utc).date()
    regions = [r.code for r in item.tagged_regions]
    sig = MarketSignal(
        team_id=None, origin="connector",
        signal_type=SIGNAL_TYPE_FOR.get(item.event_type or "other", "other"),
        headline=item.headline[:400], body=item.summary,
        region=regions[0] if regions else None,
        as_of_date=as_of, expires_at=as_of + SIGNAL_LIFETIME,
        # Only a date read from the article itself is authored; a page age or
        # "unknown" is ours, and the radar says so (the as_of_inferred rule).
        as_of_inferred=item.date_source != "reported",
        source_url=item.url, severity=severity_for(item.relevance),
        news_item_id=item.id, created_by=author.id,
    )
    db.add(sig)
    db.flush()
    log_platform_event(db, author.id, "create", "market_signal", str(sig.id),
                       new_value={"origin": "connector", "news_item": str(item.id), "severity": sig.severity})
    return sig


def accept(db: Session, item_id: uuid.UUID, *, actor_id: uuid.UUID, summary: str | None = None,
           products: list[str] | None = None) -> NewsItem:
    """Accept an item: into the chosen products' recent developments, and onto the radar.

    ``products`` are product (formula) codes; ``None`` takes the suggested ones,
    ``[]`` updates no report (the signal is still made).
    """
    item = _pending(db, item_id)
    actor = db.get(User, actor_id)
    targets = report_targets(db, item)
    valid = {t["code"] for t in targets}
    chosen = [t["code"] for t in targets if t["suggested"]] if products is None else list(dict.fromkeys(products))
    unknown = [c for c in chosen if c not in valid]
    if unknown:
        raise QueueError(f"not a product of this family: {', '.join(unknown)}")

    before = {"status": item.status, "summary": item.summary}
    if summary is not None and summary.strip():
        item.summary = summary.strip()[:600]
    item.status = ITEM_ACCEPTED
    item.reviewed_by = actor_id
    item.reviewed_at = datetime.now(timezone.utc)
    item.reject_reason = item.reject_note = None
    for code in chosen:
        add_development(db, code, item, actor)
    item.report_codes = chosen
    item.signal_id = make_signal(db, item, actor).id
    log_event(db, None, actor_id, "accept", "news_item", str(item.id),
              previous_value=before,
              new_value={"status": item.status, "summary": item.summary, "products": chosen,
                         "signal": str(item.signal_id)})
    db.flush()
    return item


def reject(db: Session, item_id: uuid.UUID, *, actor_id: uuid.UUID, reason: str,
           note: str | None = None) -> NewsItem:
    """Reject an item with a reason (counted on the family's profile)."""
    if reason not in REJECT_REASONS:
        raise QueueError(f"unknown reason {reason!r}")
    item = _pending(db, item_id)
    item.status = ITEM_REJECTED
    item.reviewed_by = actor_id
    item.reviewed_at = datetime.now(timezone.utc)
    item.reject_reason = reason
    item.reject_note = (note or "").strip()[:1000] or None
    log_event(db, None, actor_id, "reject", "news_item", str(item.id),
              previous_value={"status": ITEM_TO_REVIEW},
              new_value={"status": item.status, "reason": reason, "note": item.reject_note})
    db.flush()
    return item


def retag(db: Session, item_id: uuid.UUID, *, actor_id: uuid.UUID, product_line_ids: list[int],
          producer_ids: list[uuid.UUID], region_codes: list[str]) -> NewsItem:
    """The editor's correction of an item's tags (the queue's "change tags").

    Replaces all three tag sets. Product lines must be current lines of the
    item's family; producers and regions must exist. The editor has now looked
    at the tags, so the unresolved names Claude gave are cleared. Changing the
    lines changes which products an accept proposes, and the regions change
    the radar signal's region.
    """
    from app.models.producer import Producer
    from app.models.product_line import ProductLine
    from app.models.region import Region

    item = _pending(db, item_id)
    line_ids = list(dict.fromkeys(product_line_ids))
    lines = (db.query(ProductLine).filter(ProductLine.id.in_(line_ids)).all() if line_ids else [])
    bad = [i for i in line_ids if i not in {ln.id for ln in lines
                                           if ln.family_id == item.family_id and ln.retired_at is None}]
    if bad:
        raise QueueError(f"not a current product line of this family: {', '.join(map(str, bad))}")
    prod_ids = list(dict.fromkeys(producer_ids))
    producers = db.query(Producer).filter(Producer.id.in_(prod_ids)).all() if prod_ids else []
    missing = set(prod_ids) - {p.id for p in producers}
    if missing:
        raise QueueError(f"unknown producer: {', '.join(sorted(map(str, missing)))}")
    codes = list(dict.fromkeys(region_codes))
    regions = db.query(Region).filter(Region.code.in_(codes)).all() if codes else []
    missing_r = set(codes) - {r.code for r in regions}
    if missing_r:
        raise QueueError(f"unknown region: {', '.join(sorted(missing_r))}")

    def snap() -> dict:
        return {"product_lines": sorted(ln.id for ln in item.tagged_lines),
                "producers": sorted(str(p.id) for p in item.tagged_producers),
                "regions": sorted(r.code for r in item.tagged_regions),
                "unresolved": list(item.unresolved_tags or [])}
    before = snap()
    order = {v: n for n, v in enumerate(line_ids)}
    item.tagged_lines = sorted(lines, key=lambda ln: order[ln.id])
    order = {v: n for n, v in enumerate(prod_ids)}
    item.tagged_producers = sorted(producers, key=lambda p: order[p.id])
    order = {v: n for n, v in enumerate(codes)}
    item.tagged_regions = sorted(regions, key=lambda r: order[r.code])
    item.unresolved_tags = []
    db.flush()
    log_event(db, None, actor_id, "retag", "news_item", str(item.id), previous_value=before, new_value=snap())
    return item


def rejection_stats(db: Session, family_id: int) -> dict:
    """How often this family's items were rejected, and why (for its profile)."""
    rows = (db.query(NewsItem.reject_reason, NewsItem.reject_note)
            .filter(NewsItem.family_id == family_id, NewsItem.status == ITEM_REJECTED).all())
    counts = Counter(r[0] for r in rows if r[0])
    reviewed = (db.query(func.count(NewsItem.id))
                .filter(NewsItem.family_id == family_id,
                        NewsItem.status.in_((ITEM_ACCEPTED, ITEM_REJECTED))).scalar()) or 0
    return {
        "reviewed": reviewed,
        "rejected": sum(counts.values()),
        "reasons": [{"reason": k, "label": REJECT_REASONS[k], "count": n}
                    for k, n in counts.most_common() if k in REJECT_REASONS],
        "recent_notes": [r[1] for r in rows if r[1]][-5:],
    }
