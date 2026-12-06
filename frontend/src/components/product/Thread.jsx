import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import api, { formatApiError } from '../../api';
import OutcomeForm, { SAVING_VOLUME } from './OutcomePanel';
import { NEG_STATES, negState, perUnit, aboutMoney, fmtDate } from './phUtils';
import './thread.css';

/* One thread on the product page (consolidation C9): the story of this line,
 * oldest first, and one box at its end to add to it.
 *
 * Read: GET /api/cost-models/:id/thread (services/product_home.thread), which
 * merges status changes, the supplier's claims, team notes, the recorded
 * outcome and the Strategy actions that name the line. Every add goes through
 * the endpoint that already owns it:
 *   note     POST /api/cost-models/:id/notes             (any member)
 *   claim    POST /api/negotiation-prep/:id/claims        (any member; checked on the prep page)
 *   status   PUT  /api/cost-models/:id/flag               (cost_models.edit)
 *   action   POST /api/strategy/categories/:slug/actions  (strategy.edit, names this line)
 *   outcome  the outcome form (OutcomePanel.jsx)          (cost_models.edit)
 * The add box carries id="outcome", so /portfolio/:id#outcome lands on the
 * outcome form. */

const KIND = {
  status: 'Status',
  claim: 'Claim',
  note: 'Note',
  outcome: 'Outcome',
  action: 'Action added',
  action_status: 'Action update',
};

const STATUS_TONE = { Done: 'good', 'In progress': 'info', Blocked: 'bad', 'Not started': 'muted' };

const fmtWhen = (iso) => {
  if (!iso) return 'before this record starts';
  const d = new Date(iso);
  return d.toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
};

// @email mentions stand out (the server emails the teammate).
const renderBody = (body) => body.split(/(@[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})/g).map((p, i) => (
  /^@[A-Za-z0-9._%+-]+@/.test(p) ? <span key={i} className="pt-mention">{p}</span> : <span key={i}>{p}</span>
));

const stateChip = (key) => {
  const s = negState(key);
  const tone = s.key === 'none' ? 'muted' : s.key === 'agreed' ? 'good' : s.key === 'in_negotiation' ? 'warn' : 'info';
  return <span className={`ph-chip ${tone}`}><i aria-hidden /> {s.short}</span>;
};

const signedPctText = (v) => (v == null ? null : `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v)}%`);

function Meta({ kind, by, at, extra }) {
  return (
    <div className="pt-meta">
      <span className="pt-kind">{kind}</span>
      <span>{by ? `${by} · ` : ''}{fmtWhen(at)}</span>
      {extra}
    </div>
  );
}

function NoteBody({ n, onReply, onDelete, reply }) {
  return (
    <div>
      {reply && <Meta kind="Reply" by={n.by} at={n.at} />}
      <div className="pt-body pre">{renderBody(n.body)}</div>
      <div className="pt-links">
        {onReply && <button type="button" onClick={onReply}>Reply</button>}
        {n.can_delete && <button type="button" className="danger" onClick={() => onDelete(n.note_id)}>Delete</button>}
      </div>
    </div>
  );
}

function Entry({ e, home, onReply, onDelete }) {
  const ccy = home.currency;
  const unit = home.unit;
  const supplier = home.supplier_name || 'The supplier';
  const prepHref = `/negotiate/${home.cost_model_id}/prep`;
  switch (e.kind) {
    case 'status':
      return (
        <>
          <Meta kind={KIND.status} by={e.by} at={e.at} />
          <div className="pt-body">{stateChip(e.from)} <span aria-hidden>→</span> {stateChip(e.to)}</div>
        </>
      );
    case 'claim':
      return (
        <>
          <Meta kind={`${KIND.claim} from ${supplier}`} by={e.by ? `logged by ${e.by}` : null} at={e.at} />
          <div className="pt-said">“{e.said}”</div>
          <div className="pt-sub">
            {e.driver_label ? <>About <b>{e.driver_label}</b></> : 'Not tied to a cost line'}
            {e.claimed_change_pct != null ? <> · they claim {signedPctText(e.claimed_change_pct)}</> : null}
            {e.period_label ? <> · for {e.period_label}</> : null}
            {' · '}<Link to={prepHref}>Check against indexes</Link>
          </div>
        </>
      );
    case 'note':
      return (
        <>
          <Meta kind={KIND.note} by={e.by} at={e.at} />
          <NoteBody n={e} onReply={() => onReply(e)} onDelete={onDelete} />
          {e.replies?.length > 0 && (
            <div className="pt-replies">
              {e.replies.map((r) => <NoteBody key={r.note_id} n={r} reply onDelete={onDelete} />)}
            </div>
          )}
        </>
      );
    case 'outcome': {
      const red = e.reduction_vs_last_paid;
      return (
        <>
          <Meta kind={KIND.outcome} by={e.by} at={e.at} />
          <div className="pt-outcome-line">
            Agreed <em>{perUnit(e.agreed_price, ccy, unit)}</em> with {home.supplier_name || 'the supplier'} from {e.from_label}
            {red != null && <>, {perUnit(Math.abs(red), ccy, unit, { scale: e.agreed_price })} {red < 0 ? 'above' : 'below'} the last price paid</>}.
          </div>
          <div className="pt-sub">
            Last price paid {perUnit(e.last_paid, ccy, unit)} ({e.last_paid_label})
            {red != null && red >= 0 && e.reduction_per_year != null
              ? <>. Saves about {aboutMoney(e.reduction_per_year, ccy)} a year {SAVING_VOLUME}.</> : '.'}
          </div>
          {e.parts?.length > 0 && (
            <ul className="pt-parts">
              {e.parts.map((p) => (
                <li key={p.id}>
                  {p.kind === 'status' ? 'Status set to Agreed'
                    : p.kind === 'action_status' ? `Action done: ${p.title}`
                      : (
                        <>Note: <span className="pt-body pre">{renderBody(p.body)}</span>
                          {p.can_delete && (
                            <span className="pt-links pt-inline">
                              <button type="button" className="danger" onClick={() => onDelete(p.note_id)}>Delete</button>
                            </span>
                          )}
                        </>
                      )}
                </li>
              ))}
            </ul>
          )}
        </>
      );
    }
    case 'action':
      return (
        <>
          <Meta kind={KIND.action} by={e.by} at={e.at}
            extra={<span className={`ph-chip ${STATUS_TONE[e.status] || 'muted'}`}>{e.status}</span>} />
          <div className="pt-body">
            <Link to={`/strategy/${encodeURIComponent(e.playbook_slug)}?tab=actions`}>{e.title}</Link>
          </div>
          <div className="pt-sub">
            {e.assignee?.name ? `${e.assignee.name} · ` : 'No owner · '}
            {e.due_date ? <span className={e.overdue ? 'ph-up' : ''}>{e.overdue ? 'overdue, was due ' : 'due '}{fmtDate(e.due_date)}</span> : 'no due date'}
            {e.lever?.title ? <> · <span title={e.lever.title}>lever #{e.lever.number}</span></> : null}
          </div>
        </>
      );
    case 'action_status':
      return (
        <>
          <Meta kind={KIND.action_status} by={e.by} at={e.at} />
          <div className="pt-body">
            <Link to={`/strategy/${encodeURIComponent(e.playbook_slug)}?tab=actions`}>{e.title}</Link>:{' '}
            {e.from || 'new'} <span aria-hidden>→</span> <b>{e.to}</b>
          </div>
        </>
      );
    default:
      return null;
  }
}

const SHOW_LAST = 8;

export default function Thread({ home, cm, mode, onMode, onHomeChanged }) {
  const costModelId = home.cost_model_id;
  const supplier = home.supplier_name || 'the supplier';
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [showAll, setShowAll] = useState(false);
  const [replyTo, setReplyTo] = useState(null);       // { note_id, by }
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);               // { ok|err, text }

  // Form state, one per mode.
  const [noteBody, setNoteBody] = useState('');
  const [said, setSaid] = useState('');
  const [driver, setDriver] = useState('');
  const [claimPct, setClaimPct] = useState('');
  const [actTitle, setActTitle] = useState('');
  const [actSlug, setActSlug] = useState('');
  const [actDue, setActDue] = useState('');

  const load = useCallback(() => api.get(`/api/cost-models/${costModelId}/thread`)
    .then(({ data: d }) => { setData(d); setError(null); })
    .catch((err) => setError(formatApiError(err))), [costModelId]);

  useEffect(() => { load(); }, [load]);

  // Rights from the product home (the same checks the endpoints make).
  const canEdit = !!home.can_edit;
  const strat = home.strategy;
  const cats = strat?.categories || [];
  const canAction = !!strat?.can_edit && cats.length > 0;
  const modes = [
    { key: 'note', label: 'Note' },
    { key: 'claim', label: 'Claim' },
    ...(canEdit ? [{ key: 'status', label: 'Status' }] : []),
    ...(strat?.can_edit ? [{ key: 'action', label: 'Action' }] : []),
    ...(canEdit ? [{ key: 'outcome', label: 'Outcome' }] : []),
  ];
  const active = modes.some((m) => m.key === mode) ? mode : 'note';
  const pick = (k) => { setMsg(null); onMode(k); };

  const after = async (text, { home: homeToo = false } = {}) => {
    setMsg({ ok: true, text });
    await load();
    if (homeToo) onHomeChanged?.();
  };
  const fail = (err) => setMsg({ ok: false, text: formatApiError(err) });

  const postNote = async () => {
    if (!noteBody.trim()) return;
    setBusy(true); setMsg(null);
    try {
      await api.post(`/api/cost-models/${costModelId}/notes`, { body: noteBody.trim(), parent_note_id: replyTo?.note_id || null });
      setNoteBody(''); setReplyTo(null);
      await after(replyTo ? 'Reply added.' : 'Note added.');
    } catch (err) { fail(err); } finally { setBusy(false); }
  };

  const deleteNote = async (noteId) => {
    try {
      await api.delete(`/api/cost-models/${costModelId}/notes/${noteId}`);
      await load();
    } catch (err) { fail(err); }
  };

  const period = data?.claim_period || (home.answer?.as_of_year
    ? { year: home.answer.as_of_year, quarter: home.answer.as_of_quarter, label: home.answer.as_of_label } : null);
  const logClaim = async () => {
    if (!said.trim() || !period) return;
    setBusy(true); setMsg(null);
    const pct = claimPct === '' ? null : Number(claimPct);
    try {
      await api.post(`/api/negotiation-prep/${costModelId}/claims`, {
        said: said.trim(), year: period.year, quarter: period.quarter,
        driver_label: driver || null,
        claimed_change_pct: pct != null && Number.isFinite(pct) ? pct : null,
      });
      setSaid(''); setDriver(''); setClaimPct('');
      await after('Claim logged. Negotiation preparation checks it against the index move.');
    } catch (err) { fail(err); } finally { setBusy(false); }
  };

  // The thread's read is refreshed before the page's, so it is the freshest.
  const state = data?.negotiation_state ?? (home.negotiation_state || 'none');
  const setStatus = async (key) => {
    if (key === state) return;
    setBusy(true); setMsg(null);
    try {
      await api.put(`/api/cost-models/${costModelId}/flag`, { negotiation_state: key });
      await after(`Status set to ${negState(key).label}.`, { home: true });
    } catch (err) { fail(err); } finally { setBusy(false); }
  };

  const slug = actSlug || cats[0]?.slug || '';
  const addAction = async () => {
    if (!actTitle.trim() || !slug) return;
    setBusy(true); setMsg(null);
    try {
      await api.post(`/api/strategy/categories/${encodeURIComponent(slug)}/actions`, {
        title: actTitle.trim(), cost_model_id: costModelId,
        supplier_id: home.supplier_id ?? null, due_date: actDue || null,
      }, { params: { team_id: home.team_id } });
      setActTitle(''); setActDue('');
      await after('Action added to the plan, named for this line.', { home: true });
    } catch (err) { fail(err); } finally { setBusy(false); }
  };

  const entries = data?.entries || [];
  const hidden = showAll ? 0 : Math.max(0, entries.length - SHOW_LAST);
  const shown = entries.slice(hidden);
  const since = data?.state_since;
  const cat = cats[0];
  const moreOpen = data?.category_open || 0;

  return (
    <section className="ph-panel pt-thread" id="thread" aria-labelledby="pt-title">
      <div className="ph-panel-head">
        <div>
          <div className="ph-panel-kicker">History</div>
          <h2 className="ph-panel-title" id="pt-title">Line history</h2>
          <div className="ph-panel-sub">
            Status changes, what {supplier} claimed, team notes, the outcome and the actions on this line, oldest first.
          </div>
        </div>
        <div className="pt-state">
          {stateChip(state)}
          <small>{since ? `since ${fmtDate(since.at)}${since.by ? `, set by ${since.by}` : ''}` : state !== 'none' ? 'set before this record starts' : 'no status set yet'}</small>
        </div>
      </div>

      {error && <div className="pt-err">Could not read the thread: {error}</div>}
      {!data && !error && <div className="pt-empty">Loading…</div>}
      {data && entries.length === 0 && (
        <div className="pt-empty">
          Nothing is recorded on this line yet. Add a note, log what {supplier} claims, or add an action below.
        </div>
      )}
      {hidden > 0 && (
        <button type="button" className="ca-btn ca-btn-ghost ca-btn-sm pt-earlier" onClick={() => setShowAll(true)}>
          Show {hidden} earlier {hidden === 1 ? 'entry' : 'entries'}
        </button>
      )}
      {shown.length > 0 && (
        <ol className="pt-list">
          {shown.map((e) => (
            <li key={e.id} className={`pt-entry ${e.kind}`}>
              <span className="pt-dot" aria-hidden />
              <Entry e={e} home={home}
                onReply={(n) => { setReplyTo({ note_id: n.note_id, by: n.by }); onMode('note'); }}
                onDelete={deleteNote} />
            </li>
          ))}
        </ol>
      )}

      <div className="pt-compose" id="outcome">
        <div className="pt-compose-title">Add to the thread</div>
        <div className="pt-modes" role="tablist" aria-label="What to add">
          {modes.map((m) => (
            <button key={m.key} type="button" role="tab" aria-selected={active === m.key} onClick={() => pick(m.key)}>
              {m.label}
            </button>
          ))}
        </div>

        {active === 'note' && (
          <div className="pt-form">
            {replyTo && (
              <div className="pt-hint">
                Replying to {replyTo.by || 'a note'} · <button type="button" className="ca-btn-link" onClick={() => setReplyTo(null)}>cancel</button>
              </div>
            )}
            <label className="ca-label" htmlFor="pt-note">Note for the team</label>
            <textarea id="pt-note" className="ca-input" value={noteBody} onChange={(ev) => setNoteBody(ev.target.value)}
              placeholder="Note for the team (@name@email notifies a teammate)" />
            <div className="pt-actions">
              <button type="button" className="ca-btn ca-btn-primary ca-btn-sm" onClick={postNote} disabled={busy || !noteBody.trim()}>
                {busy ? 'Adding…' : replyTo ? 'Add the reply' : 'Add the note'}
              </button>
            </div>
          </div>
        )}

        {active === 'claim' && (
          <div className="pt-form">
            <label className="ca-label" htmlFor="pt-said">What did {supplier} say? Use their words.</label>
            <textarea id="pt-said" className="ca-input" value={said} onChange={(ev) => setSaid(ev.target.value)}
              placeholder="e.g. Energy costs are up 20% since last year" />
            <div className="pt-row2">
              <div>
                <label className="ca-label" htmlFor="pt-driver">Which cost line is it about?</label>
                <select id="pt-driver" className="ca-select" value={driver} onChange={(ev) => setDriver(ev.target.value)}>
                  <option value="">Not sure, or none</option>
                  {(data?.claim_drivers || []).map((d) => <option key={d} value={d}>{d}</option>)}
                </select>
              </div>
              <div>
                <label className="ca-label" htmlFor="pt-claim-pct">The change they claim, in % (optional)</label>
                <input id="pt-claim-pct" className="ca-input" type="number" step="any" inputMode="decimal"
                  value={claimPct} onChange={(ev) => setClaimPct(ev.target.value)} placeholder="e.g. 20" />
              </div>
            </div>
            <div className="pt-hint">
              Logged for {period?.label || 'the latest quarter'}, the quarter today&apos;s figures are for.
              {' '}<Link to={`/negotiate/${costModelId}/prep`}>Prepare negotiation</Link> checks each claim against its index move.
            </div>
            <div className="pt-actions">
              <button type="button" className="ca-btn ca-btn-primary ca-btn-sm" onClick={logClaim} disabled={busy || !said.trim() || !period}>
                {busy ? 'Logging…' : 'Log the claim'}
              </button>
            </div>
          </div>
        )}

        {active === 'status' && (
          <div className="pt-form">
            <div className="ph-seg" role="group" aria-label="Negotiation status">
              {NEG_STATES.map((s) => (
                <button key={s.key} type="button" className={state === s.key ? 'on' : ''}
                  aria-pressed={state === s.key} disabled={busy} onClick={() => setStatus(s.key)}>
                  {s.label}
                </button>
              ))}
            </div>
            <div className="pt-hint">
              A price agreed? Use <button type="button" className="ca-btn-link" onClick={() => pick('outcome')}>Outcome</button>:
              {' '}it sets the status to Agreed and records the price in one save.
            </div>
          </div>
        )}

        {active === 'action' && (
          !canAction ? (
            <div className="pt-hint">
              Not in a Strategy category yet: an action needs one. <Link to="/strategy">Strategy</Link>
            </div>
          ) : (
            <div className="pt-form">
              <label className="ca-label" htmlFor="pt-act">What needs doing?</label>
              <input id="pt-act" className="ca-input" value={actTitle} onChange={(ev) => setActTitle(ev.target.value)}
                placeholder={`e.g. Ask ${supplier} for an index-linked price from next quarter`} />
              <div className="pt-row2">
                <div>
                  <label className="ca-label" htmlFor="pt-act-cat">In the plan for</label>
                  {cats.length > 1 ? (
                    <select id="pt-act-cat" className="ca-select" value={slug} onChange={(ev) => setActSlug(ev.target.value)}>
                      {cats.map((c) => <option key={c.slug} value={c.slug}>{c.name}</option>)}
                    </select>
                  ) : <div id="pt-act-cat" style={{ padding: '9px 0', fontSize: 13 }}>{cats[0].name}</div>}
                </div>
                <div>
                  <label className="ca-label" htmlFor="pt-act-due">Due (optional)</label>
                  <input id="pt-act-due" className="ca-input" type="date" value={actDue} onChange={(ev) => setActDue(ev.target.value)} />
                </div>
              </div>
              <div className="pt-hint">The action names this line and {supplier}, and shows in the category&apos;s actions too.</div>
              <div className="pt-actions">
                <button type="button" className="ca-btn ca-btn-primary ca-btn-sm" onClick={addAction} disabled={busy || !actTitle.trim()}>
                  {busy ? 'Adding…' : 'Add the action'}
                </button>
              </div>
            </div>
          )
        )}

        {active === 'outcome' && (
          <OutcomeForm home={home} cm={cm} onSaved={async () => { await load(); onHomeChanged?.(); }} />
        )}

        {msg && <div className={msg.ok ? 'pt-ok' : 'pt-err'} role="status" style={{ marginTop: 8 }}>{msg.text}</div>}
        {!canEdit && (
          <div className="pt-hint" style={{ marginTop: 10 }}>
            This role can add notes{strat?.can_edit ? ', claims and actions' : ' and claims'}. Status and outcome need edit rights.
          </div>
        )}
      </div>

      {cat && (
        <div className="ph-foot-link">
          <Link to={`/strategy/${encodeURIComponent(cat.slug)}?tab=actions`}>
            {moreOpen > 0 ? `${moreOpen} more open ${moreOpen === 1 ? 'action' : 'actions'} in ${cat.name}` : `All ${cat.name} actions`}
          </Link>
        </div>
      )}
    </section>
  );
}
