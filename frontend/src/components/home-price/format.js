/* Number formatting for the J1 home (journeys build). The general formats now
 * live in utils/format.js (consolidation C10); this file keeps the J1 names
 * so its callers need no change, plus the two formats that are J1's own:
 *   perUnit  whole units from €10 up (utils/format's perUnit: from €100 up)
 *   pct      drops a trailing ".0" ("+16%"; utils/format's percent: "+16.0%")
 * and the J1 sentences (outcomeText, thresholdText). */
import { curSym } from '../../utils/currency';
import {
  money as fmtMoneyFull, moneyShort, percent, quantity, dayParts as fmtDayParts,
  daysFromToday, quarterKey, MINUS,
} from '../../utils/format';

export { moneyShort, daysFromToday, quarterKey };

const nf0 = new Intl.NumberFormat('en-GB', { maximumFractionDigits: 0 });
const nf1 = new Intl.NumberFormat('en-GB', { maximumFractionDigits: 1 });
const nf2 = new Intl.NumberFormat('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/* €110,125 */
export const money = (v, ccy = 'EUR') => (v == null ? '—' : fmtMoneyFull(v, ccy, { decimals: 0 }));

/* €339/t · €0.85/kg */
export const perUnit = (v, ccy, unit, { signed = false } = {}) => {
  if (v == null) return '—';
  const a = Math.abs(v);
  const sign = v < 0 ? MINUS : (signed && v > 0 ? '+' : '');
  // Whole units from 10 up (€48/t, €339/t); cents below (€0.94/t, €3.45/kg).
  const body = a >= 10 ? nf0.format(a) : nf2.format(a);
  return `${sign}${curSym(ccy)}${body}${unit ? `/${unit}` : ''}`;
};

/* +16.4% · +16% */
export const pct = (v, { signed = true } = {}) => (v == null ? '—' : percent(v, { signed, trim: true }));

/* 2,305 t */
export const qty = (v, unit) => (v == null ? '—' : quantity(v, unit));

/* "2026-10-30" → { day: '30', mon: 'Oct', label: '30 Oct 2026' } */
export const dayParts = (iso) => {
  const { day, mon, label } = fmtDayParts(iso);
  return { day, mon, label };
};

/* "Agreed €300/t from Q1-27 · −€39/t vs last price paid (€90k/yr)": an
 * Agreed line's recorded outcome (server: agreed_outcome, read from the
 * product home). */
export const outcomeText = (o, ccy, unit) => {
  if (!o) return null;
  const head = `Agreed ${perUnit(o.agreed_price, ccy, unit)}${o.from_label ? ` from ${o.from_label}` : ''}`;
  const r = o.reduction_per_unit;
  if (r == null) return head;
  if (r > 0) {
    const year = o.reduction_per_year > 0 ? ` (${moneyShort(o.reduction_per_year, ccy)}/yr)` : '';
    return `${head} · ${perUnit(-r, ccy, unit)} vs last price paid${year}`;
  }
  if (r < 0) return `${head} · ${perUnit(-r, ccy, unit, { signed: true })} vs last price paid`;
  return `${head} · equal to the last price paid`;
};

export const thresholdText = (thr) => (thr
  ? (thr.unit === 'pct' ? `${nf1.format(thr.value)}%` : `${curSym('EUR')}${nf0.format(thr.value)}`)
  : '10%');
