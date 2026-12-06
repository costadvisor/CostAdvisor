"""Intelligence catalogue API (design §4.2).

    GET /api/intel/facets
    GET /api/intel/products
    GET /api/intel/products/{pid}
    GET /api/intel/products/{pid}/market
    GET /api/intel/products/{pid}/workspace?team_id=   (journeys build: the team's side)

Read-only platform reference. Shapes: docs/api/intel_catalogue.md.

**Permission.** Any authenticated user: the content is platform reference data
with no team dimension, so there is no `team_id` and no team filter. Nothing
here writes. The one exception is `/workspace`, the Workspace strip on a
chemical's page (J3): it reads the caller's own team, section by section with
the caller's own rights, and answers `team: null` to someone outside the team.

**The grid gets every card.** `GET /products` with no `limit` returns every
card that matches the filters (`total == len(items)`). The page sends no
limit; `limit` / `offset` exist for scripts and are capped at 5,000.

**Filters.** `family_id`, `industry`, `fn`, `supplier` and `region` take
several values by repeating the key: a card passes on any of them, and the
different keys all apply (OR within a key, AND across keys). `/facets` takes
the same filters, and each option's count leaves its own group's filter out,
so it reads "what ticking this gives".

**Search order.** With `q`, `/products` answers most relevant first (exact
name, name starts with it, a name word starts with it, CAS, full name, then
shorter names): the J3 home search and the /start type-ahead read it. The
catalogue grid sends `sort=family` and keeps the family order.

**Status filter.** `status` is a comma list of `live`, `supply_exception`,
`supply_pending`, `not_audited`, or `all`. Absent means every listed card.
The page sends its default (`live,supply_exception`) to both `/facets` and
`/products`, so the sidebar counts and the grid agree.

**Speed.** The catalogue is computed once per data load and held in process
(`services/intel_catalogue.get_catalogue`, warmed at start by
`services/intel_warm.warm`); a request pays one cheap version query plus a
filter. The detail and market pages reuse the same snapshot for recipes and
series and read their editorial blocks and makers per request.
"""
import uuid

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.orm import Session

from app.database import get_db
from app.models.user import User
from app.routers.auth import get_current_user
from app.schemas.intel_catalogue import FacetsOut, MarketOut, ProductDetailOut, ProductListOut
from app.services.intel_catalogue import (
    NotFound, facets, filter_items, get_catalogue, normalize_region, parse_statuses,
    product_detail, product_market, rank_by_relevance,
)

router = APIRouter()

TRENDS = ("up", "flat", "down")
MAX_LIMIT = 5000
STATUS_HELP = ("Comma list of live, supply_exception, supply_pending, not_audited; "
               "or all. Absent = every listed card.")


def _statuses(value: str | None):
    try:
        return parse_statuses(value)
    except ValueError as exc:
        raise HTTPException(422, str(exc))


def card_filters(
    family_id: list[int] | None = Query(None, description="chemical_families.id"),
    subfamily_id: int | None = Query(None, description="subfamilies.id"),
    line_id: int | None = Query(None, description="product_lines.id"),
    industry: list[str] | None = Query(None, description="Industry name (demand tree), exact"),
    fn: list[str] | None = Query(None, description="Function (demand tree), exact"),
    supplier: list[str] | None = Query(None, description="Canonical producer name, exact; counting makers only"),
    q: str | None = Query(None, description="Words (all, any order) of pid, name, full name, line, "
                                            "sub-family, family, CAS or counted maker"),
    has_report: bool | None = Query(None, description="true = the card's product line has a market report"),
    region: list[str] | None = Query(None, description="Drop region code (EU, NA, CN, IN, APAC, MEA, LA, GL)"),
    trend: str | None = Query(None, description="up | flat | down (vs Jan 2023, ±2 points)"),
) -> dict:
    """The card filters /facets and /products share. A list key takes several
    values by repeating it (`region=EU&region=NA`): a card passes on any of
    them. Different keys all apply. A comma list is one literal value."""
    if trend and trend not in TRENDS:
        raise HTTPException(422, f"Invalid trend. Allowed: {list(TRENDS)}")
    return {
        "family_id": family_id, "subfamily_id": subfamily_id, "line_id": line_id,
        "industry": industry, "fn": fn, "supplier": supplier, "q": q, "has_report": has_report,
        "region": [normalize_region(r) for r in region] if region else None, "trend": trend,
    }


@router.get("/facets", response_model=FacetsOut)
def get_facets(
    status: str | None = Query(None, description=STATUS_HELP),
    filters: dict = Depends(card_filters),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Sidebar facets and header counts, under the same filters as /products.
    An option's count is the cards the grid would hold with it ticked (every
    other group's filter applied, its own left out). `counts.listed` and
    `counts.default_view` always cover every listed card; `counts.products`
    the cards in `status`."""
    return facets(get_catalogue(db), _statuses(status), **filters)


@router.get("/products", response_model=ProductListOut)
def list_products(
    status: str | None = Query(None, description=STATUS_HELP),
    filters: dict = Depends(card_filters),
    limit: int | None = Query(None, ge=1, le=MAX_LIMIT,
                              description="Absent = every matching card (the grid sends none)"),
    offset: int = Query(0, ge=0),
    sort: str | None = Query(None, description="With q: absent = most relevant first; "
                                               "`family` = the catalogue order (the grid's groups)"),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """The listed cards: family name, then status (verified first), then name.
    With a search (`q`) the most relevant come first (`rank_by_relevance`),
    which every type-ahead reads; the catalogue grid sends `sort=family` to
    keep its family groups."""
    if sort not in (None, "", "relevance", "family"):
        raise HTTPException(422, "Invalid sort. Allowed: ['relevance', 'family']")
    cat = get_catalogue(db)
    items = filter_items(cat, statuses=_statuses(status), **filters)
    if filters.get("q") and sort != "family":
        items = rank_by_relevance(cat, items, filters["q"])
    page = items[offset:] if limit is None else items[offset:offset + limit]
    return {"total": len(items), "limit": limit, "offset": offset, "items": page}


@router.get("/products/{pid}", response_model=ProductDetailOut)
def get_product(pid: str, db: Session = Depends(get_db),
                current_user: User = Depends(get_current_user)):
    """Header + Product Intelligence tab. Answers for every catalogue card,
    listed or not. A pointer or duplicate PID answers with its target and
    `redirected_from`."""
    try:
        return product_detail(db, get_catalogue(db), pid)
    except NotFound as exc:
        raise HTTPException(404, str(exc))


@router.get("/products/{pid}/market", response_model=MarketOut)
def get_product_market(
    pid: str,
    region: str | None = Query(None, description="Drop region code; default EU, else the first priced region"),
    variant: str | None = Query(None, description="Recipe variant within the region (e.g. treated)"),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Market & Costs tab: monthly should-cost index for every region, the
    forecast (dashed, no cone), components, build-up, dynamics, cycle,
    seasonality, volatility, trust and warnings. Redirects like the detail.
    404 on an unknown product, or a region / variant it is not priced in."""
    try:
        return product_market(db, get_catalogue(db), pid, region=normalize_region(region),
                              variant=variant or None)
    except NotFound as exc:
        raise HTTPException(404, str(exc))


@router.get("/products/{pid}/workspace")
def get_product_workspace(
    pid: str,
    team_id: uuid.UUID = Query(..., description="The caller's active team"),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """The Workspace strip on a chemical's page (journeys build, J3): does the
    team buy it (our products on its recipe, each supplier line with our last
    price and the should-cost), which makers are our suppliers, the team's
    suppliers for the Track-it dialog, and whether this person may track it.
    Each part is read with the caller's own rights; outside the team it
    answers `team: null`."""
    from app.services.journey_home_market import product_workspace
    try:
        return product_workspace(db, current_user, team_id, pid)
    except NotFound as exc:
        raise HTTPException(404, str(exc))
