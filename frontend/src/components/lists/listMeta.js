/* Words and number formats shared by Portfolio, Suppliers and the record
 * pages (lists-suppliers package, journeys build Nov 2026; restore round).
 *
 * The rows come from GET /api/products/working-list and
 * GET /api/suppliers/overview, which share one line builder on the server, so
 * a supplier's total on one page is the sum of its lines on the other. */
import { curSym, fmtMoney } from '../../utils/currency';

/* A line's status: the server's one rule (routers/portfolio.line_status), the
 * same on Portfolio, Suppliers, the J1 home, Monitor and Negotiate.
 * "Above threshold" = past the team threshold and not Agreed; "Within
 * threshold" = above should-cost but under that threshold; a recorded outcome
 * makes the line "Agreed". Tone names map to CSS in j-lists.css.
 * Keys are stable: other pages import them. */
export const STATUS = {
  above: { label: 'Above threshold', tone: 'red', rank: 0 },
  watch: { label: 'Within threshold', tone: 'amber', rank: 1 },
  agreed: { label: 'Agreed', tone: 'neg', rank: 2 },
  no_price: { label: 'No price yet', tone: 'grey', rank: 3 },
  on_target: { label: 'At or below should-cost', tone: 'green', rank: 4 },
  below: { label: 'Below should-cost', tone: 'blue', rank: 5 },
  no_formula: { label: 'Cost model unfinished', tone: 'grey', rank: 6 },
  no_model: { label: 'No cost model yet', tone: 'grey', rank: 7 },
};

/* The short status chip the summary-row pages (Negotiate) show:
 * at and below should-cost read as one "At or below should-cost". Colours are
 * the theme tokens those pages paint their row edge with. */
export const GAP_CHIP = {
  above: { label: STATUS.above.label, color: 'var(--accent2)', bg: 'var(--danger-bg)', rank: 0 },
  watch: { label: STATUS.watch.label, color: 'var(--accent3)', bg: 'var(--warn-bg)', rank: 1 },
  agreed: { label: STATUS.agreed.label, color: 'var(--accent4)', bg: 'var(--info-bg)', rank: 2 },
  ok: { label: 'At or below should-cost', color: 'var(--accent)', bg: 'var(--success-bg)', rank: 3 },
  no_price: { label: STATUS.no_price.label, color: 'var(--muted)', bg: 'var(--neutral-bg)', rank: 4 },
  draft: { label: 'Formula draft', color: 'var(--muted)', bg: 'var(--neutral-bg)', rank: 5 },
};
/* A summary row (GET /api/portfolio/summary) → a GAP_CHIP key. No row = no
 * completed formula yet. */
export const gapChipKey = (s) => {
  if (!s) return 'draft';
  const st = s.status;
  if (st === 'on_target' || st === 'below') return 'ok';
  return GAP_CHIP[st] ? st : 'no_price';
};

/* "Agreed €300/t from Q1-27 · reduction vs last price paid €39/t, about €90k a
 * year": an Agreed line's recorded outcome (server: agreed_outcome). The
 * reduction is a third figure (money off the last price), so it keeps its
 * own words. */
export function outcomeText(o, currency, unit) {
  if (!o) return null;
  // The reduction reads at the agreed price's scale: €39/t beside €300/t.
  const per = (v) => `${fmtMoney(v, currency, { scale: o.agreed_price })}${unit ? `/${unit}` : ''}`;
  const parts = [`Agreed ${fmtPrice(o.agreed_price, currency, unit)}${o.from_label ? ` from ${o.from_label}` : ''}`];
  if (o.reduction_per_unit != null && o.reduction_per_unit > 0) {
    let red = `reduction vs last price paid ${per(o.reduction_per_unit)}`;
    if (o.reduction_per_year > 0) red += `, about ${fmtCompact(o.reduction_per_year, currency)} a year`;
    parts.push(red);
  } else if (o.reduction_per_unit != null && o.reduction_per_unit < 0) {
    parts.push(`${per(-o.reduction_per_unit)} above the last price paid`);
  }
  return parts.join(' · ');
}

/* A status tone as a chart colour (theme tokens), for the Portfolio,
 * Monitor and Forecast charts. */
export const TONE_COLOR = {
  red: 'var(--accent2)', amber: 'var(--accent3)', blue: 'var(--accent4)', green: 'var(--accent)', grey: 'var(--muted)',
};

export const NEGOTIATION = {
  in_negotiation: 'In negotiation',
  agreed: 'Agreed',
  under_review: 'Under review',
};

export const thresholdText = (t) => {
  if (!t) return 'your team\'s threshold';
  return t.is_pct ? `${Number(t.value).toLocaleString('en-US')}%` : `${Number(t.value).toLocaleString('en-US')} per unit`;
};

/* "€110k", "€1.59M", "€950" — a money figure meant to be read at a glance.
 * Exact values stay in tooltips and the CSV. */
export function fmtCompact(v, currency) {
  if (v == null || !Number.isFinite(Number(v))) return '—';
  const n = Number(v);
  const abs = Math.abs(n);
  const sign = n < 0 ? '−' : '';
  const sym = curSym(currency);
  if (abs >= 1e6) return `${sign}${sym}${(abs / 1e6).toLocaleString('en-US', { maximumFractionDigits: 2 })}M`;
  if (abs >= 1e4) return `${sign}${sym}${Math.round(abs / 1e3).toLocaleString('en-US')}k`;
  if (abs >= 1e3) return `${sign}${sym}${(abs / 1e3).toLocaleString('en-US', { maximumFractionDigits: 1 })}k`;
  return `${sign}${sym}${Math.round(abs).toLocaleString('en-US')}`;
}

export const fmtPrice = (v, currency, unit) => {
  const m = fmtMoney(v, currency);
  return m === '—' || !unit ? m : `${m}/${unit}`;
};

export const fmtPct = (v, { signed = true } = {}) => {
  if (v == null || !Number.isFinite(Number(v))) return '—';
  const n = Number(v);
  const s = Math.abs(n).toFixed(1);
  if (Number(s) === 0) return '0.0%';
  return `${n < 0 ? '−' : signed ? '+' : ''}${s}%`;
};

export const fmtGap = (v, currency, unit, scale) => {
  if (v == null) return '—';
  const m = fmtMoney(v, currency, { signed: true, scale });
  return unit ? `${m}/${unit}` : m;
};

/* Where a line leads. The product home is one per supply line (cost model). */
export const productHomeHref = (cmId) => `/portfolio/${cmId}`;
/* The product home's sections: "Is this rise fair?" and "Record the outcome".
 * The page scrolls to the hash once its data is in. */
export const priceCheckHref = (cmId) => `/portfolio/${cmId}#price-check`;
export const outcomeHref = (cmId) => `/portfolio/${cmId}#outcome`;
export const briefHref = (cmId) => `/negotiate/${cmId}`;
export const libraryProductHref = (pid) => `/intelligence/products/${encodeURIComponent(pid)}`;
export const libraryProducerHref = (id) => `/intelligence/suppliers/${encodeURIComponent(id)}`;

/* One line's label where several lines of one product share a supplier
 * (Kemira ships aluminium sulphate to two sites). */
export const lineLabel = (ln) => [ln.supplier_name || 'No supplier', ln.destination ? `→ ${ln.destination}` : null]
  .filter(Boolean).join(' ');
