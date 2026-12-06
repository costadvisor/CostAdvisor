/* Small shared helpers for the J3 "understand a market" screens. */
import { fmt } from '../intel';

export const J3_COLOR = 'var(--accent)';

/* A cost move: up is dearer (red), down is cheaper (green). */
export function moveTone(v, flatBelow = 0.5) {
  if (v == null || !Number.isFinite(Number(v))) return 'flat';
  if (Math.abs(Number(v)) < flatBelow) return 'flat';
  return Number(v) > 0 ? 'up' : 'down';
}

export const ARROW = { up: '▲', down: '▼', flat: '▬' };

export function pts(v, dp = 1) {
  if (v == null) return '—';
  return `${fmt.signed(v, dp)} pts`;
}

export function money(v, currency = 'EUR', dp = 0) {
  return fmt.money(v, currency || 'EUR', { dp });
}

/* "€339/t" */
export function perUnit(v, currency, unit, dp = 0) {
  if (v == null) return '—';
  return `${money(v, currency, dp)}${unit ? `/${unit}` : ''}`;
}

export const CYCLE_WORDS = {
  high: 'Top of its range',
  mid: 'Mid-range',
  low: 'Bottom of its range',
  flat: 'No movement yet',
};

export const DIRECTION_WORDS = { up: 'Heading up', down: 'Heading down', flat: 'Flat' };

/* One index has one page (C5): /indexes/<id>[?region=]. */
export function indexHref(commodityId, region) {
  const q = region ? `?${new URLSearchParams({ region })}` : '';
  return `/indexes/${encodeURIComponent(commodityId)}${q}`;
}

export function portfolioHref(costModelId) {
  return `/portfolio/${encodeURIComponent(costModelId)}`;
}

/* Where "Open in Portfolio" goes for a product the team buys (fix round,
 * R14). One supplier line: its product page. Several: Portfolio, searched
 * for the product, so every supplier line shows (the product page of one line
 * never reached the others). Returns { to, label, n }. */
export function ourLinesTarget(ws) {
  const lines = ws?.lines || [];
  if (!lines.length) return null;
  if (lines.length === 1) {
    return { to: portfolioHref(lines[0].cost_model_id), label: 'Open in Portfolio', n: 1 };
  }
  const { line } = workspaceTarget(ws);
  const name = (line || lines[0]).product;
  return {
    to: name ? `/portfolio?${new URLSearchParams({ q: name })}` : '/portfolio',
    label: `${lines.length} supplier lines in Portfolio`,
    n: lines.length,
  };
}

export function reportHref(lineId, slug) {
  const q = new URLSearchParams({ tab: 'report' });
  if (slug) q.set('report', slug);
  return `/intelligence/lines/${encodeURIComponent(lineId)}?${q.toString()}`;
}

/* The team's side of a chemical (the /workspace payload), reduced to what a
 * next-step button needs: the supplier line to open (worst gap first), or the
 * team product that is in Portfolio without a cost model yet. */
export function workspaceTarget(ws) {
  if (!ws?.tracked) return { line: null, draft: null };
  const lines = ws.lines || [];
  const line = lines.filter((l) => l.gap_pct != null).sort((a, b) => b.gap_pct - a.gap_pct)[0] || lines[0] || null;
  const draft = line ? null : (ws.products || []).find((p) => !p.has_cost_model) || null;
  return { line, draft };
}

export const BUILDER_PATH = '/cost-models/new';

/* "Maria Demo (owner) or Noor Demo (admin)": who may track a chemical, from
 * the /workspace payload (sent when the caller may not). */
export function whoCanTrack(ws) {
  const people = (ws?.team?.trackers || []).map((t) => `${t.name} (${t.role})`);
  if (!people.length) return 'an owner or admin';
  if (people.length === 1) return people[0];
  return `${people.slice(0, -1).join(', ')} or ${people[people.length - 1]}`;
}

/* Search results with the team's own chemicals lifted to the top of their
 * relevance tier. The API already answers most relevant first
 * (intel_catalogue.rank_by_relevance); this only reorders inside a tier, so a
 * chemical we buy never jumps ahead of a better match. Tiers on the name:
 * 0 is the search, 1 starts with it, 2 has a word starting with it, 3 the
 * rest. A tier never falls below the one before it in the API's order. */
function nameTier(name, phrase) {
  const n = String(name || '').toLowerCase();
  if (n === phrase) return 0;
  if (n.startsWith(phrase)) return 1;
  const re = new RegExp(`(^|[^\\p{L}\\p{N}])${phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'u');
  return re.test(n) ? 2 : 3;
}

export function liftOurs(items, q, ourPids = {}) {
  const phrase = String(q || '').trim().toLowerCase();
  let floor = 0;
  return (items || [])
    .map((it, i) => {
      floor = Math.max(floor, phrase ? nameTier(it.name, phrase) : 3);
      return { it, i, tier: floor, ours: ourPids[it.pid] ? 0 : 1 };
    })
    .sort((a, b) => (a.tier - b.tier) || (a.ours - b.ours) || (a.i - b.i))
    .map(({ it }) => it);
}

/* Product page with a tab (market | makers | report) and region. */
export function chemicalHref(pid, { tab, region } = {}) {
  const q = new URLSearchParams();
  if (tab) q.set('tab', tab);
  if (region) q.set('region', region);
  const s = q.toString();
  return `/intelligence/products/${encodeURIComponent(pid)}${s ? `?${s}` : ''}`;
}
