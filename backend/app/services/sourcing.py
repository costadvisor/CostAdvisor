"""New sourcing (profiles round, Phase B): what the request and supplier-record
pages read, worked out in one place.

    prefill      a new request's requirement from a Library product or a team
                 product: name, pid, region, the team's should-cost as a
                 private target (the "should-cost now" every list uses:
                 `latest_data_quarter` + `calculate_should_cost`), the line's
                 Incoterm and place. Nothing is invented: no line, no target.
    compare_row  one quote on the delivered basis of the requirement. When the
                 quote's Incoterm and place are the requirement's, the
                 delivered price defaults to the quoted price; otherwise it
                 stays as entered and the row says `basis_differs`.
    summary      the New sourcing home: open requests with a stage strip, and
                 what the team is waiting on (approvals, documents,
                 follow-ups), the person's own first.
    record       one supplier's record: approvals, documents (with an expiry
                 warning), contacts, the contact log, the requests it is on.

Rights are checked by the routers (`suppliers.view` to read, `suppliers.edit`
to write); the should-cost target also needs `costing.view`, the right every
should-cost page asks for.
"""
from __future__ import annotations

import uuid
from collections import Counter
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal

from fastapi import HTTPException
from sqlalchemy import or_
from sqlalchemy.orm import Session, selectinload

from app.models.audit_log import AuditLog
from app.models.cost_model import CostModel
from app.models.producer import Producer
from app.models.product import Product
from app.models.sourcing import (
    APPROVAL_STATE_LABELS, DECISION_LABELS, DOCUMENT_STATUS_LABELS, DOCUMENT_TYPE_LABELS,
    INTERACTION_KIND_LABELS, REQUEST_ACTIVE, REQUEST_STATUS_LABELS, STAGE_LABELS,
    SourcingRequest, SourcingRequestSupplier, SupplierApproval, SupplierContact,
    SupplierDocument, SupplierInteraction,
)
from app.models.supplier import Supplier
from app.models.team import TeamMembership
from app.models.user import User
from app.services.audit import log_event
from app.services.permissions import has_permission

# A document expiring within this many days carries a warning.
EXPIRY_WARNING_DAYS = 60
# A follow-up is due when its date is at most this many days ahead (or past).
FOLLOW_UP_DAYS = 14


# ── Small helpers ────────────────────────────────────────────────────────────

def num(x) -> float | None:
    return float(x) if x is not None else None


def _iso(x) -> str | None:
    return x.isoformat() if x is not None else None


def _js(v):
    """A value as JSON can hold it (audit rows are JSONB)."""
    if isinstance(v, Decimal):
        return float(v)
    if isinstance(v, (date, datetime)):
        return v.isoformat()
    if isinstance(v, uuid.UUID):
        return str(v)
    return v


def json_safe(d: dict) -> dict:
    return {k: _js(v) for k, v in d.items()}


def norm_text(s: str | None) -> str | None:
    """Case and spacing aside: "DAP  Lyon" is "dap lyon"."""
    if s is None:
        return None
    s = " ".join(s.split()).casefold()
    return s or None


def _quarter_label(y: int | None, q: int | None) -> str | None:
    return f"Q{q} {y}" if y and q else None


def _person(u: User | None) -> dict | None:
    if u is None:
        return None
    return {"id": str(u.id), "name": u.display_name or u.email}


def people_by_id(db: Session, ids) -> dict:
    ids = {i for i in ids if i}
    if not ids:
        return {}
    return {u.id: u for u in db.query(User).filter(User.id.in_(ids)).all()}


def vocabulary() -> dict:
    """Every code with its label, in display order."""
    def rows(labels):
        return [{"code": k, "label": v} for k, v in labels.items()]
    from app.constants.incoterms import INCOTERMS_2020
    return {
        "request_statuses": rows(REQUEST_STATUS_LABELS),
        "request_active": list(REQUEST_ACTIVE),
        "stages": rows(STAGE_LABELS),
        "decisions": rows(DECISION_LABELS),
        "approval_states": rows(APPROVAL_STATE_LABELS),
        "document_types": rows(DOCUMENT_TYPE_LABELS),
        "document_statuses": rows(DOCUMENT_STATUS_LABELS),
        "interaction_kinds": rows(INTERACTION_KIND_LABELS),
        "incoterms": list(INCOTERMS_2020),
        "expiry_warning_days": EXPIRY_WARNING_DAYS,
        "follow_up_days": FOLLOW_UP_DAYS,
    }


# ── Team-owned lookups (cross-team ids are refused, whatever RLS allows) ─────

def team_supplier(db: Session, team_id: uuid.UUID, supplier_id: int) -> Supplier:
    s = db.query(Supplier).filter(Supplier.id == supplier_id, Supplier.team_id == team_id).first()
    if s is None:
        raise HTTPException(status_code=404, detail="Supplier not found")
    return s


def team_product(db: Session, team_id: uuid.UUID, product_id: uuid.UUID) -> Product:
    p = db.query(Product).filter(Product.id == product_id, Product.team_id == team_id).first()
    if p is None:
        raise HTTPException(status_code=404, detail="Product not found")
    return p


def team_request(db: Session, team_id: uuid.UUID, request_id: uuid.UUID,
                 *, for_update: bool = False) -> SourcingRequest:
    q = db.query(SourcingRequest).filter(SourcingRequest.id == request_id,
                                         SourcingRequest.team_id == team_id)
    if for_update:
        q = q.with_for_update()
    r = q.first()
    if r is None:
        raise HTTPException(status_code=404, detail="Sourcing request not found")
    return r


def require_member(db: Session, team_id: uuid.UUID, user_id: uuid.UUID) -> None:
    ok = db.query(TeamMembership).filter(TeamMembership.team_id == team_id,
                                         TeamMembership.user_id == user_id).first()
    if ok is None:
        raise HTTPException(status_code=422, detail="The owner must be a member of the team.")


# ── Stage strip, expiry, comparison ──────────────────────────────────────────

def stage_counts(rows) -> dict[str, int]:
    """Suppliers per stage, every stage present, in strip order."""
    c = Counter(r.stage for r in rows)
    return {k: c.get(k, 0) for k in STAGE_LABELS}


def expiry_warning(expires: date | None, today: date) -> str | None:
    """`expired`, `within_60_days`, or None (no date, or further out)."""
    if expires is None:
        return None
    if expires < today:
        return "expired"
    if expires <= today + timedelta(days=EXPIRY_WARNING_DAYS):
        return "within_60_days"
    return None


def same_basis(req: SourcingRequest, row: SourcingRequestSupplier) -> bool:
    """The quote is on the requirement's basis: same Incoterm and same place.
    A side that does not state one is not the same basis."""
    return bool(req.incoterm and row.quote_incoterm and req.destination and row.quote_named_place
                and req.incoterm.upper() == row.quote_incoterm.upper()
                and norm_text(req.destination) == norm_text(row.quote_named_place))


def compare_row(req: SourcingRequest, row: SourcingRequestSupplier) -> dict:
    """One quote against the requirement, on a delivered basis.

    No quote (neither a price nor a delivered price): nothing to compare, no
    flag. Same basis: the delivered price is the one entered, else the quoted
    price. Another basis (or one not stated): the delivered price is only ever
    the one entered, and `basis_differs` is true. The gap to the target is
    given only when the currency and the unit are the target's."""
    has_quote = row.quote_price is not None or row.delivered_price is not None
    if not has_quote:
        return {"has_quote": False, "basis_differs": False, "delivered_price": None,
                "delivered_price_source": None, "vs_target": None, "vs_target_pct": None}
    same = same_basis(req, row)
    if row.delivered_price is not None:
        delivered, source = float(row.delivered_price), "entered"
    elif same:
        delivered, source = float(row.quote_price), "quote_price"
    else:
        delivered, source = None, None
    vs = vs_pct = None
    if (delivered is not None and req.target_price
            and row.quote_currency and req.target_currency
            and row.quote_currency.upper() == req.target_currency.upper()
            and row.quote_unit and req.quantity_unit
            and row.quote_unit.strip().lower() == req.quantity_unit.strip().lower()):
        target = float(req.target_price)
        vs = round(delivered - target, 4)
        vs_pct = round(vs / target * 100, 2)
    return {"has_quote": True, "basis_differs": not same, "delivered_price": delivered,
            "delivered_price_source": source, "vs_target": vs, "vs_target_pct": vs_pct}


def award_total(rows, *, skip: uuid.UUID | None = None) -> float:
    return round(sum(float(r.award_share_pct) for r in rows
                     if r.award_share_pct is not None and r.id != skip), 2)


# ── Output shapes ────────────────────────────────────────────────────────────

def row_out(req: SourcingRequest, row: SourcingRequestSupplier) -> dict:
    return {
        "id": str(row.id),
        "request_id": str(row.request_id),
        "supplier_id": row.supplier_id,
        "producer_id": str(row.producer_id) if row.producer_id else None,
        "name": row.name,
        "stage": row.stage,
        "quote": {
            "price": num(row.quote_price),
            "currency": row.quote_currency,
            "unit": row.quote_unit,
            "incoterm": row.quote_incoterm,
            "named_place": row.quote_named_place,
            "lead_time_days": row.quote_lead_time_days,
            "moq": num(row.quote_moq),
            "valid_until": _iso(row.quote_valid_until),
            "delivered_price": num(row.delivered_price),
        },
        "comparison": compare_row(req, row),
        "decision": row.decision,
        "award_share_pct": num(row.award_share_pct),
        "notes": row.notes,
        "created_at": _iso(row.created_at),
        "updated_at": _iso(row.updated_at),
    }


def request_out(req: SourcingRequest, *, people: dict, user_id: uuid.UUID | None = None,
                rows: bool = False) -> dict:
    sups = list(req.suppliers)
    out = {
        "id": str(req.id),
        "team_id": str(req.team_id),
        "title": req.title,
        "status": req.status,
        "product_id": str(req.product_id) if req.product_id else None,
        "product_name": req.product.name if req.product_id and req.product else None,
        "pid": req.pid,
        "region": req.region,
        "grade": req.grade,
        "quantity": num(req.quantity),
        "quantity_unit": req.quantity_unit,
        "incoterm": req.incoterm,
        "destination": req.destination,
        "needed_by": _iso(req.needed_by),
        "target_price": num(req.target_price),
        "target_currency": req.target_currency,
        "notes": req.notes,
        "created_by": _person(people.get(req.created_by)),
        "mine": bool(user_id and req.created_by == user_id),
        "created_at": _iso(req.created_at),
        "updated_at": _iso(req.updated_at),
        "stage_counts": stage_counts(sups),
        "supplier_count": len(sups),
        "quoted_count": sum(1 for r in sups if r.quote_price is not None or r.delivered_price is not None),
        "awarded_count": sum(1 for r in sups if r.decision == "awarded"),
        "award_total_pct": award_total(sups),
    }
    if rows:
        out["suppliers"] = [row_out(req, r) for r in sups]
    return out


def request_activity(db: Session, req: SourcingRequest) -> list[dict]:
    """The request's audit rows, newest first."""
    logs = (db.query(AuditLog)
            .filter(AuditLog.team_id == req.team_id, AuditLog.entity_type == "sourcing_request",
                    AuditLog.entity_id == str(req.id))
            .order_by(AuditLog.timestamp.desc(), AuditLog.id.desc()).limit(200).all())
    people = people_by_id(db, [a.user_id for a in logs])
    return [{"event": a.event_type, "at": _iso(a.timestamp), "by": _person(people.get(a.user_id)),
             "previous": a.previous_value, "new": a.new_value} for a in logs]


def list_requests(db: Session, team_id: uuid.UUID, user_id: uuid.UUID,
                  statuses: list[str] | None = None) -> list[dict]:
    q = (db.query(SourcingRequest).options(selectinload(SourcingRequest.suppliers),
                                           selectinload(SourcingRequest.product))
         .filter(SourcingRequest.team_id == team_id))
    if statuses:
        q = q.filter(SourcingRequest.status.in_(statuses))
    reqs = q.order_by(SourcingRequest.updated_at.desc()).all()
    people = people_by_id(db, [r.created_by for r in reqs])
    return [request_out(r, people=people, user_id=user_id) for r in reqs]


def request_detail(db: Session, req: SourcingRequest, user_id: uuid.UUID) -> dict:
    people = people_by_id(db, [req.created_by])
    out = request_out(req, people=people, user_id=user_id, rows=True)
    out["activity"] = request_activity(db, req)
    return out


# ── Writing: invite, audit ───────────────────────────────────────────────────

def invite(db: Session, user: User, req: SourcingRequest, *, supplier_id: int | None,
           producer_id: uuid.UUID | None, name: str | None) -> SourcingRequestSupplier:
    """Add one supplier to a request (stage `invited`).

    A team supplier must be the team's. A Library producer must be one company
    (not a group of makers); when a team supplier is that producer (its stored
    link, else its name: supplier_trust.team_producer_map), the row is linked
    to that supplier too. A name
    alone stands for a company in neither. The same supplier or producer twice
    on one request answers 409."""
    supplier = producer = None
    if supplier_id is not None:
        supplier = team_supplier(db, req.team_id, supplier_id)
    if producer_id is not None:
        producer = db.get(Producer, producer_id)
        if producer is None:
            raise HTTPException(status_code=422, detail="That producer is not in the Library.")
        if producer.is_bucket:
            raise HTTPException(status_code=422,
                                detail="This is a group of producers, not one company, so it can't be invited.")
        if supplier is None:
            # The team's supplier that is this producer, by the same rule as the
            # Library's "Our supplier" tag and "Add as supplier"
            # (supplier_trust.team_producer_map: the stored link first, then the
            # name), so inviting Kemira from the Producers tab finds the team's
            # Kemira instead of adding a second row for it.
            from app.services.supplier_trust import team_producer_map
            same = sorted(sid for sid, prod in team_producer_map(db, req.team_id).items()
                          if prod == producer.id)
            if same:
                supplier = db.get(Supplier, same[0])
        elif supplier.producer_id is not None and supplier.producer_id != producer.id:
            raise HTTPException(status_code=422,
                                detail=f"{supplier.name} is linked to another producer in the Library.")
    if producer is None and supplier is not None and supplier.producer_id is not None:
        producer = db.get(Producer, supplier.producer_id)

    existing = list(req.suppliers)
    for r in existing:
        if ((supplier is not None and r.supplier_id == supplier.id)
                or (producer is not None and r.producer_id == producer.id)):
            raise HTTPException(status_code=409, detail=f"{r.name} is already on this request.")
    label = (supplier.name if supplier is not None
             else producer.name if producer is not None else name)
    if supplier is None and producer is None:
        for r in existing:
            if r.supplier_id is None and r.producer_id is None and norm_text(r.name) == norm_text(label):
                raise HTTPException(status_code=409, detail=f"{r.name} is already on this request.")

    row = SourcingRequestSupplier(
        team_id=req.team_id, request_id=req.id,
        supplier_id=supplier.id if supplier is not None else None,
        producer_id=producer.id if producer is not None else None,
        name=(label or "")[:200], stage="invited")
    req.suppliers.append(row)
    db.flush()
    log_event(db, req.team_id, user.id, "invite", "sourcing_request", str(req.id),
              new_value=json_safe({"row_id": row.id, "name": row.name, "supplier_id": row.supplier_id,
                                   "producer_id": row.producer_id}))
    return row


# ── Prefill ──────────────────────────────────────────────────────────────────

def to_app_region(region: str | None) -> str | None:
    """A region as cost models store it (regions.code): `EU` → `Europe`."""
    from app.services.drop.common import REGION_MAP
    if region is None or not region.strip():
        return None
    r = region.strip()
    return REGION_MAP.get(r.upper(), r)


def _product_pid(db: Session, product: Product) -> str | None:
    """The Library card a team product is built on (product_home._library)."""
    from app.models.formula_template import FormulaTemplate
    if not product.formula_template_id:
        return None
    t = db.get(FormulaTemplate, product.formula_template_id)
    if t is not None and t.team_id is not None and t.origin_id:
        t = db.get(FormulaTemplate, t.origin_id)
    return t.code if (t is not None and t.team_id is None) else None


def _pid_products(db: Session, team_id: uuid.UUID, pid: str) -> tuple[str, str, list[Product]]:
    """A Library card's code and name, and the team products that are this
    card, by the rule the Library's Workspace strip uses (its own recipe, a
    team copy of it, a recipe that prices one of its regions)."""
    from app.services.intel_catalogue import NotFound, get_catalogue, resolve
    from app.services.journey_home_market import _card_templates, _catalogue_ids
    cat = get_catalogue(db)
    try:
        p, _ = resolve(cat, pid)
    except NotFound:
        raise HTTPException(status_code=404, detail=f"Unknown product {pid!r}")
    templates = _card_templates(cat, p.code)
    products = (db.query(Product).filter(Product.team_id == team_id,
                                         Product.formula_template_id.isnot(None))
                .order_by(Product.created_at).all())
    origin = _catalogue_ids(db, products)
    ours = [x for x in products
            if origin.get(str(x.formula_template_id), str(x.formula_template_id)) in templates]
    return p.code, p.name, ours


def _line_incoterm(cm: CostModel) -> tuple[str | None, str | None]:
    fv = cm.current_formula
    inc = cm.incoterm or (fv.incoterm if fv is not None else None)
    place = (fv.named_place if fv is not None else None) or cm.destination_country
    return (inc.upper() if inc else None), place


def prefill(db: Session, user: User, team_id: uuid.UUID, *, pid: str | None = None,
            region: str | None = None, product_id: uuid.UUID | None = None) -> dict:
    """A new request's requirement. The target is the team's should-cost now
    on a line for this product at this region (the lowest, when the team has
    several lines in one currency), or null: never another region's figure,
    never an estimate. The Incoterm and place are the target line's, else the
    commonest on the product's lines.

    Rights, as on the Library's Workspace strip: the team's products need
    `products.view` (without it a pid answers with the Library card only, and
    a product_id is refused); anything read from its cost models (target,
    Incoterm, place, line count) needs `costing.view`."""
    from app.services.costing_engine import calculate_should_cost, latest_data_quarter
    from app.services.data_resolver import index_lookup_cache

    app_region = to_app_region(region)
    pid = (pid or "").strip() or None
    can_products = has_permission(db, user, team_id, "products.view")
    can_cost = has_permission(db, user, team_id, "costing.view")
    if product_id and not can_products:
        raise HTTPException(status_code=403, detail="Permission required: products.view")
    product = team_product(db, team_id, product_id) if product_id else None
    if product is not None:
        name, code, products = product.name, pid or _product_pid(db, product), [product]
    elif pid:
        code, name, products = _pid_products(db, team_id, pid)
        if not can_products:
            products = []
    else:
        raise HTTPException(status_code=422, detail="Name a product: pid or product_id.")

    lines = []
    if products and can_cost:
        lines = (db.query(CostModel)
                 .filter(CostModel.team_id == team_id,
                         CostModel.product_id.in_([x.id for x in products]))
                 .order_by(CostModel.created_at).all())
    at_region = [cm for cm in lines if cm.region == app_region] if app_region else lines

    target = None
    if at_region:
        found = []
        with index_lookup_cache():
            for cm in at_region:
                if cm.current_formula is None:
                    continue
                try:
                    y, q = latest_data_quarter(db, cm)
                    res = calculate_should_cost(db, cm, target_year=y, target_quarter=q)
                except Exception:   # a line the engine can't price gives no target
                    continue
                if res.should_cost is None or res.should_cost <= 0:
                    continue
                found.append((cm, float(res.should_cost), res.currency, res.unit, y, q))
        if found:
            ccy = found[0][2]
            cm, sc, cur, unit, y, q = min((f for f in found if f[2] == ccy), key=lambda f: f[1])
            target = {"cm": cm, "price": round(sc, 4), "currency": cur, "unit": unit, "y": y, "q": q}

    incoterm = place = None
    if target is not None:
        incoterm, place = _line_incoterm(target["cm"])
    if incoterm is None and at_region:
        terms = Counter(t for t in (_line_incoterm(cm)[0] for cm in at_region) if t)
        if terms:
            incoterm = terms.most_common(1)[0][0]
            place = next((p for cm in at_region for i, p in [_line_incoterm(cm)] if i == incoterm and p), None)

    tcm = target["cm"] if target else None
    if product is not None:
        out_product = product
    elif tcm is not None:
        out_product = tcm.product
    else:
        out_product = products[0] if len(products) == 1 else None
    unit = target["unit"] if target else (out_product.unit if out_product is not None else None)
    return {
        "product_id": str(out_product.id) if out_product is not None else None,
        "product_name": name,
        "pid": code,
        "region": app_region or (tcm.region if tcm is not None else None),
        "quantity_unit": unit,
        "target_price": target["price"] if target else None,
        "target_currency": target["currency"] if target else None,
        "target_unit": target["unit"] if target else None,
        "target_source": ({
            "kind": "should_cost",
            "cost_model_id": str(tcm.id),
            "supplier_id": tcm.supplier_id,
            "supplier_name": tcm.supplier.name if tcm.supplier else None,
            "region": tcm.region,
            "period": _quarter_label(target["y"], target["q"]),
        } if target else None),
        "incoterm": incoterm,
        "named_place": place,
        "team_products": [{"id": str(x.id), "name": x.name} for x in products],
        # Null when the person may not read should-costs.
        "lines": len(at_region) if can_cost else None,
        "has_cost_model": bool(at_region) if can_cost else None,
        "costing_visible": can_cost,
    }


# ── Summary (the New sourcing home) ──────────────────────────────────────────

def summary(db: Session, user: User, team_id: uuid.UUID, today: date | None = None) -> dict:
    """Open requests with their stage strip, then what the team is waiting on:
    approvals in qualification or conditionally approved with a review date;
    documents missing or requested, or expiring within 60 days (or expired);
    open follow-ups due within 14 days or overdue. The person's own first:
    requests they created, follow-ups they own."""
    today = today or date.today()
    reqs = (db.query(SourcingRequest)
            .options(selectinload(SourcingRequest.suppliers), selectinload(SourcingRequest.product))
            .filter(SourcingRequest.team_id == team_id, SourcingRequest.status.in_(REQUEST_ACTIVE))
            .all())
    people = people_by_id(db, [r.created_by for r in reqs])
    open_requests = [request_out(r, people=people, user_id=user.id) for r in reqs]
    open_requests.sort(key=lambda r: (not r["mine"], r["needed_by"] is None, r["needed_by"] or "",
                                      r["title"].casefold()))

    sup_names = dict(db.query(Supplier.id, Supplier.name).filter(Supplier.team_id == team_id).all())

    approvals = (db.query(SupplierApproval)
                 .options(selectinload(SupplierApproval.product))
                 .filter(SupplierApproval.team_id == team_id,
                         or_(SupplierApproval.state == "in_qualification",
                             (SupplierApproval.state == "conditionally_approved")
                             & SupplierApproval.review_date.isnot(None)))
                 .all())
    approvals.sort(key=lambda a: (a.review_date is None, a.review_date or date.max,
                                  sup_names.get(a.supplier_id, "").casefold()))

    horizon = today + timedelta(days=EXPIRY_WARNING_DAYS)
    docs = (db.query(SupplierDocument)
            .filter(SupplierDocument.team_id == team_id,
                    or_(SupplierDocument.status.in_(("missing", "requested")),
                        SupplierDocument.expires <= horizon))
            .all())
    docs.sort(key=lambda d: (d.expires is None, d.expires or date.max, d.status,
                             sup_names.get(d.supplier_id, "").casefold()))

    due_by = today + timedelta(days=FOLLOW_UP_DAYS)
    follow = (db.query(SupplierInteraction)
              .filter(SupplierInteraction.team_id == team_id, SupplierInteraction.done_at.is_(None),
                      SupplierInteraction.due_date.isnot(None), SupplierInteraction.due_date <= due_by)
              .all())
    follow.sort(key=lambda i: (i.owner_id != user.id, i.due_date))
    fpeople = people_by_id(db, [i.owner_id for i in follow])
    apeople = people_by_id(db, [a.decided_by for a in approvals])

    return {
        "today": today.isoformat(),
        "open_requests": open_requests,
        "waiting_on": {
            "approvals": [{**approval_out(a, people=apeople),
                           "supplier_name": sup_names.get(a.supplier_id)} for a in approvals],
            "documents": [{**document_out(d, today), "supplier_name": sup_names.get(d.supplier_id)}
                          for d in docs],
            "follow_ups": [{**interaction_out(i, people=fpeople, today=today, user_id=user.id),
                            "supplier_name": sup_names.get(i.supplier_id)} for i in follow],
        },
        "counts": {
            "open_requests": len(open_requests),
            "approvals": len(approvals),
            "documents": len(docs),
            "follow_ups": len(follow),
        },
    }


# ── Supplier record ──────────────────────────────────────────────────────────

def _library_name(a: SupplierApproval) -> str | None:
    """The Library product's name for an approval stored by pid only (a product
    the team doesn't buy yet), so screens never show a bare code."""
    if not a.pid:
        return None
    try:
        from sqlalchemy.orm import object_session
        from app.services.intel_catalogue import get_catalogue
        session = object_session(a)
        prod = get_catalogue(session).products.get(a.pid) if session is not None else None
        return prod.name if prod is not None else None
    except Exception:  # noqa: BLE001 — a name is a nicety; the code still shows
        return None


def approval_out(a: SupplierApproval, *, people: dict) -> dict:
    return {
        "id": str(a.id),
        "supplier_id": a.supplier_id,
        "product_id": str(a.product_id) if a.product_id else None,
        "product_name": (a.product.name if a.product_id and a.product else _library_name(a)),
        "pid": a.pid,
        "site": a.site,
        "state": a.state,
        "condition": a.condition,
        "review_date": _iso(a.review_date),
        "order_cap": num(a.order_cap),
        "order_cap_unit": a.order_cap_unit,
        "decided_by": _person(people.get(a.decided_by)) if a.decided_by else None,
        "decided_at": _iso(a.decided_at),
        "notes": a.notes,
        "created_at": _iso(a.created_at),
        "updated_at": _iso(a.updated_at),
    }


def document_out(d: SupplierDocument, today: date) -> dict:
    return {
        "id": str(d.id),
        "supplier_id": d.supplier_id,
        "doc_type": d.doc_type,
        "title": d.title,
        "status": d.status,
        "reference": d.reference,
        "issued": _iso(d.issued),
        "expires": _iso(d.expires),
        "expiry_warning": expiry_warning(d.expires, today),
        "days_to_expiry": (d.expires - today).days if d.expires else None,
        "requested_at": _iso(d.requested_at),
        "created_at": _iso(d.created_at),
        "updated_at": _iso(d.updated_at),
    }


def contact_out(c: SupplierContact) -> dict:
    return {
        "id": str(c.id),
        "supplier_id": c.supplier_id,
        "name": c.name,
        "role": c.role,
        "email": c.email,
        "phone": c.phone,
        "notes": c.notes,
        "created_at": _iso(c.created_at),
        "updated_at": _iso(c.updated_at),
    }


def interaction_out(i: SupplierInteraction, *, people: dict, today: date,
                    user_id: uuid.UUID | None = None) -> dict:
    open_ = i.done_at is None and (i.follow_up is not None or i.due_date is not None)
    return {
        "id": str(i.id),
        "supplier_id": i.supplier_id,
        "request_id": str(i.request_id) if i.request_id else None,
        "kind": i.kind,
        "summary": i.summary,
        "occurred_on": _iso(i.occurred_on),
        "follow_up": i.follow_up,
        "due_date": _iso(i.due_date),
        "owner": _person(people.get(i.owner_id)) if i.owner_id else None,
        "mine": bool(user_id and i.owner_id == user_id),
        "done_at": _iso(i.done_at),
        "follow_up_open": open_,
        "overdue": bool(open_ and i.due_date is not None and i.due_date < today),
        "created_by": _person(people.get(i.created_by)) if i.created_by else None,
        "created_at": _iso(i.created_at),
        "updated_at": _iso(i.updated_at),
    }


def record(db: Session, user: User, supplier: Supplier, today: date | None = None) -> dict:
    today = today or date.today()
    tid, sid = supplier.team_id, supplier.id
    approvals = (db.query(SupplierApproval).options(selectinload(SupplierApproval.product))
                 .filter(SupplierApproval.team_id == tid, SupplierApproval.supplier_id == sid)
                 .order_by(SupplierApproval.created_at).all())
    docs = (db.query(SupplierDocument)
            .filter(SupplierDocument.team_id == tid, SupplierDocument.supplier_id == sid)
            .order_by(SupplierDocument.created_at).all())
    order = {k: n for n, k in enumerate(DOCUMENT_TYPE_LABELS)}
    docs.sort(key=lambda d: order.get(d.doc_type, 99))
    contacts = (db.query(SupplierContact)
                .filter(SupplierContact.team_id == tid, SupplierContact.supplier_id == sid)
                .order_by(SupplierContact.name).all())
    log = (db.query(SupplierInteraction)
           .filter(SupplierInteraction.team_id == tid, SupplierInteraction.supplier_id == sid)
           .order_by(SupplierInteraction.occurred_on.desc(), SupplierInteraction.created_at.desc())
           .all())
    # The requests it is on: as this supplier, or as its Library producer
    # when it was invited before the team added it as a supplier.
    on_request = SourcingRequestSupplier.supplier_id == sid
    if supplier.producer_id is not None:
        on_request = or_(on_request, (SourcingRequestSupplier.supplier_id.is_(None))
                         & (SourcingRequestSupplier.producer_id == supplier.producer_id))
    rows = (db.query(SourcingRequestSupplier, SourcingRequest)
            .join(SourcingRequest, SourcingRequest.id == SourcingRequestSupplier.request_id)
            .filter(SourcingRequestSupplier.team_id == tid, on_request)
            .order_by(SourcingRequest.updated_at.desc()).all())
    people = people_by_id(db, [a.decided_by for a in approvals]
                     + [i.owner_id for i in log] + [i.created_by for i in log])
    return {
        "supplier": {"id": sid, "name": supplier.name, "country": supplier.country,
                     "producer_id": str(supplier.producer_id) if supplier.producer_id else None},
        "approvals": [approval_out(a, people=people) for a in approvals],
        "documents": [document_out(d, today) for d in docs],
        "contacts": [contact_out(c) for c in contacts],
        "interactions": [interaction_out(i, people=people, today=today, user_id=user.id) for i in log],
        "requests": [{"request_id": str(req.id), "title": req.title, "status": req.status,
                      "row_id": str(row.id), "stage": row.stage, "decision": row.decision,
                      "award_share_pct": num(row.award_share_pct)} for row, req in rows],
        "rights": {"edit": has_permission(db, user, tid, "suppliers.edit")},
        "today": today.isoformat(),
    }


def approvals_for(db: Session, team_id: uuid.UUID, *, pid: str | None = None,
                  product_id: uuid.UUID | None = None) -> list[dict]:
    """The team's approvals for one product (a Library pid or a team product),
    with each supplier's Library producer, for the approval tag on producer
    rows."""
    q = (db.query(SupplierApproval, Supplier)
         .join(Supplier, Supplier.id == SupplierApproval.supplier_id)
         .options(selectinload(SupplierApproval.product))
         .filter(SupplierApproval.team_id == team_id))
    if product_id is not None:
        q = q.filter(SupplierApproval.product_id == product_id)
    if pid:
        q = q.filter(SupplierApproval.pid == pid)
    out = []
    for a, s in q.order_by(Supplier.name, SupplierApproval.created_at).all():
        out.append({**approval_out(a, people={}), "supplier_name": s.name,
                    "producer_id": str(s.producer_id) if s.producer_id else None})
    return out


def approval_audit(db: Session, user: User, a: SupplierApproval, previous: str | None) -> None:
    log_event(db, a.team_id, user.id, "approval_state", "supplier_approval", str(a.id),
              previous_value={"state": previous} if previous else None,
              new_value=json_safe({"state": a.state, "supplier_id": a.supplier_id, "product_id": a.product_id,
                                   "pid": a.pid, "site": a.site, "condition": a.condition,
                                   "review_date": a.review_date, "order_cap": a.order_cap,
                                   "order_cap_unit": a.order_cap_unit}))


def now() -> datetime:
    return datetime.now(timezone.utc)
