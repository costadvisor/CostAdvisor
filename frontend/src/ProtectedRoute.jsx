import { Link, Navigate, Outlet, useLocation } from 'react-router-dom';
import { useAuth } from './AuthContext';
import { SUPPORT_EMAIL } from './components/Footer';
import { TOOLS, toolForPath } from './journeys/tools';
import NoTeamChoice from './components/journeys/NoTeamChoice';
import { useTeamStart } from './components/journeys/teamStart';

export default function ProtectedRoute() {
  const { user, loading } = useAuth();

  if (loading) {
    return (
      <div style={{
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        minHeight: '100vh', color: 'var(--muted)', fontSize: 14,
      }}>
        Loading...
      </div>
    );
  }

  if (!user) {
    return <Navigate to="/login" replace />;
  }

  return <Outlet />;
}

// What a signed-in user with no membership sees in a small spot (Support):
// the invite first if there is one, else the two ways into a team. Pages
// that wait for a team use RequireTeam below, which shows the full choice.
export function NoTeamNotice() {
  const { pendingInviteCount } = useAuth();
  const { openSample, busy, error } = useTeamStart();
  return (
    <div className="ca-card" style={{ maxWidth: 560, padding: 28 }}>
      <div style={{ fontSize: 15, fontWeight: 600, marginBottom: 8 }}>You are not in a team yet</div>
      <p style={{ fontSize: 13, color: 'var(--text-secondary)', lineHeight: 1.6, margin: '0 0 16px' }}>
        {pendingInviteCount > 0
          ? 'You have a pending invite. Accept it to join that team.'
          : 'Explore everything on a sample company, or start your own team. A colleague can also invite you to theirs.'}
      </p>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        {pendingInviteCount > 0 && (
          <Link to="/team?tab=requests" className="ca-btn ca-btn-primary" style={{ textDecoration: 'none' }}>See the invite →</Link>
        )}
        <button type="button" className={`ca-btn ${pendingInviteCount > 0 ? 'ca-btn-ghost' : 'ca-btn-primary'}`}
          disabled={!!busy} onClick={openSample}>
          {busy === 'sample' ? 'Setting up…' : 'Open a sample company'}
        </button>
        <Link to="/team" className="ca-btn ca-btn-ghost" style={{ textDecoration: 'none' }}>Start my own team</Link>
      </div>
      {error && <p style={{ fontSize: 12, color: 'var(--accent2)', margin: '12px 0 0' }}>{error}</p>}
      <p style={{ fontSize: 12, color: 'var(--muted)', margin: '16px 0 0' }}>
        Need help? Email <a href={`mailto:${SUPPORT_EMAIL}`} style={{ color: 'var(--accent)' }}>{SUPPORT_EMAIL}</a>.
      </p>
    </div>
  );
}

// Layout route for every page whose data belongs to a team. Without one, the
// page says what it would show and offers the two ways in; choosing one
// re-renders this same page with the new team (no detour through Team).
export function RequireTeam() {
  const { activeTeamId } = useAuth();
  const { pathname } = useLocation();
  if (activeTeamId) return <Outlet />;
  const tool = toolForPath(pathname) || TOOLS.find((t) => pathname.startsWith(t.path));
  return (
    <div className="ca-page ca-fade-in" style={{ maxWidth: 1040 }}>
      <div className="jteam-eyebrow">{tool ? tool.label : 'Your workspace'}</div>
      <div className="ca-h1">This page needs a team</div>
      <p className="ca-subtitle" style={{ maxWidth: '70ch' }}>
        {tool?.desc ? `${tool.desc}. ` : ''}Products, suppliers, prices and plans live inside a team.
        Open a sample company to see it filled in, or start your own team.
      </p>
      <NoTeamChoice stay showLibrary />
    </div>
  );
}
