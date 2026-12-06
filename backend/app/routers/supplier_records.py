"""Supplier records (profiles round, Phase B): the team's private relationship
with one supplier, under `/api/suppliers/{supplier_id}/...`.

    GET    /{supplier_id}/record?team_id                         approvals, documents, contacts, contact log, requests
    POST   /{supplier_id}/approvals?team_id                      PATCH|DELETE /{supplier_id}/approvals/{approval_id}?team_id
    POST   /{supplier_id}/documents?team_id                      PATCH|DELETE /{supplier_id}/documents/{document_id}?team_id
    POST   /{supplier_id}/contacts?team_id                       PATCH|DELETE /{supplier_id}/contacts/{contact_id}?team_id
    POST   /{supplier_id}/interactions?team_id                   PATCH|DELETE /{supplier_id}/interactions/{interaction_id}?team_id

Mounted on the same prefix as routers/suppliers.py; every path here has a
second segment none of that router's paths use, so neither shadows the other.

Rights: `suppliers.view` to read, `suppliers.edit` to write. The supplier,
the product, the request and the follow-up owner must all be the team's.
"""
from __future__ import annotations

import uuid
from datetime import date

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session

from app.database import get_db
from app.models.sourcing import (
    APPROVAL_DECIDED, SupplierApproval, SupplierContact, SupplierDocument, SupplierInteraction,
)
from app.models.user import User
from app.routers.auth import get_current_user
from app.schemas.sourcing import (
    ApprovalCreate, ApprovalUpdate, ContactCreate, ContactUpdate, DocumentCreate,
    DocumentUpdate, InteractionCreate, InteractionUpdate,
)
from app.services import sourcing as svc
from app.services.audit import log_event
from app.services.permissions import require_permission

router = APIRouter()


def _supplier(db: Session, user: User, team_id: uuid.UUID, supplier_id: int, right: str):
    require_permission(db, user, team_id, right)
    return svc.team_supplier(db, team_id, supplier_id)


def _item(db: Session, model, item_id: uuid.UUID, team_id: uuid.UUID, supplier_id: int, what: str):
    row = (db.query(model)
           .filter(model.id == item_id, model.team_id == team_id, model.supplier_id == supplier_id)
           .first())
    if row is None:
        raise HTTPException(status_code=404, detail=f"{what} not found")
    return row


def _no_null(changes: dict, *fields: str) -> None:
    for k in fields:
        if k in changes and changes[k] is None:
            raise HTTPException(status_code=422, detail=f"{k} can't be empty.")


def _saved(db: Session, obj, build) -> dict:
    """Flush, build the answer inside this transaction, then commit. The RLS
    settings are transaction-local, so nothing is read after the commit (the
    convention of products.py, fx_rates.py, formulas.py)."""
    db.flush()
    db.refresh(obj)
    out = build()
    db.commit()
    return out


def _people(db: Session, *ids):
    return svc.people_by_id(db, ids)


# ── The record ───────────────────────────────────────────────────────────────

@router.get("/{supplier_id}/record")
def supplier_record(
    supplier_id: int,
    team_id: uuid.UUID,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    supplier = _supplier(db, current_user, team_id, supplier_id, "suppliers.view")
    return svc.record(db, current_user, supplier)


# ── Approvals ────────────────────────────────────────────────────────────────

def _check_approval(db: Session, team_id: uuid.UUID, a: SupplierApproval) -> None:
    if a.product_id is None and not a.pid:
        raise HTTPException(status_code=422, detail="Name the product: product_id or pid.")
    if a.state == "conditionally_approved" and not (a.condition or "").strip():
        raise HTTPException(status_code=422, detail="A conditional approval needs its condition.")
    clash = (db.query(SupplierApproval)
             .filter(SupplierApproval.team_id == team_id, SupplierApproval.supplier_id == a.supplier_id,
                     SupplierApproval.id != a.id)
             .all())
    key = (a.product_id, a.pid, svc.norm_text(a.site))
    for c in clash:
        if (c.product_id, c.pid, svc.norm_text(c.site)) == key:
            raise HTTPException(status_code=409,
                                detail="This supplier already has an approval for this product and site.")


def _decided(a: SupplierApproval, user: User) -> None:
    if a.state in APPROVAL_DECIDED:
        a.decided_by, a.decided_at = user.id, svc.now()
    else:
        a.decided_by = a.decided_at = None


@router.post("/{supplier_id}/approvals", status_code=201)
def create_approval(
    supplier_id: int,
    team_id: uuid.UUID,
    data: ApprovalCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    _supplier(db, current_user, team_id, supplier_id, "suppliers.edit")
    if data.product_id:
        svc.team_product(db, team_id, data.product_id)
    a = SupplierApproval(id=uuid.uuid4(), team_id=team_id, supplier_id=supplier_id, **data.model_dump())
    _check_approval(db, team_id, a)
    _decided(a, current_user)
    db.add(a)
    db.flush()
    svc.approval_audit(db, current_user, a, None)
    return _saved(db, a, lambda: svc.approval_out(a, people=_people(db, a.decided_by)))


@router.patch("/{supplier_id}/approvals/{approval_id}")
def update_approval(
    supplier_id: int,
    approval_id: uuid.UUID,
    team_id: uuid.UUID,
    data: ApprovalUpdate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    _supplier(db, current_user, team_id, supplier_id, "suppliers.edit")
    a = _item(db, SupplierApproval, approval_id, team_id, supplier_id, "Approval")
    changes = data.model_dump(exclude_unset=True)
    _no_null(changes, "state")
    if changes.get("product_id"):
        svc.team_product(db, team_id, changes["product_id"])
    before = a.state
    for k, v in changes.items():
        setattr(a, k, v)
    _check_approval(db, team_id, a)
    if a.state != before:
        _decided(a, current_user)
        svc.approval_audit(db, current_user, a, before)
    return _saved(db, a, lambda: svc.approval_out(a, people=_people(db, a.decided_by)))


@router.delete("/{supplier_id}/approvals/{approval_id}")
def delete_approval(
    supplier_id: int,
    approval_id: uuid.UUID,
    team_id: uuid.UUID,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    _supplier(db, current_user, team_id, supplier_id, "suppliers.edit")
    a = _item(db, SupplierApproval, approval_id, team_id, supplier_id, "Approval")
    log_event(db, team_id, current_user.id, "delete", "supplier_approval", str(a.id),
              previous_value=svc.json_safe({"state": a.state, "supplier_id": a.supplier_id,
                                            "product_id": a.product_id, "pid": a.pid, "site": a.site}))
    db.delete(a)
    db.commit()
    return {"status": "deleted"}


# ── Documents ────────────────────────────────────────────────────────────────

def _check_document(d: SupplierDocument, previous_status: str | None) -> None:
    if d.issued and d.expires and d.expires < d.issued:
        raise HTTPException(status_code=422, detail="A document can't expire before it was issued.")
    if d.status == "requested" and previous_status != "requested" and d.requested_at is None:
        d.requested_at = svc.now()


@router.post("/{supplier_id}/documents", status_code=201)
def create_document(
    supplier_id: int,
    team_id: uuid.UUID,
    data: DocumentCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    _supplier(db, current_user, team_id, supplier_id, "suppliers.edit")
    d = SupplierDocument(team_id=team_id, supplier_id=supplier_id, **data.model_dump())
    _check_document(d, None)
    db.add(d)
    return _saved(db, d, lambda: svc.document_out(d, date.today()))


@router.patch("/{supplier_id}/documents/{document_id}")
def update_document(
    supplier_id: int,
    document_id: uuid.UUID,
    team_id: uuid.UUID,
    data: DocumentUpdate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Request (status `requested`, stamped now), receive, or edit one line."""
    _supplier(db, current_user, team_id, supplier_id, "suppliers.edit")
    d = _item(db, SupplierDocument, document_id, team_id, supplier_id, "Document")
    changes = data.model_dump(exclude_unset=True)
    _no_null(changes, "doc_type", "status")
    before = d.status
    for k, v in changes.items():
        setattr(d, k, v)
    if d.status == "requested" and before != "requested" and "requested_at" not in changes:
        d.requested_at = None   # a fresh request is stamped now
    _check_document(d, before)
    return _saved(db, d, lambda: svc.document_out(d, date.today()))


@router.delete("/{supplier_id}/documents/{document_id}")
def delete_document(
    supplier_id: int,
    document_id: uuid.UUID,
    team_id: uuid.UUID,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    _supplier(db, current_user, team_id, supplier_id, "suppliers.edit")
    d = _item(db, SupplierDocument, document_id, team_id, supplier_id, "Document")
    db.delete(d)
    db.commit()
    return {"status": "deleted"}


# ── Contacts ─────────────────────────────────────────────────────────────────

@router.post("/{supplier_id}/contacts", status_code=201)
def create_contact(
    supplier_id: int,
    team_id: uuid.UUID,
    data: ContactCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    _supplier(db, current_user, team_id, supplier_id, "suppliers.edit")
    c = SupplierContact(team_id=team_id, supplier_id=supplier_id, **data.model_dump())
    db.add(c)
    return _saved(db, c, lambda: svc.contact_out(c))


@router.patch("/{supplier_id}/contacts/{contact_id}")
def update_contact(
    supplier_id: int,
    contact_id: uuid.UUID,
    team_id: uuid.UUID,
    data: ContactUpdate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    _supplier(db, current_user, team_id, supplier_id, "suppliers.edit")
    c = _item(db, SupplierContact, contact_id, team_id, supplier_id, "Contact")
    changes = data.model_dump(exclude_unset=True)
    _no_null(changes, "name")
    for k, v in changes.items():
        setattr(c, k, v)
    return _saved(db, c, lambda: svc.contact_out(c))


@router.delete("/{supplier_id}/contacts/{contact_id}")
def delete_contact(
    supplier_id: int,
    contact_id: uuid.UUID,
    team_id: uuid.UUID,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    _supplier(db, current_user, team_id, supplier_id, "suppliers.edit")
    c = _item(db, SupplierContact, contact_id, team_id, supplier_id, "Contact")
    db.delete(c)
    db.commit()
    return {"status": "deleted"}


# ── Contact log ──────────────────────────────────────────────────────────────

def _check_interaction(db: Session, team_id: uuid.UUID, changes: dict) -> None:
    if changes.get("owner_id"):
        svc.require_member(db, team_id, changes["owner_id"])
    if changes.get("request_id"):
        svc.team_request(db, team_id, changes["request_id"])


def _interaction_out(db: Session, i: SupplierInteraction, user: User) -> dict:
    return svc.interaction_out(i, people=_people(db, i.owner_id, i.created_by),
                               today=date.today(), user_id=user.id)


@router.post("/{supplier_id}/interactions", status_code=201)
def create_interaction(
    supplier_id: int,
    team_id: uuid.UUID,
    data: InteractionCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Log a call, email, meeting, sample shipped, lab result or note. A
    follow-up (text or due date) with no owner is owned by its author."""
    _supplier(db, current_user, team_id, supplier_id, "suppliers.edit")
    fields = data.model_dump()
    _check_interaction(db, team_id, fields)
    if fields["occurred_on"] is None:
        fields["occurred_on"] = date.today()
    if fields["owner_id"] is None and (fields["follow_up"] or fields["due_date"]):
        fields["owner_id"] = current_user.id
    i = SupplierInteraction(team_id=team_id, supplier_id=supplier_id, created_by=current_user.id, **fields)
    db.add(i)
    return _saved(db, i, lambda: _interaction_out(db, i, current_user))


@router.patch("/{supplier_id}/interactions/{interaction_id}")
def update_interaction(
    supplier_id: int,
    interaction_id: uuid.UUID,
    team_id: uuid.UUID,
    data: InteractionUpdate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Edit an entry; `done: true` closes its follow-up, `done: false`
    reopens it. A follow-up added with no owner is the editor's."""
    _supplier(db, current_user, team_id, supplier_id, "suppliers.edit")
    i = _item(db, SupplierInteraction, interaction_id, team_id, supplier_id, "Contact log entry")
    changes = data.model_dump(exclude_unset=True)
    _no_null(changes, "kind", "summary", "occurred_on")
    _check_interaction(db, team_id, changes)
    done = changes.pop("done", None)
    for k, v in changes.items():
        setattr(i, k, v)
    if i.owner_id is None and "owner_id" not in changes and (i.follow_up or i.due_date):
        i.owner_id = current_user.id
    if done is True and i.done_at is None:
        i.done_at = svc.now()
    elif done is False:
        i.done_at = None
    return _saved(db, i, lambda: _interaction_out(db, i, current_user))


@router.delete("/{supplier_id}/interactions/{interaction_id}")
def delete_interaction(
    supplier_id: int,
    interaction_id: uuid.UUID,
    team_id: uuid.UUID,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    _supplier(db, current_user, team_id, supplier_id, "suppliers.edit")
    i = _item(db, SupplierInteraction, interaction_id, team_id, supplier_id, "Contact log entry")
    db.delete(i)
    db.commit()
    return {"status": "deleted"}
