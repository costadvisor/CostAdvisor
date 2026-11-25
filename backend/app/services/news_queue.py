"""The editor queue: where a person decides (Wave 4, SCRUM-216 / NEWS-4) — first part.

Sorted items that cleared their profile's bar (``to_review``) wait here,
grouped by family. An editor accepts an item (optionally editing its summary
first) or rejects it with a reason. Every decision records who and when, and
goes to the audit log; rejection reasons are counted per family so the
profile can be tuned ("8 rejected as consumer content: add an exclusion").

Not yet in this part (the rest of SCRUM-216):
* an accept proposing a revision of the family's recent-developments
  (current_events) block, with an as-of date, through the editorial status
  flow;
* an accept creating a MarketSignal (origin connector, url, severity), which
  needs the signal model's url/severity columns and the router to stop
  hard-coding origin='manual' (SCRUM-184 folds in here).
"""
from __future__ import annotations

import uuid
from collections import Counter
from datetime import datetime, timezone

from sqlalchemy import func
from sqlalchemy.orm import Session

from app.models.news import (
    ITEM_ACCEPTED, ITEM_REJECTED, ITEM_TO_REVIEW, REJECT_REASONS, NewsItem,
)
from app.services.audit import log_event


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


def accept(db: Session, item_id: uuid.UUID, *, actor_id: uuid.UUID, summary: str | None = None) -> NewsItem:
    """Accept an item, with the editor's own wording of the summary if given."""
    item = _pending(db, item_id)
    before = {"status": item.status, "summary": item.summary}
    if summary is not None and summary.strip():
        item.summary = summary.strip()[:600]
    item.status = ITEM_ACCEPTED
    item.reviewed_by = actor_id
    item.reviewed_at = datetime.now(timezone.utc)
    item.reject_reason = item.reject_note = None
    log_event(db, None, actor_id, "accept", "news_item", str(item.id),
              previous_value=before, new_value={"status": item.status, "summary": item.summary})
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
