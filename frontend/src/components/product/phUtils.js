/* Product home helpers (journeys build): formatting and the state words the
 * page shares between its panels. Numbers come from
 * GET /api/portfolio/product-home/:id (backend services/product_home.py). */
import { fmtMoney } from '../../utils/currency';

export const NEG_STATES = [
  { key: 'none', label: 'No flag', short: 'Not flagged', color: 'var(--muted)' },
  { key: 'in_negotiation', label: 'In negotiation', short: 'In negotiation', color: 'var(--accent3)' },
  { key: 'under_review', label: 'Under review', short: 'Under review', color: 'var(--accent4)' },
  { key: 'agreed', label: 'Agreed', short: 'Agreed', color: 'var(--accent)' },
];
export const negState = (key) => NEG_STATES.find((s) => s.key === (key || 'none')) || NEG_STATES[0];

// "about €110k" / "about €8,400": a yearly figure is an estimate, so it reads
// rounded, never to the euro.
export function aboutMoney(v, currency) {
  if (v == null || !Number.isFinite(Number(v))) return '—';
  const n = Math.abs(Number(v));
  const sign = Number(v) < 0 ? '−' : '';
  const sym = fmtMoney(0, currency).replace(/[0-9.,\s]/g, '');
  if (n >= 1e6) return `${sign}${sym}${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)}m`;
  if (n >= 1e4) return `${sign}${sym}${Math.round(n / 1e3)}k`;
  if (n >= 1e3) return `${sign}${sym}${(Math.round(n / 100) * 100).toLocaleString('en-US')}`;
  return `${sign}${sym}${Math.round(n)}`;
}

export const perUnit = (v, currency, unit, opts) => {
  const m = fmtMoney(v, currency, opts);
  return unit && m !== '—' ? `${m}/${unit}` : m;
};

export const signedPct = (v, dp = 1) =>
  (v == null || !Number.isFinite(Number(v)) ? '—' : `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(dp)}%`);

export const fmtQty = (v, unit) => (v == null ? '—'
  : `${Math.round(v).toLocaleString('en-US')}${unit ? ` ${unit}` : ''}`);

export function verdictTone(key) {
  if (key === 'fair') return 'good';
  if (key === 'partly') return 'warn';
  if (key === 'not' || key === 'not_passed') return 'bad';
  return 'muted';
}

// Where the line sits against the team's drift line.
export function gapTone(answer, aboveThreshold) {
  if (answer?.gap == null) return 'muted';
  if (answer.gap <= 0) return 'good';
  return aboveThreshold ? 'bad' : 'warn';
}

export const fmtDate = (iso) => {
  if (!iso) return '';
  const d = new Date(iso);
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
};

/* One index has one page (C5): /indexes/<id>[?region=]. */
export const indexHref = (commodityId, region) =>
  `/indexes/${encodeURIComponent(commodityId)}${region ? `?${new URLSearchParams({ region })}` : ''}`;

export const shiftQuarter = (y, q, n) => {
  const idx = y * 4 + (q - 1) + n;
  return { year: Math.floor(idx / 4), quarter: (idx % 4) + 1 };
};
export const qLab = (y, q) => (y && q ? `Q${q}-${String(y).slice(-2)}` : '—');

/* The full formula version sent back to the renegotiate endpoint with only the
 * starting point changed (moved here unchanged from the product page, so the
 * starting-point editor and the outcome panel send the same thing). The
 * catalogue link and each line's provenance go back as they came, as the
 * builder sends them: leaving them out unlinked a tracking model (its live
 * should-cost moved) and dropped nested cost-model lines. */
export function renegotiatePayload(fv, price, year, quarter) {
  return {
    formula_type: fv.formula_type || 'simple',
    base_price: price,
    base_year: year,
    base_quarter: quarter,
    margin_type: fv.margin_type || 'pct',
    margin_value: fv.margin_value,
    incoterm: fv.incoterm || null,
    named_place: fv.named_place || null,
    landed_cost_adjustments: fv.landed_cost_adjustments || null,
    notes: fv.notes || null,
    source_coverage_id: fv.source_coverage_id || null,
    link_mode: fv.source_coverage_id ? (fv.link_mode || 'pinned') : null,
    ...(fv.formula_type === 'advanced'
      ? { expression: fv.expression, variables: fv.variables }
      : {
          components: (fv.components || []).map((c) => ({
            label: c.label,
            commodity_name: c.commodity_name || null,
            commodity_id: c.commodity_id ?? null,
            weight: c.weight,
            component_type: c.component_type ?? null,
            depth: c.depth ?? null,
            via_template_id: c.via_template_id ?? null,
            line_region: c.line_region ?? null,
            is_proxy: c.is_proxy ?? null,
            child_cost_model_id: c.child_cost_model_id ?? null,
          })),
        }),
  };
}

export const ordinal = (n) => {
  const v = Math.round(Number(n));
  const s = ['th', 'st', 'nd', 'rd'];
  const m = v % 100;
  return `${v}${s[(m - 20) % 10] || s[m] || s[0]}`;
};

// The formula version that prices a quarter: the newest whose starting point
// is at or before it (the engine's formula_for_period).
export function formulaForPeriod(versions, y, q) {
  const list = versions || [];
  return list.find((fv) => fv.base_year * 4 + fv.base_quarter <= y * 4 + q) || list[list.length - 1] || null;
}
