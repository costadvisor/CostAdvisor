import uuid
from datetime import datetime
from pydantic import BaseModel


class ShouldCostRequest(BaseModel):
    cost_model_id: uuid.UUID
    target_year: int | None = None
    target_quarter: int | None = None
    display_currency: str | None = None
    display_unit: str | None = None
    normalize_to_incoterm: str | None = None


class ShouldCostResult(BaseModel):
    should_cost: float
    cost_before_margin: float
    margin_amount: float
    rm_cost: float
    ovc_cost: float
    per_active_unit: float | None
    currency: str
    unit: str
    incoterm: str | None = None
    normalized_to_incoterm: str | None = None
    # Scrum 28b — a component that should be index-linked but isn't (broken
    # name match, or a tracking-mode link that fell back to its last-known
    # snapshot) surfaces here instead of silently riding flat at ratio 1.0.
    data_gaps: list["DataGap"] = []


# ── Should-cost breakdown (Scrum 17 — inspectable numbers) ─────────────────────

class ComponentBreakdown(BaseModel):
    label: str
    commodity_id: int | None
    commodity_name: str | None
    weight_pct: float          # component weight, as a percent (0-100)
    base_value: float | None   # index value at the formula's base period
    current_value: float | None  # index value at the target period
    ratio: float               # current_value / base_value, or 1.0 if riding flat
    contribution: float        # comp_base * weight * ratio — sums exactly to cost_before_margin
    source: str | None         # "composite"|"fixed"|"team_override"|"scraped_*"|None
    base_period: str           # e.g. "Q1 2024"
    current_period: str
    has_data: bool             # False if either base_value or current_value is missing
    # Scrum 28b — provenance, mirrors GET /formulas/{id}/resolve's per-line
    # shape exactly (populated from the live catalog recipe in tracking mode,
    # from the frozen snapshot in pinned mode). None for hand-built lines.
    component_type: str | None = None       # "index" | "fixed" | None
    depth: int | None = None
    via_template_id: uuid.UUID | None = None
    via_template_name: str | None = None
    line_region: str | None = None
    is_proxy: bool | None = None
    # Scrum 27 — which nested cost model this line came through, if any. A
    # brief that flattened a sub-model into an anonymous line would hide the
    # very structure the feature exists to show.
    via_cost_model_id: uuid.UUID | None = None
    via_cost_model_name: str | None = None


class ShouldCostBreakdown(BaseModel):
    should_cost: float
    cost_before_margin: float
    margin_amount: float
    margin_type: str
    components: list[ComponentBreakdown]
    data_gaps: list["DataGap"]
    incoterm_adjustment: float | None = None   # should_cost(after) - should_cost(before normalization)
    fx_rate_used: float | None = None          # target_ccy per 1 unit of model currency, if display_currency requested
    unit_factor_used: float | None = None      # conversion factor applied, if display_unit requested
    currency: str
    unit: str
    incoterm: str | None = None
    normalized_to_incoterm: str | None = None


# ── Forward should-cost (Scrum 70 Part 2) ──────────────────────────────────

class ForwardShouldCostResult(BaseModel):
    """A should-cost evaluated `horizon_quarters` ahead of today, using Scrum 70
    Part 1's projected index values instead of scraped ones. `insufficient=True`
    means no forecast should-cost was produced — never a fabricated number."""
    insufficient: bool
    forecast_should_cost: float | None = None
    forecast_vintage: datetime | None = None
    forecast_method: str | None = None
    horizon_year: int
    horizon_quarter: int
    data_gaps: list["DataGap"] = []


class EvolutionRequest(BaseModel):
    cost_model_id: uuid.UUID
    reference_year: int | None = None
    reference_quarter: int | None = None
    from_year: int | None = None
    from_quarter: int | None = None
    to_year: int | None = None
    to_quarter: int | None = None
    granularity: str = "quarterly"  # 'quarterly' or 'monthly'
    formula_mode: str = "active"  # 'active' or 'versioned'
    display_currency: str | None = None
    display_unit: str | None = None
    normalize_to_incoterm: str | None = None


class EvolutionPeriod(BaseModel):
    period: str  # 'Q1-23' or 'Jan-24'
    year: int
    quarter: int
    month: int | None = None  # set for monthly granularity
    theoretical: float
    actual: float | None
    gap: float | None
    gap_pct: float | None
    component_costs: dict[str, float] | None = None  # label -> cost for that period


class ComponentInfo(BaseModel):
    label: str
    commodity_name: str | None


class DataGap(BaseModel):
    component_label: str
    period: str  # e.g. 'Q1-23'
    reason: str  # e.g. 'no index value found'


class EvolutionResult(BaseModel):
    product_name: str
    supplier_name: str | None
    reference_cost: float
    region: str
    currency: str
    unit: str
    incoterm: str | None = None
    named_place: str | None = None
    normalized_to_incoterm: str | None = None
    periods: list[EvolutionPeriod]
    components: list[ComponentInfo] = []
    available_from_year: int | None = None
    available_from_quarter: int | None = None
    available_to_year: int | None = None
    available_to_quarter: int | None = None
    data_gaps: list[DataGap] = []


class SqueezeRequest(BaseModel):
    cost_model_id: uuid.UUID
    reference_year: int | None = None
    reference_quarter: int | None = None
    from_year: int | None = None
    from_quarter: int | None = None
    to_year: int | None = None
    to_quarter: int | None = None
    granularity: str = "quarterly"
    include_margin: bool = True
    volume_projection: str = "flat"  # 'flat' or 'seasonal'
    display_currency: str | None = None
    display_unit: str | None = None


class SqueezePeriod(BaseModel):
    period: str
    year: int
    quarter: int
    month: int | None = None
    theoretical: float
    actual: float | None
    gap: float | None
    gap_pct: float | None
    volume: float | None
    volume_projected: bool = False
    impact: float | None  # gap * volume
    cumulative_impact: float


class SqueezeResult(BaseModel):
    product_name: str
    supplier_name: str | None
    reference_cost: float
    region: str
    currency: str
    unit: str
    periods: list[SqueezePeriod]
    cumulative_impact: float
    total_volume: float


class BriefRequest(BaseModel):
    cost_model_id: uuid.UUID
    from_year: int | None = None
    from_quarter: int | None = None
    to_year: int | None = None
    to_quarter: int | None = None
    display_currency: str | None = None
    display_unit: str | None = None


class TalkingPoint(BaseModel):
    """One Library negotiation pointer for an index (index dossier). Licensed
    content: served for display, never stored or copied elsewhere."""
    title: str
    body: str | None = None


class BriefDriver(BaseModel):
    component_label: str
    index_name: str | None
    index_change_pct: float
    contribution_to_gap: float
    component_cost: float  # absolute cost contribution to theoretical price
    direction: str  # 'up', 'down', 'flat'
    # Journeys build: the index itself, so a cost line can open its Library
    # page (/index-library?index=<commodity_id>&region=<region>) and carry the
    # Library's talking points for it. Defaults keep older callers valid.
    commodity_id: int | None = None
    region: str | None = None
    is_proxy: bool | None = None
    # The index move over the window of the rise (the year before the as-of
    # quarter), beside the since-base move above. A supplier argues about the
    # recent year, not about the formula's base quarter.
    window_change_pct: float | None = None
    talking_points: list[TalkingPoint] = []


class OtherSupplierPrice(BaseModel):
    """The team's own price from another supplier of the same product: the
    buyer's alternative, in the brief's currency and unit."""
    cost_model_id: uuid.UUID
    supplier_name: str | None = None
    destination_country: str | None = None
    incoterm: str | None = None
    price: float
    period_label: str
    should_cost: float | None = None
    gap_pct: float | None = None


class RelatedAction(BaseModel):
    """An open Strategy action that names this cost model or its supplier."""
    id: uuid.UUID
    title: str
    status: str
    due_date: str | None = None
    overdue: bool = False
    playbook_slug: str | None = None


class MakerLead(BaseModel):
    """A Library maker of the product that the team does not buy from yet
    ("could supply"): verified evidence, serving the line's region. The same
    list the product home shows. A lead, never a price."""
    name: str
    producer_id: str | None = None
    evidence: str | None = None
    hq: str | None = None


class CounterRange(BaseModel):
    """The recommended counter, every bound a named number: open at the lower
    of the should-cost and last year's price moved by its costs (never under
    the floor), settle at the should-cost, and go no higher than the best
    alternative the team already pays (or the should-cost when there is none).
    """
    open: float
    target: float
    ceiling: float
    open_basis: str      # 'fair_rise' | 'should_cost' | 'floor'
    ceiling_basis: str   # 'alternative' | 'should_cost'
    ceiling_supplier: str | None = None


class BriefResult(BaseModel):
    product_name: str
    supplier_name: str | None
    destination_country: str | None
    currency: str
    unit: str
    current_should_cost: float
    # Cost before margin, at the current period — a defensible negotiating
    # floor distinct from should-cost (which already bakes in an assumed
    # acceptable margin). Null only when there's no formula to compute from.
    current_floor: float | None = None
    current_actual_price: float | None
    gap: float | None
    gap_pct: float | None
    total_impact: float | None
    volumes_missing: bool = False
    # The chart window ("Q3-24 to Q2-26"); a single figure is as of its last
    # quarter (as_of_*), which is what a sentence about one number should name.
    period_label: str
    as_of_label: str = ""
    as_of_year: int | None = None
    as_of_quarter: int | None = None
    # The formula's base quarter: drivers' index change and
    # contribution_to_gap are measured from here (should-cost movement since
    # the base, not a split of the supplier gap).
    base_period_label: str = ""
    evolution: list[EvolutionPeriod]
    narrative: str
    drivers: list[BriefDriver]
    data_gaps: list[DataGap] = []
    # ── Journeys build: the brief as "the answer" ──
    cost_model_id: uuid.UUID | None = None
    product_id: uuid.UUID | None = None
    supplier_id: int | None = None
    region: str | None = None
    incoterm: str | None = None
    negotiation_state: str | None = None
    # 'ai' when the language model wrote the summary, 'rules' when the
    # rule-based fallback did. The page labels it from this, never guesses.
    narrative_source: str = "rules"
    # The window of the rise: the year before the as-of quarter.
    rise_from_label: str | None = None
    rise_from_year: int | None = None
    rise_from_quarter: int | None = None
    price_then: float | None = None
    should_cost_then: float | None = None
    price_change_pct: float | None = None
    should_cost_change_pct: float | None = None
    # Last year's price moved by what its costs did: the rise the costs justify.
    fair_price_now: float | None = None
    # One money headline: today's gap x the last four quarters' volume.
    volume_last_4q: float | None = None
    annual_cost_now: float | None = None
    counter: CounterRange | None = None
    other_suppliers: list[OtherSupplierPrice] = []
    related_actions: list[RelatedAction] = []
    # The catalogue product this line stands for (/intelligence/products/<pid>).
    catalogue_pid: str | None = None
    catalogue_name: str | None = None
    # Its Library makers the team does not buy from yet, as on the product home.
    could_supply: list[MakerLead] = []
    # True only when the price compared is an ask the supplier quoted. The
    # price is the last price paid (actual_prices); no ask is stored yet, so
    # the pages say "you pay", never "their ask".
    price_is_ask: bool = False


# ── Price Change Analysis ─────────────────────────────────────

class PriceChangeRequest(BaseModel):
    cost_model_id: uuid.UUID
    from_year: int
    from_quarter: int
    to_year: int
    to_quarter: int


class PriceChangeComponent(BaseModel):
    label: str
    index_name: str | None
    weight: float
    index_start: float | None
    index_end: float | None
    index_change_pct: float
    contribution_pct: float  # weight * index_change_pct


class PriceChangeResult(BaseModel):
    product_name: str
    supplier_name: str | None
    currency: str
    unit: str
    base_price: float
    from_label: str
    to_label: str
    fair_change_pct: float
    fair_new_price: float
    margin_weight: float
    components: list[PriceChangeComponent]
