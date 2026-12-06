/* Shared words and number formats for the category journey (J2): the home,
 * the category page, the plan. One money vocabulary everywhere (labels in
 * utils/currency: SPEND_LABEL, PER_YEAR_LABEL):
 *   Spend (last 4 quarters)   = what was paid over the last four quarters with a volume:
 *                               each quarter's price × that quarter's volume
 *   Savings potential (€/yr)  = (last price paid − should-cost today) × that volume,
 *                               lines priced above should-cost only (API field above_per_year)
 * Never "exposure". */

const SYMBOL = { EUR: '€', USD: '$', GBP: '£' };

/** €2.35M · €145k · €980 — short money for headlines and rows. */
export function moneyShort(v, currency = 'EUR') {
  if (v == null || !Number.isFinite(Number(v))) return '—';
  const n = Number(v);
  const sym = SYMBOL[currency] ?? `${currency} `;
  const sign = n < 0 ? '−' : '';
  const a = Math.abs(n);
  if (a >= 1e6) return `${sign}${sym}${(a / 1e6).toFixed(a >= 1e7 ? 1 : 2)}M`;
  if (a >= 1e4) return `${sign}${sym}${Math.round(a / 1e3)}k`;
  if (a >= 1e3) return `${sign}${sym}${(a / 1e3).toFixed(1)}k`;
  return `${sign}${sym}${Math.round(a)}`;
}

/** +6.2% / −1.4% (one decimal, real minus sign). */
export function pctSigned(v, dp = 1) {
  if (v == null || !Number.isFinite(Number(v))) return '—';
  const n = Number(v);
  const s = Math.abs(n).toFixed(dp);
  if (Number(s) === 0) return `${(0).toFixed(dp)}%`;
  return `${n < 0 ? '−' : '+'}${s}%`;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "2026-10-30" → "30 Oct" (this year) or "30 Oct 2025". */
export function dayLabel(iso, today) {
  if (!iso) return '—';
  const [y, m, d] = String(iso).slice(0, 10).split('-').map(Number);
  const thisYear = today ? Number(String(today).slice(0, 4)) : new Date().getFullYear();
  return `${d} ${MONTHS[m - 1]}${y !== thisYear ? ` ${y}` : ''}`;
}

/** "2026-06" or "2026Q2" → "Jun 2026" / "Q2 2026". */
export function periodLabel(p) {
  if (!p) return '—';
  const s = String(p);
  const q = s.match(/^(\d{4})Q(\d)$/);
  if (q) return `Q${q[2]} ${q[1]}`;
  const m = s.match(/^(\d{4})-(\d{2})/);
  if (m) return `${MONTHS[Number(m[2]) - 1]} ${m[1]}`;
  return s;
}

function daysBetween(a, b) {
  const pa = Date.parse(`${String(a).slice(0, 10)}T00:00:00Z`);
  const pb = Date.parse(`${String(b).slice(0, 10)}T00:00:00Z`);
  return Math.round((pb - pa) / 86400000);
}

/** How far a due date is from today, in buyer words. */
export function dueWords(due, today) {
  if (!due) return 'No due date';
  const d = daysBetween(today, due);
  if (d === 0) return 'Due today';
  if (d === 1) return 'Due tomorrow';
  if (d > 1 && d < 14) return `Due in ${d} days`;
  if (d >= 14 && d < 60) return `Due in ${Math.round(d / 7)} weeks`;
  if (d >= 60) return `Due ${dayLabel(due, today)}`;
  const late = -d;
  if (late < 14) return `${late} day${late === 1 ? '' : 's'} late`;
  if (late < 60) return `${Math.round(late / 7)} weeks late`;
  return `${Math.round(late / 30)} months late`;
}

/** Bucket for the "what's due" agenda. */
export function dueBucket(a, today) {
  if (a.overdue) return 'overdue';
  if (!a.due_date) return 'nodate';
  const d = daysBetween(today, a.due_date);
  if (d <= 7) return 'week';
  if (d <= 31) return 'month';
  return 'later';
}

export const DUE_BUCKETS = [
  { key: 'overdue', label: 'Overdue' },
  { key: 'week', label: 'This week' },
  { key: 'month', label: 'Next 30 days' },
  { key: 'later', label: 'Later' },
  { key: 'nodate', label: 'No due date' },
];

/** "Ferric chloride 40% solution · Kemira" — what an action concerns. */
export function aboutText(about) {
  if (!about) return null;
  return [about.product, about.supplier].filter(Boolean).join(' · ') || null;
}

/** Month-on-month swing as a short label with a plain-English band. */
export function swingWords(swing) {
  if (!swing || swing.pct == null) return null;
  const p = swing.percentile;
  const band = p == null ? '' : p >= 67 ? 'high' : p >= 34 ? 'medium' : 'low';
  return { text: `±${Number(swing.pct).toFixed(1)}% a month`, band };
}

/** Colour for a gap to should-cost: red from +3%, amber from +1%, else plain.
 *  A +0.6% gap is noise, not an alarm. */
export function gapTone(pct) {
  if (pct == null) return '';
  if (pct >= 3) return 'tone-bad';
  if (pct >= 1) return 'tone-warn';
  return '';
}

export const strategyPath = (slug, tab) => `/strategy/${encodeURIComponent(slug)}${tab ? `?tab=${tab}` : ''}`;
export const planPath = (slug) => `/strategy/${encodeURIComponent(slug)}/plan`;
