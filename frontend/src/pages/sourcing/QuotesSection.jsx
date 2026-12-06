/* The request page's Quotes side by side, chart first.
 *
 * The chart: each supplier's delivered price against the target line (the
 * private should-cost), on one axis, so only quotes in the target's currency
 * and unit are drawn; the rest are named under it. The table: quoted price
 * with its Incoterm and place, the delivered price on the requirement's
 * basis, the gap to the target in money per unit and %, lead time, MOQ and
 * validity. A quote on another Incoterm or place carries "Different delivery
 * basis" and has no delivered price until one is entered (the server never
 * converts one basis into another).
 *
 * Entering a quote moves a supplier still before "Quote received" there, in
 * the same save; Declined and No response stay as they are. */
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import api, { formatApiError } from '../../api';
import { useToast } from '../../components/Toast';
import { Panel } from '../../components/intel';
import { ENDED, isBeforeQuoteReceived } from '../../components/sourcing/sourcingUtil';
import { DASH, date, money, percent, perUnit, quantity } from '../../utils/format';

const same = (a, b) => !!a && !!b && String(a).trim().toLowerCase() === String(b).trim().toLowerCase();

function basisText(incoterm, place) {
  return [incoterm, place].filter(Boolean).join(' ') || null;
}

/* Delivered price against the target, one bar per comparable quote. */
function QuoteChart({ request, rows, supplierName }) {
  const target = request.target_price;
  const cur = request.target_currency;
  const unit = request.quantity_unit;
  const withPrice = rows.filter((r) => r.comparison.delivered_price != null);
  const comparable = target
    ? withPrice.filter((r) => same(r.quote.currency, cur) && same(r.quote.unit, unit))
    : withPrice.filter((r) => same(r.quote.currency, withPrice[0]?.quote.currency) && same(r.quote.unit, withPrice[0]?.quote.unit));
  const other = withPrice.filter((r) => !comparable.includes(r));
  const pending = rows.filter((r) => r.comparison.has_quote && r.comparison.delivered_price == null);
  if (!comparable.length && !pending.length && !other.length) return null;

  const c0 = comparable[0]?.quote || {};
  const ccy = target ? cur : c0.currency;
  const u = target ? unit : c0.unit;
  const top = Math.max(target || 0, ...comparable.map((r) => r.comparison.delivered_price)) * 1.08 || 1;
  const pos = (v) => `${Math.max(0, Math.min(100, (v / top) * 100))}%`;
  const sorted = [...comparable].sort((a, b) => a.comparison.delivered_price - b.comparison.delivered_price);

  return (
    <div className="rq-qchart">
      <div className="rq-qchart-title">
        Delivered price{basisText(request.incoterm, request.destination) ? `, ${basisText(request.incoterm, request.destination)}` : ''}
      </div>
      {sorted.length > 0 && (
        <div className="rq-qbars" role="list" aria-label="Delivered price by supplier against the target">
          {sorted.map((r) => {
            const v = r.comparison.delivered_price;
            const vs = r.comparison.vs_target_pct;
            const text = `${perUnit(v, ccy, u)}${vs != null ? ` (${percent(vs)} vs target)` : ''}`;
            return (
              <div key={r.id} role="listitem" className="rq-qbar" title={`${supplierName(r)}: ${text}`}>
                <span className="rq-qbar-name">
                  {supplierName(r)}
                  {r.decision === 'awarded' && <span className="rq-qbar-sub">Awarded{r.award_share_pct != null ? ` ${r.award_share_pct}%` : ''}</span>}
                </span>
                <span className="rq-qbar-track" aria-hidden>
                  <span className="rq-qbar-fill" style={{ width: pos(v) }} />
                  {target ? <span className="rq-qbar-target" style={{ left: pos(target) }} /> : null}
                </span>
                <span className="rq-qbar-val">
                  {perUnit(v, ccy, u)}
                  {vs != null && <span className={`rq-qbar-vs${vs > 0 ? ' above' : ' below'}`}>{percent(vs)}</span>}
                </span>
              </div>
            );
          })}
        </div>
      )}
      <div className="rq-qchart-key">
        {target ? <span><i className="rq-key-target" aria-hidden /> Target (should-cost) {perUnit(target, cur, unit)}</span> : null}
        {sorted.length > 0 && <span><i className="rq-key-bar" aria-hidden /> Delivered price</span>}
      </div>
      {pending.length > 0 && (
        <p className="rq-qchart-note">No delivered price yet: {pending.map(supplierName).join(', ')}.</p>
      )}
      {other.length > 0 && (
        <p className="rq-qchart-note">
          Not in {ccy}{u ? `/${u}` : ''}, so not drawn: {other.map(supplierName).join(', ')}.
        </p>
      )}
    </div>
  );
}

const QUOTE_FIELDS = [
  ['quote_price', 'price', 'number'], ['quote_currency', 'currency', 'upper'], ['quote_unit', 'unit', 'text'],
  ['quote_incoterm', 'incoterm', 'upper'], ['quote_named_place', 'named_place', 'text'],
  ['quote_lead_time_days', 'lead_time_days', 'int'], ['quote_moq', 'moq', 'number'],
  ['quote_valid_until', 'valid_until', 'text'], ['delivered_price', 'delivered_price', 'number'],
];

function quoteForm(row, request) {
  const q = row.quote;
  const has = row.comparison.has_quote;
  const s = (v) => (v == null ? '' : String(v));
  return {
    quote_price: s(q.price),
    quote_currency: s(q.currency ?? (has ? null : request.target_currency || 'EUR')),
    quote_unit: s(q.unit ?? (has ? null : request.quantity_unit)),
    quote_incoterm: s(q.incoterm ?? (has ? null : request.incoterm)),
    quote_named_place: s(q.named_place ?? (has ? null : request.destination)),
    quote_lead_time_days: s(q.lead_time_days),
    quote_moq: s(q.moq),
    quote_valid_until: s(q.valid_until),
    delivered_price: s(q.delivered_price),
  };
}

function parse(kind, v) {
  const t = String(v ?? '').trim();
  if (!t) return null;
  if (kind === 'number') { const n = Number(t.replace(',', '.')); return Number.isFinite(n) ? n : NaN; }
  if (kind === 'int') { const n = Number(t); return Number.isInteger(n) ? n : NaN; }
  return kind === 'upper' ? t.toUpperCase() : t;
}

/* Only the fields that changed, flat as the API names them; a cleared field
 * is sent as null. */
function quoteBody(form, row) {
  const before = { ...row.quote };
  const out = {};
  for (const [key, from, kind] of QUOTE_FIELDS) {
    const v = parse(kind, form[key]);
    if (Number.isNaN(v) || (typeof v === 'number' && v < 0) || ((kind === 'number') && v === 0)) {
      return { error: 'Prices, MOQ and lead time must be numbers above zero.' };
    }
    const was = before[from] == null ? null : (kind === 'upper' ? String(before[from]).toUpperCase() : before[from]);
    if (v !== was) out[key] = v;
  }
  if (out.quote_currency && !/^[A-Z]{3}$/.test(out.quote_currency)) {
    return { error: 'A currency is a three-letter code, such as EUR.' };
  }
  const price = 'quote_price' in out ? out.quote_price : before.price;
  const delivered = 'delivered_price' in out ? out.delivered_price : before.delivered_price;
  if (price == null && delivered == null) return { error: 'Enter the quoted price or the delivered price.' };
  if (Object.keys(out).length && isBeforeQuoteReceived(row.stage) && !ENDED.includes(row.stage)) {
    out.stage = 'quote_received';
  }
  return { body: out };
}

function QuoteForm({ row, request, vocab, teamId, name, onDone, onCancel }) {
  const { addToast } = useToast();
  const [form, setForm] = useState(() => quoteForm(row, request));
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState(null);
  const ref = useRef(null);
  useEffect(() => { ref.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }, []);
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });
  const differs = !(same(form.quote_incoterm, request.incoterm) && same(form.quote_named_place, request.destination));
  const reqBasis = basisText(request.incoterm, request.destination);

  const save = async (e) => {
    e.preventDefault();
    const { body, error } = quoteBody(form, row);
    if (error) { setProblem(error); return; }
    if (!Object.keys(body).length) { onCancel(); return; }
    setBusy(true);
    try {
      await api.patch(`/api/sourcing/requests/${request.id}/suppliers/${row.id}`, body, { params: { team_id: teamId } });
      await onDone();
    } catch (err) {
      setBusy(false);
      addToast(formatApiError(err) || 'The quote could not be saved.', 'error');
    }
  };

  const f = (key, label, props = {}) => (
    <div className="rq-field">
      <label className="ca-label rq-label" htmlFor={`q-${key}`}>{label}</label>
      <input id={`q-${key}`} className="ca-input" value={form[key]} onChange={set(key)} {...props} />
    </div>
  );

  return (
    <form className="rq-qform" onSubmit={save} ref={ref} aria-label={`Quote from ${name}`}>
      <div className="rq-qform-head">Quote from {name}</div>
      <div className="rq-fields">
        {f('quote_price', 'Quoted price', { inputMode: 'decimal', placeholder: 'per unit' })}
        {f('quote_currency', 'Currency', { maxLength: 3, placeholder: 'EUR' })}
        {f('quote_unit', 'Unit', { maxLength: 10, placeholder: 't' })}
        <div className="rq-field">
          <label className="ca-label rq-label" htmlFor="q-quote_incoterm">Incoterm</label>
          <select id="q-quote_incoterm" className="ca-select" value={form.quote_incoterm} onChange={set('quote_incoterm')}>
            <option value="">Not stated</option>
            {(vocab?.incoterms || []).map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
        </div>
        {f('quote_named_place', 'Named place', { maxLength: 128, placeholder: 'e.g. Rotterdam' })}
        {f('quote_lead_time_days', 'Lead time (days)', { inputMode: 'numeric' })}
        {f('quote_moq', `MOQ${form.quote_unit ? ` (${form.quote_unit})` : ''}`, { inputMode: 'decimal' })}
        {f('quote_valid_until', 'Valid until', { type: 'date' })}
        {f('delivered_price', `Delivered price${reqBasis ? `, ${reqBasis}` : ''}`, {
          inputMode: 'decimal', placeholder: differs ? 'needed to compare' : 'same as quoted',
        })}
      </div>
      {differs && reqBasis && (
        <p className="rq-flag-line"><span className="rq-flag">Different delivery basis</span> The requirement is {reqBasis}: enter the delivered price there to compare it.</p>
      )}
      {problem && <p className="rq-problem" role="alert">{problem}</p>}
      <div className="rq-actions">
        <button type="submit" className="ca-btn ca-btn-primary ca-btn-sm" disabled={busy}>{busy ? 'Saving…' : 'Save quote'}</button>
        <button type="button" className="ca-btn ca-btn-ghost ca-btn-sm" onClick={onCancel} disabled={busy}>Cancel</button>
      </div>
    </form>
  );
}

export default function QuotesSection({ request, vocab, teamId, canEdit, supplierFor, refresh }) {
  const [editing, setEditing] = useState(null);
  const rows = request.suppliers;
  const name = (r) => r.name;
  const quoted = rows.filter((r) => r.comparison.has_quote)
    .sort((a, b) => (a.comparison.delivered_price ?? Infinity) - (b.comparison.delivered_price ?? Infinity));
  const waiting = rows.filter((r) => !r.comparison.has_quote && !ENDED.includes(r.stage));
  const list = [...quoted, ...waiting];
  const reqBasis = basisText(request.incoterm, request.destination);
  const target = request.target_price;
  const editRow = rows.find((r) => r.id === editing);

  const caption = [
    reqBasis ? `Delivered ${reqBasis}` : null,
    target ? `target ${perUnit(target, request.target_currency, request.quantity_unit)}` : null,
  ].filter(Boolean).join(' · ');

  return (
    <Panel title="Quotes side by side" id="quotes" caption={caption || null}>
      {!reqBasis && quoted.length > 0 && (
        <p className="rq-note">Set the requirement&apos;s Incoterm and destination to compare quotes on one delivered basis.</p>
      )}
      {!rows.length ? (
        <p className="rq-empty">Quotes show here once suppliers are invited.</p>
      ) : (
        <>
          <QuoteChart request={request} rows={quoted} supplierName={name} />
          <div className="ix-table-wrap rq-table-wrap">
            <table className="ix-table rq-qtable">
              <thead>
                <tr>
                  <th scope="col">Supplier</th>
                  <th scope="col" className="num">Quoted</th>
                  <th scope="col" className="num">Delivered</th>
                  <th scope="col" className="num">vs target</th>
                  <th scope="col" className="num">Lead time</th>
                  <th scope="col" className="num">MOQ</th>
                  <th scope="col">Valid until</th>
                  {canEdit && <th scope="col"><span className="ca-sr-only">Quote</span></th>}
                </tr>
              </thead>
              <tbody>
                {list.map((r) => {
                  const q = r.quote;
                  const c = r.comparison;
                  const sup = supplierFor(r);
                  return (
                    <tr key={r.id} className={c.has_quote ? undefined : 'rq-noquote'}>
                      <td>
                        <div className="ix-cell-main">
                          {sup ? <Link to={`/suppliers/${sup.id}`}>{r.name}</Link> : r.name}
                        </div>
                        {r.decision === 'awarded' && <div className="ix-cell-sub">Awarded{r.award_share_pct != null ? ` ${r.award_share_pct}%` : ''}</div>}
                      </td>
                      {c.has_quote ? (
                        <>
                          <td className="num">
                            {q.price != null ? perUnit(q.price, q.currency, q.unit) : DASH}
                            <div className="ix-cell-sub">{basisText(q.incoterm, q.named_place) || 'Basis not stated'}</div>
                          </td>
                          <td className="num">
                            {c.delivered_price != null ? perUnit(c.delivered_price, q.currency, q.unit) : <span className="rq-muted">Not entered</span>}
                            {c.basis_differs && <div><span className="rq-flag" title={reqBasis ? `Quoted on another basis than ${reqBasis}` : 'The requirement has no delivery basis'}>Different delivery basis</span></div>}
                          </td>
                          <td className="num">
                            {c.vs_target != null ? (
                              <span className={c.vs_target > 0 ? 'rq-above' : 'rq-below'}>
                                {money(c.vs_target, q.currency, { signed: true })}/{q.unit}
                                <div className="ix-cell-sub">{percent(c.vs_target_pct)}</div>
                              </span>
                            ) : DASH}
                          </td>
                          <td className="num">{q.lead_time_days != null ? `${q.lead_time_days} d` : DASH}</td>
                          <td className="num">{q.moq != null ? quantity(q.moq, q.unit, { dp: Number.isInteger(q.moq) ? 0 : 2 }) : DASH}</td>
                          <td>{q.valid_until ? date(q.valid_until) : DASH}</td>
                        </>
                      ) : (
                        <td colSpan={6} className="rq-muted">No quote yet</td>
                      )}
                      {canEdit && (
                        <td className="rq-qedit">
                          <button type="button" className="ca-btn-link" onClick={() => setEditing(r.id)}
                            aria-label={`${c.has_quote ? 'Edit the quote from' : 'Enter a quote from'} ${r.name}`}>
                            {c.has_quote ? 'Edit' : 'Enter quote'}
                          </button>
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {canEdit && editRow && (
            <QuoteForm key={editRow.id} row={editRow} request={request} vocab={vocab} teamId={teamId} name={editRow.name}
              onDone={async () => { await refresh(); setEditing(null); }} onCancel={() => setEditing(null)} />
          )}
        </>
      )}
    </Panel>
  );
}
