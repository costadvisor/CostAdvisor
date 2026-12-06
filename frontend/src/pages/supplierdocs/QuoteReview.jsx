import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import api, { formatApiError } from '../../api';
import { useAuth } from '../../AuthContext';
import { useToast } from '../../components/Toast';
import RegionSelect from '../../components/RegionSelect';
import NextStep from '../../components/market/NextStep';
import { HBars } from '../../components/charts';
import { confClass } from './PriceListReview';

/* The "A quote to check" back half of /supplier-documents (was /quotes,
 * Scrum 31b). Each line read from the quote is confirmed or rejected: a quote
 * can carry several products or volume tiers, so review is per line. A
 * confirmed line lands in the team's quote record (never in prices paid), and
 * can then be tested against a formula's should-cost with the existing
 * negotiation-position engine (Scrum 30b), with no re-typing. */

const FIELD_LABELS = {
  product_reference: 'Product', price: 'Price', currency: 'Currency', unit: 'Unit',
  volume_tier: 'Volume tier', incoterm: 'Incoterm', named_place: 'Named place',
  quote_date: 'Quote date', valid_from: 'Valid from', valid_until: 'Valid until',
};
const CONFIRM_FIELDS = Object.keys(FIELD_LABELS);

function ExtractedLineRow({ line, linkProduct, onConfirmed, onRejected }) {
  const { addToast } = useToast();
  const [editing, setEditing] = useState(false);
  const [overrides, setOverrides] = useState(() => {
    const init = {};
    for (const f of CONFIRM_FIELDS) init[f] = line.fields[f]?.value ?? '';
    return init;
  });
  const [saving, setSaving] = useState(false);

  const setField = (name, val) => setOverrides(prev => ({ ...prev, [name]: val }));

  const confirm = async () => {
    setSaving(true);
    try {
      const payload = {};
      for (const f of CONFIRM_FIELDS) {
        const v = overrides[f];
        payload[f] = v === '' ? null : (f === 'price' ? Number(v) : v);
      }
      // From a product page, a one-line quote is about that product.
      if (linkProduct?.product_id) payload.resolved_product_id = linkProduct.product_id;
      const { data } = await api.post(`/api/quotes/lines/${line.id}/confirm`, payload);
      addToast('Confirmed: saved to the team\'s quotes', 'success');
      onConfirmed(data);
    } catch (err) {
      addToast(formatApiError(err), 'error');
    } finally {
      setSaving(false);
    }
  };

  const reject = async () => {
    try {
      await api.post(`/api/quotes/lines/${line.id}/reject`);
      addToast('Rejected', 'info');
      onRejected(line.id);
    } catch (err) {
      addToast(formatApiError(err), 'error');
    }
  };

  if (line.status !== 'pending') {
    const name = line.fields.product_reference?.value;
    const price = line.fields.price?.value;
    return (
      <tr className="is-done">
        <td>{line.line_index + 1}</td>
        <td className="sd-muted" style={{ fontSize: 12 }}>
          {name || 'Unnamed line'}{price != null ? `: ${price} ${line.fields.currency?.value || ''}` : ''}
        </td>
        <td className="sd-muted" style={{ fontSize: 12 }}>{line.status}</td>
      </tr>
    );
  }

  const missing = CONFIRM_FIELDS.filter(f => !line.fields[f]);
  return (
    <tr>
      <td style={{ verticalAlign: 'top', width: 40 }}>{line.line_index + 1}</td>
      <td style={{ verticalAlign: 'top' }}>
        {editing ? (
          <div className="sd-edit-grid">
            {CONFIRM_FIELDS.map(f => (
              <div key={f}>
                <label className="ca-label" htmlFor={`q-${line.id}-${f}`}>{FIELD_LABELS[f]}</label>
                <input id={`q-${line.id}-${f}`} className="ca-input"
                  value={overrides[f]} onChange={e => setField(f, e.target.value)} />
              </div>
            ))}
          </div>
        ) : (
          <div className="sd-chips">
            {CONFIRM_FIELDS.filter(f => line.fields[f]).map(f => {
              const entry = line.fields[f];
              return (
                <span key={f} className="sd-chip" title={`p.${entry.locator.page}: "${entry.locator.snippet}"`}>
                  <span className="sd-chip-label">{FIELD_LABELS[f]}:</span>
                  <strong>{String(entry.value)}</strong>
                  <span aria-hidden="true" className={confClass(entry.confidence)} />
                </span>
              );
            })}
            {missing.length > 0 && (
              <span className="sd-notfound">not found: {missing.map(f => FIELD_LABELS[f]).join(', ')}</span>
            )}
          </div>
        )}
        {linkProduct && (
          <div className="sd-hint">Confirming links this line to {linkProduct.product_name || 'the product that opened this page'}.</div>
        )}
      </td>
      <td style={{ verticalAlign: 'top' }}>
        <div className="sd-row-acts">
          <button className="ca-btn ca-btn-ghost ca-btn-sm" onClick={() => setEditing(v => !v)}>
            {editing ? 'Cancel edit' : 'Edit'}
          </button>
          <button className="ca-btn ca-btn-primary ca-btn-sm" onClick={confirm} disabled={saving}>
            {saving ? 'Confirming…' : 'Confirm'}
          </button>
          <button className="ca-btn ca-btn-ghost ca-btn-sm sd-reject" onClick={reject}>Reject</button>
        </div>
      </td>
    </tr>
  );
}

function PositionPreview({ quoteLine, templates, defaultRegion }) {
  const { activeTeamId } = useAuth();
  const { addToast } = useToast();
  const [templateId, setTemplateId] = useState('');
  const [region, setRegion] = useState(defaultRegion || 'Europe');
  const now = new Date();
  const [year, setYear] = useState(now.getFullYear());
  const [quarter, setQuarter] = useState(Math.floor(now.getMonth() / 3) + 1);
  const [result, setResult] = useState(null);
  const [loading, setLoading] = useState(false);

  const compute = async () => {
    if (!templateId) { addToast('Choose a formula first', 'error'); return; }
    setLoading(true);
    setResult(null);
    try {
      const { data } = await api.get(`/api/formulas/${templateId}/negotiation-position`, {
        params: { team_id: activeTeamId, region, year, quarter, quote_line_id: quoteLine.id },
      });
      setResult(data);
    } catch (err) {
      addToast(formatApiError(err), 'error');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="sd-position">
      <div className="sd-position-title">Quote against a formula&apos;s should-cost</div>
      <div className="sd-position-form">
        <select className="ca-select sd-w-formula" aria-label="Formula" value={templateId} onChange={e => setTemplateId(e.target.value)}>
          <option value="">Formula…</option>
          {templates.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
        </select>
        <div className="sd-w-region"><RegionSelect value={region} onChange={setRegion} /></div>
        <input className="ca-input sd-w-year" type="number" aria-label="Year" value={year} onChange={e => setYear(+e.target.value)} />
        <select className="ca-select sd-w-q" aria-label="Quarter" value={quarter} onChange={e => setQuarter(+e.target.value)}>
          {[1, 2, 3, 4].map(q => <option key={q} value={q}>Q{q}</option>)}
        </select>
        <button className="ca-btn ca-btn-primary ca-btn-sm" onClick={compute} disabled={loading}>
          {loading ? 'Checking…' : 'Check the quote'}
        </button>
      </div>
      {result && result.normalization?.normalized_price != null && result.target.should_cost != null && (
        <div style={{ margin: '12px 0 4px' }}>
          <HBars
            ariaLabel="Quote against should-cost"
            labelWidth={120}
            formatValue={(v) => v.toFixed(2)}
            items={[
              { key: 'quote', label: 'Quote', value: result.normalization.normalized_price, color: 'var(--accent4)' },
              { key: 'sc', label: 'Should-cost', value: result.target.should_cost, color: 'var(--accent)' },
            ]}
          />
        </div>
      )}
      {result && (
        <div className="sd-position-out">
          {result.normalization?.normalized_price != null && (
            <div>
              <div className="sd-stat-label">Quote, on the formula&apos;s terms</div>
              <div className="sd-stat-val">{result.normalization.normalized_price.toFixed(2)}</div>
            </div>
          )}
          <div>
            <div className="sd-stat-label">Should-cost</div>
            <div className="sd-stat-val">
              {result.target.should_cost != null ? result.target.should_cost.toFixed(2) : `${result.target.index_level_pct}% (index only)`}
            </div>
          </div>
          {result.position.insufficient ? (
            <div className="sd-muted" style={{ fontStyle: 'italic' }}>{result.position.reason}</div>
          ) : (
            <>
              <div>
                <div className="sd-stat-label">Quote minus should-cost</div>
                <div className="sd-stat-val">{result.position.ask.toFixed(2)}</div>
              </div>
              <div>
                <div className="sd-stat-label">Not explained by costs</div>
                <div className="sd-stat-val is-gap">{result.position.unexplained_remainder.toFixed(2)}</div>
              </div>
            </>
          )}
        </div>
      )}
      {result?.normalization?.notes?.length > 0 && (
        <div className="sd-position-notes">
          {result.normalization.notes.map((n, i) => <div key={i}>· {n}</div>)}
        </div>
      )}
    </div>
  );
}

export default function QuoteReview({ runId, initialRun, productCm, onChanged }) {
  const { activeTeamId } = useAuth();
  const { addToast } = useToast();

  const [run, setRun] = useState(initialRun && initialRun.id === runId ? initialRun : null);
  const [err, setErr] = useState(null);
  const [records, setRecords] = useState([]);
  const [templates, setTemplates] = useState([]);
  const [confirmedPreview, setConfirmedPreview] = useState(null);

  const loadRecords = () => {
    if (!activeTeamId) return;
    api.get('/api/quotes/records', { params: { team_id: activeTeamId } })
      .then(({ data }) => setRecords(data))
      .catch(() => {});
  };

  useEffect(() => {
    if (run && run.id === runId) return undefined;
    let alive = true;
    setErr(null);
    api.get(`/api/quotes/runs/${runId}`)
      .then(({ data }) => { if (alive) setRun(data); })
      .catch(e => { if (alive) setErr(formatApiError(e) || 'Could not open that document.'); });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runId]);

  useEffect(() => {
    if (!activeTeamId) return;
    loadRecords();
    api.get('/api/formulas/', { params: { team_id: activeTeamId } })
      .then(({ data }) => setTemplates(data))
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTeamId]);

  const handleLineConfirmed = (recordLine, lineId) => {
    setRun(prev => ({
      ...prev,
      lines: prev.lines.map(l => l.id === lineId ? { ...l, status: 'confirmed' } : l),
    }));
    setConfirmedPreview(recordLine);
    loadRecords();
    onChanged?.();
  };

  const handleLineRejected = (lineId) => {
    setRun(prev => ({
      ...prev,
      lines: prev.lines.map(l => l.id === lineId ? { ...l, status: 'rejected' } : l),
    }));
    onChanged?.();
  };

  if (err && !run) return <div className="ca-card"><div className="sd-error">{err}</div></div>;
  if (!run) return <div className="ca-card"><div className="sd-muted">Opening the document…</div></div>;

  // Only a one-line quote is taken to be about the product the buyer came
  // from; a longer one may name other products.
  const linkProduct = productCm && run.lines.length === 1 ? productCm : null;
  const pendingCount = run.lines.filter(l => l.status === 'pending').length;
  const confirmedCount = run.lines.filter(l => l.status === 'confirmed').length;
  // The confirmed lines from this document (the record is per document).
  const record = records.find(r => r.source_run_id === run.id);

  return (
    <>
      <div className="ca-card" style={{ marginBottom: 16 }}>
        <div className="sd-review-head">
          <div>
            <div className="sd-review-kind">A quote to check</div>
            <div className="sd-read-file">{run.filename}</div>
            <div className="sd-read-meta">
              {run.lines.length} line{run.lines.length === 1 ? '' : 's'} · {pendingCount} to check · {confirmedCount} confirmed
            </div>
          </div>
          <span className="sd-legend" aria-label="How sure the reading is">
            <span><span aria-hidden="true" className="sd-dot sd-dot--high" />labelled in the document</span>
            <span><span aria-hidden="true" className="sd-dot sd-dot--mid" />from context</span>
            <span><span aria-hidden="true" className="sd-dot sd-dot--low" />weak</span>
          </span>
        </div>
        <p className="sd-note" style={{ marginTop: 0, marginBottom: 10 }}>
          Hover a field for where it was read. Confirmed lines are saved to the team&apos;s quotes, not to prices paid.
        </p>
        <div className="ca-scroll-x ca-scroll-x--full">
          <table className="ca-table" style={{ width: '100%' }}>
            <thead>
              <tr><th scope="col" style={{ width: 40 }}>#</th><th scope="col">What the quote says</th><th scope="col" style={{ width: 200 }}><span className="ca-sr-only">Actions</span></th></tr>
            </thead>
            <tbody>
              {run.lines.map(line => (
                <ExtractedLineRow
                  key={line.id}
                  line={line}
                  linkProduct={linkProduct}
                  onConfirmed={(recordLine) => handleLineConfirmed(recordLine, line.id)}
                  onRejected={() => handleLineRejected(line.id)}
                />
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {confirmedPreview && (
        <div className="ca-card" style={{ marginBottom: 16 }}>
          <div className="ca-card-title">Just confirmed</div>
          <div className="sd-records-line">
            {confirmedPreview.product_reference || 'Unnamed line'}:{' '}
            {confirmedPreview.price != null ? `${confirmedPreview.price} ${confirmedPreview.currency || ''}` : 'no price'}
            {confirmedPreview.unit ? ` per ${confirmedPreview.unit}` : ''}
            {confirmedPreview.incoterm ? ` · ${confirmedPreview.incoterm}${confirmedPreview.named_place ? ' ' + confirmedPreview.named_place : ''}` : ''}
          </div>
          <PositionPreview quoteLine={confirmedPreview} templates={templates} defaultRegion={productCm?.region} />
        </div>
      )}

      {record && record.lines.length > 0 && (
        <div className="ca-card" style={{ marginBottom: 16 }}>
          <div className="ca-card-title">Confirmed from this quote</div>
          {record.lines.map(l => (
            <div key={l.id} className="sd-records-line">
              {l.product_reference || 'Unnamed line'}: {l.price != null ? `${l.price} ${l.currency || ''}` : 'no price'}
              {l.incoterm ? ` · ${l.incoterm}${l.named_place ? ' ' + l.named_place : ''}` : ''}
              {l.valid_until ? ` · valid until ${l.valid_until}` : ''}
            </div>
          ))}
        </div>
      )}

      {/* Opened from a product: its page is the next place. Otherwise
          Portfolio is in the menu, so no button repeats it. */}
      {confirmedCount > 0 && productCm && (
        <NextStep
          step="Quote saved"
          title="Price paid against should-cost"
          sub={`${productCm.product_name || 'The product'}: price paid, should-cost and next steps.`}
        >
          <Link className="ca-btn ca-btn-primary ca-btn-sm" to={`/portfolio/${productCm.id}`}>Open the product page</Link>
        </NextStep>
      )}
    </>
  );
}
