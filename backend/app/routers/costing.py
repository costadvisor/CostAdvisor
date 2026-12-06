import logging
import uuid
from datetime import datetime, timedelta, timezone
from fastapi import APIRouter, Depends, HTTPException, Request
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.database import get_db, impersonating_admin_email_var
from app.models.audit_log import AuditLog
from app.models.user import User
from app.models.cost_model import CostModel
from app.rate_limit import limiter
from app.routers.auth import get_current_user
from app.schemas.costing import (
    ShouldCostRequest, ShouldCostResult, ShouldCostBreakdown,
    EvolutionRequest, EvolutionResult,
    SqueezeRequest, SqueezeResult,
    BriefRequest, BriefResult,
    PriceChangeRequest, PriceChangeResult,
    MakerLead, RelatedAction, TalkingPoint,
)
from app.services.costing_engine import (
    calculate_should_cost, calculate_evolution,
    calculate_squeeze, calculate_brief,
    calculate_price_change, calculate_should_cost_breakdown,
)
from app.services.permissions import require_permission
from app.services.audit import log_event

router = APIRouter()
logger = logging.getLogger(__name__)

# Opening a brief or a negotiation prep assembles the deliverable, which is
# audited as an access to cost intelligence (SOC 2). The pages build it on
# every load (twice under React StrictMode), so the same user opening the same
# model again within this window writes no second row: the log still says who
# opened what and when, and real edits are not buried under page views.
DELIVERABLE_VIEW_WINDOW = timedelta(hours=1)


def log_deliverable_view(db: Session, cm: CostModel, user_id: uuid.UUID, event_type: str,
                         new_value: dict) -> None:
    """log_event for a deliverable view, once per user, model and window.
    An impersonated view is always written."""
    if not impersonating_admin_email_var.get():
        # The StrictMode pair arrives together: hold a lock until this
        # transaction commits so the second request sees the first's row.
        db.execute(text("SELECT pg_advisory_xact_lock(hashtext(:k))"),
                   {"k": f"{event_type}:{user_id}:{cm.id}"})
        since = datetime.now(timezone.utc) - DELIVERABLE_VIEW_WINDOW
        seen = db.query(AuditLog.id).filter(
            AuditLog.team_id == cm.team_id, AuditLog.user_id == user_id,
            AuditLog.event_type == event_type, AuditLog.entity_type == "cost_model",
            AuditLog.entity_id == str(cm.id), AuditLog.timestamp >= since,
        ).first()
        if seen is not None:
            return
    log_event(db, cm.team_id, user_id, event_type, "cost_model", str(cm.id), new_value=new_value)


def attach_library(db: Session, cm: CostModel, result: BriefResult,
                   user: User | None = None) -> BriefResult:
    """Join the Library and the team's plan onto a brief (journeys build).

    - Each cost line gets its index's talking points (index dossier pointers).
    - The open Strategy actions that name this cost model, or its supplier
      without naming a model, ride along so the answer and the plan meet —
      only for a user who may read the plan (`strategy.view`), the right the
      Strategy actions endpoint itself asks for.
    - The catalogue product the line stands for, so "who else makes it" is one
      click away, and its makers the team does not buy from yet (the product
      home's "could supply" list).
    Read-only.
    """
    from app.services.index_dossier import talking_points_for

    points = talking_points_for(db, [d.commodity_id for d in result.drivers], region=None)
    for d in result.drivers:
        d.talking_points = [TalkingPoint(**p) for p in points.get(d.commodity_id, [])]

    from sqlalchemy import and_, or_
    from app.models.strategy import StrategyAction
    from app.services.permissions import has_permission
    if user is not None and not has_permission(db, user, cm.team_id, "strategy.view"):
        result.related_actions = []
        return _attach_catalogue(db, cm, result)
    about = [StrategyAction.cost_model_id == cm.id]
    if cm.supplier_id is not None:
        about.append(and_(StrategyAction.cost_model_id.is_(None),
                          StrategyAction.supplier_id == cm.supplier_id))
    today = datetime.now(timezone.utc).date()
    rows = (
        db.query(StrategyAction)
        .filter(StrategyAction.team_id == cm.team_id, StrategyAction.status != "Done", or_(*about))
        .order_by(StrategyAction.due_date.is_(None), StrategyAction.due_date)
        .limit(5)
        .all()
    )
    result.related_actions = [
        RelatedAction(
            id=a.id, title=a.title, status=a.status,
            due_date=a.due_date.isoformat() if a.due_date else None,
            overdue=bool(a.due_date and a.due_date < today),
            playbook_slug=a.playbook_slug,
        )
        for a in rows
    ]
    return _attach_catalogue(db, cm, result)


def _attach_catalogue(db: Session, cm: CostModel, result: BriefResult) -> BriefResult:
    """The catalogue product (platform recipe) this line stands for."""
    from app.models.formula_template import FormulaRegionCoverage
    from app.services.strategy import _platform_templates
    tid = getattr(cm.product, "formula_template_id", None)
    if tid is None:
        cov_ids = [fv.source_coverage_id for fv in cm.formula_versions if fv.source_coverage_id]
        if cov_ids:
            row = db.query(FormulaRegionCoverage.template_id).filter(
                FormulaRegionCoverage.id.in_(cov_ids)).first()
            tid = row[0] if row else None
    if tid is not None:
        tpl = _platform_templates(db, {tid}).get(tid)
        if tpl is not None and tpl.code:
            result.catalogue_pid, result.catalogue_name = tpl.code, tpl.name
    result.could_supply = _could_supply(db, cm, result.catalogue_pid)
    return result


def _could_supply(db: Session, cm: CostModel, pid: str | None, limit: int = 5) -> list[MakerLead]:
    """The Library makers of this product the team does not buy from yet, the
    list the product home shows under "could also supply": verified evidence,
    not a bucket, not matched to one of the team's suppliers
    (`supplier_trust.team_producer_map`), serving the line's region (the
    chemical's default region when it is not priced in the line's). Read-only;
    a Library hiccup leaves the list empty rather than failing the brief."""
    if not pid:
        return []
    from app.services.intel_catalogue import (
        NotFound, get_catalogue, normalize_region, resolve, suppliers as catalogue_makers,
    )
    from app.services.supplier_trust import team_producer_map
    try:
        product, _ = resolve(get_catalogue(db), pid)
        region = normalize_region(cm.region)
        if region not in product.regions:
            region = product.default_region()
        makers = catalogue_makers(db, product.code)
    except NotFound:
        return []
    except Exception:
        logger.warning("could-supply makers unavailable for %s", pid, exc_info=True)
        return []
    try:
        ours = {str(p) for p in team_producer_map(db, cm.team_id).values()}
    except Exception:
        ours = set()
    leads = [
        s for s in makers
        if not s["is_bucket"] and (s.get("evidence") or {}).get("code") == "verified"
        and not any(p["producer_id"] in ours for p in s.get("producers") or [])
        and (not region or region in (s.get("regions") or []))
    ]
    return [
        MakerLead(name=s["name"],
                  producer_id=(s.get("producers") or [{}])[0].get("producer_id"),
                  evidence=(s.get("evidence") or {}).get("label"), hq=s.get("hq"))
        for s in leads[:limit]
    ]


@router.post("/should-cost", response_model=ShouldCostResult)
def should_cost(
    data: ShouldCostRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    cm = db.query(CostModel).filter(CostModel.id == data.cost_model_id).first()
    if not cm:
        raise HTTPException(status_code=404, detail="Cost model not found")
    require_permission(db, current_user, cm.team_id, "costing.view")

    if not cm.current_formula:
        raise HTTPException(
            status_code=422,
            detail="No formula defined for this cost model. Add components in the Cost Model Builder first.",
        )

    return calculate_should_cost(
        db=db,
        cost_model=cm,
        target_year=data.target_year,
        target_quarter=data.target_quarter,
        normalize_to_incoterm=data.normalize_to_incoterm,
    )


@router.post("/should-cost/breakdown", response_model=ShouldCostBreakdown)
def should_cost_breakdown(
    data: ShouldCostRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Scrum 17 — itemized should-cost: per-component index/weight/base/current/ratio/
    contribution, plus margin, FX, unit and Incoterm adjustments, all summing exactly
    to the displayed should-cost."""
    cm = db.query(CostModel).filter(CostModel.id == data.cost_model_id).first()
    if not cm:
        raise HTTPException(status_code=404, detail="Cost model not found")
    require_permission(db, current_user, cm.team_id, "costing.view")

    if not cm.current_formula:
        raise HTTPException(
            status_code=422,
            detail="No formula defined for this cost model. Add components in the Cost Model Builder first.",
        )

    return calculate_should_cost_breakdown(
        db=db,
        cost_model=cm,
        target_year=data.target_year,
        target_quarter=data.target_quarter,
        normalize_to_incoterm=data.normalize_to_incoterm,
        display_currency=data.display_currency,
        display_unit=data.display_unit,
    )


@router.post("/evolution", response_model=EvolutionResult)
def evolution(
    data: EvolutionRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    cm = db.query(CostModel).filter(CostModel.id == data.cost_model_id).first()
    if not cm:
        raise HTTPException(status_code=404, detail="Cost model not found")
    require_permission(db, current_user, cm.team_id, "evolution.view")

    return calculate_evolution(db=db, cost_model=cm, request=data)


@router.post("/squeeze", response_model=SqueezeResult)
def squeeze(
    data: SqueezeRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    cm = db.query(CostModel).filter(CostModel.id == data.cost_model_id).first()
    if not cm:
        raise HTTPException(status_code=404, detail="Cost model not found")
    require_permission(db, current_user, cm.team_id, "squeeze.view")

    return calculate_squeeze(db=db, cost_model=cm, request=data)


@router.post("/brief", response_model=BriefResult)
@limiter.limit("30/minute")
async def brief(
    request: Request,
    data: BriefRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    cm = db.query(CostModel).filter(CostModel.id == data.cost_model_id).first()
    if not cm:
        raise HTTPException(status_code=404, detail="Cost model not found")
    require_permission(db, current_user, cm.team_id, "briefs.view")

    result = calculate_brief(db=db, cost_model=cm, request=data)

    # Attempt LLM-enhanced narrative (falls back to rule-based)
    from app.services.narrative import generate_enhanced_narrative

    result.narrative, result.narrative_source = await generate_enhanced_narrative(
        product_name=result.product_name,
        supplier_name=result.supplier_name,
        drivers=[d.model_dump() for d in result.drivers],
        gap=result.gap,
        gap_pct=result.gap_pct,
        total_impact=result.total_impact,
        currency=result.currency,
        period_label=result.period_label,
        num_periods=len(result.evolution),
        base_period_label=result.base_period_label,
        unit=result.unit,
        scale=result.current_should_cost,
        actual_price=result.current_actual_price,
    )
    attach_library(db, cm, result, current_user)

    # Audit: assembling a negotiation brief surfaces sensitive cost intelligence
    # (the exportable deliverable) — a security-relevant event per SOC 2 rules.
    log_deliverable_view(db, cm, current_user.id, "brief_generated",
                         {"gap": result.gap, "gap_pct": result.gap_pct})
    db.commit()

    return result


@router.post("/price-change", response_model=PriceChangeResult)
def price_change(
    data: PriceChangeRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    cm = db.query(CostModel).filter(CostModel.id == data.cost_model_id).first()
    if not cm:
        raise HTTPException(status_code=404, detail="Cost model not found")
    require_permission(db, current_user, cm.team_id, "costing.view")

    return calculate_price_change(db=db, cost_model=cm, request=data)
