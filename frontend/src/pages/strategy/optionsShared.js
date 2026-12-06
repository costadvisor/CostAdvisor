/* Strategic options across the portfolio (profiles round, Dec 2026, C2):
 * what /strategy/options shares with the screens that read the same data.
 *
 * Data: GET /api/strategy/options?team_id= (backend/app/services/
 * strategy_options.py). Categories arrive ranked by savings potential; a
 * category's colour is its place in that order, so it reads the same
 * everywhere. Lever numbers repeat across categories, so each lever also
 * gets a page-wide reference number (`ref`) that the chart and the table share. */
import { SERIES_PALETTE } from '../../components/intel/palette';

export const OPTIONS_URL = '/api/strategy/options';
export const OPTIONS_PATH = '/strategy/options';

/* Lever status → a theme colour (the StatusBadge tones). */
export const STATUS_COLOR = {
  Identified: 'var(--muted)',
  'Under evaluation': 'var(--accent3)',
  Approved: 'var(--accent4)',
  Actioned: 'var(--accent)',
  Rejected: 'var(--accent2)',
};
export const statusColor = (s) => STATUS_COLOR[s] || 'var(--border-light)';

export const categoryColor = (i) => SERIES_PALETTE[i % SERIES_PALETTE.length];

/* Categories with their colour, and every lever with its category, colour
 * and page-wide reference number (in category order, then lever number). */
export function withRefs(data) {
  const cats = (data?.categories || []).map((c, i) => ({ ...c, color: categoryColor(i) }));
  let ref = 0;
  const levers = [];
  cats.forEach((c) => {
    [...c.levers].sort((a, b) => a.number - b.number).forEach((l) => {
      ref += 1;
      levers.push({ ...l, ref, id: `${c.slug}:${l.key}`, category: c });
    });
  });
  return { cats, levers };
}

/* The status counts that are not zero, in the API's order. */
export const nonZero = (byStatus = []) => byStatus.filter((s) => s.count > 0);
