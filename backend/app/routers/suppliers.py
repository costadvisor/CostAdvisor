import io
import uuid
from collections import defaultdict
from fastapi import APIRouter, Depends, HTTPException, Response
from fastapi.responses import StreamingResponse
from sqlalchemy import func
from sqlalchemy.orm import Session

from app.database import get_db
from app.models.user import User
from app.models.supplier import Supplier
from app.models.cost_model import CostModel
from app.models.price_data import ActualPrice
from app.models.actual_volume import ActualVolume
from app.models.sourcing import SupplierApproval, SupplierContact, SupplierDocument, SupplierInteraction
from app.models.supplier_trust import SupplierTrustScore
from app.routers.auth import get_current_user
from app.routers.teams import require_team_role
from app.schemas.supplier import (
    ProducerLinkIn, SupplierCreate, SupplierOut, SupplierTrustScoreOut,
    SupplierTrustSummaryOut, SupplierTrustScoresResponse,
)
from app.services.audit import log_event
from app.services.data_resolver import index_lookup_cache
from app.services.permissions import require_permission
from app.services.supplier_trust import (
    compute_supplier_trust_scores, team_producer_map, _grade_for,
)
from app.services.supplier_match import (
    is_catalogue_producer, match_supplier_name, producer_card, search_producers, team_suggestions,
)

router = APIRouter()


def _should_cost_for_period(db, model, year, quarter):
    """Thin alias — the real implementation moved to costing_engine.py
    (Scrum 32) so the supplier trust scorer can reuse the identical gap math
    without a second, driftable copy."""
    from app.services.costing_engine import should_cost_for_period
    return should_cost_for_period(db, model, year, quarter)


def _quantity(v: ActualVolume, model: CostModel | None) -> float:
    """A volume row in the unit its model is priced in. A row stored before
    quantities were kept in the product unit can say kg on a per-t product
    (10,000 kg is 10 t, not 10,000 t: audit C-01)."""
    from app.services.costing_engine import quantity_in_product_unit
    product_unit = model.product.unit if model and model.product else None
    return quantity_in_product_unit(float(v.volume), v.unit, product_unit)


@router.get("/", response_model=list[SupplierOut])
def list_suppliers(
    team_id: uuid.UUID,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    require_permission(db, current_user, team_id, "suppliers.view")
    return db.query(Supplier).filter(Supplier.team_id == team_id).order_by(Supplier.name).all()


@router.post("/", response_model=SupplierOut, status_code=201)
def create_supplier(
    team_id: uuid.UUID,
    data: SupplierCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    require_permission(db, current_user, team_id, "suppliers.edit")
    supplier = Supplier(
        team_id=team_id,
        name=data.name,
        country=data.country,
    )
    db.add(supplier)
    db.flush()  # apply Python-side defaults so supplier.id is populated before log_event
    log_event(db, team_id, current_user.id, "create", "supplier", str(supplier.id),
              new_value={"name": data.name, "country": data.country})
    db.expunge(supplier)
    db.commit()
    return supplier


@router.put("/{supplier_id}", response_model=SupplierOut)
def update_supplier(
    supplier_id: int,
    data: SupplierCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    supplier = db.query(Supplier).filter(Supplier.id == supplier_id).first()
    if not supplier:
        raise HTTPException(status_code=404, detail="Supplier not found")
    require_permission(db, current_user, supplier.team_id, "suppliers.edit")
    prev = {"name": supplier.name, "country": supplier.country}
    supplier.name = data.name
    supplier.country = data.country
    log_event(db, supplier.team_id, current_user.id, "update", "supplier", str(supplier.id),
              previous_value=prev, new_value={"name": data.name, "country": data.country})
    db.flush()
    db.expunge(supplier)
    db.commit()
    return supplier


@router.get("/overview")
def suppliers_overview(
    team_id: uuid.UUID,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """My suppliers: each team supplier with the catalogue producer it is (the
    stored link, or a suggestion when none is stored), its supply lines (the
    same rows as My products, so the totals agree), its yearly spend and share,
    money a year at today's gap, and its contracts.

    Rights are answered, not assumed: contracts only behind `contracts.view`;
    benchmark and grades stay owner/admin (the page fetches them from
    /benchmark and /trust-scores only when `rights.benchmark` says so, and
    explains it to everyone else)."""
    require_permission(db, current_user, team_id, "suppliers.view")
    return _supplier_rows(db, current_user, team_id)


def _rights(db: Session, user: User, team_id: uuid.UUID) -> dict:
    from app.routers.teams import has_team_role
    from app.services.permissions import has_permission

    owner_admin = has_team_role(db, user, team_id, ["owner", "admin"])
    return {
        "costing": has_permission(db, user, team_id, "costing.view"),
        "contracts": has_permission(db, user, team_id, "contracts.view"),
        "contracts_edit": has_permission(db, user, team_id, "contracts.edit"),
        # The same gate the benchmark and trust endpoints keep.
        "benchmark": owner_admin,
        # Who may set or clear the supplier's catalogue producer.
        "link": owner_admin,
        "edit": has_permission(db, user, team_id, "suppliers.edit"),
        "delete": has_permission(db, user, team_id, "suppliers.delete"),
        "export": has_permission(db, user, team_id, "suppliers.export"),
        "prices_edit": has_permission(db, user, team_id, "prices.edit"),
        # May record prices and outcomes on a line: the product page's test
        # for its next step (product_home.next_step's can_act).
        "act": (has_permission(db, user, team_id, "cost_models.edit")
                and has_permission(db, user, team_id, "prices.edit")),
        "volumes_edit": has_permission(db, user, team_id, "volumes.edit"),
    }


def _linked_card(db: Session, snap, supplier: Supplier) -> dict | None:
    """The stored producer as a supplier row shows it. A producer that has
    since left the Library still answers, flagged, so a stored link is never
    shown as missing."""
    from app.models.producer import Producer

    if supplier.producer_id is None:
        return None
    card = producer_card(snap, supplier.producer_id)
    if card is not None:
        return {**card, "in_library": True}
    p = db.get(Producer, supplier.producer_id)
    return {"id": str(supplier.producer_id), "name": p.name if p else "Unknown producer",
            "hq": p.hq_country if p else None, "product_count": 0, "in_directory": False,
            "in_library": False}


def _supplier_rows(db: Session, user: User, team_id: uuid.UUID, only: int | None = None) -> dict:
    """Every team supplier (or just `only`) as My suppliers and the supplier
    page show it. One builder for both, so a supplier's figures are the same
    on each. Team totals (spend, share) always count the whole team."""
    from datetime import datetime, timezone

    from app.models.contract import Contract
    from app.routers.products import team_supply_lines
    from app.services.intel_reference import get_snapshot

    rights = _rights(db, user, team_id)
    sq = db.query(Supplier).filter(Supplier.team_id == team_id)
    if only is not None:
        sq = sq.filter(Supplier.id == only)
    suppliers = sq.order_by(Supplier.name).all()
    snap = get_snapshot(db)
    suggestions = team_suggestions(db, suppliers)

    lines_by_supplier: dict[int, list[dict]] = defaultdict(list)
    working = None
    if rights["costing"]:
        with index_lookup_cache():
            # Each line's next step asks what the product page asks of the
            # reader: may they record prices and outcomes?
            working = team_supply_lines(db, team_id, supplier_numbers=True, can_act=rights["act"])
        for p in working["products"]:
            for ln in p["lines"]:
                if ln["supplier_id"] is not None and (only is None or ln["supplier_id"] == only):
                    lines_by_supplier[ln["supplier_id"]].append({
                        **ln, "product_id": p["product_id"], "product_name": p["name"],
                        "library_pid": p["library_pid"],
                    })

    contracts_by_supplier: dict[int, list[dict]] = defaultdict(list)
    if rights["contracts"]:
        today = datetime.now(timezone.utc).date()
        cq = db.query(Contract).filter(Contract.team_id == team_id)
        if only is not None:
            cq = cq.filter(Contract.supplier_id == only)
        for c in cq.order_by(Contract.notice_deadline.asc().nullslast()).all():
            if c.supplier_id is None:
                continue
            contracts_by_supplier[c.supplier_id].append({
                "id": str(c.id), "reference": c.reference,
                "term_start": c.term_start.isoformat() if c.term_start else None,
                "term_end": c.term_end.isoformat() if c.term_end else None,
                "notice_deadline": c.notice_deadline.isoformat() if c.notice_deadline else None,
                "days_to_notice": (c.notice_deadline - today).days if c.notice_deadline else None,
                "auto_renew": bool(c.auto_renew),
                "cost_model_ids": [str(cc.cost_model_id) for cc in c.covered],
            })

    team_spend = (working or {}).get("totals", {}).get("spend_per_year") or 0.0
    supplier_gaps = (working or {}).get("supplier_gaps") or {}
    out = []
    for s in suppliers:
        linked = _linked_card(db, snap, s)
        suggestion = suggestions.get(s.id)
        lines = lines_by_supplier.get(s.id, [])
        # "Library says" comes from the line builder's own name match. It
        # speaks for this supplier only when that match is the stored link.
        lines = [ln if (linked and ln.get("producer_id") == linked["id"])
                 else {**ln, "maker_evidence": None} for ln in lines]
        spend = sum(ln["spend_per_year"] or 0 for ln in lines)
        ccys = {ln["currency"] for ln in lines}
        money = [ln["money_per_year"] for ln in lines if (ln["money_per_year"] or 0) > 0]
        out.append({
            "id": s.id, "name": s.name, "country": s.country,
            "created_at": s.created_at.isoformat() if s.created_at else None,
            # The catalogue producer this supplier IS: the stored link, or None.
            "producer": linked,
            # linked | suggested (a high or medium name match, not stored) | none
            "producer_link": {
                "state": "linked" if linked else ("suggested" if suggestion else "none"),
                "suggestion": suggestion.as_dict() if (suggestion and not linked) else None,
            },
            "lines": lines,
            "spend_per_year": round(spend, 2) if lines else None,
            "share_of_spend": round(spend / team_spend * 100, 1) if (team_spend and lines) else None,
            # Money a year at today's gap: lines above should-cost only.
            "money_per_year": round(sum(money), 2) if (money and len(ccys) == 1) else (0.0 if lines and len(ccys) == 1 else None),
            "currency": next(iter(ccys)) if len(ccys) == 1 else None,
            # Lines that still need an answer: the one rule (an Agreed line
            # never counts; see routers.portfolio.needs_answer).
            "lines_above": sum(1 for ln in lines if ln["status"] == "above"),
            # Paid over should-cost over Spend's year (the last four quarters
            # with a volume, product_home.year_window),
            # money-weighted: the figure "Where we stand" shows per supplier
            # (services.strategy TeamContext.numbers_for).
            "gap_pct_4q": (supplier_gaps.get(s.id) or {}).get("gap_pct") if lines else None,
            "contracts": contracts_by_supplier.get(s.id, []) if rights["contracts"] else None,
        })
    out.sort(key=lambda r: (-(r["money_per_year"] or 0), -(r["spend_per_year"] or 0), r["name"].lower()))

    return {
        "currency": (working or {}).get("currency"),
        "latest_priced_quarter": (working or {}).get("latest_priced_quarter"),
        "threshold": (working or {}).get("threshold"),
        "totals": (working or {}).get("totals"),
        "rights": rights,
        "suppliers": out,
    }


def _team_supplier(db: Session, supplier_id: int) -> Supplier:
    """The supplier, or 404. Callers check the right on `supplier.team_id`
    next, so another team's supplier answers 403 (or 404 where RLS hides it)."""
    supplier = db.query(Supplier).filter(Supplier.id == supplier_id).first()
    if not supplier:
        raise HTTPException(status_code=404, detail="Supplier not found")
    return supplier


@router.get("/by-producer/{producer_id}")
def suppliers_by_producer(
    producer_id: uuid.UUID,
    team_id: uuid.UUID,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """The team's suppliers linked to one catalogue producer, for "You buy
    from them" on the Library producer page. Stored links only."""
    require_permission(db, current_user, team_id, "suppliers.view")
    rows = (db.query(Supplier)
            .filter(Supplier.team_id == team_id, Supplier.producer_id == producer_id)
            .order_by(Supplier.name).all())
    n_lines = dict(
        db.query(CostModel.supplier_id, func.count(CostModel.id))
        .filter(CostModel.supplier_id.in_([s.id for s in rows]))
        .group_by(CostModel.supplier_id).all()
    ) if rows else {}
    return {"suppliers": [{"id": s.id, "name": s.name, "country": s.country,
                           "lines": n_lines.get(s.id, 0)} for s in rows]}


@router.get("/{supplier_id}/producer-match")
def producer_match(
    supplier_id: int,
    q: str | None = None,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Which catalogue producer this supplier is: the stored link, the best
    match for its name with a confidence and a reason, and the other
    candidates (services/supplier_match.py). With `q`, a search of the
    Library's producers by name instead, for picking one by hand. Read-only:
    anyone who can see the team's suppliers may ask."""
    from app.services.intel_reference import get_snapshot

    supplier = _team_supplier(db, supplier_id)
    require_permission(db, current_user, supplier.team_id, "suppliers.view")
    snap = get_snapshot(db)
    if q and q.strip():
        found = search_producers(db, q)
        result = {"query": q.strip(), "best": None, "candidates": [c.as_dict() for c in found],
                  "note": None if found else f"No producer in the Library is named like “{q.strip()}”."}
    else:
        result = match_supplier_name(db, supplier.name).as_dict()
    return {"supplier_id": supplier.id, "supplier_name": supplier.name,
            "linked": _linked_card(db, snap, supplier), **result}


@router.put("/{supplier_id}/producer")
def set_producer_link(
    supplier_id: int,
    data: ProducerLinkIn,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Record (a producer id) or clear (null) which catalogue producer this
    team supplier is. Owners and admins only. Only a producer with a Library
    page can be linked, never a group of unnamed makers."""
    from app.models.producer import Producer
    from app.services.intel_reference import get_snapshot

    supplier = _team_supplier(db, supplier_id)
    require_team_role(db, current_user, supplier.team_id, ["owner", "admin"])
    snap = get_snapshot(db)
    new_id = data.producer_id
    if new_id is not None and not is_catalogue_producer(snap, new_id):
        p = db.get(Producer, new_id)
        detail = ("This is a group of producers, not one company, so a supplier can't be linked to it."
                  if (p and p.is_bucket) else "That producer has no page in the Library.")
        raise HTTPException(status_code=422, detail=detail)
    prev = supplier.producer_id
    if prev != new_id:
        supplier.producer_id = new_id
        log_event(db, supplier.team_id, current_user.id,
                  "link_producer" if new_id else "unlink_producer", "supplier", str(supplier.id),
                  previous_value={"producer_id": str(prev) if prev else None},
                  new_value={"producer_id": str(new_id) if new_id else None, "source": "manual"})
        db.flush()
    card = _linked_card(db, snap, supplier)
    db.commit()
    return {"supplier_id": supplier_id, "producer": card}


@router.post("/from-producer")
def add_supplier_from_producer(
    team_id: uuid.UUID,
    data: ProducerLinkIn,
    response: Response,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """"Add as supplier" on a Library product's producers: one team supplier
    made from one catalogue producer, already linked to it, in one call.

    Gated like creating a supplier (`suppliers.edit`), not like linking one
    (owner/admin): the link is not a judgement about an existing supplier's
    identity here, the supplier is made from the producer. Two calls (create,
    then PUT /{id}/producer) would leave an editor who is not an owner or admin
    with an unlinked supplier.

    Idempotent: a team supplier already linked to that producer (or resolving
    to it by name, as the "our supplier" tags do) is returned with
    `created: false`. A team supplier with the producer's name but resolving
    to nothing answers 409, so the team links that one instead of keeping two.
    """
    from app.services.intel_reference import get_snapshot

    require_permission(db, current_user, team_id, "suppliers.edit")
    pid = data.producer_id
    if pid is None:
        raise HTTPException(status_code=422, detail="Name the producer to add.")
    snap = get_snapshot(db)
    if not is_catalogue_producer(snap, pid):
        from app.models.producer import Producer
        p = db.get(Producer, pid)
        detail = ("This is a group of producers, not one company, so it can't be added as a supplier."
                  if (p and p.is_bucket) else "That producer has no page in the Library.")
        raise HTTPException(status_code=422, detail=detail)

    def ref(s: Supplier) -> dict:
        return {"id": s.id, "name": s.name, "country": s.country,
                "producer_id": str(s.producer_id) if s.producer_id else str(pid)}

    def link_sourcing_rows(supplier_id: int) -> None:
        """Rows on the team's sourcing requests that invited this producer
        before it was a supplier now point at the supplier too."""
        from app.models.sourcing import SourcingRequestSupplier
        (db.query(SourcingRequestSupplier)
         .filter(SourcingRequestSupplier.team_id == team_id,
                 SourcingRequestSupplier.producer_id == pid,
                 SourcingRequestSupplier.supplier_id.is_(None))
         .update({"supplier_id": supplier_id}, synchronize_session=False))

    pmap = team_producer_map(db, team_id)
    already = sorted(sid for sid, prod in pmap.items() if prod == pid)
    if already:
        out = ref(db.get(Supplier, already[0]))
        link_sourcing_rows(already[0])
        db.commit()
        return {"created": False, "supplier": out}

    card = producer_card(snap, pid)
    name = (card["name"] or "").strip()[:128]
    clash = (db.query(Supplier)
             .filter(Supplier.team_id == team_id, func.lower(Supplier.name) == name.lower())
             .first())
    if clash is not None:
        raise HTTPException(
            status_code=409,
            detail=f"{clash.name} is already a supplier but not linked to the Library. Link it on its supplier page.")
    country = (card.get("hq") or None)
    supplier = Supplier(team_id=team_id, name=name, country=country[:64] if country else None, producer_id=pid)
    db.add(supplier)
    db.flush()
    log_event(db, team_id, current_user.id, "create", "supplier", str(supplier.id),
              new_value={"name": supplier.name, "country": supplier.country, "source": "library"})
    log_event(db, team_id, current_user.id, "link_producer", "supplier", str(supplier.id),
              previous_value={"producer_id": None},
              new_value={"producer_id": str(pid), "source": "library"})
    link_sourcing_rows(supplier.id)
    out = ref(supplier)
    db.commit()
    response.status_code = 201
    return {"created": True, "supplier": out}


@router.get("/benchmark")
def benchmark_suppliers(
    team_id: uuid.UUID,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Per-supplier benchmarking: how closely each supplier's actual prices track
    should-cost. Owner/admin only (Scrum 23 — seeds Wave-3 trust grading).

    For every priced quarter of every cost model a supplier holds, gap% =
    (actual − should_cost) / should_cost × 100. We report the mean gap% (positive
    = pads margin above should-cost), the latest quarter's gap%, per-quarter trend,
    and volume-weighted exposure. Ranked by mean gap% desc so the biggest
    margin-padder (largest negotiation opportunity) is first."""
    require_team_role(db, current_user, team_id, ["owner", "admin"])
    # One memo for the whole read, as the portfolio endpoints do: each priced
    # quarter is its own should-cost call, and without a shared memo every call
    # re-read the same index values and recipe lines (~15 s on the demo team).
    with index_lookup_cache():
        return _benchmark(db, team_id)


def _benchmark(db: Session, team_id: uuid.UUID) -> dict:
    suppliers = db.query(Supplier).filter(Supplier.team_id == team_id).order_by(Supplier.name).all()
    results = []
    for s in suppliers:
        models = db.query(CostModel).filter(CostModel.supplier_id == s.id).all()
        model_ids = [m.id for m in models]
        prices = (
            db.query(ActualPrice)
            .filter(ActualPrice.cost_model_id.in_(model_ids))
            .order_by(ActualPrice.year, ActualPrice.quarter)
            .all()
        ) if model_ids else []
        volumes = (
            db.query(ActualVolume).filter(ActualVolume.cost_model_id.in_(model_ids)).all()
        ) if model_ids else []
        model_by_id = {str(m.id): m for m in models}
        vol_map = {(str(v.cost_model_id), v.year, v.quarter): _quantity(v, model_by_id.get(str(v.cost_model_id)))
                   for v in volumes}

        # should-cost cache per (model, year, quarter) — avoids recompute across price rows
        sc_cache = {}
        gaps = []                       # every priced-quarter gap%
        by_period = defaultdict(list)   # (year, quarter) -> [gap% across models]
        exposure = 0.0                  # Σ (actual − should_cost) × volume, positive = overpay
        for p in prices:
            m = model_by_id.get(str(p.cost_model_id))
            if not m:
                continue
            key = (str(p.cost_model_id), p.year, p.quarter)
            if key not in sc_cache:
                sc_cache[key] = _should_cost_for_period(db, m, p.year, p.quarter)
            sc = sc_cache[key]
            if not sc:
                continue
            gap_pct = (float(p.price) - sc) / sc * 100
            gaps.append(gap_pct)
            by_period[(p.year, p.quarter)].append(gap_pct)
            vol = vol_map.get(key)
            if vol is not None:
                exposure += (float(p.price) - sc) * vol

        if not gaps:
            results.append({
                "supplier_id": s.id, "supplier_name": s.name, "country": s.country,
                "n_models": len(models), "n_quarters_priced": 0,
                "avg_gap_pct": None, "latest_gap_pct": None, "exposure": 0.0, "trend": [],
            })
            continue

        trend = [
            {"year": y, "quarter": q, "period": f"Q{q} {y}",
             "avg_gap_pct": round(sum(v) / len(v), 2)}
            for (y, q), v in sorted(by_period.items())
        ]
        results.append({
            "supplier_id": s.id,
            "supplier_name": s.name,
            "country": s.country,
            "n_models": len(models),
            "n_quarters_priced": len(gaps),
            "avg_gap_pct": round(sum(gaps) / len(gaps), 2),
            "latest_gap_pct": trend[-1]["avg_gap_pct"],
            "exposure": round(exposure, 2),
            "trend": trend,
        })

    # Rank: biggest average margin over should-cost first (priced suppliers before empty ones)
    results.sort(key=lambda r: (r["avg_gap_pct"] is None, -(r["avg_gap_pct"] or 0)))
    return {"suppliers": results}


# ── Trust & margin grading (Scrum 32) ───────────────────────────────────────
# Scoring/persistence layer on top of the benchmark above — owner/admin only,
# same gate. Scored by raw Supplier.id/name (no canonical producer entity
# exists in this repo — see services/supplier_trust.py's module docstring);
# every response states that explicitly via `resolution`.

def _summarize(supplier: Supplier, rows: list[SupplierTrustScore]) -> SupplierTrustSummaryOut:
    scored = [r for r in rows if not r.insufficient_data and r.score is not None]
    overall_score = round(sum(r.score for r in scored) / len(scored), 1) if scored else None
    overall_grade = _grade_for(overall_score) if overall_score is not None else None
    return SupplierTrustSummaryOut(
        supplier_id=supplier.id, supplier_name=supplier.name,
        overall_score=overall_score, overall_grade=overall_grade,
        insufficient_data=not scored,
        scores=[SupplierTrustScoreOut.model_validate(r) for r in rows],
    )


@router.post("/{supplier_id}/trust-score/compute", response_model=list[SupplierTrustScoreOut])
def compute_trust_score(
    supplier_id: int,
    team_id: uuid.UUID,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    supplier = db.query(Supplier).filter(Supplier.id == supplier_id, Supplier.team_id == team_id).first()
    if not supplier:
        raise HTTPException(status_code=404, detail="Supplier not found")
    require_team_role(db, current_user, team_id, ["owner", "admin"])

    rows = compute_supplier_trust_scores(db, team_id, supplier_id)
    out = [SupplierTrustScoreOut.model_validate(r) for r in rows]
    log_event(db, team_id, current_user.id, "compute", "supplier_trust_score", str(supplier_id),
              new_value={"row_count": len(rows)})
    db.commit()
    return out


@router.post("/trust-scores/compute-all", response_model=SupplierTrustScoresResponse)
def compute_all_trust_scores(
    team_id: uuid.UUID,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    require_team_role(db, current_user, team_id, ["owner", "admin"])
    suppliers = db.query(Supplier).filter(Supplier.team_id == team_id).order_by(Supplier.name).all()
    # Built once: resolving every supplier name inside each call would make this
    # loop quadratic in the team's supplier count.
    producer_map = team_producer_map(db, team_id)
    summaries = []
    for s in suppliers:
        rows = compute_supplier_trust_scores(db, team_id, s.id, producer_map=producer_map)
        summaries.append(_summarize(s, rows))
    log_event(db, team_id, current_user.id, "compute_all", "supplier_trust_score", str(team_id),
              new_value={"supplier_count": len(suppliers)})
    db.commit()
    return SupplierTrustScoresResponse(suppliers=summaries)


@router.get("/{supplier_id}/trust-score", response_model=list[SupplierTrustScoreOut])
def get_trust_score(
    supplier_id: int,
    team_id: uuid.UUID,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    supplier = db.query(Supplier).filter(Supplier.id == supplier_id, Supplier.team_id == team_id).first()
    if not supplier:
        raise HTTPException(status_code=404, detail="Supplier not found")
    require_team_role(db, current_user, team_id, ["owner", "admin"])
    return (
        db.query(SupplierTrustScore)
        .filter(SupplierTrustScore.supplier_id == supplier_id)
        .order_by(SupplierTrustScore.grain, SupplierTrustScore.grain_key)
        .all()
    )


@router.get("/trust-scores", response_model=SupplierTrustScoresResponse)
def list_trust_scores(
    team_id: uuid.UUID,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    require_team_role(db, current_user, team_id, ["owner", "admin"])
    suppliers = db.query(Supplier).filter(Supplier.team_id == team_id).order_by(Supplier.name).all()
    summaries = []
    for s in suppliers:
        rows = (
            db.query(SupplierTrustScore)
            .filter(SupplierTrustScore.supplier_id == s.id)
            .order_by(SupplierTrustScore.grain, SupplierTrustScore.grain_key)
            .all()
        )
        summaries.append(_summarize(s, rows))
    return SupplierTrustScoresResponse(suppliers=summaries)


@router.get("/{supplier_id}/purchase-history")
def get_purchase_history(
    supplier_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    supplier = db.query(Supplier).filter(Supplier.id == supplier_id).first()
    if not supplier:
        raise HTTPException(status_code=404, detail="Supplier not found")
    require_permission(db, current_user, supplier.team_id, "suppliers.view")

    models = (
        db.query(CostModel)
        .filter(CostModel.supplier_id == supplier_id)
        .all()
    )
    model_ids = [m.id for m in models]

    prices = (
        db.query(ActualPrice)
        .filter(ActualPrice.cost_model_id.in_(model_ids))
        .order_by(ActualPrice.year, ActualPrice.quarter)
        .all()
    ) if model_ids else []

    volumes = (
        db.query(ActualVolume)
        .filter(ActualVolume.cost_model_id.in_(model_ids))
        .order_by(ActualVolume.year, ActualVolume.quarter)
        .all()
    ) if model_ids else []

    # Index volumes by (cost_model_id, year, quarter), in the product's unit:
    # the page saves the number back without a unit, which the volumes API
    # stores in that unit, so a raw legacy kg figure would come back as tonnes.
    model_by_id = {str(m.id): m for m in models}
    vol_map = {}
    for v in volumes:
        m = model_by_id.get(str(v.cost_model_id))
        vol_map[(str(v.cost_model_id), v.year, v.quarter)] = {
            "volume": _quantity(v, m),
            "unit": (m.product.unit if m and m.product else None) or v.unit,
        }

    # Group prices by cost_model_id and merge with volumes
    price_map = defaultdict(list)
    for p in prices:
        key = (str(p.cost_model_id), p.year, p.quarter)
        vol = vol_map.get(key, {})
        price_map[str(p.cost_model_id)].append({
            "year": p.year,
            "quarter": p.quarter,
            "price": float(p.price),
            "volume": vol.get("volume"),
            "unit": vol.get("unit"),
        })

    # Also include volume-only quarters (no price)
    for v in volumes:
        key = (str(v.cost_model_id), v.year, v.quarter)
        # Check if this quarter already added via price
        cm_id = str(v.cost_model_id)
        existing_quarters = {(r["year"], r["quarter"]) for r in price_map[cm_id]}
        if (v.year, v.quarter) not in existing_quarters:
            price_map[cm_id].append({
                "year": v.year,
                "quarter": v.quarter,
                "price": None,
                **vol_map[key],
            })

    models_list = []
    for m in models:
        rows = price_map.get(str(m.id), [])
        rows.sort(key=lambda r: (r["year"], r["quarter"]))
        models_list.append({
            "cost_model_id": str(m.id),
            "product_name": m.product.name if m.product else "Unknown",
            "product_reference": m.product.formula if m.product else None,
            "region": m.region,
            "currency": m.currency,
            "rows": rows,
        })
    return {
        "supplier_name": supplier.name,
        "supplier_country": supplier.country,
        "models": models_list,
    }


@router.get("/{supplier_id}/export-excel")
def export_supplier_excel(
    supplier_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Export all cost models for a supplier as an Excel file with one sheet per model and charts."""
    from openpyxl import Workbook
    from openpyxl.chart import BarChart, LineChart, Reference
    from openpyxl.chart.series import DataPoint
    from openpyxl.styles import Font, PatternFill, Alignment, Border, Side
    from openpyxl.utils import get_column_letter
    from app.services.costing_engine import calculate_should_cost, _compute_indexed_cost, _apply_margin, _component_base

    supplier = db.query(Supplier).filter(Supplier.id == supplier_id).first()
    if not supplier:
        raise HTTPException(status_code=404, detail="Supplier not found")
    require_permission(db, current_user, supplier.team_id, "suppliers.export")

    models = db.query(CostModel).filter(CostModel.supplier_id == supplier_id).all()
    model_ids = [m.id for m in models]

    prices = (
        db.query(ActualPrice).filter(ActualPrice.cost_model_id.in_(model_ids))
        .order_by(ActualPrice.year, ActualPrice.quarter).all()
    ) if model_ids else []

    volumes = (
        db.query(ActualVolume).filter(ActualVolume.cost_model_id.in_(model_ids))
        .order_by(ActualVolume.year, ActualVolume.quarter).all()
    ) if model_ids else []

    # Index by (cost_model_id, year, quarter)
    price_map = defaultdict(dict)
    for p in prices:
        price_map[str(p.cost_model_id)][(p.year, p.quarter)] = float(p.price)

    model_by_id = {str(m.id): m for m in models}
    vol_map = defaultdict(dict)
    for v in volumes:
        vol_map[str(v.cost_model_id)][(v.year, v.quarter)] = _quantity(v, model_by_id.get(str(v.cost_model_id)))

    # Styling
    header_font = Font(name="Calibri", bold=True, size=11, color="FFFFFF")
    header_fill = PatternFill(start_color="2D3436", end_color="2D3436", fill_type="solid")
    title_font = Font(name="Calibri", bold=True, size=14, color="2D3436")
    subtitle_font = Font(name="Calibri", size=11, color="636E72")
    number_font = Font(name="Calibri", size=11)
    gap_pos_font = Font(name="Calibri", size=11, color="E74C3C")
    gap_neg_font = Font(name="Calibri", size=11, color="00B894")
    thin_border = Border(
        bottom=Side(style="thin", color="DFE6E9"),
    )
    center = Alignment(horizontal="center", vertical="center")

    wb = Workbook()
    wb.remove(wb.active)

    for m in models:
        cm_id = str(m.id)
        product_name = m.product.name if m.product else "Unknown"
        product_ref = m.product.formula if m.product else ""
        sheet_name = f"{product_ref or product_name}"[:31]

        # Deduplicate sheet names
        existing = [ws.title for ws in wb.worksheets]
        if sheet_name in existing:
            suffix = 2
            while f"{sheet_name[:28]}_{suffix}" in existing:
                suffix += 1
            sheet_name = f"{sheet_name[:28]}_{suffix}"

        ws = wb.create_sheet(title=sheet_name)

        # Collect all quarters for this model
        all_quarters = sorted(
            set(price_map[cm_id].keys()) | set(vol_map[cm_id].keys())
        )
        if not all_quarters:
            ws.append([f"No data available for {product_name}"])
            continue

        # Compute should-cost / theoretical for each quarter
        fv = m.current_formula
        sc_map = {}
        indexed_map = {}
        margin_map = {}
        if fv:
            base_price = float(fv.base_price)
            region = m.region
            for year, quarter in all_quarters:
                period_fv = m.formula_for_period(year, quarter)
                pbp = float(period_fv.base_price)
                indexed_cost = _compute_indexed_cost(
                    db, period_fv, m, region,
                    period_fv.base_year, period_fv.base_quarter,
                    year, quarter, pbp,
                )
                theoretical, margin_amt = _apply_margin(
                    indexed_cost, period_fv.margin_type, period_fv.margin_value, pbp,
                )
                sc_map[(year, quarter)] = round(theoretical, 2)
                indexed_map[(year, quarter)] = round(indexed_cost, 2)
                margin_map[(year, quarter)] = round(margin_amt, 2)

        # Title area
        ws.merge_cells("A1:H1")
        ws["A1"] = f"{product_name}"
        ws["A1"].font = title_font
        ws.merge_cells("A2:H2")
        ws["A2"] = f"Reference: {product_ref or '—'}  |  Region: {m.region}  |  Currency: {m.currency}"
        ws["A2"].font = subtitle_font

        # Data table starting at row 4
        # Columns: Quarter | Actual Price | Should-Cost | Indexed Cost | Margin | Gap | Gap% | Volume | Revenue
        data_start_row = 4
        headers = ["Quarter", "Actual Price", "Should-Cost", "Indexed Cost", "Margin",
                    "Gap", "Gap %", "Volume", "Revenue"]
        for col_idx, header in enumerate(headers, 1):
            cell = ws.cell(row=data_start_row, column=col_idx, value=header)
            cell.font = header_font
            cell.fill = header_fill
            cell.alignment = center

        for row_idx, (year, quarter) in enumerate(all_quarters, data_start_row + 1):
            label = f"Q{quarter} {year}"
            price = price_map[cm_id].get((year, quarter))
            should_cost = sc_map.get((year, quarter))
            indexed_cost = indexed_map.get((year, quarter))
            margin_amt = margin_map.get((year, quarter))
            volume = vol_map[cm_id].get((year, quarter))
            revenue = (price * volume) if (price and volume) else None
            gap = (price - should_cost) if (price is not None and should_cost is not None) else None
            gap_pct = (gap / should_cost * 100) if (gap is not None and should_cost) else None

            ws.cell(row=row_idx, column=1, value=label).font = number_font
            ws.cell(row=row_idx, column=1).alignment = center

            c = ws.cell(row=row_idx, column=2, value=price)
            c.font = number_font; c.number_format = '#,##0'

            c = ws.cell(row=row_idx, column=3, value=should_cost)
            c.font = number_font; c.number_format = '#,##0'

            c = ws.cell(row=row_idx, column=4, value=indexed_cost)
            c.font = number_font; c.number_format = '#,##0'

            c = ws.cell(row=row_idx, column=5, value=margin_amt)
            c.font = number_font; c.number_format = '#,##0'

            c = ws.cell(row=row_idx, column=6, value=gap)
            c.font = gap_pos_font if (gap and gap > 0) else gap_neg_font if (gap and gap < 0) else number_font
            c.number_format = '#,##0'

            c = ws.cell(row=row_idx, column=7, value=round(gap_pct, 1) if gap_pct is not None else None)
            c.font = gap_pos_font if (gap_pct and gap_pct > 0) else gap_neg_font if (gap_pct and gap_pct < 0) else number_font
            c.number_format = '0.0"%"'

            c = ws.cell(row=row_idx, column=8, value=volume)
            c.font = number_font; c.number_format = '#,##0.0'

            c = ws.cell(row=row_idx, column=9, value=revenue)
            c.font = number_font; c.number_format = '#,##0'

            for col in range(1, 10):
                ws.cell(row=row_idx, column=col).border = thin_border

        data_end_row = data_start_row + len(all_quarters)

        # Column widths
        for col, w in [("A", 12), ("B", 14), ("C", 14), ("D", 14), ("E", 12),
                       ("F", 12), ("G", 10), ("H", 12), ("I", 14)]:
            ws.column_dimensions[col].width = w

        # Categories reference (quarter labels)
        cats = Reference(ws, min_col=1, min_row=data_start_row + 1, max_row=data_end_row)

        # --- Price vs Should-Cost chart (line chart with both series) ---
        price_chart = LineChart()
        price_chart.title = "Actual Price vs Should-Cost"
        price_chart.y_axis.title = f"{m.currency} / unit"
        price_chart.style = 10
        price_chart.width = 24
        price_chart.height = 14

        actual_data = Reference(ws, min_col=2, min_row=data_start_row,
                                max_row=data_end_row)
        sc_data = Reference(ws, min_col=3, min_row=data_start_row,
                            max_row=data_end_row)
        price_chart.add_data(actual_data, titles_from_data=True)
        price_chart.add_data(sc_data, titles_from_data=True)
        price_chart.set_categories(cats)
        # Style: actual = blue solid, should-cost = green dashed
        price_chart.series[0].graphicalProperties.line.width = 25000
        price_chart.series[0].graphicalProperties.line.solidFill = "0984E3"
        price_chart.series[1].graphicalProperties.line.width = 25000
        price_chart.series[1].graphicalProperties.line.solidFill = "00B894"
        price_chart.series[1].graphicalProperties.line.dashStyle = "dash"
        ws.add_chart(price_chart, "K4")

        # --- Cost breakdown chart (stacked: indexed cost + margin = should-cost) ---
        breakdown_chart = BarChart()
        breakdown_chart.type = "col"
        breakdown_chart.grouping = "stacked"
        breakdown_chart.title = "Should-Cost Breakdown"
        breakdown_chart.y_axis.title = f"{m.currency} / unit"
        breakdown_chart.style = 10
        breakdown_chart.width = 24
        breakdown_chart.height = 14

        idx_data = Reference(ws, min_col=4, min_row=data_start_row,
                             max_row=data_end_row)
        margin_data = Reference(ws, min_col=5, min_row=data_start_row,
                                max_row=data_end_row)
        breakdown_chart.add_data(idx_data, titles_from_data=True)
        breakdown_chart.add_data(margin_data, titles_from_data=True)
        breakdown_chart.set_categories(cats)
        breakdown_chart.series[0].graphicalProperties.solidFill = "74B9FF"
        breakdown_chart.series[1].graphicalProperties.solidFill = "FDCB6E"
        ws.add_chart(breakdown_chart, "K20")

        # --- Volume chart ---
        vol_chart = BarChart()
        vol_chart.title = "Volume (MT)"
        vol_chart.y_axis.title = "Volume"
        vol_chart.style = 10
        vol_chart.width = 24
        vol_chart.height = 14

        vol_data = Reference(ws, min_col=8, min_row=data_start_row,
                             max_row=data_end_row)
        vol_chart.add_data(vol_data, titles_from_data=True)
        vol_chart.set_categories(cats)
        vol_chart.series[0].graphicalProperties.solidFill = "A29BFE"
        ws.add_chart(vol_chart, "K36")

    if not models:
        ws = wb.create_sheet(title="No Data")
        ws["A1"] = f"No cost models found for {supplier.name}"

    buf = io.BytesIO()
    wb.save(buf)
    buf.seek(0)

    filename = f"{supplier.name.replace(' ', '_')}_Cost_Models.xlsx"
    return StreamingResponse(
        buf,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


@router.delete("/{supplier_id}")
def delete_supplier(
    supplier_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    supplier = db.query(Supplier).filter(Supplier.id == supplier_id).first()
    if not supplier:
        raise HTTPException(status_code=404, detail="Supplier not found")
    require_permission(db, current_user, supplier.team_id, "suppliers.delete")
    # Deleting used to null the supplier on every cost model that named it, with
    # no warning. Refuse until they are moved to another supplier. (Contracts
    # keep their history with no supplier by design: contract.supplier_id.)
    n_models = db.query(CostModel).filter(CostModel.supplier_id == supplier.id).count()
    if n_models:
        raise HTTPException(
            status_code=409,
            detail=f"{supplier.name} is the supplier of {n_models} cost model{'' if n_models == 1 else 's'}. "
                   "Move them to another supplier (View model > Edit) before deleting it.",
        )
    # The supplier record (approvals, documents, contacts, contact log) would
    # go with it by cascade. Refuse the same way: remove those first.
    held = []
    for model, one, many in ((SupplierApproval, "approval", "approvals"),
                             (SupplierDocument, "document", "documents"),
                             (SupplierContact, "contact", "contacts"),
                             (SupplierInteraction, "contact log entry", "contact log entries")):
        n = (db.query(model)
             .filter(model.team_id == supplier.team_id, model.supplier_id == supplier.id).count())
        if n:
            held.append(f"{n} {one if n == 1 else many}")
    if held:
        raise HTTPException(
            status_code=409,
            detail=f"{supplier.name} has a supplier record: {', '.join(held)}. "
                   "Remove them on the supplier page before deleting it.",
        )
    log_event(db, supplier.team_id, current_user.id, "delete", "supplier", str(supplier.id),
              previous_value={"name": supplier.name, "country": supplier.country})
    db.delete(supplier)
    db.commit()
    return {"status": "deleted"}


# Registered last on purpose: `/{supplier_id}` would otherwise capture the
# literal paths above (/overview, /benchmark, /trust-scores) and answer 422.
@router.get("/{supplier_id}")
def supplier_page(
    supplier_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """One supplier, as /suppliers/:id shows it: the same row My suppliers
    shows (lines, spend, money a year at today's gap, contracts, the producer
    link), the team's figures it is a share of, the rights, and its grade when
    the caller may see grades (owner/admin). Prices by quarter come from
    /{id}/purchase-history and the Library profile from
    /api/intel/suppliers/{producer_id}: one source each."""
    supplier = _team_supplier(db, supplier_id)
    team_id = supplier.team_id
    require_permission(db, current_user, team_id, "suppliers.view")
    data = _supplier_rows(db, current_user, team_id, only=supplier.id)
    row = data.pop("suppliers")[0]
    grade = None
    if data["rights"]["benchmark"]:
        scores = (db.query(SupplierTrustScore)
                  .filter(SupplierTrustScore.supplier_id == supplier.id)
                  .order_by(SupplierTrustScore.grain, SupplierTrustScore.grain_key).all())
        grade = _summarize(supplier, scores).model_dump(mode="json")
    return {**data, "team_id": str(team_id), "supplier": row, "grade": grade}
