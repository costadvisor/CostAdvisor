/* Getting a person into a team, the two ways a first run offers (journeys
 * build, Nov 2026):
 *
 *   - a sample company: POST /api/teams/sample-company seeds "Aquaverde" with
 *     the caller as owner (one per person; a second call returns the first);
 *   - their own team: POST /api/teams/ with a name, caller becomes owner.
 *
 * Either way the new team becomes the active one before anything navigates:
 * ca_active_team first, then AuthContext's refresh, so a team page never
 * flashes "you are not in a team". Then each profile lands where its story
 * starts on the sample data, read from the data (never a fixed id); the
 * strategic picture lands on the team view (the home) either way. */
import { useCallback, useState } from 'react';
import api, { formatApiError } from '../../api';
import { useAuth } from '../../AuthContext';

async function activate(teamId, switchTeam, refreshUser) {
  try { localStorage.setItem('ca_active_team', teamId); } catch { /* private mode */ }
  switchTeam(teamId);
  await refreshUser();
}

/* Where each journey's story starts on a sample company. */
export async function sampleLanding(journeyKey, teamId, userId, { pid, region } = {}) {
  try {
    if (journeyKey === 'manage_products') {
      // The line already in negotiation (Kemira ferric chloride on Aquaverde).
      const { data } = await api.get(`/api/teams/${teamId}/onboarding-status`);
      const line = data?.targets?.line;
      return line ? `/portfolio/${line.id}` : '/home';
    }
    // The strategic picture starts on the team view (the home).
    if (journeyKey === 'strategic_view') return '/home';
  } catch { /* fall through to the home */ }
  if (journeyKey === 'buy_new' && pid) {
    return `/intelligence/products/${encodeURIComponent(pid)}${region ? `?region=${region}` : ''}`;
  }
  return '/home';
}

/* Where a person lands after starting their own (empty) team: the guided
 * start, except the strategic picture, whose home is the team view. */
export function ownTeamLanding(journeyKey) {
  return journeyKey === 'strategic_view' ? '/home' : '/start';
}

export function useTeamStart() {
  const { user, switchTeam, refreshUser } = useAuth();
  const [busy, setBusy] = useState(null); // 'sample' | 'create' | null
  const [error, setError] = useState(null);

  /* Returns the new team's id, or null on failure (error is set). */
  const openSample = useCallback(async () => {
    setBusy('sample'); setError(null);
    try {
      const { data } = await api.post('/api/teams/sample-company');
      await activate(data.team_id, switchTeam, refreshUser);
      return data.team_id;
    } catch (e) {
      setError(`Could not open the sample company: ${formatApiError(e)}`);
      return null;
    } finally { setBusy(null); }
  }, [switchTeam, refreshUser]);

  const createTeam = useCallback(async (name) => {
    const clean = (name || '').trim();
    if (!clean) { setError('Enter a team name.'); return null; }
    setBusy('create'); setError(null);
    try {
      const { data } = await api.post('/api/teams/', { name: clean });
      await activate(data.id, switchTeam, refreshUser);
      return data.id;
    } catch (e) {
      setError(`Could not create the team: ${formatApiError(e)}`);
      return null;
    } finally { setBusy(null); }
  }, [switchTeam, refreshUser]);

  return { openSample, createTeam, busy, error, setError, userId: user?.id };
}

/* A short default team name from the person's company or email domain. */
export function suggestTeamName(user) {
  if (user?.company) return user.company;
  const domain = (user?.email || '').split('@')[1] || '';
  const base = domain.split('.')[0];
  if (!base || ['gmail', 'outlook', 'hotmail', 'yahoo', 'icloud', 'test'].includes(base)) return '';
  return base.charAt(0).toUpperCase() + base.slice(1);
}
