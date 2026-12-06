import { useCallback, useEffect, useState } from 'react';
import api, { formatApiError } from '../../api';

/* The one read behind Portfolio, Monitor and Forecast:
 * GET /api/products/working-list (products, their supplier lines, the live
 * should-cost, the last price paid, savings potential, spend and status).
 * `reload()` reads it again, e.g. after a product is added. */
export default function useWorkingList(teamId) {
  const [state, setState] = useState({ data: null, loading: true, error: null });
  const [tick, setTick] = useState(0);
  const reload = useCallback(() => setTick((n) => n + 1), []);

  useEffect(() => {
    if (!teamId) return undefined;
    let cancelled = false;
    setState((s) => ({ ...s, loading: true, error: null }));
    api.get('/api/products/working-list', { params: { team_id: teamId } })
      .then(({ data }) => { if (!cancelled) setState({ data, loading: false, error: null }); })
      .catch((e) => { if (!cancelled) setState({ data: null, loading: false, error: formatApiError(e) }); });
    return () => { cancelled = true; };
  }, [teamId, tick]);

  return { ...state, reload };
}
