import uuid
from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session

from app.database import get_db
from app.models.chemical_family import ChemicalFamily
from app.models.formula_template import FormulaTemplate
from app.models.product_line import ProductLine
from app.models.subfamily import Subfamily
from app.models.user import User
from app.models.product import Product
from app.routers.auth import get_current_user
from app.schemas.product import ProductCreate, ProductUpdate, ProductOut, TaxonomyRef
from app.services.audit import log_event
from app.services.effective_lines import effective_lines
from app.services.permissions import has_permission, require_permission

router = APIRouter()


def _enrich(db: Session, products: list[Product]) -> list[ProductOut]:
    """Attach the linked catalog formula's code/name and the product's place in
    the supply taxonomy (batch, no N+1).

    The taxonomy comes from `effective_lines()` (design §2.8), never from
    columns on the product: a catalogue product sits where its template sits.
    Call it before the request commits; it reads the product rows.
    """
    template_ids = [p.formula_template_id for p in products if p.formula_template_id]
    tmap = {
        t.id: (t.code, t.name)
        for t in db.query(FormulaTemplate).filter(FormulaTemplate.id.in_(template_ids)).all()
    } if template_ids else {}

    eff = effective_lines(db, [p.id for p in products])
    line_ids = {e.product_line_id for e in eff.values() if e.product_line_id is not None}
    sub_ids = {e.subfamily_id for e in eff.values() if e.subfamily_id is not None}
    family_ids = {e.family_id for e in eff.values() if e.family_id is not None}
    line_names = dict(db.query(ProductLine.id, ProductLine.name)
                      .filter(ProductLine.id.in_(line_ids)).all()) if line_ids else {}
    sub_names = dict(db.query(Subfamily.id, Subfamily.name)
                     .filter(Subfamily.id.in_(sub_ids)).all()) if sub_ids else {}
    family_names = dict(db.query(ChemicalFamily.id, ChemicalFamily.name)
                        .filter(ChemicalFamily.id.in_(family_ids)).all()) if family_ids else {}

    out = []
    for p in products:
        o = ProductOut.model_validate(p)
        if p.formula_template_id in tmap:
            o.formula_template_code, o.formula_template_name = tmap[p.formula_template_id]
        e = eff.get(p.id)
        if e is not None:
            if e.family_id is not None:
                o.family = TaxonomyRef(id=e.family_id, name=family_names.get(e.family_id))
            # An unnamed sub-family keeps its id; its name stays null.
            if e.subfamily_id is not None:
                o.subfamily = TaxonomyRef(id=e.subfamily_id, name=sub_names.get(e.subfamily_id))
            if e.product_line_id is not None:
                o.product_line = TaxonomyRef(id=e.product_line_id,
                                             name=line_names.get(e.product_line_id))
            o.taxonomy_source = e.source if e.source != "none" else None
        out.append(o)
    return out


def _validate_template_link(db: Session, team_id: uuid.UUID, template_id: uuid.UUID) -> None:
    """A product may link a platform template or one owned by its own team."""
    t = db.query(FormulaTemplate).filter(FormulaTemplate.id == template_id).first()
    if not t or (t.team_id is not None and t.team_id != team_id):
        raise HTTPException(status_code=400, detail="Unknown formula template")


def _validate_line(db: Session, line_id: int) -> None:
    """A manual line must be a current (not retired) product line."""
    ok = db.query(ProductLine.id).filter(ProductLine.id == line_id,
                                         ProductLine.retired_at.is_(None)).first()
    if ok is None:
        raise HTTPException(status_code=400, detail="Unknown product line")


def _template_gives_line(db: Session, template_id: uuid.UUID | None) -> bool:
    """The linked template (or, for a team fork, its origin) sits on a line."""
    if template_id is None:
        return False
    t = db.query(FormulaTemplate.product_line_id, FormulaTemplate.origin_id).filter(
        FormulaTemplate.id == template_id).first()
    if t is None:
        return False
    if t.product_line_id is not None:
        return True
    if t.origin_id is None:
        return False
    origin = db.query(FormulaTemplate.product_line_id).filter(
        FormulaTemplate.id == t.origin_id).first()
    return origin is not None and origin.product_line_id is not None


# ── My products / My suppliers: the team's supply lines as one working list ──
#
# One read feeds both lists (/portfolio and /suppliers), so a supplier's total
# on one page is the sum of its lines on the other. Nothing is computed twice:
#   - should-cost now, last price paid, gap and the threshold flags come from
#     the portfolio summary (routers/portfolio._portfolio_summary);
#   - the Library page (pid → card), product line and yearly spend come from
#     the strategy engine (services/strategy.TeamContext);
#   - the catalogue producer behind a team supplier is
#     supplier_trust.team_producer_map, and whether that producer makes this
#     chemical is the Library snapshot's maker links.
#
# The two money figures: "€ a year at today's gap" is the summary's per_year
# (the per-unit gap × the volume of the last four quarters with a volume), and
# Spend is the strategy engine's yearly spend over the same quarters, each
# quarter's price × that quarter's volume (product_home.year_window). A line
# with no volume has no yearly figure ("—"), never a filled-in one.
#
# Each line also carries its one next step (product_home.next_step), the same
# key its product page header shows.

HISTORY_QUARTERS = 8


def _period_label(y: int | None, q: int | None) -> str | None:
    return f"Q{q}-{str(y)[-2:]}" if y and q else None


def team_supply_lines(db: Session, team_id: uuid.UUID, *, history: bool = False,
                      supplier_numbers: bool = False, can_act: bool = True) -> dict:
    """Every team product with its supply lines (one per cost model).

    A line's `status` is the portfolio summary's (routers.portfolio.line_status):
    one "needs an answer" rule for every page, so an Agreed line is never
    "above" here. Agreed lines carry their recorded `outcome`. A line's
    `next_step` is product_home.next_step's; `can_act` is whether the reader
    may record prices and outcomes (cost_models.edit and prices.edit), as the
    product page asks it.

    With `supplier_numbers`, also returns per supplier the money-weighted gap
    over Spend's year, the last four quarters with a volume (services.strategy
    TeamContext.numbers_for, the figure "Where we stand" shows).

    Pure read; call it inside `index_lookup_cache()` and before the request
    commits (RLS context is transaction-local)."""
    from collections import Counter, defaultdict

    from app.models.actual_volume import ActualVolume
    from app.models.chemical_family import ChemicalFamily as _Family
    from app.routers.portfolio import _portfolio_summary
    from app.services.costing_engine import quantity_in_product_unit, should_cost_for_period
    from app.services.catalog_visibility import EVIDENCE_LABEL_TEXT
    from app.services.intel_reference import get_snapshot
    from app.services.journey_home_price import agreed_outcome
    from app.services.product_home import next_step, year_window
    from app.services.strategy import TeamContext
    from app.services.supplier_trust import team_producer_map
    from app.services.thresholds import effective_threshold

    ctx = TeamContext(db, team_id)
    spend = ctx.spend()
    summary = _portfolio_summary(db, team_id, ctx.currency)
    by_cm = {m.cost_model_id: m for m in summary.models}
    threshold = effective_threshold(db, team_id)
    producers = team_producer_map(db, team_id)
    snap = get_snapshot(db)

    cms = {cm.id: (cm, tp) for tp in ctx.portfolio for cm in tp.cost_models}
    volumes: dict = defaultdict(dict)
    if cms:
        for cm_id, y, q, vol, unit in db.query(
            ActualVolume.cost_model_id, ActualVolume.year, ActualVolume.quarter,
            ActualVolume.volume, ActualVolume.unit,
        ).filter(ActualVolume.cost_model_id.in_(list(cms))):
            volumes[cm_id][(y, q)] = (float(vol), unit)

    family_ids = {tp.family_id for tp in ctx.portfolio if tp.family_id is not None}
    family_names = dict(db.query(_Family.id, _Family.name).filter(
        _Family.id.in_(family_ids)).all()) if family_ids else {}

    def maker_evidence(producer_id, pid):
        """How the Library knows this producer makes this chemical, or None."""
        if not producer_id or not pid:
            return None
        card = snap.card_of.get(pid)
        codes = set(snap.behind_card.get(card, [])) if card else set()
        codes.add(pid)
        rank = {"verified": 0, "not_audited": 1, "weak": 2, "family_only": 3,
                "distributor": 4, "not_counted": 5}
        found = [lk.evidence_label for lk in snap.links_by_producer.get(producer_id, [])
                 if lk.code in codes]
        if not found:
            return None
        best = min(found, key=lambda e: rank.get(e, 9))
        return {"code": best, "label": EVIDENCE_LABEL_TEXT.get(best, best)}

    def status_of(m) -> str:
        # The summary row carries the one rule's answer (line_status).
        if m is None:
            return "no_model"
        return m.status or "no_price"

    as_of_counter: Counter = Counter()
    products_out = []
    for tp in ctx.portfolio:
        card = snap.card_of.get(tp.pid) if tp.pid else None
        lines = []
        for cm in tp.cost_models:
            m = by_cm.get(cm.id)
            ms = spend.get(cm.id)
            gap = m.gap if m else None
            # One money figure (C6): the summary's per_year (today's gap × the
            # last four quarters with a volume), the number the J1 home, My
            # products and the product page show, over its own volume. Without
            # a summary row (no formula yet), the same quarters are counted here.
            if m and m.volume_4q is not None:
                vol_4q, has_vol = m.volume_4q, True
            else:
                qty = {k: quantity_in_product_unit(v[0], v[1], tp.product.unit)
                       for k, v in volumes[cm.id].items()}
                window = year_window(qty)
                vol_4q, has_vol = sum(qty[p] for p in window), bool(window)
            if m and m.per_year is not None:
                money = m.per_year
            else:
                money = gap * vol_4q if (gap is not None and has_vol) else None
            producer_id = producers.get(cm.supplier_id) if cm.supplier_id else None
            if m and m.latest_actual_year:
                as_of_counter[(m.latest_actual_year, m.latest_actual_quarter)] += 1
            row = {
                "cost_model_id": str(cm.id),
                "supplier_id": cm.supplier_id,
                "supplier_name": cm.supplier.name if cm.supplier else None,
                "producer_id": str(producer_id) if producer_id else None,
                "maker_evidence": maker_evidence(producer_id, tp.pid),
                "destination": cm.destination_country or cm.destination_region,
                "region": cm.region,
                "incoterm": cm.incoterm,
                "currency": cm.currency,
                "unit": tp.product.unit,
                "should_cost": m.current_should_cost if m else None,
                "should_cost_period": _period_label(m.as_of_year, m.as_of_quarter) if m else None,
                "last_price": m.latest_actual_price if m else None,
                "last_price_period": _period_label(m.latest_actual_year, m.latest_actual_quarter) if m else None,
                "gap": gap,
                "gap_pct": m.gap_pct if m else None,
                "volume_4q": round(vol_4q, 1) if has_vol else None,
                "money_per_year": round(money, 2) if money is not None else None,
                # Yearly spend in the team's reporting currency (strategy rule).
                "spend_per_year": round(ms.value, 2) if (ms and ms.has_volume) else None,
                "status": status_of(m) if m else "no_formula",
                "negotiation_state": cm.negotiation_state or "none",
                # The product page header's next step for this line (one rule).
                "next_step": next_step(
                    negotiation_state=cm.negotiation_state, has_price=bool(ms and ms.prices),
                    past_threshold=bool(m and m.flag_price_drift), gap=gap, can_act=can_act),
                # What an Agreed line settled at (the product home's outcome).
                "outcome": agreed_outcome(db, cm) if cm.negotiation_state == "agreed" else None,
            }
            if history and m:
                hist = []
                for (y, q) in sorted(ms.prices if ms else {})[-HISTORY_QUARTERS:]:
                    sc = should_cost_for_period(db, cm, y, q)
                    hist.append({"period": _period_label(y, q), "price": ms.prices[(y, q)],
                                 "should_cost": round(sc, 4) if sc else None})
                row["history"] = hist
            lines.append(row)
        lines.sort(key=lambda r: (-(r["money_per_year"] or 0), -(r["gap_pct"] or -1e9)))
        above = [r for r in lines if (r["money_per_year"] or 0) > 0]
        ccys = {r["currency"] for r in lines}
        products_out.append({
            "product_id": str(tp.product.id),
            "name": tp.product.name,
            "reference": tp.product.formula,
            "unit": tp.product.unit,
            "family": {"id": tp.family_id, "name": family_names.get(tp.family_id)} if tp.family_id else None,
            "line_name": tp.line_name,
            "library_pid": card,
            "library_name": tp.template.name if (tp.template and card) else None,
            "currency": next(iter(ccys)) if len(ccys) == 1 else None,
            # Money only adds up within one currency.
            "money_per_year": round(sum(r["money_per_year"] for r in above), 2)
            if (above and len(ccys) == 1) else None,
            "spend_per_year": round(sum(r["spend_per_year"] or 0 for r in lines), 2)
            if any(r["spend_per_year"] for r in lines) else None,
            "worst_status": next((s for s in ("above", "watch", "agreed", "no_price", "on_target", "below",
                                              "no_formula")
                                  if any(r["status"] == s for r in lines)), "no_model"),
            "lines": lines,
        })
    products_out.sort(key=lambda p: (-(p["money_per_year"] or 0), p["name"].lower()))

    all_lines = [r for p in products_out for r in p["lines"]]
    same_ccy = {r["currency"] for r in all_lines} <= {ctx.currency}
    as_of = as_of_counter.most_common(1)[0][0] if as_of_counter else None

    by_supplier_gap = None
    if supplier_numbers:
        pairs = [(tp, cm) for tp in ctx.portfolio for cm in tp.cost_models if cm.supplier_id is not None]
        by_supplier_gap = {}
        for sid in {cm.supplier_id for _tp, cm in pairs}:
            n = ctx.numbers_for([(tp, cm) for tp, cm in pairs if cm.supplier_id == sid])
            by_supplier_gap[sid] = {"gap_pct": n["gap_pct"], "above_per_year": n["above_per_year"]}

    return {
        "currency": ctx.currency,
        "latest_priced_quarter": _period_label(*as_of) if as_of else None,
        "threshold": {"value": threshold.value, "is_pct": threshold.is_pct},
        "illustrative": ctx.illustrative,
        "totals": {
            "products": len(products_out),
            "lines": len(all_lines),
            "lines_above": sum(1 for r in all_lines if r["status"] == "above"),
            "lines_watch": sum(1 for r in all_lines if r["status"] == "watch"),
            "lines_agreed": sum(1 for r in all_lines if r["status"] == "agreed"),
            # Summed only when every line is in the reporting currency.
            "money_per_year": round(sum(r["money_per_year"] for r in all_lines
                                        if (r["money_per_year"] or 0) > 0), 2) if same_ccy else None,
            "spend_per_year": round(sum(r["spend_per_year"] or 0 for r in all_lines), 2),
            "mixed_currencies": not same_ccy,
        },
        "products": products_out,
        **({"supplier_gaps": by_supplier_gap} if by_supplier_gap is not None else {}),
    }


@router.get("/working-list")
def working_list(
    team_id: uuid.UUID,
    history: bool = False,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """My products: every product with its supplier lines, live should-cost,
    last price paid, gap, money per year and status (see team_supply_lines).
    Registered before `/{product_id}` so the literal path is not read as a UUID."""
    from app.services.data_resolver import index_lookup_cache

    require_permission(db, current_user, team_id, "costing.view")
    can_act = (has_permission(db, current_user, team_id, "cost_models.edit")
               and has_permission(db, current_user, team_id, "prices.edit"))
    with index_lookup_cache():
        out = team_supply_lines(db, team_id, history=history, can_act=can_act)
    out["can_edit_products"] = has_permission(db, current_user, team_id, "products.edit")
    return out


@router.get("/", response_model=list[ProductOut])
def list_products(
    team_id: uuid.UUID,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    require_permission(db, current_user, team_id, "products.view")
    return _enrich(db, db.query(Product).filter(Product.team_id == team_id).all())


@router.post("/", response_model=ProductOut, status_code=201)
def create_product(
    team_id: uuid.UUID,
    data: ProductCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    require_permission(db, current_user, team_id, "products.edit")
    if data.formula_template_id:
        _validate_template_link(db, team_id, data.formula_template_id)
    line_id = data.product_line_id
    if line_id is not None:
        _validate_line(db, line_id)
        # The manual line is for custom products only: a template that gives
        # a line wins, so the stored one would only drift from it.
        if _template_gives_line(db, data.formula_template_id):
            line_id = None
    product = Product(
        team_id=team_id,
        created_by=current_user.id,
        name=data.name,
        formula=data.formula,
        active_content=data.active_content,
        unit=data.unit,
        product_line_id=line_id,
        formula_template_id=data.formula_template_id,
        custom_attributes=data.custom_attributes,
    )
    db.add(product)
    # Flush first so Python-side defaults (id, created_at, updated_at) are applied
    # and product.id is populated before we pass it to log_event.
    db.flush()
    log_event(db, team_id, current_user.id, "create", "product", str(product.id),
              new_value={"name": data.name, "formula": data.formula, "unit": data.unit})
    # The response is built before commit, in the request's transaction. A
    # post-commit read would open a new transaction whose RLS context
    # (app.current_user_id) may not be set; expunging keeps the in-memory
    # values from being expired by the commit.
    out = _enrich(db, [product])[0]
    db.expunge(product)
    db.commit()
    return out


@router.get("/{product_id}", response_model=ProductOut)
def get_product(
    product_id: uuid.UUID,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    product = db.query(Product).filter(Product.id == product_id).first()
    if not product:
        raise HTTPException(status_code=404, detail="Product not found")
    require_permission(db, current_user, product.team_id, "products.view")
    return _enrich(db, [product])[0]


@router.put("/{product_id}", response_model=ProductOut)
def update_product(
    product_id: uuid.UUID,
    data: ProductUpdate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    product = db.query(Product).filter(Product.id == product_id).first()
    if not product:
        raise HTTPException(status_code=404, detail="Product not found")
    require_permission(db, current_user, product.team_id, "products.edit")

    prev = {"name": product.name, "formula": product.formula, "unit": product.unit}
    for field in ["name", "formula", "active_content", "unit", "custom_attributes"]:
        val = getattr(data, field, None)
        if val is not None:
            setattr(product, field, val)
    # Explicit-null unlinks the catalog formula; absent leaves it untouched.
    if "formula_template_id" in data.model_fields_set:
        if data.formula_template_id:
            _validate_template_link(db, product.team_id, data.formula_template_id)
        product.formula_template_id = data.formula_template_id
    # Same rule for the manual line.
    if "product_line_id" in data.model_fields_set:
        if data.product_line_id is not None:
            _validate_line(db, data.product_line_id)
        product.product_line_id = data.product_line_id
    # A linked template that gives a line wins over a manual one.
    if product.product_line_id is not None and _template_gives_line(db, product.formula_template_id):
        product.product_line_id = None

    log_event(db, product.team_id, current_user.id, "update", "product", str(product.id),
              previous_value=prev, new_value={"name": product.name, "formula": product.formula, "unit": product.unit})
    db.flush()
    out = _enrich(db, [product])[0]
    db.expunge(product)
    db.commit()
    return out


@router.delete("/{product_id}")
def delete_product(
    product_id: uuid.UUID,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    product = db.query(Product).filter(Product.id == product_id).first()
    if not product:
        raise HTTPException(status_code=404, detail="Product not found")
    require_permission(db, current_user, product.team_id, "products.delete")
    log_event(db, product.team_id, current_user.id, "delete", "product", str(product.id),
              previous_value={"name": product.name})
    db.delete(product)
    db.commit()
    return {"status": "deleted"}
