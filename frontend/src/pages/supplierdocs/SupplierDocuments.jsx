import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import api, { formatApiError } from '../../api';
import { useAuth } from '../../AuthContext';
import DropZone from './DropZone';
import PriceListReview from './PriceListReview';
import QuoteReview from './QuoteReview';
import '../../styles/j-market.css';
import './supplierdocs.css';

/* /supplier-documents: Quotes & price lists, one flow (consolidation C4).
 *
 * Quotes and price lists used to be two pages reading the same supplier PDF
 * with the same reader. Now: drop the file, it is read once
 * (POST /api/quotes/read, which stores nothing), the buyer sees what it says
 * and answers "Prices we paid, or a quote to check?". The answer's branch
 * builds its draft from the sealed reading (POST /api/price-lists/from-reading
 * or /api/quotes/from-reading) and continues in the back half that branch
 * always had: matching and saving prices paid, or confirming quote lines and
 * testing them against a recipe's should-cost.
 *
 * Query:  ?as=prices|quote   the answer, preselected (the question still shows)
 *         ?supplier=<id>     preselects the supplier (narrows price matching)
 *         ?product=<id>      the cost model id of a product page (/portfolio/<id>)
 *         ?run=<id>          an open draft (with ?as= for its kind)
 * /price-lists and /quotes redirect here with ?as=prices / ?as=quote. */

const KINDS = ['prices', 'quote'];
const asKind = (v) => (KINDS.includes(v) ? v : null);

const fmtDate = (iso) => {
  if (!iso) return null;
  const d = new Date(`${iso}T00:00:00`);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
};
const fmtWhen = (iso) => new Date(iso).toLocaleString('en-GB', {
  day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit',
});
const val = (line, k) => line[k]?.value;

const PREVIEW_ROWS = 10;
const PREVIEW_COLS = [
  ['product_reference', 'Product as written'],
  ['price', 'Price'],
  ['currency', 'Currency'],
  ['unit', 'Unit'],
  ['incoterm', 'Incoterm'],
  ['quote_date', 'Date'],
  ['valid_until', 'Valid until'],
];

/* What one read found: the facts a buyer needs to answer the question. */
function ReadingSummary({ reading }) {
  const { lines } = reading;
  const facts = [];
  facts.push(`${lines.length} line${lines.length === 1 ? '' : 's'}`);
  const products = new Set(lines.map(l => val(l, 'product_reference')).filter(Boolean));
  if (products.size) facts.push(`${products.size} product${products.size === 1 ? '' : 's'} named`);
  const dated = lines.map(l => val(l, 'quote_date')).find(Boolean);
  if (dated) facts.push(`dated ${fmtDate(dated)}`);
  const valid = lines.map(l => val(l, 'valid_until')).find(Boolean);
  if (valid) facts.push(`valid until ${fmtDate(valid)}`);
  if (lines.some(l => val(l, 'volume_tier'))) facts.push('volume tiers');
  const priced = lines.filter(l => val(l, 'price') != null).length;
  const shown = lines.slice(0, PREVIEW_ROWS);

  return (
    <div className="ca-card" style={{ marginBottom: 16 }}>
      <div className="sd-read-head">
        <div>
          <div className="ca-card-title" style={{ marginBottom: 2 }}>Document read</div>
          <div className="sd-read-file">{reading.filename}</div>
        </div>
        <span className="sd-read-meta">Not saved yet.</span>
      </div>
      <div className="sd-facts">{facts.map(f => <span key={f} className="sd-fact">{f}</span>)}</div>
      {!reading.text_found && (
        <div className="sd-warn">
          No readable text in this PDF (possibly a scan). Use the supplier's original PDF, or enter the price on
          the product's Pricing page.
        </div>
      )}
      {reading.text_found && priced === 0 && (
        <div className="sd-warn">No price found in this document. It can be entered in the next step.</div>
      )}
      <div className="ca-scroll-x ca-scroll-x--full">
        <table className="ca-table">
          <caption className="ca-sr-only">The lines read from the document.</caption>
          <thead>
            <tr>{PREVIEW_COLS.map(([k, l]) => <th key={k} scope="col" className={k === 'price' ? 'sd-num' : undefined}>{l}</th>)}</tr>
          </thead>
          <tbody>
            {shown.map((line, i) => (
              <tr key={i}>
                {PREVIEW_COLS.map(([k]) => {
                  const v = val(line, k);
                  if (v == null || v === '') return <td key={k} className="sd-muted">—</td>;
                  if (k === 'price') return <td key={k} className="sd-num">{Number(v).toFixed(2)}</td>;
                  if (k === 'quote_date' || k === 'valid_until') return <td key={k} className="sd-nowrap">{fmtDate(v)}</td>;
                  return <td key={k}>{String(v)}</td>;
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {lines.length > PREVIEW_ROWS && (
        <div className="sd-note">{lines.length - PREVIEW_ROWS} more lines, all carried to the next step.</div>
      )}
    </div>
  );
}

function RecentDocuments({ items, openId, onOpen }) {
  if (!items.length) return null;
  return (
    <div className="ca-card" style={{ marginTop: 16 }}>
      <div className="ca-card-title" style={{ marginBottom: 12 }}>Recent documents</div>
      <div className="ca-scroll-x ca-scroll-x--full">
        <table className="ca-table">
          <caption className="ca-sr-only">Supplier documents read before, and how far each got.</caption>
          <thead>
            <tr>
              <th scope="col">Document</th>
              <th scope="col">Read as</th>
              <th scope="col">Read on</th>
              <th scope="col">Progress</th>
              <th scope="col"><span className="ca-sr-only">Open</span></th>
            </tr>
          </thead>
          <tbody>
            {items.map(r => (
              <tr key={`${r.kind}-${r.id}`}>
                <td>{r.filename}</td>
                <td className="sd-nowrap">{r.kind === 'prices' ? 'Prices we paid' : 'A quote'}</td>
                <td className="sd-muted sd-nowrap">{fmtWhen(r.created_at)}</td>
                <td className="sd-nowrap">{r.progress}</td>
                <td style={{ textAlign: 'right' }}>
                  <button className="ca-btn ca-btn-ghost ca-btn-sm" disabled={openId === r.id} onClick={() => onOpen(r)}>
                    {r.open ? 'Continue' : 'Open'}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export default function SupplierDocuments() {
  const { activeTeamId } = useAuth();
  const [params, setParams] = useSearchParams();
  const asParam = asKind(params.get('as'));
  const supplierParam = params.get('supplier') || '';
  const productParam = params.get('product') || '';
  const runParam = params.get('run') || '';

  const [suppliers, setSuppliers] = useState([]);
  const [productCm, setProductCm] = useState(null);
  const [productErr, setProductErr] = useState(false);
  const [supplierId, setSupplierId] = useState(supplierParam);
  const [reading, setReading] = useState(null);       // { filename, lines, text_found, reading }
  const [readBusy, setReadBusy] = useState(false);
  const [readErr, setReadErr] = useState(null);
  const [choice, setChoice] = useState(asParam);
  const [going, setGoing] = useState(false);
  const [openedRun, setOpenedRun] = useState(null);   // the draft just built, to skip a refetch
  const [recent, setRecent] = useState([]);

  const setQuery = useCallback((patch, opts) => {
    const next = new URLSearchParams(params);
    Object.entries(patch).forEach(([k, v]) => {
      if (v == null || v === '') next.delete(k); else next.set(k, String(v));
    });
    setParams(next, opts);
  }, [params, setParams]);

  useEffect(() => { setChoice(asParam); }, [asParam]);
  useEffect(() => { if (supplierParam) setSupplierId(supplierParam); }, [supplierParam]);

  // A team switch starts over: a reading is sealed to the team it was made for.
  useEffect(() => { setReading(null); setReadErr(null); }, [activeTeamId]);

  useEffect(() => {
    if (!activeTeamId) return;
    api.get('/api/suppliers', { params: { team_id: activeTeamId } })
      .then(({ data }) => setSuppliers(data))
      .catch(() => setSuppliers([]));
  }, [activeTeamId]);

  // From a product page: the product (one product from one supplier) and,
  // unless the link named one, its supplier.
  useEffect(() => {
    setProductCm(null); setProductErr(false);
    if (!productParam) return undefined;
    let alive = true;
    api.get(`/api/cost-models/${productParam}`)
      .then(({ data }) => {
        if (!alive) return;
        if (activeTeamId && data.team_id !== activeTeamId) { setProductErr(true); return; }
        setProductCm(data);
        if (!supplierParam && data.supplier_id) setSupplierId(String(data.supplier_id));
      })
      .catch(() => { if (alive) setProductErr(true); });
    return () => { alive = false; };
  }, [productParam, supplierParam, activeTeamId]);

  const loadRecent = useCallback(() => {
    if (!activeTeamId) return;
    const opts = { params: { team_id: activeTeamId, limit: 10 } };
    Promise.allSettled([api.get('/api/price-lists/runs', opts), api.get('/api/quotes/runs', opts)])
      .then(([pl, q]) => {
        const items = [
          ...(pl.status === 'fulfilled' ? pl.value.data : []).map(r => ({
            kind: 'prices', id: r.id, filename: r.filename, created_at: r.created_at,
            open: r.status !== 'reviewed',
            progress: r.status === 'reviewed'
              ? `done · ${r.committed_count} of ${r.row_count} saved`
              : `${r.committed_count} of ${r.row_count} saved`,
          })),
          ...(q.status === 'fulfilled' ? q.value.data : []).map(r => ({
            kind: 'quote', id: r.id, filename: r.filename, created_at: r.created_at,
            open: r.pending_count > 0,
            progress: r.pending_count > 0
              ? `${r.pending_count} of ${r.line_count} to check`
              : `done · ${r.line_count} line${r.line_count === 1 ? '' : 's'}`,
          })),
        ];
        items.sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
        setRecent(items.slice(0, 12));
      });
  }, [activeTeamId]);
  useEffect(() => { loadRecent(); }, [loadRecent]);

  const supplier = useMemo(
    () => suppliers.find(s => String(s.id) === String(supplierId)) || null,
    [suppliers, supplierId],
  );

  const read = async (file) => {
    setReadBusy(true); setReadErr(null); setReading(null);
    try {
      const form = new FormData();
      form.append('file', file);
      const { data } = await api.post('/api/quotes/read', form, { params: { team_id: activeTeamId } });
      setReading(data);
    } catch (e) {
      setReadErr(e?.response?.status === 403
        ? 'This role cannot add prices or quotes.'
        : (formatApiError(e) || 'Could not read that file.'));
    } finally {
      setReadBusy(false);
    }
  };

  const go = async () => {
    if (!reading || !choice) return;
    setGoing(true); setReadErr(null);
    try {
      const { data } = choice === 'prices'
        ? await api.post('/api/price-lists/from-reading',
          { reading: reading.reading, supplier_id: supplierId ? Number(supplierId) : null },
          { params: { team_id: activeTeamId } })
        : await api.post('/api/quotes/from-reading', { reading: reading.reading },
          { params: { team_id: activeTeamId } });
      setOpenedRun({ kind: choice, data });
      setReading(null);
      // The draft keeps its own supplier; the URL keeps only what the link said.
      setQuery({ as: choice, run: data.id }, { replace: true });
      loadRecent();
    } catch (e) {
      setReadErr(formatApiError(e) || 'Could not continue with that document.');
    } finally {
      setGoing(false);
    }
  };

  // A recent document is not about the product or supplier this page was
  // opened for, so their context does not follow it.
  const openRecent = (r) => {
    setReading(null);
    setOpenedRun(null);
    setQuery({ as: r.kind, run: r.id, product: null, supplier: null });
  };

  const reviewing = runParam && asParam;

  return (
    <div className="ca-page ca-fade-in sd-page">
      <h1 className="ca-h1">Quotes &amp; price lists</h1>
      <p className="ca-subtitle">
        Supplier price lists, invoices and quotes (PDF). Nothing is saved before it is confirmed.
      </p>
      {productCm ? (
        <div className="sd-context">
          For <strong>{productCm.product_name}</strong>{productCm.supplier_name ? ` from ${productCm.supplier_name}` : ''}
          {' · '}<Link to={`/portfolio/${productCm.id}`}>Product page</Link>
        </div>
      ) : supplier && supplierParam ? (
        <div className="sd-context">
          From <strong>{supplier.name}</strong>{' · '}<Link to={`/suppliers/${supplier.id}`}>Supplier page</Link>
        </div>
      ) : null}
      {productErr && <div className="sd-context">The product in the link is not in this team, so the document is read without it.</div>}


      {reviewing ? (
        <>
          <div className="sd-actions" style={{ marginTop: 0, marginBottom: 12 }}>
            <button className="ca-btn ca-btn-ghost ca-btn-sm" onClick={() => { setOpenedRun(null); setQuery({ run: null }); }}>
              ← Read another document
            </button>
          </div>
          {asParam === 'prices' ? (
            <PriceListReview
              key={runParam}
              runId={runParam}
              initialRun={openedRun?.kind === 'prices' ? openedRun.data : null}
              productCm={productCm}
              suppliers={suppliers}
              onChanged={loadRecent}
            />
          ) : (
            <QuoteReview
              key={runParam}
              runId={runParam}
              initialRun={openedRun?.kind === 'quote' ? openedRun.data : null}
              productCm={productCm}
              onChanged={loadRecent}
            />
          )}
        </>
      ) : (
        <>
          {!reading && (
            <div className="ca-card" style={{ marginBottom: 16 }}>
              <DropZone
                onFile={read}
                busy={readBusy}
                disabled={!activeTeamId}
                title="Drop a supplier PDF here"
                sub="Or choose a file. Tables read best; in a letter, fields other than the price are less certain."
              />
              {readErr && <div className="sd-error" role="alert">{readErr}</div>}
            </div>
          )}

          {reading && (
            <>
              <ReadingSummary reading={reading} />
              <div className="ca-card">
                <h2 className="sd-question" id="sd-question">Prices we paid, or a quote to check?</h2>
                <p className="sd-question-sub">
                  {asParam ? 'Preselected from the page that opened this one.' : 'Choose one to continue.'}
                </p>
                <fieldset className="sd-choices" aria-labelledby="sd-question">
                  <label className={`sd-choice${choice === 'prices' ? ' is-on' : ''}`}>
                    <input type="radio" name="sd-kind" value="prices" checked={choice === 'prices'} onChange={() => setChoice('prices')} />
                    <span className="sd-choice-title">Prices we paid</span>
                    <span className="sd-choice-sub">
                      An invoice or a price list for products in Portfolio. Each line is matched to a product and
                      saved as the price paid for its quarter.
                    </span>
                    {choice === 'prices' && (
                      <>
                        <span className="ca-label" style={{ marginTop: 4 }}>Supplier (narrows the matching)</span>
                        <select className="ca-select" aria-label="Supplier" value={supplierId}
                          onChange={e => setSupplierId(e.target.value)}>
                          <option value="">Any of our suppliers</option>
                          {suppliers.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
                        </select>
                      </>
                    )}
                  </label>
                  <label className={`sd-choice${choice === 'quote' ? ' is-on' : ''}`}>
                    <input type="radio" name="sd-kind" value="quote" checked={choice === 'quote'} onChange={() => setChoice('quote')} />
                    <span className="sd-choice-title">A quote to check</span>
                    <span className="sd-choice-sub">
                      An offer not yet accepted. Its confirmed lines are tested against a formula&apos;s should-cost.
                      Prices paid are not changed.
                    </span>
                  </label>
                </fieldset>
                {readErr && <div className="sd-error" role="alert">{readErr}</div>}
                <div className="sd-actions">
                  <button className="ca-btn ca-btn-primary" onClick={go} disabled={!choice || going}>
                    {going ? 'Opening…'
                      : choice === 'prices' ? 'Continue with prices we paid'
                        : choice === 'quote' ? 'Continue with the quote'
                          : 'Choose one to continue'}
                  </button>
                  <button className="ca-btn ca-btn-ghost ca-btn-sm" onClick={() => { setReading(null); setReadErr(null); }} disabled={going}>
                    Read another file
                  </button>
                </div>
              </div>
            </>
          )}
        </>
      )}

      <RecentDocuments items={recent} openId={reviewing ? runParam : null} onOpen={openRecent} />
    </div>
  );
}
