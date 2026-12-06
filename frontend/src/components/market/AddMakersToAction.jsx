import { useEffect, useId, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import api, { formatApiError } from '../../api';
import { useToast } from '../Toast';
import { fmt } from '../intel';

/* "Add these makers to an action →" (J3, for a person who may not track a
 * chemical). A member asked for a quote or a maker check can still act: the
 * makers named for this chemical (in the region shown, each with its
 * evidence level) are appended to one of the team's open strategy actions,
 * their own first.
 *
 *   picker   ws.open_actions (GET /api/intel/products/{pid}/workspace)
 *   read     GET /api/strategy/categories/{slug}/actions   the action's text now
 *   write    PUT /api/strategy/actions/{id}                 {description}, strategy.edit
 *
 * Two steps, never one click: pick an action, then confirm. The same block
 * is never added twice to one action. */

const today = () => new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
const dueLabel = (iso) => new Date(`${iso}T00:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });

/* The named makers of a chemical, for the region shown: makers confirmed
 * there first, then those whose region the source does not state. No
 * distributors, no unnamed buckets. */
export function makersForAction(product, region, ourProducers = {}) {
  const sure = [];
  const unsure = [];
  const seen = new Set();
  (product.suppliers || []).forEach((s) => {
    const named = (s.producers || []).filter((p) => p.producer_id && !p.is_bucket);
    if (!named.length || s.is_bucket || s.evidence?.code === 'distributor') return;
    const name = named.length === 1 ? (named[0].name || s.name) : s.name;
    if (!name || seen.has(name)) return;
    const made = s.regions || [];
    const confirmed = !region || (!s.region_uncertain && made.includes(region));
    if (!confirmed && !s.region_uncertain) return;
    seen.add(name);
    const row = {
      name,
      hq: s.hq || null,
      evidence: s.evidence?.label || null,
      ours: named.some((p) => ourProducers[p.producer_id]),
    };
    (confirmed ? sure : unsure).push(row);
  });
  return { sure, unsure };
}

function makerLine(m) {
  return `- ${m.name}${m.hq ? ` (${m.hq})` : ''}${m.evidence ? ` · ${m.evidence}` : ''}${m.ours ? ' · our supplier' : ''}`;
}

export function makersBlock(product, region, makers) {
  const name = product.name || product.pid;
  const head = `Makers of ${name} (${product.pid})${region ? `, made in ${region}` : ', any region'}:`;
  const lines = [head, ...makers.sure.map(makerLine)];
  if (makers.unsure.length) {
    lines.push(region ? 'Region not stated, may make it here:' : 'Region not stated:');
    lines.push(...makers.unsure.map(makerLine));
  }
  lines.push(`(From the CostAdvisor Library, ${today()}. Evidence levels vary: a lead, not a qualified source.)`);
  return { head, text: lines.join('\n') };
}

function Picker({ product, ws, region, makers, onClose }) {
  const { addToast } = useToast();
  const ids = useId();
  const actions = ws.open_actions || [];
  const [pick, setPick] = useState(actions.find((x) => x.mine)?.id || null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(null); // {action, already}
  const [error, setError] = useState(null);
  const block = useMemo(() => makersBlock(product, region, makers), [product, region, makers]);
  const chosen = actions.find((x) => x.id === pick) || null;

  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape' && !busy) onClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [busy, onClose]);

  const save = async () => {
    if (!chosen || busy) return;
    setBusy(true);
    setError(null);
    const teamId = ws.team.id;
    try {
      // The action's text as it is now, from the category plan's own list.
      const { data } = await api.get(`/api/strategy/categories/${encodeURIComponent(chosen.category.slug)}/actions`, {
        params: { team_id: teamId },
      });
      const current = (data.actions || []).find((x) => String(x.id) === chosen.id);
      if (!current) throw new Error('That action is no longer in the plan.');
      const before = current.description || '';
      if (before.includes(block.head)) {
        setDone({ action: chosen, already: true });
      } else {
        const description = before.trim() ? `${before.replace(/\s+$/, '')}\n\n${block.text}` : block.text;
        await api.put(`/api/strategy/actions/${chosen.id}`, { description }, { params: { team_id: teamId } });
        setDone({ action: chosen, already: false });
        addToast(`Producers added to “${chosen.title}”.`, 'success');
      }
    } catch (err) {
      setError(err?.response ? formatApiError(err) : (err?.message || 'Could not add them.'));
    }
    setBusy(false);
  };

  const planHref = (a) => `/strategy/${encodeURIComponent(a.category.slug)}?tab=actions`;

  return (
    <div className="jm-dlg-back" role="presentation" onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) onClose(); }}>
      <div className="jm-dlg jm-am" role="dialog" aria-modal="true" aria-labelledby={`${ids}-t`}>
        <div className="jm-dlg-head">
          <h2 className="jm-dlg-title" id={`${ids}-t`}>Add producers to an action</h2>
          <p className="jm-dlg-sub">
            {fmt.plural(makers.sure.length + makers.unsure.length, 'producer')} of {product.name || product.pid}
            {region ? ` in ${region}` : ''}, with their evidence level, are appended to the action’s notes.
          </p>
        </div>
        <div className="jm-dlg-body">
          {done ? (
            <div className="jm-am-done" role="status">
              <strong>{done.already ? 'Already there.' : 'Added.'}</strong>{' '}
              {done.already
                ? <>“{done.action.title}” already lists these producers.</>
                : <>The producers are in the notes of “{done.action.title}”.</>}
            </div>
          ) : actions.length === 0 ? (
            <p className="jm-am-empty">
              No open action in this team. Actions are created in a category strategy.
            </p>
          ) : (
            <fieldset className="jm-am-list">
              <legend className="jm-field-label">Which action</legend>
              {actions.map((x) => (
                <label key={x.id} className={`jm-am-opt${pick === x.id ? ' on' : ''}`}>
                  <input type="radio" name={`${ids}-a`} value={x.id} checked={pick === x.id} onChange={() => setPick(x.id)} />
                  <span className="jm-am-main">
                    <span className="jm-am-title">{x.title}</span>
                    <span className="jm-am-meta">
                      {x.category.name} · {x.mine ? 'assigned to me' : (x.assignee || 'unassigned')} · {x.status}
                      {x.due_date ? ` · due ${dueLabel(x.due_date)}` : ''}
                      {x.overdue ? ' · overdue' : ''}
                    </span>
                  </span>
                </label>
              ))}
            </fieldset>
          )}
          {!done && actions.length > 0 && (
            <div className="jm-field">
              <span className="jm-field-label">What is added</span>
              <pre className="jm-am-preview">{block.text}</pre>
            </div>
          )}
          {error && <div className="jm-dlg-err" role="alert">{error}</div>}
        </div>
        <div className="jm-dlg-foot">
          <span className="jm-dlg-what">Appended to the action’s notes; nothing else in it changes.</span>
          <div className="jm-next-acts">
            <button type="button" className="ca-btn ca-btn-ghost ca-btn-sm" onClick={onClose} disabled={busy}>{done ? 'Close' : 'Cancel'}</button>
            {done ? (
              <Link className="ca-btn ca-btn-primary ca-btn-sm" to={planHref(done.action)}>Open category actions</Link>
            ) : actions.length === 0 ? (
              product.playbook?.slug
                ? <Link className="ca-btn ca-btn-primary ca-btn-sm" to={`/strategy/${encodeURIComponent(product.playbook.slug)}?tab=actions`}>Open category strategy</Link>
                : null
            ) : (
              <button type="button" className="ca-btn ca-btn-primary ca-btn-sm jm-am-confirm" onClick={save} disabled={!chosen || busy}>
                {busy ? 'Adding…' : 'Add to this action'}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

/* The button and, when open, the picker. `region` is the region the makers
 * are shown for (null = every region). Renders nothing without a team or
 * when the person cannot read the team's plans. */
export default function AddMakersToAction({ product, ws, region = null, primary = true }) {
  const [open, setOpen] = useState(false);
  const makers = useMemo(() => makersForAction(product, region, ws?.our_producers || {}),
    [product, region, ws?.our_producers]);
  if (!ws?.team || !ws.can?.['strategy.view']) return null;
  if (!makers.sure.length && !makers.unsure.length) return null;
  const canEdit = !!ws.can['strategy.edit'];
  const cls = `ca-btn ${primary ? 'ca-btn-primary' : 'ca-btn-ghost'} ca-btn-sm`;
  return (
    <>
      {!canEdit && (
        <span className="jm-ws-note">Actions are read-only for this role.</span>
      )}
      <button type="button" className={`${cls} jm-am-open`} onClick={() => setOpen(true)} disabled={!canEdit}
        title={canEdit ? 'Append these producers, with their evidence level, to one of the team’s open actions' : undefined}>
        Add producers to an action
      </button>
      {open && <Picker product={product} ws={ws} region={region} makers={makers} onClose={() => setOpen(false)} />}
    </>
  );
}
