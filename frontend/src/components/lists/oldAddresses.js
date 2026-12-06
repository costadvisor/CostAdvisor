/* Old addresses of the list pages, and where they land now (restore round,
 * Nov 2026). Portfolio, Monitor and Forecast are pages again; Portfolio keeps
 * its three tabs, so /portfolio?view=watch|ahead and #radar still open there.
 *
 *   /dashboard                       → /portfolio            (the Overview tab)
 *   /monitor?view=radar              → /monitor#radar
 *   /monitor?status=above&q=fe       → /portfolio?status=above&q=fe   (a filtered
 *                                      drift table was a filtered list: it opens
 *                                      the list on Portfolio)
 *   /monitor?family=Coagulants       → stays on Monitor; the family name becomes
 *                                      its id once the list is in (familyParam)
 */

// Monitor's status chips → Portfolio's status filter (PortfolioArea.STATUS_FILTERS).
const MONITOR_STATUS = {
  above: 'above', alert: 'above', watch: 'watch', agreed: 'agreed', ok: 'ok', below: 'ok',
  no_price: 'gaps', draft: 'gaps',
};

/* Where an old Monitor link goes, or null to stay on Monitor as it is. */
export function monitorTarget(search) {
  const old = new URLSearchParams(search || '');
  const family = old.get('family');
  if (old.get('view') === 'radar') {
    return `/monitor${family ? `?family=${encodeURIComponent(family)}` : ''}#radar`;
  }
  const status = MONITOR_STATUS[old.get('status')];
  if (!status && !old.get('q')) return null;
  const next = new URLSearchParams();
  if (status) next.set('status', status);
  if (old.get('q')) next.set('q', old.get('q'));
  if (family) next.set('family', family);
  return `/portfolio?${next.toString()}`;
}

export const dashboardTarget = () => '/portfolio';

/* A `family` URL value as the list's filter reads it: 'all', 'none' or a
 * family id. Old Monitor links carried the family's name; it is matched to
 * the products' families (case-insensitive), and an unknown name reads 'all'.
 * Returns null while the value is already in the right form. */
export function familyParam(value, products) {
  if (!value || value === 'all' || value === 'none' || /^\d+$/.test(value)) return null;
  const name = value.trim().toLowerCase();
  if (name === 'no family') return 'none';
  const hit = (products || []).find((p) => (p.family?.name || '').toLowerCase() === name);
  return hit ? String(hit.family.id) : 'all';
}
