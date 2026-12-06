"""Sourcing requests (profiles round, Phase B): `/api/sourcing`.

    GET    /vocabulary                                every code with its label
    GET    /requests?team_id[&status=]                the team's requests, with stage counts
    POST   /requests?team_id                          create (optionally inviting suppliers)
    GET    /requests/{id}?team_id                     one request: suppliers, quotes compared, activity
    PATCH  /requests/{id}?team_id                     change the requirement or the status
    POST   /requests/{id}/suppliers?team_id           invite a team supplier or a Library producer
    PATCH  /requests/{id}/suppliers/{row_id}?team_id  stage, quote, decision, award share
    DELETE /requests/{id}/suppliers/{row_id}?team_id  take a supplier off the request
    GET    /prefill?team_id&pid|product_id[&region]   a new request's requirement and target
    GET    /summary?team_id                           the New sourcing home
    GET    /approvals?team_id&pid|product_id          approvals for one product (producer-row tags)

Rights: `suppliers.view` to read, `suppliers.edit` to write (super admins
pass, as everywhere). Every id is checked against `team_id`, so an id from
another team answers 404 even for someone who belongs to both.
"""
from __future__ import annotations

import uuid

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.orm import Session

from app.database import get_db
from app.models.sourcing import SourcingRequest, SourcingRequestSupplier
from app.models.user import User
from app.routers.auth import get_current_user
from app.schemas.sourcing import (
    InviteIn, RequestCreate, RequestStatus, RequestSupplierUpdate, RequestUpdate,
)
from app.services import sourcing as svc
from app.services.audit import log_event
from app.services.permissions import has_permission, require_permission

router = APIRouter()

# Fields a PATCH may not clear.
_REQUIRED = ("title", "status")


def _rights(db: Session, user: User, team_id: uuid.UUID) -> dict:
    return {"edit": has_permission(db, user, team_id, "suppliers.edit")}


def _detail_then_commit(db: Session, req: SourcingRequest, user: User, team_id: uuid.UUID) -> dict:
    """The request as GET answers it, built inside this transaction, then
    saved. The RLS settings are transaction-local, so nothing is read after
    the commit (the convention of products.py, fx_rates.py, formulas.py)."""
    db.flush()
    db.refresh(req)
    out = {**svc.request_detail(db, req, user.id), "rights": _rights(db, user, team_id)}
    db.commit()
    return out


def _row(req: SourcingRequest, row_id: uuid.UUID) -> SourcingRequestSupplier:
    for r in req.suppliers:
        if r.id == row_id:
            return r
    raise HTTPException(status_code=404, detail="Supplier not on this request")


@router.get("/vocabulary")
def vocabulary(current_user: User = Depends(get_current_user)):
    """Every stored code with its label (stages, statuses, decisions,
    approval states, document types and statuses, contact-log kinds)."""
    return svc.vocabulary()


@router.get("/requests")
def list_requests(
    team_id: uuid.UUID,
    status: list[RequestStatus] | None = Query(None),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    require_permission(db, current_user, team_id, "suppliers.view")
    return {"requests": svc.list_requests(db, team_id, current_user.id, list(status or [])),
            "rights": _rights(db, current_user, team_id)}


@router.post("/requests", status_code=201)
def create_request(
    team_id: uuid.UUID,
    data: RequestCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    require_permission(db, current_user, team_id, "suppliers.edit")
    product = svc.team_product(db, team_id, data.product_id) if data.product_id else None
    title = data.title or (product.name if product is not None else None) or data.pid
    if not title:
        raise HTTPException(status_code=422, detail="Give the request a title or a product.")
    fields = data.model_dump(exclude={"title", "suppliers", "region"})
    req = SourcingRequest(team_id=team_id, created_by=current_user.id, title=title[:200],
                          region=svc.to_app_region(data.region), **fields)
    db.add(req)
    db.flush()
    log_event(db, team_id, current_user.id, "create", "sourcing_request", str(req.id),
              new_value=svc.json_safe({"title": req.title, "status": req.status, "product_id": req.product_id,
                                       "pid": req.pid, "region": req.region}))
    for inv in data.suppliers:
        svc.invite(db, current_user, req, supplier_id=inv.supplier_id,
                   producer_id=inv.producer_id, name=inv.name)
    return _detail_then_commit(db, req, current_user, team_id)


@router.get("/requests/{request_id}")
def get_request(
    request_id: uuid.UUID,
    team_id: uuid.UUID,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    require_permission(db, current_user, team_id, "suppliers.view")
    req = svc.team_request(db, team_id, request_id)
    return {**svc.request_detail(db, req, current_user.id), "rights": _rights(db, current_user, team_id)}


@router.patch("/requests/{request_id}")
def update_request(
    request_id: uuid.UUID,
    team_id: uuid.UUID,
    data: RequestUpdate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    require_permission(db, current_user, team_id, "suppliers.edit")
    req = svc.team_request(db, team_id, request_id)
    changes = data.model_dump(exclude_unset=True)
    for k in _REQUIRED:
        if k in changes and changes[k] is None:
            raise HTTPException(status_code=422, detail=f"{k} can't be empty.")
    if changes.get("product_id"):
        svc.team_product(db, team_id, changes["product_id"])
    if "region" in changes:
        changes["region"] = svc.to_app_region(changes["region"])
    before = req.status
    for k, v in changes.items():
        setattr(req, k, v)
    if req.status != before:
        log_event(db, team_id, current_user.id, "status", "sourcing_request", str(req.id),
                  previous_value={"status": before}, new_value={"status": req.status})
    return _detail_then_commit(db, req, current_user, team_id)


@router.post("/requests/{request_id}/suppliers", status_code=201)
def invite_supplier(
    request_id: uuid.UUID,
    team_id: uuid.UUID,
    data: InviteIn,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    require_permission(db, current_user, team_id, "suppliers.edit")
    req = svc.team_request(db, team_id, request_id, for_update=True)
    row = svc.invite(db, current_user, req, supplier_id=data.supplier_id,
                     producer_id=data.producer_id, name=data.name)
    out = svc.row_out(req, row)
    db.commit()
    return out


@router.patch("/requests/{request_id}/suppliers/{row_id}")
def update_request_supplier(
    request_id: uuid.UUID,
    row_id: uuid.UUID,
    team_id: uuid.UUID,
    data: RequestSupplierUpdate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Stage, quote fields, decision and award share. An award share needs
    the decision Awarded; moving off Awarded clears it; the shares on one
    request add up to at most 100%."""
    require_permission(db, current_user, team_id, "suppliers.edit")
    # Locked so two award shares saved at once cannot pass 100% together.
    req = svc.team_request(db, team_id, request_id, for_update=True)
    row = _row(req, row_id)
    changes = data.model_dump(exclude_unset=True)
    if "stage" in changes and changes["stage"] is None:
        raise HTTPException(status_code=422, detail="stage can't be empty.")

    decision = changes.get("decision", row.decision)
    if "award_share_pct" in changes:
        share = changes["award_share_pct"]
    else:
        share = float(row.award_share_pct) if (row.award_share_pct is not None and decision == "awarded") else None
    if share is not None and decision != "awarded":
        raise HTTPException(status_code=422, detail="An award share needs the decision Awarded.")
    if share is not None:
        total = round(svc.award_total(req.suppliers, skip=row.id) + share, 2)
        if total > 100:
            raise HTTPException(
                status_code=422,
                detail=f"Award shares on this request would add up to {total:g}%; they can't pass 100%.")
    changes["award_share_pct"] = share

    before = {"decision": row.decision, "award_share_pct": svc.num(row.award_share_pct)}
    for k, v in changes.items():
        setattr(row, k, v)
    after = {"decision": row.decision, "award_share_pct": svc.num(row.award_share_pct)}
    if after != before:
        log_event(db, team_id, current_user.id, "award" if row.decision == "awarded" else "decision",
                  "sourcing_request", str(req.id), previous_value={**before, "row_id": str(row.id)},
                  new_value={**after, "row_id": str(row.id), "name": row.name})
    db.flush()
    db.refresh(row)
    out = svc.row_out(req, row)
    db.commit()
    return out


@router.delete("/requests/{request_id}/suppliers/{row_id}")
def remove_request_supplier(
    request_id: uuid.UUID,
    row_id: uuid.UUID,
    team_id: uuid.UUID,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    require_permission(db, current_user, team_id, "suppliers.edit")
    req = svc.team_request(db, team_id, request_id, for_update=True)
    row = _row(req, row_id)
    log_event(db, team_id, current_user.id, "remove", "sourcing_request", str(req.id),
              previous_value=svc.json_safe({"row_id": row.id, "name": row.name, "stage": row.stage,
                                            "decision": row.decision, "award_share_pct": row.award_share_pct}))
    req.suppliers.remove(row)
    db.commit()
    return {"status": "deleted"}


@router.get("/prefill")
def prefill(
    team_id: uuid.UUID,
    pid: str | None = None,
    region: str | None = None,
    product_id: uuid.UUID | None = None,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """A new request's requirement from a Library product (pid) or a team
    product: the product, region, the team's should-cost as the target (only
    when the team has a cost model for it at that region, and the person may
    read should-costs), the Incoterm and place of that line."""
    require_permission(db, current_user, team_id, "suppliers.view")
    return svc.prefill(db, current_user, team_id, pid=pid, region=region, product_id=product_id)


@router.get("/summary")
def summary(
    team_id: uuid.UUID,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    require_permission(db, current_user, team_id, "suppliers.view")
    return {**svc.summary(db, current_user, team_id), "rights": _rights(db, current_user, team_id)}


@router.get("/approvals")
def approvals(
    team_id: uuid.UUID,
    pid: str | None = None,
    product_id: uuid.UUID | None = None,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    require_permission(db, current_user, team_id, "suppliers.view")
    if not pid and product_id is None:
        raise HTTPException(status_code=422, detail="Name a product: pid or product_id.")
    return {"approvals": svc.approvals_for(db, team_id, pid=pid, product_id=product_id)}
