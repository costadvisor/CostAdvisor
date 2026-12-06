"""Supplier trust & margin grading (Scrum 32).

Scores a supplier's quoting behaviour against the should-cost line —
consistency, direction of drift, implied margin — at (supplier, product)
grain, falling back to (supplier, product line) pooling when a single product
doesn't have enough priced history on its own. A product's line is its
effective line (`services/effective_lines.py`): its catalogue template's line,
else the template behind one of its cost models, else its manual line. Deterministic, no ML,
consistent with this codebase's costing-engine philosophy of verifiable,
reproducible output.

Resolved through the canonical `Producer` master (SCRUM-77 / unit 8) where it
resolves, so two spellings of one company in a team's supplier list are scored
on their combined history rather than as two unrelated suppliers.

**Canonicalisation never crosses a team.** `Producer` is a platform table and
`Supplier.team_id` is NOT NULL, which is the whole answer to "is a trust score a
team fact or a platform fact": it is a team fact. The producer is used only to
decide which of *this team's own* supplier rows are the same company. Pooling
across teams would put one tenant's negotiating history into another's score,
which is the worst bug this module could ship.

Three cases where the raw supplier row stays the unit, each reported as
`resolution: "raw_supplier_name"` rather than quietly scored as if resolved:

* nothing in the producer master covers the name;
* the name asserts several companies (`" / "`), so the quoting behaviour
  genuinely cannot be attributed to one of them;
* the team has only one supplier row for that company anyway, so there is
  nothing to pool and claiming canonicalisation would overstate what happened.

A **bucket** producer (`Producer.is_bucket`: "various Chinese makers" and the
like) is not a company, so it never canonicalises: two supplier rows that
both resolve to a bucket are not the same supplier.
"""
from __future__ import annotations

import uuid
from collections import defaultdict
from datetime import datetime, timezone
from statistics import mean, pstdev

from sqlalchemy.orm import Session

from app.models.cost_model import CostModel
from app.models.dimension import normalize_value
from app.models.price_data import ActualPrice
from app.models.producer import Producer
from app.models.supplier import Supplier
from app.models.supplier_trust import SupplierTrustScore
from app.services.costing_engine import should_cost_for_period
from app.services.effective_lines import effective_lines
from app.services.index_projection import _fit_ols
from app.services.producers import resolve_raw_name, split_raw_name

MIN_QUARTERS = 4  # matches Scrum 22's buy-window insufficient-data threshold


def team_producer_map(db: Session, team_id: uuid.UUID) -> dict[int, uuid.UUID]:
    """`supplier_id -> producer_id` for one team, for the rows that resolve.

    A stored link (`suppliers.producer_id`) wins. Only suppliers with no link
    are resolved by name, as below.

    **`create=False` is not an optimisation.** Resolution with `create=True`
    mints producers and writes alias rows, so scoring would mutate the shared
    company master as a side effect of a recompute — any team's supplier
    spellings could then pollute the platform master. With it off, an unmapped
    name resolves to nothing and simply stays at raw grain, which is also what
    keeps the disclosure honest: the caveat is only dropped where resolution
    actually succeeded.

    A name resolving to several companies is deliberately absent from the map. A
    supplier row that says "BASF / Clariant" cannot have its quoting behaviour
    attributed to either, and picking the first would be a guess presented as a
    fact.

    A name no alias covers still matches a producer whose own canonical name
    it spells exactly (case and spaces aside): a supplier the team typed as
    "Methanex" is the producer "Methanex", even when the alias table only
    holds "Methanex Corporation". Read-only, one query, single-company names
    only, never a bucket.
    """
    out: dict[int, uuid.UUID] = {}
    unresolved: dict[str, list[int]] = defaultdict(list)
    for supplier_id, name, linked in (
        db.query(Supplier.id, Supplier.name, Supplier.producer_id)
        .filter(Supplier.team_id == team_id)
        .all()
    ):
        # The link a person confirmed (or the backfill wrote) is the truth.
        # Name resolution below is the fallback for suppliers not linked yet.
        if linked is not None:
            out[supplier_id] = linked
            continue
        if not name:
            continue
        resolved = resolve_raw_name(db, name, create=False)
        # A bucket names a group of unnamed makers, not one company.
        if len(resolved) == 1 and not resolved[0].producer.is_bucket:
            out[supplier_id] = resolved[0].producer.id
        elif not resolved and len(split_raw_name(name)) == 1:
            unresolved[normalize_value(name)].append(supplier_id)
    if unresolved:
        for producer_id, normalized in (
            db.query(Producer.id, Producer.normalized_name)
            .filter(Producer.normalized_name.in_(list(unresolved)),
                    Producer.is_bucket.is_(False))
            .all()
        ):
            for supplier_id in unresolved.get(normalized, ()):
                out[supplier_id] = producer_id
    return out


def _grade_for(score: float) -> str:
    if score >= 85:
        return "A"
    if score >= 70:
        return "B"
    if score >= 55:
        return "C"
    if score >= 40:
        return "D"
    return "F"


def _clamp(v: float, lo: float = 0.0, hi: float = 100.0) -> float:
    return max(lo, min(hi, v))


def _collect_gap_history(db: Session, models: list[CostModel]) -> list[tuple[int, int, float]]:
    """(year, quarter, gap_pct) for every priced quarter across the given
    models — gap_pct = (actual - should_cost) / should_cost * 100, the exact
    figure GET /suppliers/benchmark already computes."""
    model_ids = [m.id for m in models]
    if not model_ids:
        return []
    model_by_id = {m.id: m for m in models}
    prices = (
        db.query(ActualPrice)
        .filter(ActualPrice.cost_model_id.in_(model_ids))
        .order_by(ActualPrice.year, ActualPrice.quarter)
        .all()
    )
    sc_cache: dict[tuple, float | None] = {}
    history = []
    for p in prices:
        m = model_by_id.get(p.cost_model_id)
        if not m:
            continue
        key = (p.cost_model_id, p.year, p.quarter)
        if key not in sc_cache:
            sc_cache[key] = should_cost_for_period(db, m, p.year, p.quarter)
        sc = sc_cache[key]
        if not sc:
            continue
        gap_pct = (float(p.price) - sc) / sc * 100
        history.append((p.year, p.quarter, gap_pct))
    return sorted(history)


def _score_from_history(history: list[tuple[int, int, float]]) -> dict:
    """Pure scoring math over an already-sufficient gap-% history. Returns
    the full input breakdown alongside the composite score — this is what
    makes a disputed score explainable without re-derivation."""
    values = [g for _, _, g in history]
    n = len(values)
    avg_gap_pct = mean(values)
    avg_abs_gap_pct = mean(abs(v) for v in values)
    stdev_gap_pct = pstdev(values) if n > 1 else 0.0

    # Linear drift of gap% over sequential quarters (reuses the same
    # pure-Python OLS fit the index-projection service already validated).
    _intercept, slope, _residual_std, _sxx = _fit_ols(list(range(n)), values)

    magnitude_score = _clamp(100.0 - avg_abs_gap_pct * 2.0)
    consistency_score = _clamp(100.0 - stdev_gap_pct * 2.0)
    drift_score = 100.0 if slope <= 0 else _clamp(100.0 - slope * 10.0)

    score = round(0.5 * magnitude_score + 0.3 * consistency_score + 0.2 * drift_score, 1)
    return {
        "score": score,
        "grade": _grade_for(score),
        "inputs": {
            "avg_gap_pct": round(avg_gap_pct, 2),
            "avg_abs_gap_pct": round(avg_abs_gap_pct, 2),
            "stdev_gap_pct": round(stdev_gap_pct, 2),
            "slope_pct_per_quarter": round(slope, 4),
            "magnitude_score": round(magnitude_score, 1),
            "consistency_score": round(consistency_score, 1),
            "drift_score": round(drift_score, 1),
            "n_quarters": n,
        },
    }


def _insufficient_entry(n_quarters: int) -> dict:
    return {"score": None, "grade": None, "inputs": {"n_quarters": n_quarters}}


def compute_supplier_trust_scores(
    db: Session,
    team_id: uuid.UUID,
    supplier_id: int,
    producer_map: dict[int, uuid.UUID] | None = None,
) -> list[SupplierTrustScore]:
    """Computes and upserts every (product|product_line)-grain score for one
    supplier. Never mutates row identity across recomputes — matched by
    (supplier_id, grain, grain_key), so re-running updates in place.

    Where the supplier resolves to a `Producer` that this team spells more than
    one way, the scored population is every sibling row naming the same company,
    so the score reflects the company's behaviour rather than one spelling of it.
    Each sibling still gets its own row carrying that shared result — they are
    separate supplier records to the team, and collapsing them would change the
    API shape and hide rows the team can see elsewhere in the product.

    `producer_map` is the team's `supplier_id -> producer_id` map. Pass it when
    scoring several suppliers in a row (compute-all), or every call rebuilds it
    and the loop turns quadratic.
    """
    if producer_map is None:
        producer_map = team_producer_map(db, team_id)

    producer_id = producer_map.get(supplier_id)
    sibling_ids = sorted(
        sid for sid, pid in producer_map.items() if pid == producer_id
    ) if producer_id is not None else [supplier_id]
    # One supplier row is not a canonicalisation — nothing was pooled, so say so
    # rather than relabelling an unchanged score as producer-resolved.
    resolved = len(sibling_ids) > 1
    scored_ids = sibling_ids if resolved else [supplier_id]

    models = (
        db.query(CostModel)
        .filter(CostModel.supplier_id.in_(scored_ids), CostModel.team_id == team_id)
        .all()
    )
    by_product: dict[uuid.UUID, list[CostModel]] = defaultdict(list)
    for m in models:
        by_product[m.product_id].append(m)

    product_history = {pid: _collect_gap_history(db, ms) for pid, ms in by_product.items()}
    product_line = {
        pid: line.product_line_id
        for pid, line in effective_lines(db, by_product.keys()).items()
    }

    entries: list[tuple[str, uuid.UUID | None, int | None, list]] = []
    handled: set[uuid.UUID] = set()

    for pid, history in product_history.items():
        if len(history) >= MIN_QUARTERS:
            entries.append(("product", pid, None, history))
            handled.add(pid)

    remaining = {pid: h for pid, h in product_history.items() if pid not in handled}
    by_line: dict[int, list[uuid.UUID]] = defaultdict(list)
    for pid in remaining:
        line_id = product_line.get(pid)
        if line_id is not None:
            by_line[line_id].append(pid)

    for line_id, pids in by_line.items():
        pooled = sorted(h for pid in pids for h in remaining[pid])
        if len(pooled) >= MIN_QUARTERS:
            entries.append(("product_line", None, line_id, pooled))
            handled.update(pids)

    for pid, history in product_history.items():
        if pid not in handled:
            entries.append(("product", pid, None, history))

    rows = []
    for grain, product_id, line_id, history in entries:
        grain_key = str(product_id) if grain == "product" else str(line_id)
        sufficient = len(history) >= MIN_QUARTERS
        payload = _score_from_history(history) if sufficient else _insufficient_entry(len(history))

        row = (
            db.query(SupplierTrustScore)
            .filter(
                SupplierTrustScore.supplier_id == supplier_id,
                SupplierTrustScore.grain == grain,
                SupplierTrustScore.grain_key == grain_key,
            )
            .first()
        )
        if not row:
            row = SupplierTrustScore(
                team_id=team_id, supplier_id=supplier_id, grain=grain,
                product_id=product_id, product_line_id=line_id, grain_key=grain_key,
            )
            db.add(row)

        row.insufficient_data = not sufficient
        row.score = payload["score"]
        row.grade = payload["grade"]
        # How the score was reached, stored beside the numbers that produced it
        # so a disputed score is explainable without re-deriving it. `inputs` is
        # already free-form, so this needs no migration.
        inputs = dict(payload["inputs"])
        inputs["resolution"] = "producer" if resolved else "raw_supplier_name"
        if resolved:
            inputs["producer_id"] = str(producer_id)
            inputs["pooled_supplier_ids"] = scored_ids
        row.inputs = inputs
        row.computed_at = datetime.now(timezone.utc)
        rows.append(row)

    db.flush()
    return rows
