import { createContext, useContext, useEffect, useState } from 'react';
import api from '../../api';
import { useAuth } from '../../AuthContext';

/* Which catalogue chemicals the active team already buys, for the "We buy
 * this" badge on Library cards: the team products' recipe codes
 * (GET /api/products/ → formula_template_code). One request per page; no
 * team, or a role that cannot list products, simply shows no badge. */
const OurPidsCtx = createContext(null);

export function OurPidsProvider({ children }) {
  const { activeTeamId } = useAuth();
  const [pids, setPids] = useState(null);
  useEffect(() => {
    setPids(null);
    if (!activeTeamId) return undefined;
    let alive = true;
    api.get('/api/products/', { params: { team_id: activeTeamId }, _quiet403: true })
      .then(({ data }) => {
        if (alive) setPids(new Set((data || []).map((p) => p.formula_template_code).filter(Boolean)));
      })
      .catch(() => {});
    return () => { alive = false; };
  }, [activeTeamId]);
  return <OurPidsCtx.Provider value={pids}>{children}</OurPidsCtx.Provider>;
}

export function useWeBuy(pid) {
  const pids = useContext(OurPidsCtx);
  return !!(pids && pid && pids.has(pid));
}

export function WeBuyBadge({ pid }) {
  const ours = useWeBuy(pid);
  if (!ours) return null;
  return <span className="jm-buy-badge sm" title="In this team's Portfolio">In Portfolio</span>;
}
