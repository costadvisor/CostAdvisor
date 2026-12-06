import { useApi } from '../intel';
import { useAuth } from '../../AuthContext';

/* The team's side of one catalogue chemical
 * (GET /api/intel/products/{pid}/workspace?team_id=): do we buy it, our
 * supplier lines with last price and should-cost, which producers are our
 * suppliers, and may this person track it. No team → nothing is fetched and
 * `data` is null. */
export default function useWorkspace(pid) {
  const { activeTeamId } = useAuth();
  const res = useApi(
    pid && activeTeamId ? `/api/intel/products/${encodeURIComponent(pid)}/workspace` : null,
    { team_id: activeTeamId },
  );
  return { ...res, hasTeam: !!activeTeamId };
}
