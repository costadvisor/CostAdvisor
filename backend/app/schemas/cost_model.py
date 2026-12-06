import uuid
from datetime import datetime
from typing import Literal
from pydantic import BaseModel, field_validator, computed_field, model_validator

from app.constants.incoterms import (
    is_valid as incoterm_is_valid,
    normalize as incoterm_normalize,
    COST_BUCKETS,
)


def _validate_incoterm(v: str | None) -> str | None:
    v = incoterm_normalize(v)
    if v is None:
        return None
    if not incoterm_is_valid(v, allow_deprecated=True):
        raise ValueError(f"Unknown Incoterm code: {v}")
    return v


class LandedCostAdjustment(BaseModel):
    """One bucket value: flat (per unit, in price currency) or pct (of price)."""
    type: Literal["flat", "pct"]
    value: float

    @field_validator("value")
    @classmethod
    def non_negative(cls, v):
        if v < 0:
            raise ValueError("Adjustment value must be non-negative")
        return v


def _validate_adjustments(v: dict | None) -> dict | None:
    if v is None:
        return None
    out = {}
    for bucket, payload in v.items():
        if bucket not in COST_BUCKETS:
            raise ValueError(f"Unknown cost bucket: {bucket}")
        if payload is None:
            continue
        # Coerce through the typed model so downstream code can rely on shape.
        out[bucket] = LandedCostAdjustment.model_validate(payload).model_dump()
    return out or None


# formula_components.label is VARCHAR(64) (models/cost_model.py). Catalogue
# recipe lines run longer (sodium aluminate, food-grade caustic soda: up to 78
# characters), and a longer label 500'd the save on every client: the guided
# start, Track it and the builder. The API shortens it once, here, so no client
# has to; widening the column is a later migration.
LABEL_MAX = 64


def _dedupe_labels(components) -> None:
    """Make every label unique within one formula, in place: a repeat becomes
    'Name (2)', 'Name (3)', cut so it still fits LABEL_MAX. Two lines can share
    a name after shortening, and the price-rise home and the call prep key the
    lines by label, so a repeat would merge two lines into one."""
    seen: set[str] = set()
    for comp in components:
        label = comp.label
        if label in seen:
            n = 2
            while True:
                suffix = f" ({n})"
                candidate = label[:LABEL_MAX - len(suffix)].rstrip() + suffix
                if candidate not in seen:
                    break
                n += 1
            comp.label = candidate
        seen.add(comp.label)


class FormulaComponentItem(BaseModel):
    label: str
    commodity_name: str | None = None  # fallback: resolved to commodity_id on backend
    # Explicit id, when the caller already resolved one (e.g. via GET
    # /formulas/{id}/resolve) — takes priority over commodity_name, closing
    # the exact-case-sensitive-name-match fragility at the root (Scrum 28b).
    commodity_id: int | None = None
    weight: float
    # "index" | "fixed" | "model" | None — server infers from whichever intent
    # signal is present when not supplied (see cost_models.py), so existing
    # callers that never send this keep behaving exactly as before.
    component_type: Literal['index', 'fixed', 'model'] | None = None
    # Scrum 27 — this line IS another cost model. Its lines fold into this one
    # with their weights multiplied; the child's own base price is not used.
    child_cost_model_id: uuid.UUID | None = None
    depth: int | None = None
    via_template_id: uuid.UUID | None = None
    line_region: str | None = None
    is_proxy: bool | None = None

    @field_validator("label", mode="before")
    @classmethod
    def fit_label(cls, v):
        # Shortened, never refused: a 422 would block the journey as surely as
        # the 500 did. A cut name ends in an ellipsis, so the page shows it was
        # shortened. Only strings are touched; anything else fails as before.
        if isinstance(v, str):
            v = v.strip()
            if len(v) > LABEL_MAX:
                v = v[:LABEL_MAX - 1].rstrip() + "\u2026"
        return v


class FormulaVersionCreate(BaseModel):
    formula_type: Literal['simple', 'advanced'] = 'simple'
    base_price: float
    base_year: int
    base_quarter: int
    margin_type: str = "pct"  # 'pct', 'fixed', 'unknown'
    margin_value: float | None = None
    incoterm: str | None = None
    named_place: str | None = None
    landed_cost_adjustments: dict | None = None
    components: list[FormulaComponentItem] = []
    # Advanced mode fields
    expression: str | None = None
    variables: dict | None = None
    notes: str | None = None
    # Scrum 28b — which catalog combo this version was priced from, and
    # whether it's frozen ("pinned") or recomputed live from the catalog
    # recipe on every evaluation ("tracking"). Both None = not catalog-linked,
    # today's exact behavior (advanced-mode formulas always leave both None —
    # tracking/pinned only applies to weighted recipes).
    source_coverage_id: uuid.UUID | None = None
    link_mode: Literal['pinned', 'tracking'] | None = None

    @field_validator("base_price")
    @classmethod
    def base_price_positive(cls, v):
        if v <= 0:
            raise ValueError("Base price must be positive")
        return v

    @model_validator(mode='after')
    def validate_formula_fields(self):
        if self.formula_type == 'simple' and not self.components:
            raise ValueError("At least one formula component is required for simple mode")
        if self.formula_type == 'advanced' and not self.expression:
            raise ValueError("An expression is required for advanced formula mode")
        if (self.source_coverage_id is None) != (self.link_mode is None):
            raise ValueError("source_coverage_id and link_mode must be set together, or not at all")
        return self

    @model_validator(mode='after')
    def unique_labels(self):
        # The one payload that carries components: create (as `formula`) and
        # renegotiate (new quarter or update in place) both pass through here.
        _dedupe_labels(self.components)
        return self

    @field_validator("margin_type")
    @classmethod
    def valid_margin_type(cls, v):
        if v not in ("pct", "fixed", "unknown"):
            raise ValueError("margin_type must be 'pct', 'fixed', or 'unknown'")
        return v

    @field_validator("incoterm")
    @classmethod
    def valid_incoterm(cls, v):
        return _validate_incoterm(v)

    @field_validator("landed_cost_adjustments")
    @classmethod
    def valid_adjustments(cls, v):
        return _validate_adjustments(v)


class CostModelCreate(BaseModel):
    product_id: uuid.UUID
    supplier_id: int | None = None
    destination_country: str | None = None
    destination_region: str | None = None
    region: str = "Europe"
    currency: str = "USD"
    incoterm: str | None = None
    formula: FormulaVersionCreate

    @field_validator("incoterm")
    @classmethod
    def valid_incoterm(cls, v):
        return _validate_incoterm(v)


class CostModelUpdate(BaseModel):
    supplier_id: int | None = None
    destination_country: str | None = None
    destination_region: str | None = None
    region: str | None = None
    currency: str | None = None
    incoterm: str | None = None

    @field_validator("incoterm")
    @classmethod
    def valid_incoterm(cls, v):
        return _validate_incoterm(v)


# --- Output schemas ---

class FormulaComponentOut(BaseModel):
    id: int
    label: str
    commodity_id: int | None
    commodity_name: str | None = None
    weight: float
    # Scrum 28b — provenance (None for hand-built/legacy components)
    component_type: str | None = None
    depth: int | None = None
    via_template_id: uuid.UUID | None = None
    via_template_name: str | None = None
    line_region: str | None = None
    is_proxy: bool | None = None

    model_config = {"from_attributes": True}
    # Scrum 27 — the nested cost model this line resolves to, and its product
    # name for display, so a breakdown can say what a sub-model actually is.
    child_cost_model_id: uuid.UUID | None = None
    child_cost_model_name: str | None = None


class FormulaVersionOut(BaseModel):
    id: int
    formula_type: str = 'simple'
    base_price: float
    base_year: int
    base_quarter: int
    margin_type: str
    margin_value: float | None
    incoterm: str | None = None
    named_place: str | None = None
    landed_cost_adjustments: dict | None = None
    expression: str | None = None
    variables: dict | None = None
    notes: str | None
    created_at: datetime
    updated_at: datetime | None = None
    components: list[FormulaComponentOut] = []
    # Scrum 28b — which catalog combo (if any) this version came from, and
    # whether it's frozen or tracking the live recipe. Both None = not
    # catalog-linked (every cost model before this scrum, and every
    # hand-built/advanced-mode one after it).
    source_coverage_id: uuid.UUID | None = None
    link_mode: str | None = None

    @computed_field
    @property
    def quarter_label(self) -> str:
        return f"Q{self.base_quarter}-{self.base_year}"

    model_config = {"from_attributes": True}


class CostModelOut(BaseModel):
    id: uuid.UUID
    team_id: uuid.UUID
    product_id: uuid.UUID
    supplier_id: int | None
    destination_country: str | None
    destination_region: str | None = None
    region: str
    currency: str
    incoterm: str | None = None
    negotiation_state: str = "none"   # Scrum 25 collaboration flag
    created_by: uuid.UUID
    created_at: datetime
    updated_at: datetime
    formula_versions: list[FormulaVersionOut] = []

    # Flattened product info for convenience
    product_name: str | None = None
    product_reference: str | None = None
    product_unit: str | None = None
    product_active_content: float | None = None
    supplier_name: str | None = None
    # The quarter "should-cost today" is priced at on every list, alert and
    # brief (costing_engine.latest_data_quarter). Set on the single-model read
    # and on the list with ?as_of=true, so the product page and the Portfolio
    # grid price at that quarter, not the calendar quarter (the last month
    # carried forward).
    as_of_year: int | None = None
    as_of_quarter: int | None = None
    # What the reader may do with this model, set on the single-model read so
    # the builder can hide Edit for a read-only role instead of failing on save.
    can_edit: bool | None = None

    model_config = {"from_attributes": True}
