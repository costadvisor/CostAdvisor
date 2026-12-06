/* The contact log: calls, emails, meetings, samples shipped, lab results and
 * notes, newest first. Each entry can carry a follow-up with a due date and
 * an owner; "Done" closes it, overdue ones show in red. Dates and the
 * overdue flag come from the server. */
import { useState } from 'react';
import { useAlert, useConfirm } from '../../components/ConfirmDialog';
import { date } from '../../utils/format';
import { Empty, Field, FormFoot, Mark, labelsOf, send, text } from './recordUi';

function LogForm({ initial, today, kinds, members, meId, requests, onCancel, onSave }) {
  const [f, setF] = useState(() => ({
    kind: initial?.kind || 'call',
    occurred_on: initial?.occurred_on || today || '',
    summary: initial?.summary || '',
    follow_up: initial?.follow_up || '',
    due_date: initial?.due_date || '',
    owner_id: initial ? (initial.owner?.id || '') : (members.some((m) => m.user_id === meId) ? meId : ''),
    request_id: initial?.request_id || '',
  }));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const set = (k) => (e) => setF((p) => ({ ...p, [k]: e.target.value }));
  const hasFollowUp = !!(text(f.follow_up) || f.due_date);

  const submit = async (e) => {
    e.preventDefault();
    const body = {
      kind: f.kind, occurred_on: f.occurred_on || null, summary: f.summary.trim(),
      follow_up: text(f.follow_up), due_date: f.due_date || null,
      request_id: f.request_id || null,
    };
    // No owner picked: the server makes the author the owner of a follow-up.
    if (members.length) body.owner_id = hasFollowUp ? (f.owner_id || null) : null;
    setBusy(true);
    setError(null);
    const err = await onSave(body);
    setBusy(false);
    if (err) setError(err);
  };

  return (
    <form className="sr-form" onSubmit={submit} aria-label={initial ? 'Edit contact log entry' : 'Log a contact'}>
      <div className="sr-form-grid">
        <Field label="Kind">
          <select className="ca-select" value={f.kind} onChange={set('kind')}>
            {kinds.map((k) => <option key={k.code} value={k.code}>{k.label}</option>)}
          </select>
        </Field>
        <Field label="Date">
          <input className="ca-input" type="date" value={f.occurred_on} onChange={set('occurred_on')} />
        </Field>
        {requests.length > 0 && (
          <Field label="Sourcing request">
            <select className="ca-select" value={f.request_id} onChange={set('request_id')}>
              <option value="">None</option>
              {requests.map((r) => <option key={r.request_id} value={r.request_id}>{r.title}</option>)}
            </select>
          </Field>
        )}
        <Field label="What happened" wide>
          <textarea className="ca-input" rows={2} value={f.summary} onChange={set('summary')} />
        </Field>
        <Field label="Follow-up" wide>
          <input className="ca-input" value={f.follow_up} onChange={set('follow_up')} placeholder="Optional, e.g. Send the CoA for lot 3" />
        </Field>
        <Field label="Due">
          <input className="ca-input" type="date" value={f.due_date} onChange={set('due_date')} />
        </Field>
        {members.length > 0 && (
          <Field label="Owner">
            <select className="ca-select" value={f.owner_id} onChange={set('owner_id')} disabled={!hasFollowUp}>
              <option value="">—</option>
              {members.map((m) => <option key={m.user_id} value={m.user_id}>{m.display_name || m.email}</option>)}
            </select>
          </Field>
        )}
      </div>
      <FormFoot busy={busy} error={error} onCancel={onCancel} saveLabel={initial ? 'Save' : 'Log it'} />
    </form>
  );
}

function FollowUp({ i }) {
  if (!i.follow_up && !i.due_date) return null;
  const who = i.owner?.name;
  let mark;
  if (i.done_at) mark = <Mark shape="check" tone="green">Done {date(i.done_at)}</Mark>;
  else if (i.overdue) mark = <Mark shape="square" tone="red">Overdue{i.due_date ? `, due ${date(i.due_date)}` : ''}</Mark>;
  else mark = <Mark shape="ring" tone="blue">{i.due_date ? `Due ${date(i.due_date)}` : 'Open'}</Mark>;
  return (
    <div className={`sr-fu${i.overdue ? ' is-overdue' : ''}${i.done_at ? ' is-done' : ''}`}>
      <span className="sr-fu-label">Follow-up</span>
      {i.follow_up && <span className="sr-fu-text">{i.follow_up}</span>}
      {mark}
      {who && <span className="sr-sub">{who}</span>}
    </div>
  );
}

export default function ContactLog({ supplierId, teamId, record, vocab, members, meId, onChanged }) {
  const confirm = useConfirm();
  const showAlert = useAlert();
  const [editing, setEditing] = useState(null);
  const [busyId, setBusyId] = useState(null);
  const canEdit = !!record.rights?.edit;
  const kindLabel = labelsOf(vocab.interaction_kinds);
  const list = record.interactions;
  const requests = [...new Map((record.requests || []).map((r) => [r.request_id, r])).values()];
  const titleOf = Object.fromEntries(requests.map((r) => [r.request_id, r.title]));

  const save = (i) => async (body) => {
    const err = await send(i ? 'patch' : 'post', supplierId, teamId, 'interactions', i?.id, body);
    if (!err) {
      setEditing(null);
      onChanged();
    }
    return err;
  };

  const setDone = async (i, done) => {
    setBusyId(i.id);
    const err = await send('patch', supplierId, teamId, 'interactions', i.id, { done });
    setBusyId(null);
    if (err) showAlert({ title: "Couldn't update the follow-up", message: err });
    else onChanged();
  };

  const remove = async (i) => {
    const ok = await confirm({
      title: 'Remove this entry?', message: `${kindLabel[i.kind] || i.kind}, ${date(i.occurred_on)}: ${i.summary}`,
      confirmLabel: 'Remove', danger: true,
    });
    if (!ok) return;
    const err = await send('delete', supplierId, teamId, 'interactions', i.id);
    if (err) showAlert({ title: "Couldn't remove the entry", message: err });
    else onChanged();
  };

  const form = (initial) => (
    <LogForm initial={initial} today={record.today} kinds={vocab.interaction_kinds} members={members} meId={meId}
      requests={requests} onCancel={() => setEditing(null)} onSave={save(initial)} />
  );

  return (
    <div className="sp-card">
      {editing === 'new' && <div className="sr-form-wrap sr-form-top">{form(null)}</div>}
      {canEdit && editing !== 'new' && (
        <div className="sr-foot sr-foot-top">
          <button type="button" className="ca-btn ca-btn-ghost ca-btn-sm" onClick={() => setEditing('new')}>+ Log a contact</button>
        </div>
      )}
      {list.length === 0 && editing !== 'new' && <Empty>Nothing logged yet.</Empty>}
      {list.length > 0 && (
        <ol className="sr-list sr-log">
          {list.map((i) => (editing === i.id ? (
            <li key={i.id} className="sr-list-edit">{form(i)}</li>
          ) : (
            <li key={i.id} className={`sr-log-item${i.overdue ? ' is-overdue' : ''}`}>
              <div className="sr-log-when">
                <span className="sr-log-date">{date(i.occurred_on)}</span>
                <span className="sr-kind">{kindLabel[i.kind] || i.kind}</span>
              </div>
              <div className="sr-log-body">
                <div className="sr-log-summary">{i.summary}</div>
                <div className="sr-sub">
                  {i.created_by?.name && <>By {i.created_by.name}</>}
                  {i.request_id && titleOf[i.request_id] && <>{i.created_by?.name ? ' · ' : ''}{titleOf[i.request_id]}</>}
                </div>
                <FollowUp i={i} />
              </div>
              {canEdit && (
                <div className="sr-actions">
                  {i.follow_up_open && (
                    <button type="button" className="ca-btn ca-btn-ghost ca-btn-sm" disabled={busyId === i.id}
                      onClick={() => setDone(i, true)}>{busyId === i.id ? 'Saving…' : 'Mark done'}</button>
                  )}
                  {i.done_at && (
                    <button type="button" className="ca-btn-link" disabled={busyId === i.id} onClick={() => setDone(i, false)}>Reopen</button>
                  )}
                  <button type="button" className="ca-btn-link" onClick={() => setEditing(i.id)}>Edit</button>
                  <button type="button" className="ca-btn-link sr-danger-link" onClick={() => remove(i)}>Remove</button>
                </div>
              )}
            </li>
          )))}
        </ol>
      )}
    </div>
  );
}
