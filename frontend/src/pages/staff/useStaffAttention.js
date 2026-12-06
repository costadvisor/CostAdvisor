/* What needs staff attention, read from the endpoints the staff tools already
 * use (no new endpoint). Loaded once when the Staff area opens; the Overview
 * can ask again.
 *
 * Each block is asked only of a role that may read it, so a support agent
 * never sends a super-admin request. Blocks load side by side and fail on
 * their own: one broken endpoint leaves the other cards standing.
 *
 * `menuCounts` carries only what someone is waiting on (customers, people
 * asking for access, refreshes that broke). Backlogs (data quality, curation)
 * are always above zero, so a count on them in the menu would only be noise. */
import { useCallback, useEffect, useState } from 'react';
import api, { formatApiError } from '../../api';
import { useAuth } from '../../AuthContext';

// FastAPI reads a repeated query parameter as a list; axios' default would
// send grade[]=… and match nothing (the same note as in Curation).
const REPEAT = { paramsSerializer: { indexes: null } };
// The editorial list has no total, and each block carries its text, so the
// overview counts at most this many and says "or more" beyond it.
export const EDITORIAL_CAP = 100;

const sum = (o) => Object.values(o || {}).reduce((a, b) => a + b, 0);
const pending = (rows) => (rows || []).filter((r) => r.status === 'pending').length;

async function settle(jobs) {
  const keys = Object.keys(jobs);
  const res = await Promise.allSettled(keys.map((k) => jobs[k]()));
  return Object.fromEntries(keys.map((k, i) => [k, res[i].status === 'fulfilled'
    ? { ok: true, data: res[i].value }
    : { ok: false, error: formatApiError(res[i].reason) || 'Could not load this.' }]));
}

async function loadAttention({ isSuperAdmin, isSupportStaff, teamId }) {
  const jobs = {};
  if (isSuperAdmin || isSupportStaff) {
    jobs.support = async () => {
      const { data } = await api.get('/api/support/threads');
      const open = data.filter((t) => t.status === 'open')
        .sort((a, b) => new Date(a.updated_at) - new Date(b.updated_at));
      return { open: open.length, waitingOnCustomer: data.filter((t) => t.status === 'pending').length, oldest: open[0] || null };
    };
  }
  if (isSuperAdmin) {
    jobs.requests = async () => {
      const [acc, demo] = await Promise.all([api.get('/api/admin/access-requests'), api.get('/api/admin/demo-requests')]);
      return { access: pending(acc.data), demo: pending(demo.data) };
    };
    jobs.refresh = async () => {
      const { data } = await api.get('/api/refresh/overview');
      return { counts: data.counts, alerts: data.alerts || [], lastCheck: data.last_check || null };
    };
    jobs.quality = async () => {
      const [c, g, runs] = await Promise.all([
        api.get('/api/validation/findings', { params: { severity: 'contradiction', limit: 1 } }),
        api.get('/api/validation/findings', { params: { severity: 'gap', limit: 1 } }),
        api.get('/api/validation/runs', { params: { limit: 1 } }),
      ]);
      return { contradictions: c.data.total, gaps: g.data.total, lastRun: runs.data.runs?.[0] || null };
    };
    jobs.stale = async () => {
      const { data } = await api.get('/api/staleness/texts', { params: { limit: 1 } });
      return { total: sum(data.counts), ageOnly: data.age_only || 0 };
    };
    // The other three curation queues read through a team's permissions.
    if (teamId) {
      jobs.queues = async () => {
        const [trust, editorial, dims] = await Promise.all([
          api.get('/api/formulas/review-queue', {
            params: { team_id: teamId, grade: ['blocked', 'low'], needs_review: true, limit: 1 }, ...REPEAT,
          }),
          api.get('/api/editorial/blocks', {
            params: { team_id: teamId, provenance: ['imported', 'ai_draft', 'human_edited'], limit: EDITORIAL_CAP }, ...REPEAT,
          }),
          api.get('/api/dimensions/unresolved', { params: { team_id: teamId } }),
        ]);
        return {
          trust: trust.data.total,
          editorial: editorial.data.length,
          editorialCapped: editorial.data.length >= EDITORIAL_CAP,
          dimensions: dims.data.length,
        };
      };
    }
  }
  return settle(jobs);
}

function menuCountsFrom(r) {
  const out = {};
  if (r.support?.ok) out.support = { n: r.support.data.open, urgent: true, title: 'Customer threads waiting for our reply' };
  if (r.requests?.ok) {
    const n = r.requests.data.access + r.requests.data.demo;
    out.users = { n, urgent: true, title: 'Access and demo requests waiting for an answer' };
  }
  if (r.refresh?.ok) {
    const { failing, late } = r.refresh.data.counts;
    out.refresh = { n: failing + late, urgent: failing > 0, title: `${failing} failing, ${late} late` };
  }
  return out;
}

export default function useStaffAttention(ctx) {
  const { activeTeamId } = useAuth();
  const [state, setState] = useState({ loading: true, results: {}, at: null });
  const isSuperAdmin = !!ctx?.isSuperAdmin;
  const isSupportStaff = !!ctx?.isSupportStaff;
  const enabled = !!ctx;

  const reload = useCallback(async () => {
    if (!enabled) return;
    setState((s) => ({ ...s, loading: true }));
    const results = await loadAttention({ isSuperAdmin, isSupportStaff, teamId: activeTeamId });
    setState({ loading: false, results, at: new Date() });
  }, [enabled, isSuperAdmin, isSupportStaff, activeTeamId]);

  useEffect(() => { reload(); }, [reload]);

  return { ...state, menuCounts: menuCountsFrom(state.results), reload };
}
