import { createContext, useContext, useState, useEffect, useCallback } from 'react';
import api from './api';
import { applyTheme, cacheTheme } from './utils/theme';

const AuthContext = createContext(null);

// localStorage can be missing or throw (private windows, blocked storage); the
// active team then lasts for this visit only.
const TEAM_KEY = 'ca_active_team';
function readSavedTeam() {
  try { return localStorage.getItem(TEAM_KEY); } catch { return null; }
}
function saveTeam(teamId) {
  try { localStorage.setItem(TEAM_KEY, teamId); } catch { /* not remembered */ }
}
// Newest by created_at; a team without a date counts as oldest, and ties keep
// the server's order.
function newestTeam(teams) {
  const time = (t) => { const v = Date.parse(t.created_at || ''); return Number.isNaN(v) ? -Infinity : v; };
  return teams.reduce((best, t) => (time(t) > time(best) ? t : best), teams[0]);
}

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [teams, setTeams] = useState([]);
  const [activeTeamId, setActiveTeamId] = useState(null);
  const [loading, setLoading] = useState(true);
  const [pendingInviteCount, setPendingInviteCount] = useState(0);

  // Read ?login_error from the URL once, then clear it so it doesn't persist
  // across navigations or reloads. The initializer stays pure: StrictMode runs
  // it twice in dev, and stripping the URL there left the second run with null.
  const [loginError, setLoginError] = useState(
    () => new URLSearchParams(window.location.search).get('login_error') || null,
  );
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (!params.has('login_error')) return;
    params.delete('login_error');
    const newSearch = params.toString();
    window.history.replaceState(null, '', newSearch ? `?${newSearch}` : window.location.pathname);
  }, []);

  const fetchUser = useCallback(async () => {
    try {
      const { data } = await api.get('/auth/me');
      setUser(data);

      if (data.theme) {
        applyTheme(data.theme);
        cacheTheme(data.theme);
      }

      // Extract teams from memberships
      const userTeams = data.memberships?.map(m => ({
        id: m.team_id,
        name: m.team?.name || 'Team',
        role: m.role,
        created_at: m.team?.created_at || null,
      })) || [];
      setTeams(userTeams);

      // Active team: the one this browser last used, if the person still
      // belongs to it. Otherwise the newest team they belong to (the order
      // of memberships is not meaningful: it picked an older copy of a demo
      // team loaded twice), remembered so the next visit opens it again.
      const savedTeam = readSavedTeam();
      if (savedTeam && userTeams.find(t => t.id === savedTeam)) {
        setActiveTeamId(savedTeam);
      } else if (userTeams.length > 0) {
        const newest = newestTeam(userTeams);
        setActiveTeamId(newest.id);
        saveTeam(newest.id);
      }

      // Fetch pending invites for badge count
      try {
        const { data: invites } = await api.get('/api/invites/pending');
        setPendingInviteCount(invites.length);
      } catch {
        setPendingInviteCount(0);
      }
    } catch {
      setUser(null);
      setTeams([]);
      setPendingInviteCount(0);
    } finally {
      setLoading(false);
    }
  }, []);

  const setTheme = useCallback(async (theme) => {
    applyTheme(theme);
    cacheTheme(theme);
    setUser(prev => (prev ? { ...prev, theme } : prev));
    try {
      await api.put('/auth/me/theme', { theme });
    } catch (err) {
      console.error('Failed to persist theme', err);
    }
  }, []);

  useEffect(() => {
    fetchUser();
  }, [fetchUser]);

  const switchTeam = (teamId) => {
    setActiveTeamId(teamId);
    saveTeam(teamId);
  };

  const logout = async () => {
    await api.post('/auth/logout');
    setUser(null);
    setTeams([]);
    setActiveTeamId(null);
    // Landing page URL — set VITE_LANDING_URL per environment (e.g. localhost:3333 locally);
    // defaults to the public landing site on deploy.
    window.location.href = import.meta.env.VITE_LANDING_URL || 'https://www.costadvisor.org';
  };

  return (
    <AuthContext.Provider value={{
      user,
      teams,
      activeTeamId,
      switchTeam,
      loading,
      logout,
      refreshUser: fetchUser,
      setTheme,
      pendingInviteCount,
      loginError,
      clearLoginError: () => setLoginError(null),
    }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) throw new Error('useAuth must be used within AuthProvider');
  return context;
}