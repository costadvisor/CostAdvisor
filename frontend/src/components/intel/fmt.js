/**
 * Display formatters for the Intelligence/Strategy pages. The formats now
 * live in utils/format.js (consolidation C10); this file keeps the names the
 * Library and Strategy pages import. Every one returns '—' for a missing
 * value rather than "NaN" or "0" — an absent number is not a zero.
 *
 * Two keep their own body because their output differs from utils/format:
 *   money  Intl currency style ("US$1.2M" compact, "-€9" with a hyphen);
 *          utils/format's money is currency.js's ("$1,200,000", "−€9")
 *   date   the ISO day "2026-07-22" (utils/format's date: "22 Jul 2026";
 *          the same output is utils/format's isoDate)
 */
import {
  percent, share, index, signed, number, month, monthShort, isoDate, ordinal, plural,
  isNum, DASH, MONTHS, MONTH_INITIALS,
} from '../../utils/format';

export { share, index, signed, month, monthShort, ordinal, plural, MONTHS, MONTH_INITIALS };

/** Signed percentage: +4.6% / −9.8% / 0.0%. `v` is already in percent units. */
export function pct(v, { dp = 1, sign = true } = {}) {
  return percent(v, { dp, signed: sign });
}

export function num(v, dp = 0) {
  return number(v, { dp });
}

/** Money with its currency: €2,380,000 · $1.2M (compact). */
export function money(v, currency = 'EUR', { dp = 0, compact = false } = {}) {
  if (!isNum(v)) return DASH;
  // A value that rounds to zero prints as €0, never "-€0" (−0.06 at dp 0).
  const n = Number(Math.abs(Number(v)).toFixed(compact ? 1 : dp)) === 0 ? 0 : Number(v);
  try {
    return new Intl.NumberFormat('en-GB', {
      style: 'currency',
      currency: currency || 'EUR',
      notation: compact ? 'compact' : 'standard',
      minimumFractionDigits: compact ? 0 : dp,
      maximumFractionDigits: compact ? 1 : dp,
    }).format(n);
  } catch {
    return `${currency ? `${currency} ` : ''}${num(n, dp)}`;
  }
}

/** ISO date → "2026-07-22" (the strategy tables' own format). */
export function date(v) {
  return isoDate(v);
}

/** Trend direction from a percentage change. */
export function trend(v, threshold = 0.5) {
  if (!isNum(v)) return 'flat';
  const n = Number(v);
  if (n > threshold) return 'up';
  if (n < -threshold) return 'down';
  return 'flat';
}

const fmt = {
  pct, share, index, signed, num, money, month, monthShort, date, ordinal, trend, plural,
  MONTHS, MONTH_INITIALS,
};
export default fmt;
