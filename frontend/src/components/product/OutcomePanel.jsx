import { useMemo, useState } from 'react';
import api, { formatApiError } from '../../api';
import {
  perUnit, aboutMoney, fmtQty, shiftQuarter, qLab, renegotiatePayload,
} from './phUtils';

/* Record the outcome: the "deal agreed" handoff, one mode of the thread's
 * add box (#outcome). One save runs, in this order:
 *   the agreed price as the new     POST /api/cost-models/:id/renegotiate
 *     starting point (from a quarter)
 *   the negotiation status Agreed   PUT  /api/cost-models/:id/flag
 *   the linked strategy actions     PUT  /api/strategy/actions/:id   (status Done)
 *   the buyer's note, if one        POST /api/cost-models/:id/notes
 * Starting point first: if it fails nothing else changes. The steps say which
 * went through. The thread shows the outcome as one entry and folds the
 * status, the actions and the note of the same save into it, so the save
 * posts no generated note of its own.
 *
 * Changing an outcome replaces the earlier agreed starting point (any version
 * that begins after the last price paid, `home.pending_start`) instead of
 * stacking a second one: the new one is posted first, then the earlier one is
 * deleted, so a failed post never loses the price already agreed. Deleting
 * needs cost_models.delete; without it the earlier one stays, and the form
 * says so. A version at or before the last price paid is never deleted.
 *
 * No supplier ask is stored: the reduction is measured from the last price
 * paid. Its yearly figure uses the volume of "a year at today's gap" (the last
 * four quarters with a volume), labelled as a saving, not as the gap. */

// "€39/t below the last price paid" / "€6/t above …" for a signed reduction.
function reductionWords(r, ccy, unit, scale) {
  if (r == null) return null;
  return r >= 0
    ? <>Reduction vs last price paid: <em>{perUnit(r, ccy, unit, { scale })}</em></>
    : <>That is <em>{perUnit(-r, ccy, unit, { scale })}</em> above the last price paid</>;
}

// The yearly saving's volume, worded the same everywhere it shows.
export const SAVING_VOLUME = "at the last four quarters' volume";

export default function OutcomeForm({ home, cm, onSaved }) {
  const a = home.answer || {};
  const ccy = home.currency;
  const unit = home.unit;
  const recorded = home.outcome;
  const canEdit = !!home.can_edit;
  const canStrategy = !!home.strategy?.can_edit;
  const openLinked = (home.strategy?.linked || []).filter((x) => x.status !== 'Done');
  const fv = cm?.formula_versions?.[0] || null;

  const startQ = a.paid_year ? shiftQuarter(a.paid_year, a.paid_quarter, 1)
    : (a.as_of_year ? shiftQuarter(a.as_of_year, a.as_of_quarter, 1) : null);
  const quarterOpts = useMemo(() => (startQ
    ? Array.from({ length: 6 }, (_, i) => shiftQuarter(startQ.year, startQ.quarter, i))
    : []), [startQ?.year, startQ?.quarter]); // eslint-disable-line react-hooks/exhaustive-deps

  // The form shows whenever nothing is recorded (a re-flag clears the
  // outcome), and on 'Change the outcome' while one is.
  const [editing, setEditing] = useState(false);
  const showForm = canEdit && (!recorded || editing);
  // The earlier agreed starting point a new outcome replaces.
  const earlier = home.pending_start || null;
  const canReplace = !!home.can_delete;
  const [price, setPrice] = useState('');
  const [period, setPeriod] = useState(startQ ? `${startQ.year}-${startQ.quarter}` : '');
  const [note, setNote] = useState('');
  const [tick, setTick] = useState(() => Object.fromEntries(openLinked.map((x) => [x.id, true])));
  const [steps, setSteps] = useState(null);
  const [busy, setBusy] = useState(false);

  const agreed = Number(price);
  const valid = price !== '' && Number.isFinite(agreed) && agreed > 0 && period;
  const held = valid && a.paid != null ? a.paid - agreed : null;   // reduction vs last price paid
  const perYear = held != null && a.volume_4q ? held * a.volume_4q : null;
  const [py, pq] = period ? period.split('-').map(Number) : [null, null];

  const save = async () => {
    if (!valid || !fv) return;
    // Same quarter: the post updates that version in place, nothing to delete.
    const replaces = earlier && canReplace && !(earlier.year === py && earlier.quarter === pq) ? earlier : null;
    const typed = note.trim();
    const plan = [
      { key: 'price', label: `New starting point: ${perUnit(agreed, ccy, unit)} from ${qLab(py, pq)}` },
      ...(replaces ? [{ key: 'replace', label: `Earlier agreed price removed: ${perUnit(replaces.price, ccy, unit)} from ${replaces.label}` }] : []),
      { key: 'flag', label: 'Status set to Agreed' },
      ...openLinked.filter((x) => tick[x.id] && canStrategy).map((x) => ({ key: `act-${x.id}`, label: `Action done: ${x.title}`, action: x })),
      ...(typed ? [{ key: 'note', label: 'Note added to the thread' }] : []),
    ];
    const run = plan.map((p) => ({ ...p, state: 'wait' }));
    setSteps(run); setBusy(true);
    const mark = (i, state, msg) => { run[i] = { ...run[i], state, msg }; setSteps([...run]); };
    let i = 0;
    try {
      await api.post(`/api/cost-models/${home.cost_model_id}/renegotiate`, renegotiatePayload(fv, agreed, py, pq));
      mark(i++, 'ok');
      if (replaces) {
        // Not fatal: the new price is saved; the earlier one just stays.
        try {
          await api.delete(`/api/cost-models/${home.cost_model_id}/versions/${replaces.version_id}`);
          mark(i++, 'ok');
        } catch (e) { mark(i++, 'err', `${formatApiError(e)}. It stays as a starting point`); }
      }
      await api.put(`/api/cost-models/${home.cost_model_id}/flag`, { negotiation_state: 'agreed' });
      mark(i++, 'ok');
      for (const p of plan.filter((x) => x.action)) {
        try {
          await api.put(`/api/strategy/actions/${p.action.id}`, { status: 'Done', pct_complete: 100 }, { params: { team_id: home.team_id } });
          mark(i++, 'ok');
        } catch (e) { mark(i++, 'err', formatApiError(e)); }
      }
      if (typed) {
        await api.post(`/api/cost-models/${home.cost_model_id}/notes`, { body: typed, parent_note_id: null });
        mark(i++, 'ok');
      }
      setEditing(false);
      setPrice(''); setNote('');
      onSaved?.();
    } catch (e) {
      mark(i, 'err', formatApiError(e));
      for (let k = i + 1; k < run.length; k++) mark(k, 'wait', 'not done');
      onSaved?.();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="pt-outcome">
      {!canEdit && (
        <div className="ph-note-lock">Read-only role: recording an outcome needs edit rights.</div>
      )}

      {recorded && !editing && (
        <div>
          <div className="ph-done-line">
            Agreed <em>{perUnit(recorded.agreed_price, ccy, unit)}</em> from {recorded.from_label}.
            {recorded.reduction_vs_last_paid != null && (
              <> {reductionWords(recorded.reduction_vs_last_paid, ccy, unit, recorded.agreed_price)}
                {recorded.reduction_vs_last_paid >= 0 && recorded.reduction_per_year != null
                  ? <>, about <em>{aboutMoney(recorded.reduction_per_year, ccy)}</em> a year {SAVING_VOLUME}</> : null}.</>
            )}
          </div>
          <div className="ph-small ph-muted" style={{ marginTop: 8 }}>
            Last price paid {perUnit(recorded.last_paid, ccy, unit)} ({recorded.last_paid_label}). The agreed price is the starting point
            from {recorded.from_label}; should-cost moves from it as the indexes move.
            Until a {recorded.from_label} price is entered, the gap above still compares the {recorded.last_paid_label} price.
          </div>
          {canEdit && (
            <div className="ph-tools" style={{ marginTop: 14 }}>
              <button type="button" className="ca-btn ca-btn-ghost ca-btn-sm" onClick={() => setEditing(true)}>Change the outcome</button>
            </div>
          )}
        </div>
      )}

      {showForm && (
        <>
          <div className="ph-form">
            <div>
              <label className="ca-label" htmlFor="ph-agreed">Agreed price ({ccy}/{unit})</label>
              <input id="ph-agreed" className="ca-input" type="number" step="any" min={0} inputMode="decimal"
                placeholder={a.should_cost ? `e.g. ${Math.round(a.should_cost)}` : ''}
                value={price} onChange={(e) => setPrice(e.target.value)} />
            </div>
            <div>
              <label className="ca-label" htmlFor="ph-from-q">Applies from</label>
              <select id="ph-from-q" className="ca-select" value={period} onChange={(e) => setPeriod(e.target.value)}>
                {quarterOpts.map((o) => <option key={`${o.year}-${o.quarter}`} value={`${o.year}-${o.quarter}`}>{qLab(o.year, o.quarter)}</option>)}
              </select>
            </div>
            <div>
              <div className="ca-label">Last price paid</div>
              <div style={{ padding: '9px 0', fontSize: 14 }}>{a.paid != null ? `${perUnit(a.paid, ccy, unit)} (${a.paid_label})` : '—'}</div>
            </div>
            <div className="full">
              <label className="ca-label" htmlFor="ph-note">Note for the team (optional)</label>
              <textarea id="ph-note" className="ca-input" rows={2} value={note} onChange={(e) => setNote(e.target.value)}
                placeholder="What was agreed, conditions, next review date…" />
            </div>
            {openLinked.length > 0 && (
              <div className="full" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                {openLinked.map((x) => (
                  <label key={x.id} className="ph-check">
                    <input type="checkbox" checked={!!tick[x.id] && canStrategy} disabled={!canStrategy}
                      onChange={(e) => setTick((t) => ({ ...t, [x.id]: e.target.checked }))} />
                    <span>Mark the strategy action “{x.title}” as done{!canStrategy ? ' (needs strategy edit rights)' : ''}</span>
                  </label>
                ))}
              </div>
            )}
          </div>
          {valid && held != null && (
            <div className="ph-preview" style={{ marginTop: 12 }}>
              {held >= 0
                ? <>Reduction vs last price paid: <b>{perUnit(held, ccy, unit, { scale: agreed })}</b>{perYear != null ? <>, about <b>{aboutMoney(perYear, ccy)}</b> a year {SAVING_VOLUME} ({fmtQty(a.volume_4q, unit)})</> : null}.</>
                : <>This is {perUnit(-held, ccy, unit, { scale: agreed })} above the last price paid.</>}
              {a.should_cost != null && <> Should-cost today is {perUnit(a.should_cost, ccy, unit)}.</>}
            </div>
          )}
          {earlier && (
            <div className="ph-small ph-muted" style={{ marginTop: 10 }}>
              {canReplace
                ? <>This replaces the earlier agreed price, {perUnit(earlier.price, ccy, unit)} from {earlier.label}.</>
                : <>The earlier agreed price, {perUnit(earlier.price, ccy, unit)} from {earlier.label}, stays as a starting point: this role cannot remove it.</>}
            </div>
          )}
          <div className="ph-small ph-muted" style={{ marginTop: 10 }}>
            One save sets the status to Agreed, makes the agreed price the new starting point and ticks the linked actions done.
          </div>
          <div className="ph-tools" style={{ marginTop: 14 }}>
            <button type="button" className="ca-btn ca-btn-primary" disabled={!valid || busy || !fv} onClick={save}>
              {busy ? 'Saving…' : 'Save the outcome'}
            </button>
            {recorded && <button type="button" className="ca-btn ca-btn-ghost" onClick={() => setEditing(false)} disabled={busy}>Cancel</button>}
          </div>
        </>
      )}

      {steps && (
        <ul className="ph-steps" aria-live="polite">
          {steps.map((s) => (
            <li key={s.key} className={s.state}>
              {s.state === 'ok' ? '✓' : s.state === 'err' ? '✗' : '·'} {s.label}{s.msg ? ` — ${s.msg}` : ''}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
