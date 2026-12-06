import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import api, { formatApiError } from '../../api';
import { useAuth } from '../../AuthContext';
import { useToast } from '../../components/Toast';
import NextStep from '../../components/market/NextStep';
import { qLabel } from '../../utils/quarters';

/* The "Prices we paid" back half of /supplier-documents (was /price-lists,
 * Scrum 30). Each row read from the document is matched to one of this team's
 * products (a cost model: one product from one supplier) and dated to a
 * quarter; the buyer checks both, then saves the rows as prices paid
 * (ActualPrice), the number every gap is measured against.
 *
 * A row with no product or no quarter is held back rather than guessed at. */

const MATCH = {
  exact: { label: 'Exact match', help: 'The product name or code matched a Portfolio product exactly.' },
  fuzzy: { label: 'Close match', help: 'A close match: check it before saving.' },
  ambiguous: { label: 'Two or more fit', help: 'Several Portfolio products fit equally well: choose one.' },
  unmatched: { label: 'No match', help: 'Nothing close enough. Choose a product or skip the row.' },
};

const FIELDS = [
  ['product_reference', 'Product as written'],
  ['price', 'Price'],
  ['currency', 'Currency'],
  ['unit', 'Unit'],
  ['incoterm', 'Incoterm'],
];
const FIELD_NAME = { product_reference: 'product', price: 'price', currency: 'currency', unit: 'unit', incoterm: 'Incoterm' };
// Same margin the server uses to call a match ambiguous (services/price_list.py).
const AMBIGUITY_MARGIN = 0.06;

const isMissing = (entry) => !entry || entry.value === null || entry.value === undefined;

export function confClass(conf) {
  if (conf == null) return 'sd-dot';
  if (conf >= 0.9) return 'sd-dot sd-dot--high';
  if (conf >= 0.6) return 'sd-dot sd-dot--mid';
  return 'sd-dot sd-dot--low';
}

function FieldCell({ entry, missingEverywhere }) {
  // An absent key means the reader did not find the field. That is not the
  // same as found-and-empty. A field missing on every row is said once above
  // the table, not in red per row.
  if (isMissing(entry)) {
    return missingEverywhere
      ? <td><span className="sd-muted" title="Not found in the document">—</span></td>
      : <td><span className="sd-missing">not found</span></td>;
  }
  const v = typeof entry.value === 'number' ? entry.value.toFixed(2) : String(entry.value);
  const snippet = entry.locator?.snippet;
  return (
    <td title={snippet ? `Read from: "${snippet}"` : undefined}>
      <span className="sd-cell">
        <span aria-hidden="true" className={confClass(entry.confidence)} />
        <span>{v}</span>
        {entry.confidence != null && (
          <span className="ca-sr-only">confidence {Math.round(entry.confidence * 100)} percent</span>
        )}
      </span>
    </td>
  );
}

function PeriodInput({ row, override, onChange }) {
  const year = override.year ?? row.period_year ?? '';
  const quarter = override.quarter ?? row.period_quarter ?? '';
  const derived = row.period_year != null && override.year == null && override.quarter == null;
  return (
    <td style={{ minWidth: 170 }}>
      <div className="sd-period">
        <input
          className="ca-input" type="number" value={year} placeholder="Year"
          aria-label={`Year for row ${row.line_index + 1}`}
          onChange={e => onChange({ year: e.target.value === '' ? null : Number(e.target.value) })}
        />
        <input
          className="ca-input" type="number" min={1} max={4} value={quarter} placeholder="Q"
          aria-label={`Quarter for row ${row.line_index + 1}`}
          onChange={e => onChange({ quarter: e.target.value === '' ? null : Number(e.target.value) })}
        />
      </div>
      <div className={`sd-period-note${derived ? '' : ' is-set'}`}>
        {derived
          ? `read from the document (${qLabel(row.period_year, row.period_quarter)})`
          : row.period_year == null ? 'not stated: enter one' : 'edited'}
      </div>
    </td>
  );
}

const cmLabel = (c) =>
  `${c.product_name || 'Product'}${c.supplier_name ? ` · ${c.supplier_name}` : ''}${c.destination_country ? ` → ${c.destination_country}` : ''}`;

/* Coming from a product page names one product. Put it on a row only where
 * that cannot be a blanket guess: a one-row document (a letter, an invoice),
 * or a row where it is one of the products tied at the top. Never ticked: the
 * buyer still agrees with a tick. */
function productPrefill(rows, productCm) {
  if (!productCm) return {};
  const out = {};
  for (const r of rows) {
    if (r.status !== 'pending' || r.matched_cost_model_id) continue;
    const cands = r.match_candidates || [];
    const top = cands[0]?.score ?? 0;
    const tied = r.match_confidence === 'ambiguous'
      && cands.some(c => c.cost_model_id === productCm.id && c.score >= top - AMBIGUITY_MARGIN);
    if (rows.length === 1 || tied) out[r.id] = { cost_model_id: productCm.id, fromProduct: true };
  }
  return out;
}

export default function PriceListReview({ runId, initialRun, productCm, suppliers, onChanged }) {
  const { activeTeamId } = useAuth();
  const { addToast } = useToast();

  const [run, setRun] = useState(initialRun && initialRun.id === runId ? initialRun : null);
  const [teamModels, setTeamModels] = useState([]);
  const [teamModelsLoaded, setTeamModelsLoaded] = useState(false);
  const [overrides, setOverrides] = useState({}); // row_id -> {cost_model_id, year, quarter, fromProduct}
  const [selected, setSelected] = useState(new Set());
  const [results, setResults] = useState(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);

  // The component is keyed by run, so overrides start empty for each one and
  // are not reset here (a reset would also wipe the product prefill below).
  const applyRun = useCallback((data) => {
    setRun(data);
    setResults(null);
    // Pre-tick only what can actually go in. An ambiguous or unmatched row
    // ticked by default is how a price lands on the wrong product.
    setSelected(new Set(
      data.rows.filter(r => r.status === 'pending' && r.matched_cost_model_id && r.period_year != null)
        .map(r => r.id),
    ));
  }, []);

  useEffect(() => {
    if (run && run.id === runId) { applyRun(run); return undefined; }
    let alive = true;
    setErr(null);
    api.get(`/api/price-lists/runs/${runId}`)
      .then(({ data }) => { if (alive) applyRun(data); })
      .catch(e => { if (alive) setErr(formatApiError(e) || 'Could not open that document.'); });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runId]);

  // The product the buyer came from, once both it and the rows are here. A
  // choice the buyer already made on a row wins over the prefill.
  const productId = productCm?.id || null;
  useEffect(() => {
    if (!run || !productCm) return;
    const fill = productPrefill(run.rows, productCm);
    setOverrides(o => ({ ...fill, ...o }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [run?.id, productId]);

  // Every product the team buys, so a row the matcher could not place (a
  // letter that never names the product) still has somewhere to go.
  useEffect(() => {
    if (!activeTeamId) return;
    api.get('/api/cost-models/', { params: { team_id: activeTeamId } })
      .then(({ data }) => { setTeamModels(data); setTeamModelsLoaded(true); })
      .catch(() => setTeamModels([]));
  }, [activeTeamId]);

  const setOverride = (rowId, patch) =>
    setOverrides(o => ({ ...o, [rowId]: { ...o[rowId], ...patch, fromProduct: false } }));

  const pickProduct = (rowId, value) => {
    setOverride(rowId, { cost_model_id: value || null });
    // Picking a product is a decision; tick the row with it.
    setSelected(s => {
      const next = new Set(s);
      if (value) next.add(rowId); else next.delete(rowId);
      return next;
    });
  };

  const toggle = (rowId) => setSelected(s => {
    const next = new Set(s);
    if (next.has(rowId)) next.delete(rowId); else next.add(rowId);
    return next;
  });

  const commit = async () => {
    const rows = [...selected].map(id => {
      const o = overrides[id] || {};
      return {
        row_id: id,
        ...(o.cost_model_id ? { cost_model_id: o.cost_model_id } : {}),
        ...(o.year != null ? { year: o.year } : {}),
        ...(o.quarter != null ? { quarter: o.quarter } : {}),
      };
    });
    if (!rows.length) return;
    setBusy(true); setErr(null);
    try {
      const { data } = await api.post(`/api/price-lists/runs/${run.id}/commit`, { rows });
      setResults(Object.fromEntries(data.results.map(r => [r.row_id, r])));
      addToast(
        data.failed
          ? `${data.committed} saved, ${data.failed} could not be: see the reasons in the table.`
          : `${data.committed} price${data.committed === 1 ? '' : 's'} saved as prices paid.`,
        data.failed ? 'info' : 'success',
      );
      const { data: fresh } = await api.get(`/api/price-lists/runs/${run.id}`);
      setRun(fresh);
      setSelected(new Set());
      onChanged?.();
    } catch (e) {
      setErr(formatApiError(e) || 'Could not save those rows.');
    } finally {
      setBusy(false);
    }
  };

  const skip = async (rowId) => {
    try {
      const { data } = await api.post(`/api/price-lists/rows/${rowId}/skip`);
      setRun(data);
      setSelected(s => { const n = new Set(s); n.delete(rowId); return n; });
      onChanged?.();
    } catch (e) {
      addToast(formatApiError(e) || 'Could not skip that row.', 'error');
    }
  };

  const supplierName = useMemo(
    () => (run?.supplier_id ? suppliers?.find(s => String(s.id) === String(run.supplier_id))?.name : null),
    [run, suppliers],
  );

  if (err && !run) return <div className="ca-card"><div className="sd-error">{err}</div></div>;
  if (!run) return <div className="ca-card"><div className="sd-muted">Opening the document…</div></div>;

  const pending = run.rows.filter(r => r.status === 'pending');
  const missingEverywhere = run.rows.length
    ? FIELDS.map(([k]) => k).filter(k => run.rows.every(r => isMissing(r.fields[k])))
    : [];
  const committedRows = run.rows.filter(r => r.status === 'committed');
  const committedModels = [...new Set(committedRows.map(r => r.matched_cost_model_id).filter(Boolean))];
  const nextProductId = committedModels.length === 1 ? committedModels[0] : null;

  return (
    <>
      <div className="ca-card" style={{ marginBottom: 16 }}>
        <div className="sd-review-head">
          <div>
            <div className="sd-review-kind">Prices we paid</div>
            <div className="sd-read-file">{run.filename}</div>
            <div className="sd-read-meta">
              {supplierName ? `${supplierName} · ` : ''}
              {run.rows.length} row{run.rows.length === 1 ? '' : 's'} · {pending.length} to check ·{' '}
              {committedRows.length} saved
            </div>
          </div>
          <span className="sd-legend" aria-label="How sure the reading is">
            <span><span aria-hidden="true" className="sd-dot sd-dot--high" />labelled in the document</span>
            <span><span aria-hidden="true" className="sd-dot sd-dot--mid" />from context</span>
            <span><span aria-hidden="true" className="sd-dot sd-dot--low" />weak</span>
          </span>
        </div>

        {err && <div className="sd-error" style={{ marginBottom: 10 }}>{err}</div>}
        {teamModelsLoaded && teamModels.length === 0 && (
          <div className="sd-warn">
            No products in Portfolio, so these prices cannot be saved yet.{' '}
            <Link to="/portfolio">Add a product to Portfolio</Link>, then reopen this document from Recent documents.
          </div>
        )}
        {missingEverywhere.length > 0 && (
          <div className="sd-warn">
            Not found anywhere in the document: {missingEverywhere.map(k => FIELD_NAME[k]).join(', ')}.
          </div>
        )}

        <div className="ca-scroll-x ca-scroll-x--full">
          <table className="ca-table">
            <caption className="ca-sr-only">
              Rows read from the document, with the product each one matched and the quarter it applies to.
            </caption>
            <thead>
              <tr>
                <th scope="col" style={{ width: 30 }}><span className="ca-sr-only">Include</span></th>
                {FIELDS.map(([k, label]) => <th key={k} scope="col">{label}</th>)}
                <th scope="col">Quarter</th>
                <th scope="col">Our product</th>
                <th scope="col"><span className="ca-sr-only">Row action</span></th>
              </tr>
            </thead>
            <tbody>
              {run.rows.map(row => {
                const m = MATCH[row.match_confidence] || MATCH.unmatched;
                const o = overrides[row.id] || {};
                const result = results?.[row.id];
                const done = row.status !== 'pending';
                const chosen = o.cost_model_id || row.matched_cost_model_id || '';
                const cands = row.match_candidates || [];
                const candIds = new Set(cands.map(c => c.cost_model_id));
                const others = teamModels.filter(cm => !candIds.has(cm.id));
                const productMissing = productCm && !candIds.has(productCm.id) && !teamModels.some(cm => cm.id === productCm.id);
                return (
                  <tr key={row.id} className={done ? 'is-done' : undefined}>
                    <td>
                      <input
                        type="checkbox"
                        checked={selected.has(row.id)}
                        disabled={done}
                        onChange={() => toggle(row.id)}
                        aria-label={`Include row ${row.line_index + 1}`}
                      />
                    </td>
                    {FIELDS.map(([k]) => <FieldCell key={k} entry={row.fields[k]} missingEverywhere={missingEverywhere.includes(k)} />)}
                    {done ? (
                      <td className="sd-muted" style={{ fontSize: 11 }}>
                        {row.period_year ? qLabel(row.period_year, row.period_quarter) : '—'}
                      </td>
                    ) : (
                      <PeriodInput row={row} override={o} onChange={p => setOverride(row.id, p)} />
                    )}
                    <td className="sd-match" style={{ minWidth: 230 }}>
                      <span className={`ca-badge sd-badge--${row.match_confidence in MATCH ? row.match_confidence : 'unmatched'}`} title={m.help}>
                        {m.label}
                      </span>
                      {done ? (
                        <div style={{ fontSize: 11 }}>
                          {(cands.find(c => c.cost_model_id === row.matched_cost_model_id)?.product_name)
                            || teamModels.find(cm => cm.id === row.matched_cost_model_id)?.product_name
                            || '—'}
                        </div>
                      ) : (
                        <select
                          className="ca-select"
                          value={chosen}
                          aria-label={`Our product for row ${row.line_index + 1}`}
                          onChange={e => pickProduct(row.id, e.target.value)}
                        >
                          <option value="">Choose one of our products…</option>
                          {cands.length > 0 && (
                            <optgroup label="Best matches">
                              {cands.map(c => (
                                <option key={c.cost_model_id} value={c.cost_model_id}>{cmLabel(c)} ({c.score})</option>
                              ))}
                            </optgroup>
                          )}
                          {(others.length > 0 || productMissing) && (
                            <optgroup label={cands.length ? 'All our products' : 'Our products'}>
                              {productMissing && <option value={productCm.id}>{cmLabel(productCm)}</option>}
                              {others.map(cm => <option key={cm.id} value={cm.id}>{cmLabel(cm)}</option>)}
                            </optgroup>
                          )}
                        </select>
                      )}
                      {!done && o.fromProduct && (
                        <div className="sd-hint">Set to the product that opened this page. Tick the row to keep it.</div>
                      )}
                      {result && !result.committed && <div className="sd-row-error">{result.error}</div>}
                    </td>
                    <td>
                      {done ? (
                        <span className={`ca-badge sd-badge--${row.status === 'committed' ? 'committed' : 'skipped'}`}>
                          {row.status === 'committed' ? 'saved' : row.status}
                        </span>
                      ) : (
                        <button className="ca-btn ca-btn-ghost ca-btn-sm" onClick={() => skip(row.id)}>Skip</button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        <div className="sd-actions">
          <button className="ca-btn ca-btn-primary ca-btn-sm" onClick={commit} disabled={busy || selected.size === 0}>
            {busy ? 'Saving…' : `Save ${selected.size} price${selected.size === 1 ? '' : 's'} paid`}
          </button>
          <span className="sd-note" style={{ marginTop: 0 }}>
            Rows with no product or no quarter are not saved.
          </span>
        </div>
      </div>

      {/* One product saved: its page shows the gap. Several: they are in
          Portfolio (in the menu), so no button repeats it. */}
      {committedRows.length > 0 && nextProductId && (
        <NextStep
          step="Prices saved"
          title="Price paid against should-cost"
          sub="Each saved price is the price paid for its quarter."
        >
          <Link className="ca-btn ca-btn-primary ca-btn-sm" to={`/portfolio/${nextProductId}`}>Open the product page</Link>
        </NextStep>
      )}
    </>
  );
}
