/* One set of number and date formats for the whole app (consolidation C10).
 *
 *   import { money, moneyShort, perUnit, percent, quantity, date, month, quarter } from '../utils/format';
 *
 *   money(323115.36)              → "€323,115"     (cents below 100: money(9.0152) → "€9.02")
 *   money(-9.0152, 'EUR')         → "−€9.02"
 *   moneyShort(110125)            → "€110k"        (€4.5k · €406 · €1.2m: headline figures)
 *   perUnit(291.16, 'EUR', 't')   → "€291/t"
 *   number(1234.5)                → "1,235"        number(8.25) → "8.25"
 *   percent(16.41)                → "+16.4%"       percent(-1) → "−1.0%", percent(0) → "0.0%"
 *   share(32)                     → "32%"          (a weight; no sign)
 *   quantity(2305, 't')           → "2,305 t"
 *   date('2026-10-30')            → "30 Oct 2026"
 *   month(2026, 6) / month('2026-06') → "Jun 2026"   monthShort → "Jun 26"
 *   quarter(2026, 4)              → "Q4-26"        (the app's period label; quarterLong → "Q4 2026")
 *
 * House rules, the same in every formatter:
 *   - a missing value ('', null, undefined, NaN) prints "—", never "0";
 *   - negatives carry the minus sign "−" (U+2212), and a value that rounds to
 *     zero carries no sign;
 *   - fixed grouping (1,234.5) whatever the browser's language, so a figure
 *     reads the same on every screen.
 * Money is utils/currency.js's fmtMoney / fmtPerUnit (decimals from the size
 * of the figure: whole units from 100 up, cents below).
 */
import { curSym, fmtMoney, fmtPerUnit, fmtNumber } from './currency';
import { qLabel } from './quarters';

export const DASH = '—';
export const MINUS = '−';
export const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const MONTH_INITIALS = ['J', 'F', 'M', 'A', 'M', 'J', 'J', 'A', 'S', 'O', 'N', 'D'];

/** True for a usable number (0 counts; '', null, NaN do not). */
export const isNum = (v) => v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v));

const nf = (dp) => new Intl.NumberFormat('en-GB', { minimumFractionDigits: dp, maximumFractionDigits: dp });
const nf0 = nf(0);
const nf1Trim = new Intl.NumberFormat('en-GB', { maximumFractionDigits: 1 });

/* ── Money ─────────────────────────────────────────────────────────── */

export { curSym };

/** Money in full: "€323,115", "€9.02", "−€9.02". Options as fmtMoney:
 *  { signed, decimals, scale } (scale: take the decimals of another figure). */
export function money(v, currency = 'EUR', opts = {}) {
  if (!isNum(v)) return DASH;
  return fmtMoney(Number(v), currency, opts);
}

/** Money for a headline: "€110k", "€4.5k", "€406", "€1.2m". { signed } adds "+". */
export function moneyShort(v, currency = 'EUR', { signed = false } = {}) {
  if (!isNum(v)) return DASH;
  const n = Number(v);
  const a = Math.abs(n);
  const sign = n < 0 ? MINUS : (signed && n > 0 ? '+' : '');
  let body;
  if (a >= 1e6) body = `${nf1Trim.format(a / 1e6)}m`;
  else if (a >= 1e4) body = `${nf0.format(a / 1e3)}k`;
  else if (a >= 1e3) body = `${nf1Trim.format(a / 1e3)}k`;
  else body = nf0.format(a);
  return `${sign}${curSym(currency)}${body}`;
}

/** A price per unit: "€291/t", "€2.81/kg". Options as money(). */
export function perUnit(v, currency, unit, opts = {}) {
  if (!isNum(v)) return DASH;
  return fmtPerUnit(Number(v), currency, unit, opts);
}

/* ── Numbers ───────────────────────────────────────────────────────── */

/** A plain number: "1,235", "8.25". { dp } pins the decimals; by default
 *  whole numbers from 100 up and two decimals below. */
export function number(v, { dp } = {}) {
  if (!isNum(v)) return DASH;
  return fmtNumber(Number(v), { decimals: dp });
}

/** A signed change in percent (v already in percent units): "+16.4%",
 *  "−1.0%", "0.0%". { dp = 1, signed = true, trim = false } — trim drops a
 *  trailing ".0" ("+16%"). */
export function percent(v, { dp = 1, signed = true, trim = false } = {}) {
  if (!isNum(v)) return DASH;
  const n = Number(v);
  const fixed = Math.abs(n).toFixed(dp);
  const body = trim
    ? new Intl.NumberFormat('en-GB', { maximumFractionDigits: dp }).format(Number(fixed))
    : nf(dp).format(Number(fixed));
  if (Number(fixed) === 0) return `${trim ? '0' : (0).toFixed(dp)}%`;
  if (n < 0) return `${MINUS}${body}%`;
  return `${signed ? '+' : ''}${body}%`;
}

/** A plain share with no sign, for a cost-line weight: "32%". */
export function share(v, { dp = 0 } = {}) {
  if (!isNum(v)) return DASH;
  return `${Number(v).toFixed(dp)}%`;
}

/** An index level (base 100): "101.5". */
export function index(v, dp = 1) {
  if (!isNum(v)) return DASH;
  return Number(v).toFixed(dp);
}

/** A signed plain number (index points, weighted impact): "+1.5", "−3.4". */
export function signed(v, dp = 1) {
  if (!isNum(v)) return DASH;
  const n = Number(v);
  const abs = Math.abs(n).toFixed(dp);
  if (Number(abs) === 0) return (0).toFixed(dp);
  return `${n < 0 ? MINUS : '+'}${abs}`;
}

/** A quantity with its unit: "2,305 t". { dp = 0 }. */
export function quantity(v, unit, { dp = 0 } = {}) {
  if (!isNum(v)) return DASH;
  return `${nf(dp).format(Number(v))}${unit ? ` ${unit}` : ''}`;
}

/** "1st", "2nd", "43rd". */
export function ordinal(v) {
  if (!isNum(v)) return DASH;
  const n = Math.round(Number(v));
  const s = ['th', 'st', 'nd', 'rd'];
  const r = n % 100;
  return `${n}${s[(r - 20) % 10] || s[r] || s[0]}`;
}

/** "3 lines", "1 line". */
export function plural(n, one, many = `${one}s`) {
  return `${number(n, { dp: 0 })} ${Number(n) === 1 ? one : many}`;
}

/* ── Dates ─────────────────────────────────────────────────────────── */

function toYearMonth(a, b) {
  if (a == null) return null;
  if (a instanceof Date) return [a.getFullYear(), a.getMonth() + 1];
  if (typeof a === 'object') return a.year ? [Number(a.year), Number(a.month || 1)] : null;
  if (b != null) return [Number(a), Number(b)];
  const m = String(a).match(/^(\d{4})-(\d{1,2})/);
  return m ? [Number(m[1]), Number(m[2])] : null;
}

/** "2026-10-30" (or a Date) → { day: '30', mon: 'Oct', year: 2026, label: '30 Oct 2026' }. */
export function dayParts(v) {
  if (!v) return { day: '', mon: '', year: null, label: '' };
  let y; let m; let d;
  if (v instanceof Date) { y = v.getFullYear(); m = v.getMonth() + 1; d = v.getDate(); } else {
    [y, m, d] = String(v).slice(0, 10).split('-').map(Number);
  }
  if (!y || !m || !d) return { day: '', mon: '', year: null, label: '' };
  return { day: String(d), mon: MONTHS[m - 1], year: y, label: `${d} ${MONTHS[m - 1]} ${y}` };
}

/** A day: "30 Oct 2026". */
export function date(v) {
  return dayParts(v).label || DASH;
}

/** A day without its year, for this year's dates: "30 Oct". */
export function dateShort(v) {
  const p = dayParts(v);
  return p.label ? `${p.day} ${p.mon}` : DASH;
}

/** The ISO day as stored: "2026-07-22" (tables that sort by it). */
export function isoDate(v) {
  if (!v) return DASH;
  return String(v).slice(0, 10);
}

/** "Jun 2026". Accepts (2026, 6), "2026-06", {year, month} or a Date. */
export function month(a, b) {
  const ym = toYearMonth(a, b);
  if (!ym || !ym[1]) return DASH;
  return `${MONTHS[ym[1] - 1]} ${ym[0]}`;
}

/** "Jun 26": for chart axes. */
export function monthShort(a, b) {
  const ym = toYearMonth(a, b);
  if (!ym || !ym[1]) return DASH;
  return `${MONTHS[ym[1] - 1]} ${String(ym[0]).slice(-2)}`;
}

function toYearQuarter(a, b) {
  if (a == null) return null;
  if (typeof a === 'object' && !(a instanceof Date)) {
    if (a.year && a.quarter) return [Number(a.year), Number(a.quarter)];
    const ym = toYearMonth(a);
    return ym ? [ym[0], Math.floor((ym[1] - 1) / 3) + 1] : null;
  }
  if (b != null) return [Number(a), Number(b)];
  const label = /^Q([1-4])-(\d{2})$/.exec(String(a));
  if (label) return [2000 + Number(label[2]), Number(label[1])];
  const ym = toYearMonth(a);
  return ym ? [ym[0], Math.floor((ym[1] - 1) / 3) + 1] : null;
}

/** The app's quarter label: "Q4-26". Accepts (2026, 4), {year, quarter},
 *  a date ("2026-10-30", a Date) or a label. */
export function quarter(a, b) {
  const yq = toYearQuarter(a, b);
  return yq ? qLabel(yq[0], yq[1]) : DASH;
}

/** A quarter in words: "Q4 2026". */
export function quarterLong(a, b) {
  const yq = toYearQuarter(a, b);
  return yq ? `Q${yq[1]} ${yq[0]}` : DASH;
}

/** "Q4-26" → a number that sorts quarters (null for anything else). */
export function quarterKey(label) {
  const m = /^Q([1-4])-(\d{2})$/.exec(label || '');
  return m ? (2000 + Number(m[2])) * 4 + Number(m[1]) : null;
}

/** Days from today (local) to an ISO date; negative = past. */
export function daysFromToday(iso) {
  if (!iso) return null;
  const [y, m, d] = String(iso).slice(0, 10).split('-').map(Number);
  const t = new Date(); t.setHours(0, 0, 0, 0);
  return Math.round((new Date(y, m - 1, d) - t) / 86400000);
}

const format = {
  money, moneyShort, perUnit, number, percent, share, index, signed, quantity, ordinal, plural,
  date, dateShort, isoDate, month, monthShort, quarter, quarterLong, quarterKey, daysFromToday, dayParts,
  curSym, isNum, DASH, MINUS, MONTHS, MONTH_INITIALS,
};
export default format;
