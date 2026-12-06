import { useState, useEffect, Fragment, useRef } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import api, { formatApiError } from '../api';
import { useAuth } from '../AuthContext';
import { useConfirm } from '../components/ConfirmDialog';
import { useEscapeKey } from '../components/Modal';
import RoleBadge from '../components/RoleBadge';
import ProviderCredentialsSection from '../components/ProviderCredentialsSection';
import NoTeamChoice from '../components/journeys/NoTeamChoice';
import { useTeamStart } from '../components/journeys/teamStart';
import '../styles/j-onboarding.css';

/* Team — settings for the active team, not a landing page (journeys build).
 * The home is /home; this page is where an owner or admin manages people,
 * invites, roles and data sources. Someone with no team gets the two ways in
 * (sample company or own team) instead of an empty table. Other teams are a
 * side list to switch to. ?tab=members|requests|activity|settings ("teams",
 * the old default, still opens Members). */
export default function Team() {
  const { pendingInviteCount, teams, activeTeamId, user, refreshUser } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const VALID_TABS = ['members', 'requests', 'activity', 'settings'];
  // The tab lives in the URL, so Back returns to the previous tab and a reload
  // or a shared link keeps it. The default tab keeps the URL bare.
  const raw = searchParams.get('tab');
  const tab = VALID_TABS.includes(raw) ? raw : 'members';
  const setTab = (t) => setSearchParams(t === 'members' ? {} : { tab: t });
  const team = teams.find((t) => t.id === activeTeamId);

  if (!team) {
    return (
      <div className="ca-page ca-fade-in" style={{ maxWidth: 1040 }}>
        <div className="jteam-eyebrow">Team</div>
        <div className="ca-h1">No team yet</div>
        <p className="ca-subtitle" style={{ maxWidth: '72ch' }}>
          A team holds products, suppliers, prices and plans, shared with colleagues.
        </p>
        <NoTeamChoice />
        {(pendingInviteCount > 0 || tab === 'requests') && (
          <div style={{ marginTop: 28 }}>
            <div className="ca-h2" style={{ marginBottom: 12 }}>Invites</div>
            <RequestsTab />
          </div>
        )}
      </div>
    );
  }

  const canManage = team.role === 'owner' || team.role === 'admin' || user?.is_super_admin;
  const TAB_LABELS = {
    members: 'Members',
    requests: pendingInviteCount > 0 ? `Requests (${pendingInviteCount})` : 'Requests',
    activity: 'Activity log',
    settings: 'Roles & data sources',
  };
  const tabs = VALID_TABS.filter((t) => t !== 'settings' || canManage);

  return (
    <div className="ca-page ca-fade-in">
      <div className="jteam-head">
        <div>
          <div className="jteam-eyebrow">Team settings</div>
          <div className="ca-h1" style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            {team.name} <RoleBadge role={team.role} />
          </div>
          <p className="ca-subtitle" style={{ margin: 0 }}>
            Members, invites, roles and data sources. Journey and menu: <Link to="/profile" style={{ color: 'var(--accent)' }}>Profile</Link>.
          </p>
        </div>
      </div>
      <div className="jteam-tabs" role="tablist" aria-label="Team settings">
        {tabs.map((t) => (
          <button key={t} type="button" role="tab" aria-selected={tab === t} className={`jteam-tab ${tab === t ? 'on' : ''}`} onClick={() => setTab(t)}>
            {TAB_LABELS[t]}
          </button>
        ))}
      </div>

      <div className="jteam-layout">
        <div style={{ minWidth: 0 }}>
          {tab === 'members' && (
            <div className="ca-card" style={{ padding: 0 }}>
              <TeamManagePanel
                key={team.id}
                teamId={team.id}
                teamName={team.name}
                userRole={team.role}
                currentUserId={user?.id}
                onRefresh={refreshUser}
                onClose={() => {}}
              />
            </div>
          )}
          {tab === 'requests' && <RequestsTab />}
          {tab === 'activity' && <ActivityTab />}
          {tab === 'settings' && <SettingsTab />}
        </div>
        <YourTeamsCard />
      </div>
    </div>
  );
}

// ─── Create Team Modal ────────────────────────────────────────────────────────

function CreateTeamModal({ onClose, onCreated }) {
  const [name, setName] = useState('');
  const [members, setMembers] = useState([]);
  const [newEmail, setNewEmail] = useState('');
  const [newRole, setNewRole] = useState('member');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const nameRef = useRef(null);

  useEffect(() => { nameRef.current?.focus(); }, []);
  useEscapeKey(true, onClose);

  const addMember = () => {
    const email = newEmail.trim();
    if (!email) return;
    if (members.some(m => m.email === email)) return;
    setMembers(prev => [...prev, { email, role: newRole }]);
    setNewEmail('');
    setNewRole('member');
  };

  const removeMember = (i) => setMembers(prev => prev.filter((_, j) => j !== i));

  const handleCreate = async () => {
    if (!name.trim()) { setError('Team name is required.'); return; }
    setLoading(true);
    setError(null);
    try {
      const { data: team } = await api.post('/api/teams', { name: name.trim() });
      const inviteErrors = [];
      for (const m of members) {
        try {
          await api.post(`/api/teams/${team.id}/invite`, { email: m.email, role: m.role });
        } catch (e) {
          inviteErrors.push(`${m.email}: ${e.response?.data?.detail || 'invite failed'}`);
        }
      }
      onCreated(inviteErrors.length ? inviteErrors.join('; ') : null);
    } catch (err) {
      setError(formatApiError(err));
      setLoading(false);
    }
  };

  return (
    <div style={{
      position: 'fixed', inset: 0, background: 'var(--backdrop)', zIndex: 300,
      display: 'flex', alignItems: 'center', justifyContent: 'center',
    }} onClick={e => e.target === e.currentTarget && onClose()}>
      <div className="ca-card" role="dialog" aria-modal="true" aria-label="New team"
        style={{ width: 480, maxWidth: '92vw', padding: 24 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 20 }}>
          <div style={{ fontSize: 15, fontWeight: 600 }}>New team</div>
          <button onClick={onClose} style={{ background: 'none', border: 'none', fontSize: 18, cursor: 'pointer', color: 'var(--muted)', lineHeight: 1 }}>×</button>
        </div>

        <label className="ca-label">Team Name <span style={{ color: 'var(--accent2)' }}>*</span></label>
        <input
          ref={nameRef}
          className="ca-input"
          placeholder="e.g. Acme Packaging Team"
          value={name}
          onChange={e => { setName(e.target.value); setError(null); }}
          onKeyDown={e => e.key === 'Enter' && handleCreate()}
          style={{ marginBottom: 20 }}
        />

        <label className="ca-label" style={{ marginBottom: 6, display: 'block' }}>Add members <span style={{ fontWeight: 400, color: 'var(--muted)' }}>(optional)</span></label>
        <p style={{ fontSize: 11, color: 'var(--muted)', marginBottom: 10, marginTop: 0 }}>
          You are the owner by default. Add others now or later from the Manage panel.
        </p>

        {members.length > 0 && (
          <div style={{ marginBottom: 10 }}>
            {members.map((m, i) => (
              <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 0', borderBottom: '1px solid var(--border)' }}>
                <span style={{ flex: 1, fontSize: 12 }}>{m.email}</span>
                <RoleBadge role={m.role} />
                <button onClick={() => removeMember(i)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--muted)', fontSize: 14, lineHeight: 1 }}>×</button>
              </div>
            ))}
          </div>
        )}

        <div style={{ display: 'flex', gap: 8 }}>
          <input className="ca-input" placeholder="email@example.com" value={newEmail}
            onChange={e => setNewEmail(e.target.value)} onKeyDown={e => e.key === 'Enter' && addMember()}
            style={{ flex: 1 }} />
          <select className="ca-input" value={newRole} onChange={e => setNewRole(e.target.value)} style={{ width: 'auto', minWidth: 80 }}>
            <option value="admin">admin</option>
            <option value="member">member</option>
          </select>
          <button className="ca-btn ca-btn-ghost ca-btn-sm" onClick={addMember}>+ Add</button>
        </div>

        {error && (
          <div style={{ marginTop: 14, padding: '8px 12px', borderRadius: 6, fontSize: 11, background: 'var(--accent2-dim)', color: 'var(--accent2)' }}>
            {error}
          </div>
        )}

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 24 }}>
          <button className="ca-btn ca-btn-ghost" onClick={onClose}>Cancel</button>
          <button className="ca-btn ca-btn-primary" onClick={handleCreate} disabled={loading}>
            {loading ? 'Creating…' : 'Create team'}
          </button>
        </div>
      </div>
    </div>
  );
}

// ─── Add Members Modal ────────────────────────────────────────────────────────

function AddMembersModal({ teamId, onClose, onDone }) {
  const [entries, setEntries] = useState([{ email: '', role: 'member' }]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const firstRef = useRef(null);

  useEffect(() => { firstRef.current?.focus(); }, []);
  useEscapeKey(true, onClose);

  const addRow = () => setEntries(prev => [...prev, { email: '', role: 'member' }]);
  const updateRow = (i, field, val) => setEntries(prev => prev.map((e, j) => j === i ? { ...e, [field]: val } : e));
  const removeRow = (i) => setEntries(prev => prev.filter((_, j) => j !== i));

  const handleSubmit = async () => {
    const valid = entries.filter(e => e.email.trim());
    if (valid.length === 0) { setError('Enter at least one email address.'); return; }
    setLoading(true);
    setError(null);
    const errors = [];
    for (const e of valid) {
      try { await api.post(`/api/teams/${teamId}/invite`, { email: e.email.trim(), role: e.role }); }
      catch (err) { errors.push(`${e.email}: ${err.response?.data?.detail || 'failed'}`); }
    }
    setLoading(false);
    onDone(errors.length ? errors.join('; ') : null);
  };

  return (
    <div style={{
      position: 'fixed', inset: 0, background: 'var(--backdrop)', zIndex: 300,
      display: 'flex', alignItems: 'center', justifyContent: 'center',
    }} onClick={e => e.target === e.currentTarget && onClose()}>
      <div className="ca-card" role="dialog" aria-modal="true" aria-label="Add members"
        style={{ width: 480, maxWidth: '92vw', padding: 24 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 20 }}>
          <div style={{ fontSize: 15, fontWeight: 600 }}>Add members</div>
          <button onClick={onClose} style={{ background: 'none', border: 'none', fontSize: 18, cursor: 'pointer', color: 'var(--muted)', lineHeight: 1 }}>×</button>
        </div>

        {entries.map((e, i) => (
          <div key={i} style={{ display: 'flex', gap: 8, marginBottom: 8 }}>
            <input
              ref={i === 0 ? firstRef : null}
              className="ca-input"
              placeholder="email@example.com"
              value={e.email}
              onChange={ev => updateRow(i, 'email', ev.target.value)}
              onKeyDown={ev => ev.key === 'Enter' && addRow()}
              style={{ flex: 1 }}
            />
            <select className="ca-input" value={e.role} onChange={ev => updateRow(i, 'role', ev.target.value)} style={{ width: 'auto', minWidth: 80 }}>
              <option value="admin">admin</option>
              <option value="member">member</option>
            </select>
            {entries.length > 1 && (
              <button onClick={() => removeRow(i)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--muted)', fontSize: 16, lineHeight: 1, padding: '0 4px' }}>×</button>
            )}
          </div>
        ))}

        <button className="ca-btn ca-btn-ghost ca-btn-sm" onClick={addRow} style={{ marginBottom: 16, fontSize: 11 }}>
          + Add another
        </button>

        {error && (
          <div style={{ marginBottom: 12, padding: '8px 12px', borderRadius: 6, fontSize: 11, background: 'var(--accent2-dim)', color: 'var(--accent2)' }}>
            {error}
          </div>
        )}

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 8 }}>
          <button className="ca-btn ca-btn-ghost" onClick={onClose}>Cancel</button>
          <button className="ca-btn ca-btn-primary" onClick={handleSubmit} disabled={loading}>
            {loading ? 'Adding…' : `Add ${entries.filter(e => e.email.trim()).length || ''} Member${entries.filter(e => e.email.trim()).length !== 1 ? 's' : ''}`}
          </button>
        </div>
      </div>
    </div>
  );
}

// ─── Your teams (side card) ───────────────────────────────────────────────────

function YourTeamsCard() {
  const { teams, activeTeamId, switchTeam, refreshUser, user } = useAuth();
  const confirm = useConfirm();
  const { openSample, busy, error } = useTeamStart();
  const [showModal, setShowModal] = useState(false);
  const [message, setMessage] = useState(null);
  const hasSample = teams.some((t) => (t.name || '').startsWith('Sample: Aquaverde'));

  // Leaving works on a team that is not the open one (as before) and that
  // you do not own; switch first to leave the open one.
  const leave = async (t) => {
    const ok = await confirm({
      title: `Leave ${t.name}?`,
      message: 'You will be removed from this team. This cannot be undone.',
      confirmLabel: 'Leave team',
      danger: true,
    });
    if (!ok) return;
    try {
      await api.delete(`/api/teams/${t.id}/members/${user.id}`);
      await refreshUser();
    } catch (err) {
      setMessage(formatApiError(err));
    }
  };

  const handleCreated = async (inviteError) => {
    setShowModal(false);
    await refreshUser();
    setMessage(inviteError ? `Team created, but some invites failed: ${inviteError}` : null);
  };

  return (
    <aside className="jteam-side">
      {showModal && <CreateTeamModal onClose={() => setShowModal(false)} onCreated={handleCreated} />}
      <div className="ca-card">
        <div className="ca-card-title">Teams</div>
        <ul className="jteam-list">
          {teams.map((t) => (
            <li key={t.id} className="jteam-li">
              <span className="jteam-li-name" title={t.name}>{t.name}</span>
              <RoleBadge role={t.role} />
              {t.id === activeTeamId
                ? <span className="jteam-li-cur">Open</span>
                : <button type="button" className="ca-btn ca-btn-ghost ca-btn-sm" onClick={() => switchTeam(t.id)}>Switch</button>}
              {t.id !== activeTeamId && t.role !== 'owner' && (
                <button type="button" className="jg-x" title={`Leave ${t.name}`} aria-label={`Leave ${t.name}`} onClick={() => leave(t)}>×</button>
              )}
            </li>
          ))}
        </ul>
        <div className="jteam-side-actions">
          <button type="button" className="ca-btn ca-btn-ghost ca-btn-sm" onClick={() => setShowModal(true)}>+ New team</button>
          {!hasSample && (
            <button type="button" className="ca-btn ca-btn-ghost ca-btn-sm" disabled={!!busy} onClick={openSample}>
              {busy ? 'Setting up Aquaverde…' : 'Open a sample company'}
            </button>
          )}
        </div>
        {(message || error) && <p style={{ fontSize: 11, color: 'var(--accent2)', margin: '10px 0 0' }}>{message || error}</p>}
      </div>
    </aside>
  );
}
// ─── Team Manage Panel ────────────────────────────────────────────────────────

function TeamManagePanel({ teamId, teamName, userRole, currentUserId, onRefresh, onClose }) {
  const { activeTeamId } = useAuth();
  const confirm = useConfirm();
  const [members, setMembers] = useState([]);
  const [pendingInvites, setPendingInvites] = useState([]);
  const [teamRoles, setTeamRoles] = useState([]);
  const [loading, setLoading] = useState(true);
  const [showAddModal, setShowAddModal] = useState(false);
  const [message, setMessage] = useState(null);

  const isOwner = userRole === 'owner';
  const isAdmin = userRole === 'admin';
  const canManage = isOwner || isAdmin;

  const fetchMembers = async () => {
    setLoading(true);
    try {
      const [membersRes, invitesRes, rolesRes] = await Promise.all([
        api.get(`/api/teams/${teamId}/members`),
        canManage ? api.get(`/api/teams/${teamId}/invites`) : Promise.resolve({ data: [] }),
        canManage ? api.get(`/api/teams/${teamId}/roles`) : Promise.resolve({ data: [] }),
      ]);
      setMembers(membersRes.data);
      setPendingInvites(invitesRes.data);
      setTeamRoles(rolesRes.data);
    } catch (err) { console.error(err); }
    finally { setLoading(false); }
  };

  useEffect(() => { fetchMembers(); }, [teamId]);

  const handleAddRole = async (userId, roleId) => {
    try {
      await api.post(`/api/teams/${teamId}/member-roles`, { user_id: userId, role_id: roleId });
      await fetchMembers();
    } catch (err) {
      setMessage({ type: 'error', text: formatApiError(err) });
    }
  };

  const handleRemoveRole = async (userId, roleId) => {
    try {
      await api.delete(`/api/teams/${teamId}/member-roles`, { data: { user_id: userId, role_id: roleId } });
      await fetchMembers();
    } catch (err) {
      setMessage({ type: 'error', text: formatApiError(err) });
    }
  };

  const handleRemove = async (userId) => {
    const m = members.find(m => m.user_id === userId);
    const ok = await confirm({
      title: 'Remove member?',
      message: `Remove ${m?.display_name || m?.email} from ${teamName}?`,
      confirmLabel: 'Remove',
      danger: true,
    });
    if (!ok) return;
    try {
      await api.delete(`/api/teams/${teamId}/members/${userId}`);
      await fetchMembers();
      await onRefresh();
    } catch (err) {
      setMessage({ type: 'error', text: formatApiError(err) });
    }
  };

  const handleLeave = async () => {
    const ok = await confirm({
      title: `Leave ${teamName}?`,
      message: 'You will be removed from this team. This cannot be undone.',
      confirmLabel: 'Leave team',
      danger: true,
    });
    if (!ok) return;
    try {
      await api.delete(`/api/teams/${teamId}/members/${currentUserId}`);
      await onRefresh();
      onClose();
    } catch (err) {
      setMessage({ type: 'error', text: formatApiError(err) });
    }
  };

  const handleMembersAdded = async (error) => {
    setShowAddModal(false);
    await fetchMembers();
    setMessage(error
      ? { type: 'error', text: `Some invites failed: ${error}` }
      : { type: 'success', text: 'Invite sent.' }
    );
  };

  const handleRevoke = async (inviteId, email) => {
    const ok = await confirm({
      title: 'Revoke invite?',
      message: `Revoke the pending invite for ${email}?`,
      confirmLabel: 'Revoke',
      danger: true,
    });
    if (!ok) return;
    try {
      await api.delete(`/api/teams/${teamId}/invites/${inviteId}`);
      setPendingInvites(prev => prev.filter(i => i.id !== inviteId));
    } catch (err) {
      setMessage({ type: 'error', text: formatApiError(err) });
    }
  };

  const formatDate = (iso) => iso ? new Date(iso).toLocaleDateString() : '—';

  if (loading) {
    return <div style={{ padding: '16px 24px', color: 'var(--muted)', fontSize: 12 }}>Loading members…</div>;
  }

  return (
    <div style={{ padding: '16px 24px' }}>
      {showAddModal && (
        <AddMembersModal teamId={teamId} onClose={() => setShowAddModal(false)} onDone={handleMembersAdded} />
      )}

      {message && (
        <div style={{
          padding: '8px 12px', borderRadius: 6, marginBottom: 12, fontSize: 11,
          background: message.type === 'success' ? 'var(--accent-dim)' : 'var(--accent2-dim)',
          color: message.type === 'success' ? 'var(--accent)' : 'var(--accent2)',
          display: 'flex', justifyContent: 'space-between',
        }}>
          {message.text}
          <button onClick={() => setMessage(null)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'inherit', fontWeight: 700 }}>×</button>
        </div>
      )}

      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
        <span style={{ fontSize: 11, color: 'var(--muted)' }}>{members.length} member{members.length !== 1 ? 's' : ''}</span>
        <div style={{ display: 'flex', gap: 8 }}>
          {!isOwner && teamId !== activeTeamId && (
            <button className="ca-btn ca-btn-ghost ca-btn-sm"
              style={{ color: 'var(--accent2)', borderColor: 'var(--accent2)', fontSize: 11 }}
              onClick={handleLeave}>Leave team</button>
          )}
          {canManage && (
            <button className="ca-btn ca-btn-primary ca-btn-sm" onClick={() => setShowAddModal(true)}>
              + Add members
            </button>
          )}
        </div>
      </div>

      {/* Its own scroll box: at phone width the table no longer widens the page. */}
      <div className="ca-scroll-x ca-scroll-x--full">
      <table className="ca-table">
        <thead>
          <tr>
            <th>Member</th>
            <th>Roles</th>
            <th>Added on</th>
            <th>Action</th>
          </tr>
        </thead>
        <tbody>
          {members.length === 0 ? (
            <tr>
              <td colSpan={4} style={{ textAlign: 'center', padding: 24, color: 'var(--muted)', fontSize: 12 }}>
                No members yet.
              </td>
            </tr>
          ) : members.map(m => {
            const isOwnerRow = m.role === 'owner';
            const isSelf = m.user_id === currentUserId;
            const canRemove = canManage && !isSelf && !isOwnerRow;
            const availRoles = teamRoles.filter(r => !(m.custom_roles || []).some(cr => cr.id === r.id));
            return (
              <tr key={m.user_id}>
                <td style={{ fontSize: 12 }}>
                  {m.display_name ? `${m.display_name} (${m.email})` : m.email}
                  {isSelf && <span style={{ marginLeft: 6, fontSize: 9, color: 'var(--muted)' }}>you</span>}
                </td>
                <td>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, alignItems: 'center' }}>
                    {isOwnerRow && (
                      <span style={{ display: 'inline-block', padding: '1px 7px', borderRadius: 4, fontSize: 10, fontWeight: 700, background: 'var(--accent-dim)', color: 'var(--accent)', border: '1px solid var(--accent)' }}>
                        OWNER
                      </span>
                    )}
                    {(m.custom_roles || []).map(r => (
                      <span key={r.id} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '1px 7px', borderRadius: 4, fontSize: 10, fontWeight: 600, background: 'var(--surface2)', border: '1px solid var(--border)', color: 'var(--text)' }}>
                        {r.name}
                        {canManage && !isSelf && (
                          <button
                            onClick={() => handleRemoveRole(m.user_id, r.id)}
                            style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--muted)', fontSize: 11, lineHeight: 1, padding: 0 }}
                          >×</button>
                        )}
                      </span>
                    ))}
                    {(m.platform_role_names || []).map(name => (
                      <span key={name} style={{ display: 'inline-block', padding: '1px 7px', borderRadius: 4, fontSize: 10, fontWeight: 600, background: 'var(--surface2)', border: '1px solid var(--accent3)', color: 'var(--accent3)' }}>
                        {name}
                      </span>
                    ))}
                    {canManage && !isSelf && availRoles.length > 0 && (
                      <select
                        className="ca-input"
                        style={{ fontSize: 10, padding: '1px 4px', width: 'auto', minWidth: 70 }}
                        value=""
                        onChange={e => { if (e.target.value) handleAddRole(m.user_id, e.target.value); }}
                      >
                        <option value="">+ Role</option>
                        {availRoles.map(r => <option key={r.id} value={r.id}>{r.name}</option>)}
                      </select>
                    )}
                    {(m.custom_roles || []).length === 0 && (m.platform_role_names || []).length === 0 && !isOwnerRow && (
                      <span style={{ fontSize: 10, color: 'var(--muted)' }}>No roles</span>
                    )}
                  </div>
                </td>
                <td style={{ fontSize: 11, color: 'var(--muted)' }}>{formatDate(m.joined_at)}</td>
                <td style={{ textAlign: 'right' }}>
                  {canRemove && (
                    <button
                      className="ca-btn ca-btn-ghost ca-btn-sm"
                      style={{ color: 'var(--accent2)', borderColor: 'var(--accent2)', fontSize: 11 }}
                      onClick={() => handleRemove(m.user_id)}
                    >
                      Remove
                    </button>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      </div>

      {canManage && (
        <div style={{ marginTop: 20 }}>
          <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--text)', marginBottom: 8, paddingTop: 12, borderTop: '1px solid var(--border)' }}>
            Pending invites
            {pendingInvites.length > 0 && (
              <span style={{ marginLeft: 6, fontSize: 10, fontWeight: 400, color: 'var(--muted)' }}>
                {pendingInvites.length} waiting
              </span>
            )}
          </div>
          {pendingInvites.length === 0 ? (
            <div style={{ fontSize: 11, color: 'var(--muted)', padding: '8px 0' }}>No pending invites.</div>
          ) : (
            <table className="ca-table">
              <thead>
                <tr>
                  <th>Email</th>
                  <th>Role</th>
                  <th>Invited</th>
                  <th>Expires</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>
                {pendingInvites.map(inv => {
                  const daysLeft = Math.ceil((new Date(inv.expires_at) - Date.now()) / 86400000);
                  return (
                    <tr key={inv.id}>
                      <td style={{ fontSize: 12 }}>{inv.invited_email}</td>
                      <td><RoleBadge role={inv.role} /></td>
                      <td style={{ fontSize: 11, color: 'var(--muted)' }}>{formatDate(inv.created_at)}</td>
                      <td style={{ fontSize: 11, color: daysLeft <= 2 ? 'var(--accent2)' : 'var(--muted)' }}>
                        {daysLeft}d left
                      </td>
                      <td style={{ textAlign: 'right' }}>
                        <button
                          className="ca-btn ca-btn-ghost ca-btn-sm"
                          style={{ color: 'var(--accent2)', borderColor: 'var(--accent2)', fontSize: 11 }}
                          onClick={() => handleRevoke(inv.id, inv.invited_email)}
                        >
                          Revoke
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      )}
    </div>
  );
}

// ─── Requests Tab ─────────────────────────────────────────────────────────────

function RelativeTime({ iso }) {
  const diff = Date.now() - new Date(iso).getTime();
  const mins = Math.floor(diff / 60000);
  if (mins < 60) return <span>{mins < 2 ? 'just now' : `${mins}m ago`}</span>;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return <span>{hrs}h ago</span>;
  return <span>{Math.floor(hrs / 24)}d ago</span>;
}

const STATUS_STYLE = {
  accepted: { bg: 'var(--success-bg)', color: 'var(--accent)', label: 'Accepted' },
  declined: { bg: 'var(--danger-bg)', color: 'var(--accent2)', label: 'Declined' },
  revoked:  { bg: 'var(--neutral-bg)', color: 'var(--muted)', label: 'Revoked' },
  expired:  { bg: 'var(--neutral-bg)', color: 'var(--muted)', label: 'Expired' },
};

function RequestsTab() {
  const { refreshUser } = useAuth();
  const confirm = useConfirm();
  const [pending, setPending] = useState([]);
  const [history, setHistory] = useState([]);
  const [loading, setLoading] = useState(true);
  const [acting, setActing] = useState(null);
  const [error, setError] = useState(null);

  const fetchAll = () => {
    setLoading(true);
    Promise.all([
      api.get('/api/invites/pending'),
      api.get('/api/invites/history'),
    ])
      .then(([pendingRes, historyRes]) => {
        setPending(pendingRes.data);
        setHistory(historyRes.data);
      })
      .catch(console.error)
      .finally(() => setLoading(false));
  };

  useEffect(() => { fetchAll(); }, []);

  const handleAccept = async (invite) => {
    const ok = await confirm({
      title: `Join ${invite.team_name}?`,
      message: `You'll be added as ${invite.role}. You can leave the team at any time.`,
      confirmLabel: 'Accept invite',
    });
    if (!ok) return;
    setActing(invite.id);
    setError(null);
    try {
      await api.post(`/api/invites/${invite.token}/accept`);
      await refreshUser();
      fetchAll();
    } catch (err) {
      setError(formatApiError(err));
    } finally {
      setActing(null);
    }
  };

  const handleDecline = async (invite) => {
    const ok = await confirm({
      title: 'Decline invitation?',
      message: `Decline the invite to join ${invite.team_name} as ${invite.role}? This cannot be undone.`,
      confirmLabel: 'Decline',
      danger: true,
    });
    if (!ok) return;
    setActing(invite.id);
    setError(null);
    try {
      await api.post(`/api/invites/${invite.token}/decline`);
      fetchAll();
    } catch (err) {
      setError(formatApiError(err));
    } finally {
      setActing(null);
    }
  };

  if (loading) return <div style={{ padding: 20, color: 'var(--muted)' }}>Loading...</div>;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {error && (
        <div style={{ padding: '10px 14px', borderRadius: 6, fontSize: 12, background: 'var(--accent2-dim)', color: 'var(--accent2)', display: 'flex', justifyContent: 'space-between' }}>
          {error}
          <button onClick={() => setError(null)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'inherit', fontWeight: 700 }}>×</button>
        </div>
      )}

      {/* Pending invitations */}
      {pending.length === 0 ? (
        <div className="ca-card" style={{ textAlign: 'center', padding: 40 }}>
          <div style={{ fontSize: 26, marginBottom: 10 }}>✉</div>
          <div style={{ fontWeight: 600, color: 'var(--text)', marginBottom: 4 }}>No pending invitations</div>
          <div style={{ color: 'var(--muted)', fontSize: 13 }}>Invitations to a team appear here.</div>
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {pending.map(invite => {
            const isBusy = acting === invite.id;
            const daysLeft = Math.ceil((new Date(invite.expires_at) - Date.now()) / 86400000);
            return (
              <div key={invite.id} className="ca-card" style={{ display: 'flex', alignItems: 'center', gap: 20, flexWrap: 'wrap' }}>
                <div style={{ flex: 1, minWidth: 200 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 6 }}>
                    <span style={{ fontSize: 15, fontWeight: 700, color: 'var(--text)' }}>{invite.team_name}</span>
                    <RoleBadge role={invite.role} />
                  </div>
                  <div style={{ fontSize: 12, color: 'var(--muted)' }}>
                    Invited by{' '}
                    <span style={{ color: 'var(--text)' }}>
                      {invite.invited_by_name
                        ? `${invite.invited_by_name} (${invite.invited_by_email})`
                        : invite.invited_by_email}
                    </span>
                    {' · '}
                    <RelativeTime iso={invite.created_at} />
                    {' · '}
                    <span style={{ color: daysLeft <= 2 ? 'var(--accent2)' : 'var(--muted)' }}>
                      Expires in {daysLeft} day{daysLeft !== 1 ? 's' : ''}
                    </span>
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 8 }}>
                  <button className="ca-btn ca-btn-primary ca-btn-sm" onClick={() => handleAccept(invite)} disabled={isBusy}>
                    {isBusy ? '...' : 'Accept'}
                  </button>
                  <button className="ca-btn ca-btn-ghost ca-btn-sm" onClick={() => handleDecline(invite)} disabled={isBusy}>
                    Decline
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* History */}
      {history.length > 0 && (
        <div>
          <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--muted)', textTransform: 'uppercase', letterSpacing: 0.6, marginBottom: 8 }}>
            History
          </div>
          <div className="ca-card" style={{ padding: 0, overflow: 'hidden' }}>
            <table className="ca-table">
              <thead>
                <tr>
                  <th>Team</th>
                  <th>Role</th>
                  <th>Invited by</th>
                  <th>Date</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {history.map(inv => {
                  const now = Date.now();
                  const effectiveStatus = inv.status === 'pending' && new Date(inv.expires_at) <= now
                    ? 'expired'
                    : inv.status;
                  const s = STATUS_STYLE[effectiveStatus] || STATUS_STYLE.expired;
                  return (
                    <tr key={inv.id}>
                      <td style={{ fontSize: 12, fontWeight: 500 }}>{inv.team_name}</td>
                      <td><RoleBadge role={inv.role} /></td>
                      <td style={{ fontSize: 11, color: 'var(--muted)' }}>
                        {inv.invited_by_name || inv.invited_by_email}
                      </td>
                      <td style={{ fontSize: 11, color: 'var(--muted)', whiteSpace: 'nowrap' }}>
                        {inv.accepted_at
                          ? new Date(inv.accepted_at).toLocaleDateString()
                          : new Date(inv.created_at).toLocaleDateString()}
                      </td>
                      <td>
                        <span style={{
                          display: 'inline-block', padding: '1px 8px', borderRadius: 4,
                          fontSize: 10, fontWeight: 600, background: s.bg, color: s.color,
                        }}>{s.label}</span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}

// ─── Activity helpers ─────────────────────────────────────────────────────────

// 'brief_generated' -> 'Brief generated': a readable fallback for any code the
// lists below do not name yet.
const humanize = (code) => {
  const s = String(code || '').replace(/_/g, ' ');
  return s.charAt(0).toUpperCase() + s.slice(1);
};
const fmtNum = (v) => Number(v).toLocaleString(undefined, { maximumFractionDigits: 2, useGrouping: false });
const fmtPct = (v) => `${v > 0 ? '+' : ''}${Number(v).toFixed(1)}%`;
const fmtVal = (v) => (v == null ? '—' : typeof v === 'number' ? fmtNum(v)
  : typeof v === 'object' ? JSON.stringify(v) : String(v));

// One "field: value" or "field: before → after" part. Changes come as
// {from, to} or, from the cost-model router, {old, new}; unchanged ones are dropped.
function fmtField(k, v) {
  const name = k.replace(/_/g, ' ');
  const pair = v && typeof v === 'object'
    ? ('from' in v && 'to' in v ? [v.from, v.to] : 'old' in v && 'new' in v ? [v.old, v.new] : null)
    : null;
  if (!pair) return `${name}: ${fmtVal(v)}`;
  return pair[0] === pair[1] ? null : `${name}: ${fmtVal(pair[0])} → ${fmtVal(pair[1])}`;
}

function formatActivityDetail(log) {
  const nv = log.new_value || {};
  const pv = log.previous_value || {};
  const { _impersonated_by, by, ...data } = nv;
  const label = (k) => k.replace(/_/g, ' ');
  const entity = label(log.entity_type || 'item');

  switch (log.event_type) {
    case 'create':
      return nv.name ? `Created: ${nv.name}` : `Created ${entity}`;
    case 'update': {
      const parts = Object.entries(data).map(([k, v]) => fmtField(k, v)).filter(Boolean);
      return parts.length ? parts.join(' · ') : 'Updated';
    }
    case 'delete':
      return pv.name ? `Deleted: ${pv.name}` : nv.name ? `Deleted: ${nv.name}` : `Deleted ${entity}`;
    case 'clone':
      return nv.cloned_from ? `Cloned from "${nv.cloned_from}"` : 'Cloned';
    case 'invite':
      return `Invited ${nv.email || '?'} as ${nv.role || 'member'}`;
    case 'invite_accepted':
      return `Accepted invite as ${nv.role || 'member'}`;
    case 'invite_revoked':
      return `Revoked invite for ${nv.email || '?'}${nv.role ? ` (${nv.role})` : ''}`;
    case 'update_role': {
      const from = pv.role || '?';
      const to = nv.role || '?';
      return `Role: ${from} → ${to}`;
    }
    case 'remove':
      return `Removed from team${pv.role ? ` (was ${pv.role})` : ''}`;
    case 'upload':
      return `Uploaded: ${nv.filename || nv.name || 'file'}`;
    case 'override':
      return nv.index || nv.commodity ? `Index override: ${nv.index || nv.commodity}` : 'Index value overridden';
    case 'scrape':
      return `Index source scraped${nv.url ? `: ${nv.url}` : ''}`;
    // The payloads carry no currency, so gaps are plain numbers in the cost
    // model's own currency.
    case 'brief_generated':
      return nv.gap == null
        ? 'No actual price to compare yet'
        : `Gap to should-cost: ${fmtNum(nv.gap)}${nv.gap_pct != null ? ` (${fmtPct(nv.gap_pct)})` : ''}`;
    case 'negotiation_prep_generated': {
      const claims = `${nv.claims ?? 0} supplier claim${nv.claims === 1 ? '' : 's'}`;
      return nv.gap == null ? claims : `Gap to should-cost: ${fmtNum(nv.gap)} · ${claims}`;
    }
    case 'negotiation_position_generated':
      return [nv.year && `Q${nv.quarter} ${nv.year}`, nv.region,
        nv.supplier_price != null && `supplier price ${fmtNum(nv.supplier_price)}`].filter(Boolean).join(' · ') || '—';
    case 'supplier_claim':
      return `"${nv.said || ''}"${nv.driver_label ? ` (${nv.driver_label})` : ''}`;
    case 'quote_extracted':
      return `${nv.filename || 'Quote'}: ${nv.line_count ?? 0} line${nv.line_count === 1 ? '' : 's'} read`;
    case 'ai_cost_draft':
      return `Draft for ${nv.product_name || 'a product'}${nv.lines != null ? ` (${nv.lines} lines)` : ''}`;
    case 'ai_cost_draft_promoted':
      return 'AI draft turned into a cost model';
    case 'support_thread_created':
      return `"${nv.subject || ''}"${nv.scope === 'team' ? ' (team thread)' : ''}`;
    case 'support_message_posted':
      return nv.is_staff ? 'Support replied' : 'Message posted';
    case 'support_thread_status_changed':
      return `Status: ${nv.status}`;
    case 'fork':
      return nv.name ? `Forked as "${nv.name}"` : 'Forked';
    case 'dismiss':
      return nv.driver ? `Dismissed: ${nv.driver}` : 'Dismissed';
    case 'compute':
      return `Trust score from ${nv.row_count ?? 0} prices`;
    case 'compute_all':
      return `${nv.supplier_count ?? 0} suppliers scored`;
    case 'update_role_permissions':
      return `${nv.name || 'Role'}: ${nv.permission_count ?? 0} permissions`;
    default: {
      const parts = Object.entries(data)
        .filter(([k]) => !k.startsWith('_'))
        .map(([k, v]) => fmtField(k, v))
        .filter(Boolean);
      return parts.length ? parts.join(' · ') : '—';
    }
  }
}

function userLabel(log, membersMap) {
  const m = membersMap[log.user_id];
  const name = m?.display_name ? `${m.display_name} (${log.user_email})` : (log.user_email || '—');
  if (log.new_value?._impersonated_by) {
    return (
      <span>
        <span style={{
          fontSize: 9, fontWeight: 700, background: 'var(--accent2-dim)', color: 'var(--accent2)',
          borderRadius: 3, padding: '1px 4px', marginRight: 5, textTransform: 'uppercase', letterSpacing: 0.5,
        }}>Impersonated</span>
        {name}
      </span>
    );
  }
  return name;
}

const EVENT_TYPES = [
  { value: '', label: 'All Events' },
  { value: 'create', label: 'Create' },
  { value: 'update', label: 'Update' },
  { value: 'delete', label: 'Delete' },
  { value: 'clone', label: 'Clone' },
  { value: 'invite', label: 'Invite' },
  { value: 'update_role', label: 'Role Change' },
  { value: 'remove', label: 'Remove Member' },
  { value: 'upload', label: 'Upload' },
  { value: 'override', label: 'Index Override' },
  { value: 'scrape', label: 'Scrape' },
  { value: 'invite_accepted', label: 'Invite Accepted' },
  { value: 'invite_revoked', label: 'Invite Revoked' },
  // Newer events (team-visible ones the backend logs; admin_* never reach
  // this log). Anything not listed still shows, under humanize().
  { value: 'brief_generated', label: 'Brief Generated' },
  { value: 'negotiation_prep_generated', label: 'Negotiation Prep' },
  { value: 'negotiation_position_generated', label: 'Negotiation Position' },
  { value: 'supplier_claim', label: 'Supplier Claim' },
  { value: 'quote_extracted', label: 'Quote Extracted' },
  { value: 'quote_line_confirmed', label: 'Quote Line Confirmed' },
  { value: 'quote_line_rejected', label: 'Quote Line Rejected' },
  { value: 'ai_cost_draft', label: 'AI Cost Draft' },
  { value: 'ai_cost_draft_promoted', label: 'AI Draft Promoted' },
  { value: 'load_example_data', label: 'Example Data Loaded' },
  { value: 'fork', label: 'Fork' },
  { value: 'dismiss', label: 'Dismiss' },
  { value: 'compute', label: 'Trust Score' },
  { value: 'compute_all', label: 'Trust Scores (All)' },
  { value: 'update_role_permissions', label: 'Role Permissions' },
  { value: 'support_thread_created', label: 'Support Request' },
  { value: 'support_message_posted', label: 'Support Message' },
  { value: 'support_thread_status_changed', label: 'Support Status' },
];

const ENTITY_TYPES = [
  { value: '', label: 'All Entities' },
  { value: 'cost_model', label: 'Cost Model' },
  { value: 'formula_version', label: 'Formula Version' },
  { value: 'price_data', label: 'Price Data' },
  { value: 'actual_volume', label: 'Volume' },
  { value: 'supplier', label: 'Supplier' },
  { value: 'product', label: 'Product' },
  { value: 'index_override', label: 'Index Override' },
  { value: 'index_overrides', label: 'Index Override File' },
  { value: 'index_cell', label: 'Index Cell' },
  { value: 'index_bulk', label: 'Index Bulk' },
  { value: 'team_member', label: 'Team Member' },
  { value: 'team_index_source', label: 'Index Source' },
  { value: 'scenario', label: 'Scenario' },
];

// ─── Activity Tab ─────────────────────────────────────────────────────────────

function ActivityTab() {
  const { activeTeamId } = useAuth();
  const [logs, setLogs] = useState([]);
  const [loading, setLoading] = useState(true);
  const [page, setPage] = useState(0);
  const [hasMore, setHasMore] = useState(true);
  const [entityType, setEntityType] = useState('');
  const [eventType, setEventType] = useState('');
  const [search, setSearch] = useState('');
  const [searchInput, setSearchInput] = useState('');
  const [membersMap, setMembersMap] = useState({});
  const PAGE_SIZE = 50;

  useEffect(() => {
    if (!activeTeamId) return;
    api.get(`/api/teams/${activeTeamId}/members`)
      .then(r => setMembersMap(Object.fromEntries(r.data.map(m => [m.user_id, m]))))
      .catch(() => {});
  }, [activeTeamId]);

  const fetchLogs = (reset = false) => {
    if (!activeTeamId) return;
    const p = reset ? 0 : page;
    if (reset) setPage(0);
    setLoading(true);
    const params = { team_id: activeTeamId, skip: p * PAGE_SIZE, limit: PAGE_SIZE };
    if (entityType) params.entity_type = entityType;
    if (eventType) params.event_type = eventType;
    if (search) params.search = search;
    api.get('/api/audit', { params })
      .then(res => {
        const rows = res.data;
        if (reset) setLogs(rows);
        else setLogs(prev => [...prev, ...rows]);
        setHasMore(rows.length === PAGE_SIZE);
      })
      .catch(console.error)
      .finally(() => setLoading(false));
  };

  useEffect(() => { fetchLogs(true); }, [activeTeamId, entityType, eventType, search]);

  const loadMore = () => setPage(p => p + 1);
  useEffect(() => { if (page > 0) fetchLogs(); }, [page]);

  const commitSearch = () => setSearch(searchInput.trim());
  const formatDate = (iso) => iso ? new Date(iso).toLocaleString() : '—';

  const EVENT_BADGE_STYLE = {
    create:      { bg: 'var(--success-bg)',  color: 'var(--accent)' },
    delete:      { bg: 'var(--danger-bg)',   color: 'var(--accent2)' },
    update:      { bg: 'var(--info-bg)',     color: 'var(--accent3)' },
    clone:       { bg: 'var(--info-bg)',     color: 'var(--accent3)' },
    invite:      { bg: 'var(--success-bg)',  color: 'var(--accent)' },
    update_role: { bg: 'var(--neutral-bg)',  color: 'var(--muted)' },
    remove:      { bg: 'var(--danger-bg)',   color: 'var(--accent2)' },
    upload:      { bg: 'var(--info-bg)',     color: 'var(--accent3)' },
    override:    { bg: 'var(--neutral-bg)',  color: 'var(--muted)' },
    scrape:      { bg: 'var(--neutral-bg)',  color: 'var(--muted)' },
  };

  return (
    <>
      <div className="ca-card" style={{ marginBottom: 16 }}>
        <div style={{ display: 'flex', gap: 12, alignItems: 'flex-end', flexWrap: 'wrap' }}>
          <div style={{ flex: '1 1 220px' }}>
            <label className="ca-label">Search</label>
            <div style={{ display: 'flex', gap: 6 }}>
              <input
                className="ca-input"
                placeholder="User, event type, entity…"
                value={searchInput}
                onChange={e => setSearchInput(e.target.value)}
                onKeyDown={e => e.key === 'Enter' && commitSearch()}
                style={{ flex: 1 }}
              />
              <button className="ca-btn ca-btn-ghost ca-btn-sm" onClick={commitSearch}>Search</button>
              {search && <button className="ca-btn ca-btn-ghost ca-btn-sm" onClick={() => { setSearch(''); setSearchInput(''); }}>✕</button>}
            </div>
          </div>
          <div>
            <label className="ca-label">Event</label>
            <select className="ca-select" value={eventType} onChange={e => setEventType(e.target.value)}>
              {EVENT_TYPES.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          </div>
          <div>
            <label className="ca-label">Entity</label>
            <select className="ca-select" value={entityType} onChange={e => setEntityType(e.target.value)}>
              {ENTITY_TYPES.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          </div>
          {(search || eventType || entityType) && (
            <div style={{ display: 'flex', alignItems: 'flex-end' }}>
              <button className="ca-btn ca-btn-ghost ca-btn-sm" onClick={() => {
                setSearch(''); setSearchInput(''); setEventType(''); setEntityType('');
              }}>Clear all</button>
            </div>
          )}
        </div>
      </div>

      {loading && logs.length === 0 ? (
        <div style={{ padding: 20, color: 'var(--muted)' }}>Loading…</div>
      ) : logs.length === 0 ? (
        <div className="ca-card" style={{ textAlign: 'center', padding: 48, color: 'var(--text-secondary)' }}>
          No activity found.
        </div>
      ) : (
        <div className="ca-card">
          <div className="ca-scroll-x">
            <table className="ca-table">
              <thead>
                <tr>
                  <th>When</th>
                  <th>Who</th>
                  <th>Event</th>
                  <th>Entity</th>
                  <th>Details</th>
                </tr>
              </thead>
              <tbody>
                {logs.map(log => {
                  const bs = EVENT_BADGE_STYLE[log.event_type] || { bg: 'var(--neutral-bg)', color: 'var(--muted)' };
                  return (
                    <tr key={log.id}>
                      <td style={{ fontSize: 11, color: 'var(--muted)', whiteSpace: 'nowrap' }}>
                        {formatDate(log.timestamp)}
                      </td>
                      <td style={{ fontSize: 11 }}>{userLabel(log, membersMap)}</td>
                      <td>
                        <span style={{
                          display: 'inline-block', padding: '1px 8px', borderRadius: 4,
                          fontSize: 10, fontWeight: 600, background: bs.bg, color: bs.color,
                        }}>
                          {EVENT_TYPES.find(e => e.value === log.event_type)?.label || humanize(log.event_type)}
                        </span>
                      </td>
                      <td style={{ fontSize: 11 }}>
                        <span style={{ color: 'var(--text)' }}>
                          {ENTITY_TYPES.find(e => e.value === log.entity_type)?.label || humanize(log.entity_type)}
                        </span>
                        <span style={{ color: 'var(--muted)', marginLeft: 6, fontSize: 9 }}>{log.entity_id?.slice(0, 8)}</span>
                      </td>
                      <td style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
                        {formatActivityDetail(log)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {hasMore && (
            <div style={{ textAlign: 'center', marginTop: 12 }}>
              <button className="ca-btn ca-btn-ghost" onClick={loadMore} disabled={loading}>
                {loading ? 'Loading…' : 'Load more'}
              </button>
            </div>
          )}
        </div>
      )}
    </>
  );
}

// ─── Settings Tab ─────────────────────────────────────────────────────────────

function SettingsTab() {
  const { user, teams, activeTeamId } = useAuth();
  const [settingsSection, setSettingsSection] = useState('roles');

  // active team where user is owner or admin
  const activeTeam = teams?.find(t => t.id === activeTeamId);
  const canManageRoles = activeTeam && (activeTeam.role === 'owner' || activeTeam.role === 'admin');

  return (
    <>
      <div style={{ display: 'flex', gap: 8, marginBottom: 16 }}>
        {canManageRoles && (
          <button
            className={`ca-btn ca-btn-sm ${settingsSection === 'roles' ? 'ca-btn-primary' : 'ca-btn-ghost'}`}
            onClick={() => setSettingsSection('roles')}
          >Role settings</button>
        )}
        {canManageRoles && (
          <button
            className={`ca-btn ca-btn-sm ${settingsSection === 'credentials' ? 'ca-btn-primary' : 'ca-btn-ghost'}`}
            onClick={() => setSettingsSection('credentials')}
          >Provider credentials</button>
        )}
      </div>

      {settingsSection === 'roles' && canManageRoles && activeTeamId && (
        <RoleSettingsSection teamId={activeTeamId} userRole={activeTeam.role} />
      )}
      {settingsSection === 'credentials' && canManageRoles && activeTeamId && (
        <ProviderCredentialsSection teamId={activeTeamId} userRole={activeTeam.role} />
      )}
    </>
  );
}

// ─── Role Settings Section ────────────────────────────────────────────────────

function RoleSettingsSection({ teamId, userRole }) {
  const confirm = useConfirm();
  const [roles, setRoles] = useState([]);
  const [members, setMembers] = useState([]);
  const [permissions, setPermissions] = useState([]);
  const [memberRoles, setMemberRoles] = useState([]);
  const [loading, setLoading] = useState(true);
  const [editingRole, setEditingRole] = useState(null);
  const [showNewRole, setShowNewRole] = useState(false);
  const [error, setError] = useState(null);

  const DEFAULT_ROLE_NAMES = ['Owner', 'Admin', 'Member'];

  const fetchAll = () => {
    setLoading(true);
    Promise.all([
      api.get(`/api/teams/${teamId}/roles`),
      api.get(`/api/teams/${teamId}/member-roles`),
      api.get(`/api/teams/${teamId}/available-permissions`),
    ])
      .then(([rRes, mrRes, pRes]) => {
        setRoles(rRes.data);
        setMemberRoles(mrRes.data);
        setPermissions(pRes.data);
        setMembers(mrRes.data.map(m => ({ user_id: m.user_id, email: m.email, display_name: m.display_name, membership_role: m.membership_role })));
      })
      .catch(e => setError(formatApiError(e)))
      .finally(() => setLoading(false));
  };

  useEffect(() => { fetchAll(); }, [teamId]);

  const saveRole = async (data, roleId) => {
    try {
      if (roleId) {
        await api.put(`/api/teams/${teamId}/roles/${roleId}`, data);
      } else {
        await api.post(`/api/teams/${teamId}/roles`, data);
      }
      setEditingRole(null);
      setShowNewRole(false);
      fetchAll();
    } catch (e) { setError(formatApiError(e)); }
  };

  const deleteRole = async (role) => {
    const ok = await confirm({
      title: `Delete role "${role.name}"?`,
      message: 'Members with this role will lose it. This cannot be undone.',
      confirmLabel: 'Delete role',
      danger: true,
    });
    if (!ok) return;
    try {
      await api.delete(`/api/teams/${teamId}/roles/${role.id}`);
      fetchAll();
    } catch (e) { setError(formatApiError(e)); }
  };

  const assignRole = async (userId, roleId) => {
    try {
      await api.post(`/api/teams/${teamId}/member-roles`, { user_id: userId, role_id: roleId });
      fetchAll();
    } catch (e) { setError(formatApiError(e)); }
  };

  const removeAssignment = async (userId, roleId) => {
    try {
      await api.delete(`/api/teams/${teamId}/member-roles`, { data: { user_id: userId, role_id: roleId } });
      fetchAll();
    } catch (e) { setError(formatApiError(e)); }
  };

  if (loading) return <div style={{ padding: 20, color: 'var(--muted)' }}>Loading…</div>;

  const permsByCategory = permissions.reduce((acc, p) => {
    if (!acc[p.category]) acc[p.category] = [];
    acc[p.category].push(p);
    return acc;
  }, {});

  return (
    <div>
      {error && (
        <div style={{ padding: '10px 16px', marginBottom: 12, borderRadius: 8, fontSize: 12, background: 'var(--accent2-dim)', color: 'var(--accent2)', border: '1px solid var(--danger-bg-strong)', display: 'flex', justifyContent: 'space-between' }}>
          {error}
          <button onClick={() => setError(null)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--accent2)', fontWeight: 700 }}>×</button>
        </div>
      )}

      <div className="ca-card" style={{ marginBottom: 16 }}>
        <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 14 }}>Roles</div>
        <table className="ca-table" style={{ marginBottom: 12 }}>
          <thead>
            <tr>
              <th>Role</th>
              <th>Description</th>
              <th className="center">Permissions</th>
              <th className="center">Actions</th>
            </tr>
          </thead>
          <tbody>
            {roles.map(r => (
              <Fragment key={r.id}>
                <tr>
                  <td style={{ fontWeight: 600, fontSize: 13 }}>
                    {r.name}
                    {DEFAULT_ROLE_NAMES.includes(r.name) && (
                      <span style={{ marginLeft: 6, fontSize: 9, fontWeight: 700, padding: '1px 5px', borderRadius: 3, background: 'var(--surface2)', color: 'var(--muted)' }}>default</span>
                    )}
                  </td>
                  <td style={{ fontSize: 11, color: 'var(--muted)' }}>{r.description || '—'}</td>
                  <td className="center" style={{ fontSize: 11, color: 'var(--muted)' }}>{r.permission_count}</td>
                  <td className="center">
                    <div style={{ display: 'flex', gap: 4, justifyContent: 'center' }}>
                      <button
                        className="ca-btn ca-btn-ghost ca-btn-sm"
                        onClick={() => setEditingRole(editingRole?.id === r.id ? null : r)}
                      >
                        {editingRole?.id === r.id ? 'Close' : 'Edit'}
                      </button>
                      {!DEFAULT_ROLE_NAMES.includes(r.name) && (
                        <button
                          className="ca-btn ca-btn-ghost ca-btn-sm"
                          style={{ color: 'var(--accent2)', borderColor: 'var(--accent2)' }}
                          onClick={() => deleteRole(r)}
                        >Delete</button>
                      )}
                    </div>
                  </td>
                </tr>
                {editingRole?.id === r.id && (
                  <tr>
                    <td colSpan={4} style={{ padding: '16px 20px', background: 'var(--surface2)', borderLeft: '3px solid var(--accent3)' }}>
                      <RoleForm
                        roleId={r.id}
                        teamId={teamId}
                        permissions={permissions}
                        permsByCategory={permsByCategory}
                        onSave={data => saveRole(data, r.id)}
                        onCancel={() => setEditingRole(null)}
                      />
                    </td>
                  </tr>
                )}
              </Fragment>
            ))}
          </tbody>
        </table>

        {showNewRole ? (
          <div style={{ padding: '16px', background: 'var(--surface2)', borderRadius: 8, borderLeft: '3px solid var(--accent)' }}>
            <div style={{ fontWeight: 600, fontSize: 12, marginBottom: 12 }}>New role</div>
            <RoleForm
              roleId={null}
              teamId={teamId}
              permissions={permissions}
              permsByCategory={permsByCategory}
              onSave={data => saveRole(data, null)}
              onCancel={() => setShowNewRole(false)}
            />
          </div>
        ) : (
          <button className="ca-btn ca-btn-ghost ca-btn-sm" onClick={() => setShowNewRole(true)}>+ New role</button>
        )}
      </div>

      <div className="ca-card">
        <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 14 }}>Member roles</div>
        <table className="ca-table">
          <thead>
            <tr>
              <th>Member</th>
              <th className="center">Membership Role</th>
              <th>Custom roles</th>
              <th className="center">Assign Role</th>
            </tr>
          </thead>
          <tbody>
            {memberRoles.length === 0 && (
              <tr><td colSpan={4} style={{ padding: 24, textAlign: 'center', color: 'var(--muted)' }}>No members.</td></tr>
            )}
            {memberRoles.map(m => (
              <tr key={m.user_id}>
                <td>
                  <div style={{ fontSize: 12, fontWeight: 500 }}>{m.display_name || m.email}</div>
                  {m.display_name && <div style={{ fontSize: 10, color: 'var(--muted)' }}>{m.email}</div>}
                </td>
                <td className="center"><RoleBadge role={m.membership_role} /></td>
                <td>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                    {m.assigned_roles.length === 0 ? (
                      <span style={{ fontSize: 11, color: 'var(--muted)' }}>None</span>
                    ) : m.assigned_roles.map(r => (
                      <span key={r.id} style={{
                        display: 'inline-flex', alignItems: 'center', gap: 4,
                        background: 'var(--surface2)', border: '1px solid var(--border)',
                        borderRadius: 4, padding: '2px 6px 2px 8px', fontSize: 11,
                      }}>
                        {r.name}
                        <button
                          onClick={() => removeAssignment(m.user_id, r.id)}
                          style={{ background: 'none', border: 'none', color: 'var(--accent2)', cursor: 'pointer', fontSize: 11, padding: '0 2px', lineHeight: 1 }}
                        >×</button>
                      </span>
                    ))}
                  </div>
                </td>
                <td className="center">
                  <select
                    className="ca-input"
                    style={{ fontSize: 11, padding: '3px 6px', width: 'auto' }}
                    value=""
                    onChange={e => e.target.value && assignRole(m.user_id, e.target.value)}
                  >
                    <option value="">+ Assign…</option>
                    {roles.filter(r => !m.assigned_roles.some(ar => ar.id === r.id)).map(r => (
                      <option key={r.id} value={r.id}>{r.name}</option>
                    ))}
                  </select>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function RoleForm({ roleId, teamId, permissions, permsByCategory, onSave, onCancel }) {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [selectedIds, setSelectedIds] = useState(new Set());
  const [loading, setLoading] = useState(!!roleId);

  useEffect(() => {
    if (!roleId) return;
    api.get(`/api/teams/${teamId}/roles/${roleId}`)
      .then(r => {
        setName(r.data.name);
        setDescription(r.data.description || '');
        setSelectedIds(new Set(r.data.permissions.map(p => p.id)));
      })
      .catch(console.error)
      .finally(() => setLoading(false));
  }, [roleId]);

  const togglePerm = (id) => {
    setSelectedIds(prev => {
      const n = new Set(prev);
      if (n.has(id)) n.delete(id); else n.add(id);
      return n;
    });
  };

  const toggleCategory = (perms) => {
    const allSel = perms.every(p => selectedIds.has(p.id));
    setSelectedIds(prev => {
      const n = new Set(prev);
      perms.forEach(p => allSel ? n.delete(p.id) : n.add(p.id));
      return n;
    });
  };

  if (loading) return <div style={{ padding: 12, color: 'var(--muted)' }}>Loading…</div>;

  return (
    <div>
      {!roleId && (
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 2fr', gap: 8, marginBottom: 14 }}>
          <div>
            <label className="ca-label">Name</label>
            <input className="ca-input" value={name} onChange={e => setName(e.target.value)} placeholder="e.g. Analyst" />
          </div>
          <div>
            <label className="ca-label">Description</label>
            <input className="ca-input" value={description} onChange={e => setDescription(e.target.value)} placeholder="Optional description" />
          </div>
        </div>
      )}
      {roleId && description !== undefined && (
        <div style={{ marginBottom: 14 }}>
          <label className="ca-label">Description</label>
          <input className="ca-input" value={description} onChange={e => setDescription(e.target.value)} style={{ maxWidth: 400 }} />
        </div>
      )}
      <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--muted)', marginBottom: 10, textTransform: 'uppercase', letterSpacing: '0.6px' }}>Permissions ({selectedIds.size}/{permissions.length})</div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(200px, 1fr))', gap: 10, marginBottom: 14 }}>
        {Object.entries(permsByCategory).map(([cat, perms]) => {
          const allSel = perms.every(p => selectedIds.has(p.id));
          const someSel = perms.some(p => selectedIds.has(p.id));
          return (
            <div key={cat} style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 8, padding: '8px 10px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                <span style={{ fontSize: 10, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.6px', color: allSel ? 'var(--accent)' : someSel ? 'var(--accent3)' : 'var(--muted)' }}>{cat}</span>
                <button
                  style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: 10, color: 'var(--muted)', padding: 0 }}
                  onClick={() => toggleCategory(perms)}
                >{allSel ? 'None' : 'All'}</button>
              </div>
              {perms.map(p => (
                <label key={p.id} style={{ display: 'flex', alignItems: 'center', gap: 5, cursor: 'pointer', fontSize: 11, marginBottom: 3 }}>
                  <input type="checkbox" checked={selectedIds.has(p.id)} onChange={() => togglePerm(p.id)} />
                  {p.label}
                </label>
              ))}
            </div>
          );
        })}
      </div>
      <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', borderTop: '1px solid var(--border)', paddingTop: 10 }}>
        <button className="ca-btn ca-btn-ghost ca-btn-sm" onClick={onCancel}>Cancel</button>
        <button
          className="ca-btn ca-btn-primary ca-btn-sm"
          onClick={() => onSave({ name, description, permission_ids: [...selectedIds] })}
        >Save</button>
      </div>
    </div>
  );
}
