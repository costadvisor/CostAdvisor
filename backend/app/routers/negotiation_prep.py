"""Guided negotiation prep (Scrum 29).

    GET/POST   /api/negotiation-prep/{cost_model_id}/claims
    PUT/DELETE /api/negotiation-prep/claims/{claim_id}
    GET        /api/negotiation-prep/{cost_model_id}/prep

The app never predicts the supplier's counter — it has no supplier-cost data,
and a fabricated counter-proposal playbook was deleted once for pretending
otherwise. The supplier's position is an input; the output is evidence.

Gating follows what each call exposes rather than what it touches: logging a
claim is note-taking (`costing.view`, the same tier as posting a cost-model
note), while `/prep` assembles the floor, the drivers and a script off the
brief, so it takes `briefs.view` and is audit-logged the way `/brief` is.
"""
import uuid

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.orm import Session

from app.database import get_db
from pydantic import BaseModel

from app.models.cost_model import CostModel
from app.models.negotiation_prep import SupplierClaim
from app.models.price_data import ActualPrice
from app.models.user import User
from app.routers.auth import get_current_user
from app.routers.costing import attach_library, log_deliverable_view
from app.schemas.costing import (
    BriefRequest, CounterRange, OtherSupplierPrice, PriceChangeRequest, RelatedAction,
    TalkingPoint,
)
from app.schemas.negotiation_prep import (
    AvailableDriver, CheckedClaimOut, ClaimCreate, ClaimOut, ClaimUpdate,
    PositionLadder, PrepOut,
)
from app.services.audit import log_event
from app.services.costing_engine import (
    _advance_quarter, _period_label, calculate_brief, calculate_price_change,
)
from app.services.negotiation_prep import build_script, check_claim
from app.services.permissions import require_permission

router = APIRouter()


# ── Journeys build: the prep page's window and Library context ──────────────
# Extensions of the prep contract, kept beside the route that serves them. Every
# new field has a default, so PrepOut's existing readers are unaffected.

class PrepDriver(AvailableDriver):
    """A cost line with both windows and its index's Library talking points.
    `change_pct` is the move over the chosen window (what the claim is checked
    against); `since_base_pct` is the move since the formula's base quarter."""
    since_base_pct: float | None = None
    commodity_id: int | None = None
    region: str | None = None
    talking_points: list[TalkingPoint] = []


class PrepClaim(CheckedClaimOut):
    since_base_pct: float | None = None
    commodity_id: int | None = None


class WindowOption(BaseModel):
    year: int
    quarter: int
    label: str


class PrepOutJ(PrepOut):
    product_id: uuid.UUID | None = None
    negotiation_state: str | None = None
    base_period_label: str = ""
    # The window claims are checked over: from (chosen) to the as-of quarter.
    window_from_label: str = ""
    window_from_year: int | None = None
    window_from_quarter: int | None = None
    window_to_label: str = ""
    window_options: list[WindowOption] = []
    # The year of the rise (four quarters before the as-of quarter), which the
    # counter's opening is measured over whatever window is on screen.
    rise_from_label: str = ""
    # Their price and the should-cost over the same window.
    price_then: float | None = None
    price_change_pct: float | None = None
    should_cost_change_pct: float | None = None
    counter: CounterRange | None = None
    other_suppliers: list[OtherSupplierPrice] = []
    related_actions: list[RelatedAction] = []
    drivers: list[PrepDriver]
    claims: list[PrepClaim]


def _get_cost_model(db: Session, cost_model_id: uuid.UUID) -> CostModel:
    cm = db.query(CostModel).filter(CostModel.id == cost_model_id).first()
    # RLS already hides another team's model, so not-visible and not-there are
    # the same 404 and deliberately indistinguishable from outside.
    if not cm:
        raise HTTPException(status_code=404, detail="Cost model not found")
    return cm


@router.get("/{cost_model_id}/claims", response_model=list[ClaimOut])
def list_claims(
    cost_model_id: uuid.UUID,
    year: int | None = Query(None),
    quarter: int | None = Query(None, ge=1, le=4),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    cm = _get_cost_model(db, cost_model_id)
    require_permission(db, current_user, cm.team_id, "costing.view")
    q = db.query(SupplierClaim).filter(SupplierClaim.cost_model_id == cost_model_id)
    if year is not None:
        q = q.filter(SupplierClaim.year == year)
    if quarter is not None:
        q = q.filter(SupplierClaim.quarter == quarter)
    return q.order_by(SupplierClaim.created_at).all()


@router.post("/{cost_model_id}/claims", response_model=ClaimOut, status_code=201)
def create_claim(
    cost_model_id: uuid.UUID,
    payload: ClaimCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    cm = _get_cost_model(db, cost_model_id)
    require_permission(db, current_user, cm.team_id, "costing.view")
    claim = SupplierClaim(
        team_id=cm.team_id, cost_model_id=cm.id, year=payload.year, quarter=payload.quarter,
        said=payload.said.strip(), driver_label=payload.driver_label,
        claimed_change_pct=payload.claimed_change_pct, created_by=current_user.id,
    )
    db.add(claim)
    db.flush()
    log_event(db, cm.team_id, current_user.id, "supplier_claim", "cost_model", str(cm.id),
              new_value={"said": claim.said[:200], "driver_label": claim.driver_label})
    out = ClaimOut.model_validate(claim)
    db.commit()
    return out


@router.put("/claims/{claim_id}", response_model=ClaimOut)
def update_claim(
    claim_id: uuid.UUID,
    payload: ClaimUpdate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    claim = db.query(SupplierClaim).filter(SupplierClaim.id == claim_id).first()
    if not claim:
        raise HTTPException(status_code=404, detail="Claim not found")
    require_permission(db, current_user, claim.team_id, "costing.view")
    # `said` is deliberately not editable: it is a record of what was actually
    # said, and rewriting it would quietly change what the evidence answers.
    fields = payload.model_dump(exclude_unset=True)
    for field, value in fields.items():
        setattr(claim, field, value)
    db.flush()
    out = ClaimOut.model_validate(claim)
    db.commit()
    return out


@router.delete("/claims/{claim_id}", status_code=204)
def delete_claim(
    claim_id: uuid.UUID,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    claim = db.query(SupplierClaim).filter(SupplierClaim.id == claim_id).first()
    if not claim:
        raise HTTPException(status_code=404, detail="Claim not found")
    require_permission(db, current_user, claim.team_id, "costing.view")
    db.delete(claim)
    db.commit()


@router.get("/{cost_model_id}/prep", response_model=PrepOutJ)
def prep(
    cost_model_id: uuid.UUID,
    year: int | None = Query(None),
    quarter: int | None = Query(None, ge=1, le=4),
    from_year: int | None = Query(None),
    from_quarter: int | None = Query(None, ge=1, le=4),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Ladder, checked claims and an assembled script, off the brief's own numbers.

    Deliberately reuses `calculate_brief` rather than recomputing: the script a
    buyer reads out and the brief they hand over must not be able to disagree.
    The LLM narrative is NOT invoked here — the brief endpoint does that, and a
    script is template text over engine numbers by design.
    """
    cm = _get_cost_model(db, cost_model_id)
    require_permission(db, current_user, cm.team_id, "briefs.view")

    brief = calculate_brief(
        db=db, cost_model=cm,
        request=BriefRequest(cost_model_id=cm.id, to_year=year, to_quarter=quarter),
    )
    attach_library(db, cm, brief, current_user)

    # The window the supplier means (audit D-11). Default: the year of the rise
    # (the four quarters before the as-of quarter). Each line's move over it
    # comes from the price-change analyzer, the engine the Pricing page already
    # uses for "any two quarters", so prep and Pricing cannot disagree.
    to_y, to_q = brief.as_of_year, brief.as_of_quarter
    # The version in force at the as-of quarter, the one the brief priced
    # today with. The newest version is based after the as-of quarter once an
    # outcome is recorded, and taking it collapsed the picker ("From Q1-27 to
    # Q2-26"). A base after the as-of quarter (a model whose only version
    # starts later) never bounds the window.
    fv = cm.formula_for_period(to_y, to_q) if to_y else cm.current_formula
    base = (fv.base_year, fv.base_quarter) if fv else None
    if base and to_y and base > (to_y, to_q):
        base = None
    win_y, win_q = (from_year, from_quarter) if (from_year and from_quarter) else (
        (brief.rise_from_year, brief.rise_from_quarter) if brief.rise_from_year else (None, None))
    options: list[WindowOption] = []
    if to_y:
        k = 1
        while True:
            y, q = _advance_quarter(to_y, to_q, -k)
            if (base and (y, q) < base) or k > 40:
                break
            options.append(WindowOption(year=y, quarter=q, label=_period_label(y, q)))
            k += 1
    if win_y and base and (win_y, win_q) < base:
        win_y, win_q = base
    window_pct: dict[str, float] = {}
    if win_y and to_y and (win_y, win_q) < (to_y, to_q):
        pc = calculate_price_change(db, cm, PriceChangeRequest(
            cost_model_id=cm.id, from_year=win_y, from_quarter=win_q, to_year=to_y, to_quarter=to_q))
        window_pct = {c.label: c.index_change_pct for c in pc.components}
    win_label = f"{_period_label(win_y, win_q)} → {brief.as_of_label}" if window_pct else None

    since_pct = {d.component_label: d.index_change_pct for d in brief.drivers}
    window_drivers = [
        d.model_copy(update={"index_change_pct": window_pct.get(d.component_label, d.index_change_pct)})
        for d in brief.drivers
    ] if window_pct else brief.drivers

    claims = (
        db.query(SupplierClaim)
        .filter(SupplierClaim.cost_model_id == cm.id)
        .order_by(SupplierClaim.created_at)
        .all()
    )
    checked = [check_claim(c, window_drivers, brief.current_should_cost,
                           window_label=win_label,
                           # Only worth saying when the window is not the base itself.
                           since_pct=since_pct if (win_y, win_q) != base else None,
                           base_label=brief.base_period_label)
               for c in claims]
    script = build_script(brief, checked)

    total = sum(d.component_cost for d in brief.drivers if d.component_cost is not None)
    drivers = [
        PrepDriver(
            label=d.component_label, index_name=d.index_name,
            change_pct=w.index_change_pct, direction=d.direction,
            weight_pct=(round(d.component_cost / total * 100, 1)
                        if total and d.component_cost is not None else None),
            since_base_pct=d.index_change_pct,
            commodity_id=d.commodity_id, region=d.region,
            talking_points=d.talking_points,
        )
        for d, w in zip(brief.drivers, window_drivers)
    ]
    by_label = {d.component_label: d for d in brief.drivers}
    by_index = {d.index_name: d for d in brief.drivers if d.index_name}

    # Their price and the should-cost over the same window.
    price_then = price_change = sc_change = None
    if window_pct:
        ap = db.query(ActualPrice).filter(
            ActualPrice.cost_model_id == cm.id, ActualPrice.year == win_y,
            ActualPrice.quarter == win_q).first()
        sc_then = next((e.theoretical for e in brief.evolution if (e.year, e.quarter) == (win_y, win_q)), None)
        if sc_then is None:
            from app.services.costing_engine import should_cost_for_period
            sc_then = should_cost_for_period(db, cm, win_y, win_q)
        if ap is not None:
            price_then = float(ap.price)
            if brief.current_actual_price is not None and price_then:
                price_change = round((brief.current_actual_price / price_then - 1) * 100, 2)
        if sc_then:
            sc_change = round((brief.current_should_cost / sc_then - 1) * 100, 2)

    ladder = PositionLadder(
        currency=brief.currency, unit=brief.unit,
        floor=brief.current_floor, should_cost=brief.current_should_cost,
        current_price=brief.current_actual_price, gap=brief.gap, gap_pct=brief.gap_pct,
        # The should-cost has already consumed every verified index movement, so
        # anything above it is unexplained by construction. Only meaningful
        # when they are actually asking more than the target.
        unexplained=(brief.gap if brief.gap is not None and brief.gap > 0 else None),
    )

    log_deliverable_view(db, cm, current_user.id, "negotiation_prep_generated",
                         {"claims": len(claims), "gap": brief.gap})
    def _claim_out(c):
        d = by_label.get(c.driver_label) or by_index.get(c.driver_label)
        return PrepClaim(**vars(c) | {"claim_id": uuid.UUID(c.claim_id)},
                         since_base_pct=d.index_change_pct if d else None,
                         commodity_id=d.commodity_id if d else None)

    out = PrepOutJ(
        cost_model_id=cm.id, product_name=brief.product_name, supplier_name=brief.supplier_name,
        period_label=brief.period_label, as_of_label=brief.as_of_label,
        as_of_year=brief.as_of_year, as_of_quarter=brief.as_of_quarter,
        ladder=ladder, drivers=drivers,
        claims=[_claim_out(c) for c in checked],
        script=script,
        data_gaps=[f"{g.component_label} ({g.period}): {g.reason}" for g in brief.data_gaps],
        product_id=brief.product_id, negotiation_state=brief.negotiation_state,
        base_period_label=brief.base_period_label,
        window_from_label=_period_label(win_y, win_q) if window_pct else (brief.base_period_label or ""),
        window_from_year=win_y if window_pct else None,
        window_from_quarter=win_q if window_pct else None,
        window_to_label=brief.as_of_label,
        window_options=options,
        rise_from_label=brief.rise_from_label or "",
        price_then=price_then, price_change_pct=price_change, should_cost_change_pct=sc_change,
        counter=brief.counter, other_suppliers=brief.other_suppliers,
        related_actions=brief.related_actions,
    )
    db.commit()
    return out
