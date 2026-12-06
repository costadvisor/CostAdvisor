import { useState, useEffect, useMemo } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import api, { formatApiError } from '../api';
import { useAuth } from '../AuthContext';
import { useConfirm, useAlert } from '../components/ConfirmDialog';
import exportCsv from '../utils/exportCsv';
import { fmtMoney, PER_YEAR_LABEL, PER_YEAR_NOTE, SPEND_LABEL, SPEND_NOTE } from '../utils/currency';
import { Meter } from '../components/charts';
import { SummaryBand, NextStep } from '../components/lists/SummaryBand';
import { GapCell, OutcomeLine, PerYear } from '../components/lists/ProductsTable';
import LineActions from '../components/lists/LineActions';
import StatusPill from '../components/lists/StatusPill';
import {
  NEGOTIATION, fmtCompact, fmtPct, fmtPrice, libraryProducerHref, productHomeHref,
} from '../components/lists/listMeta';
import { lineStep, producersHref } from '../components/product/nextStep';
import '../styles/j-lists.css';
import './suppliers/supplier-page.css';

// The one supplier page (consolidation C2): lines, prices by quarter,
// contracts, grade and the Library profile.
const supplierHref = (id) => `/suppliers/${id}`;

/* Suppliers (journeys build, Nov 2026; restore round R-FLOW).
 *
 * First the benchmarking table, as on staging (restored after 27c4197
 * turned it into cards): every supplier with lines, ranked by how far it
 * prices above should-cost, with a gap bar per row, the latest gap and its
 * trend, the money column (savings potential), spend with its share bar,
 * and the grade. Then each supplier's lines, its Library producer and its
 * contracts.
 *
 * Gap history, trend and grades are owner/admin (the server's gate on
 * /benchmark and /trust-scores); everyone with costing sees the last four
 * quarters' gap, savings potential and spend. Contracts sit behind
 * contracts.view. */

const GRADE_TONE = { A: 'green', B: 'green', C: 'amber', D: 'red', F: 'red' };
const EVIDENCE_TONE = { verified: 'good', weak: 'warn' };
const gapColor = (g) => (g == null ? 'var(--muted)' : g > 1 ? 'var(--accent2)' : g < -1 ? 'var(--accent)' : 'var(--muted)');

function Trend({ t }) {
  if (!t || t.length < 2) return <span className="jl-muted">—</span>;
  const d = t[t.length - 1].avg_gap_pct - t[0].avg_gap_pct;
  if (Math.abs(d) < 0.5) return <span className="jl-muted" title="Stable">→ stable</span>;
  return d > 0
    ? <span style={{ color: 'var(--accent2)' }} title={`Widening ${d.toFixed(1)} pts over ${t.length} quarters`}>↑ +{d.toFixed(1)} pts</span>
    : <span style={{ color: 'var(--accent)' }} title={`Narrowing ${Math.abs(d).toFixed(1)} pts over ${t.length} quarters`}>↓ {d.toFixed(1)} pts</span>;
}

function Grade({ trust }) {
  if (!trust || !trust.scores?.length) return <span className="jl-muted" title="Not computed for this team yet">—</span>;
  if (trust.insufficient_data || trust.overall_grade == null) return <span className="jl-muted">not enough data</span>;
  const g = trust.overall_grade;
  return <span className={`jl-grade jl-tone-${GRADE_TONE[g] || 'grey'}`} title={`Grade ${g} (score ${trust.overall_score})`}>{g}</span>;
}

/* Benchmarking: one ranked row per supplier with lines. With history (owner
 * or admin), ranked by the average gap over every priced quarter, as on
 * staging; otherwise by the last four quarters' money-weighted gap (the
 * figure Strategy's Spend Analysis shows per supplier). */
function Benchmark({ suppliers, bench, trust, rights, benchLoading }) {
  const history = !!(rights?.benchmark && bench);
  // The grade column only once grades exist (a note below offers to compute them).
  const graded = history && !!trust && Object.values(trust).some((t) => t.scores?.length);
  const rows = useMemo(() => {
    const key = (s) => (history ? bench[s.id]?.avg_gap_pct : s.gap_pct_4q);
    return suppliers.filter((s) => s.lines.length > 0)
      .sort((a, b) => ((key(b) ?? -Infinity) - (key(a) ?? -Infinity))
        || ((b.money_per_year || 0) - (a.money_per_year || 0)) || a.name.localeCompare(b.name));
  }, [suppliers, bench, history]);
  if (!rows.length) return null;
  const barOf = (s) => (history ? bench[s.id]?.avg_gap_pct : s.gap_pct_4q);
  const maxGap = Math.max(5, ...rows.map((s) => Math.abs(barOf(s) ?? 0)));
  const maxShare = Math.max(1, ...rows.map((s) => s.share_of_spend || 0));

  return (
    <section className="sl-bench" aria-labelledby="sl-bench-h">
      <div className="sl-bench-head">
        <h2 className="sl-bench-title" id="sl-bench-h">Benchmarking</h2>
        <span className="sl-bench-cap">
          {history ? 'Ranked by average gap over every priced quarter' : 'Ranked by gap over the last four quarters'}
          {benchLoading ? ' · loading history…' : ''}
        </span>
      </div>
      <div className="sp-card jl-table-scroll sp-scroll">
        <table className="jl-table sl-bench-table">
          <caption className="ca-sr-only">Suppliers ranked by gap to should-cost</caption>
          <thead>
            <tr>
              <th scope="col" className="r">#</th>
              <th scope="col">Supplier</th>
              <th scope="col" className="r">Lines</th>
              {history && <th scope="col" title="Average of each priced quarter's gap to should-cost, every quarter on record">Avg gap</th>}
              {history && <th scope="col" className="r">Latest</th>}
              {history && <th scope="col">Trend</th>}
              <th scope="col" title="Price paid against should-cost over the last four quarters with a volume, weighted by money">
                {history ? 'Last 4 quarters' : 'Gap, last 4 quarters'}
              </th>
              <th scope="col" className="r" title={PER_YEAR_NOTE}>{PER_YEAR_LABEL}</th>
              <th scope="col" title={SPEND_NOTE}>{SPEND_LABEL}</th>
              {graded && <th scope="col">Grade</th>}
            </tr>
          </thead>
          <tbody>
            {rows.map((s, i) => {
              const b = bench?.[s.id];
              return (
                <tr key={s.id} className={s.lines_above ? 'jl-line-row is-above' : 'jl-line-row'}>
                  <td className="r jl-muted jl-num">{i + 1}</td>
                  <td>
                    <Link className="sp-prod" to={supplierHref(s.id)}>{s.name}</Link>
                    <span className="jl-sub">
                      {[s.country, s.lines_above ? `${s.lines_above} above threshold` : null].filter(Boolean).join(' · ') || ' '}
                    </span>
                  </td>
                  <td className="r jl-num">{s.lines.length}</td>
                  {history && (
                    <td>
                      {b?.avg_gap_pct != null ? (
                        <span className="sl-gap">
                          <span className="jl-num" style={{ color: gapColor(b.avg_gap_pct) }}>{fmtPct(b.avg_gap_pct)}</span>
                          <Meter value={b.avg_gap_pct} max={maxGap} color={gapColor(b.avg_gap_pct)} width={90}
                            label={`Average gap ${fmtPct(b.avg_gap_pct)}`} />
                        </span>
                      ) : <span className="jl-muted">no priced quarter</span>}
                      {b?.n_quarters_priced > 0 && <span className="jl-sub">{b.n_quarters_priced} priced quarters</span>}
                    </td>
                  )}
                  {history && (
                    <td className="r jl-num" style={{ color: gapColor(b?.latest_gap_pct) }}>
                      {b?.latest_gap_pct != null ? fmtPct(b.latest_gap_pct) : '—'}
                    </td>
                  )}
                  {history && <td className="jl-num"><Trend t={b?.trend} /></td>}
                  <td>
                    {s.gap_pct_4q != null ? (
                      history ? <span className="jl-num" style={{ color: gapColor(s.gap_pct_4q) }}>{fmtPct(s.gap_pct_4q)}</span> : (
                        <span className="sl-gap">
                          <span className="jl-num" style={{ color: gapColor(s.gap_pct_4q) }}>{fmtPct(s.gap_pct_4q)}</span>
                          <Meter value={s.gap_pct_4q} max={maxGap} color={gapColor(s.gap_pct_4q)} width={90}
                            label={`Gap over the last four quarters ${fmtPct(s.gap_pct_4q)}`} />
                        </span>
                      )
                    ) : <span className="jl-muted">—</span>}
                  </td>
                  <td className="r jl-num" style={{ color: s.money_per_year > 0 ? 'var(--accent2)' : undefined }}
                    title={s.money_per_year != null ? fmtMoney(s.money_per_year, s.currency, { decimals: 0 }) : undefined}>
                    {s.money_per_year != null ? fmtCompact(s.money_per_year, s.currency) : '—'}
                  </td>
                  <td>
                    {s.spend_per_year != null ? (
                      <span className="sl-gap">
                        <span className="jl-num">{fmtCompact(s.spend_per_year, s.currency)}</span>
                        {s.share_of_spend != null && (
                          <Meter value={s.share_of_spend} max={maxShare} color="var(--accent4)" width={70}
                            label={`${s.share_of_spend.toFixed(0)}% of team spend`} />
                        )}
                        {s.share_of_spend != null && <span className="jl-muted jl-num">{s.share_of_spend.toFixed(0)}%</span>}
                      </span>
                    ) : <span className="jl-muted">no volumes</span>}
                  </td>
                  {graded && <td><Grade trust={trust?.[s.id]} /></td>}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function ContractsLine({ s, rights }) {
  if (!rights?.contracts) {
    return <span className="jl-sup-contracts">Contracts: not visible to this role.</span>;
  }
  if (!s.contracts?.length) {
    return (
      <span className="jl-sup-contracts">
        No contract recorded.
        {rights.contracts_edit && <Link to={`/contracts?new=1&supplier=${s.id}`}>Add notice date</Link>}
      </span>
    );
  }
  return (
    <span className="jl-sup-contracts">
      Contract{s.contracts.length === 1 ? '' : 's'}:
      {s.contracts.map((c) => (
        <Link key={c.id} to={`/contracts?contract=${c.id}`}
          title={c.notice_deadline ? `Notice must be given by ${c.notice_deadline}` : 'No notice deadline recorded'}>
          {c.reference || 'Untitled'}
          {c.notice_deadline
            ? ` · notice by ${c.notice_deadline}${c.days_to_notice != null ? ` (${c.days_to_notice < 0 ? `${-c.days_to_notice}d ago` : `${c.days_to_notice}d`})` : ''}`
            : ' · no notice date'}
        </Link>
      ))}
    </span>
  );
}

/* One supplier's detail: its Library producer, its lines (each with its
 * alternative producers) and its contracts. Its figures are the
 * benchmarking row above. */
function SupplierCard({ s, rights, onExport, onDelete }) {
  const above = s.lines.filter((ln) => ln.status === 'above');
  return (
    <article className={`jl-sup${above.length ? ' is-above' : ''}`} aria-labelledby={`sup-${s.id}`}>
      <div className="sl-sup-top">
        <div id={`sup-${s.id}`} className="jl-sup-name">
          <Link className="sp-namelink" to={supplierHref(s.id)}
            title={`${s.name}: lines, prices by quarter, contracts, grade and Library profile`}>{s.name}</Link>
          {s.country && <span className="jl-sup-country">{s.country}</span>}
        </div>
        <div className="jl-sup-lib">
          {s.producer ? (
            <>
              <span>Library:</span>
              <Link className="jl-lib-link" to={libraryProducerHref(s.producer.id)}>{s.producer.name} ↗</Link>
              <span className="jl-muted">
                {s.producer.hq ? `HQ ${s.producer.hq}` : ''}
                {s.producer.product_count > 0 ? ` · ${s.producer.product_count} Library product${s.producer.product_count === 1 ? '' : 's'}` : ' · no verified products yet'}
              </span>
            </>
          ) : s.producer_link?.state === 'suggested' ? (
            <>
              <span className="jl-muted">Probably</span>
              <Link className="jl-lib-link" to={libraryProducerHref(s.producer_link.suggestion.producer_id)}>{s.producer_link.suggestion.name} ↗</Link>
              <Link className="jl-muted" to={`${supplierHref(s.id)}#library`}>{rights?.link ? 'confirm' : 'not confirmed yet'}</Link>
            </>
          ) : (
            <Link className="jl-muted" to={`${supplierHref(s.id)}#library`}>
              Not linked to a Library producer{rights?.link ? ': link it' : ''}
            </Link>
          )}
        </div>
      </div>

      {s.lines.length > 0 && (
        <div className="jl-sup-lines jl-table-scroll sp-scroll">
          <table className="jl-table jl-table-fixed sp-lines-table">
            <caption className="ca-sr-only">What we buy from {s.name}</caption>
            <colgroup>
              <col style={{ width: '25%' }} /><col style={{ width: '12%' }} /><col style={{ width: '11%' }} />
              <col style={{ width: '9%' }} /><col style={{ width: '11%' }} /><col style={{ width: '14%' }} /><col style={{ width: '18%' }} />
            </colgroup>
            <thead>
              <tr>
                <th scope="col">Product</th>
                <th scope="col" title="Whether the Library lists this producer as a maker of this product">Library says</th>
                <th scope="col" className="r">Last price paid</th>
                <th scope="col" className="r">Gap</th>
                <th scope="col" className="r" title={PER_YEAR_NOTE}>{PER_YEAR_LABEL}</th>
                <th scope="col">Status</th>
                <th scope="col"><span className="ca-sr-only">Next step</span></th>
              </tr>
            </thead>
            <tbody>
              {s.lines.map((ln) => (
                <tr key={ln.cost_model_id} className={`jl-line-row${ln.status === 'above' ? ' is-above' : ''}`}>
                  <td>
                    <Link className="jl-sup-prod" to={productHomeHref(ln.cost_model_id)}>{ln.product_name}</Link>
                    {ln.destination && <span className="jl-line-dest">→ {ln.destination}</span>}
                    {ln.library_pid && (
                      <Link className="sp-alt" to={producersHref(ln.library_pid, ln.region)}>Alternative producers</Link>
                    )}
                  </td>
                  <td>
                    {!s.producer ? <span className="jl-evi">—</span>
                      : ln.maker_evidence ? <span className={`jl-evi ${EVIDENCE_TONE[ln.maker_evidence.code] || ''}`}>{ln.maker_evidence.label}</span>
                        : <span className="jl-evi">Not listed as a maker</span>}
                  </td>
                  <td className="r jl-num">
                    {ln.last_price == null ? <span className="jl-muted">none yet</span> : (
                      <>{fmtPrice(ln.last_price, ln.currency, ln.unit)}<span className="jl-sub">{ln.last_price_period}</span></>
                    )}
                  </td>
                  <td className="r jl-num"><GapCell ln={ln} /></td>
                  <td className="r jl-num"><PerYear ln={ln} /></td>
                  <td><StatusPill status={ln.status} negotiation={ln.negotiation_state} /><OutcomeLine ln={ln} /></td>
                  <td className="r"><LineActions line={ln} compact /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {s.lines.length === 0 && rights?.costing && (
        <div className="jl-sup-lines" style={{ padding: '12px 20px', fontSize: 11.5, color: 'var(--muted)' }}>
          No line bought from {s.name} yet.
        </div>
      )}

      <div className="jl-sup-foot">
        <ContractsLine s={s} rights={rights} />
        <div className="jl-sup-tools">
          {s.lines.length > 0 && (
            <Link className="ca-btn ca-btn-ghost ca-btn-sm" to={`${supplierHref(s.id)}#prices`}>Prices by quarter</Link>
          )}
          {rights?.export && s.lines.length > 0 && (
            <button type="button" className="ca-btn ca-btn-ghost ca-btn-sm" onClick={() => onExport(s)}>Excel</button>
          )}
          {rights?.delete && (
            <button type="button" className="ca-btn ca-btn-ghost ca-btn-sm" style={{ color: 'var(--accent2)' }} onClick={() => onDelete(s)}>Delete</button>
          )}
        </div>
      </div>
    </article>
  );
}

export default function Suppliers() {
  const { activeTeamId } = useAuth();
  const navigate = useNavigate();
  const confirm = useConfirm();
  const showAlert = useAlert();
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);
  const [bench, setBench] = useState(null);        // supplier_id → benchmark row
  const [trust, setTrust] = useState(null);        // supplier_id → trust summary
  const [benchLoading, setBenchLoading] = useState(false);
  const [computing, setComputing] = useState(false);
  const [showForm, setShowForm] = useState(false);
  const [name, setName] = useState('');
  const [country, setCountry] = useState('');
  const [saving, setSaving] = useState(false);
  const [q, setQ] = useState('');

  const fetchData = () => {
    if (!activeTeamId) return;
    setLoading(true);
    api.get('/api/suppliers/overview', { params: { team_id: activeTeamId } })
      .then(({ data: d }) => { setData(d); setLoadError(null); })
      .catch((err) => setLoadError(formatApiError(err)))
      .finally(() => setLoading(false));
  };
  useEffect(fetchData, [activeTeamId]); // eslint-disable-line react-hooks/exhaustive-deps

  const fetchTrust = () => api.get('/api/suppliers/trust-scores', { params: { team_id: activeTeamId } })
    .then(({ data: d }) => setTrust(Object.fromEntries((d.suppliers || []).map((x) => [x.supplier_id, x]))))
    .catch(() => setTrust({}));

  // Gap history and grades: only asked for when this role may see them, so a
  // member never sets off a refusal.
  useEffect(() => {
    if (!data?.rights?.benchmark || bench) return;
    setBenchLoading(true);
    Promise.all([
      api.get('/api/suppliers/benchmark', { params: { team_id: activeTeamId } })
        .then(({ data: d }) => setBench(Object.fromEntries((d.suppliers || []).map((x) => [x.supplier_id, x]))))
        .catch(() => setBench({})),
      fetchTrust(),
    ]).finally(() => setBenchLoading(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data?.rights?.benchmark]);

  const computeGrades = () => {
    setComputing(true);
    api.post('/api/suppliers/trust-scores/compute-all', null, { params: { team_id: activeTeamId } })
      .then(() => fetchTrust())
      .catch((err) => showAlert({ title: "Couldn't compute the grades", message: formatApiError(err) }))
      .finally(() => setComputing(false));
  };

  const handleCreate = (e) => {
    e.preventDefault();
    if (!name.trim()) return;
    setSaving(true);
    // A new supplier opens on its page, at the Library link: the name match is
    // only a suggestion until someone confirms it.
    api.post(`/api/suppliers?team_id=${activeTeamId}`, { name: name.trim(), country: country.trim() || null })
      .then(({ data: created }) => { setName(''); setCountry(''); setShowForm(false); navigate(`${supplierHref(created.id)}#library`); })
      .catch((err) => showAlert({ title: "Couldn't add the supplier", message: formatApiError(err) }))
      .finally(() => setSaving(false));
  };

  // The server refuses to delete a supplier that cost models still name, so
  // say why up front.
  const handleDelete = async (s) => {
    if (s.lines.length > 0) {
      showAlert({
        title: `${s.name} is still in use`,
        message: `It is the supplier of ${s.lines.length} cost model${s.lines.length === 1 ? '' : 's'}. Move them to another supplier (open the product, then edit its cost model) before deleting it.`,
      });
      return;
    }
    const ok = await confirm({
      title: `Delete ${s.name}?`,
      message: 'Contracts with this supplier keep their terms but no longer name it.',
      confirmLabel: 'Delete',
      danger: true,
    });
    if (!ok) return;
    api.delete(`/api/suppliers/${s.id}`)
      .then(fetchData)
      .catch((err) => showAlert({ title: "Couldn't delete the supplier", message: formatApiError(err) }));
  };

  const handleExportExcel = (s) => {
    api.get(`/api/suppliers/${s.id}/export-excel`, { responseType: 'blob' })
      .then((res) => {
        const url = URL.createObjectURL(res.data);
        const a = document.createElement('a');
        a.href = url;
        a.download = `${s.name.replace(/ /g, '_')}_Cost_Models.xlsx`;
        a.click();
        URL.revokeObjectURL(url);
      })
      .catch((err) => showAlert({ title: "Couldn't export the supplier", message: formatApiError(err) }));
  };

  const suppliers = data?.suppliers || [];
  const rights = data?.rights;
  const ccy = data?.currency;
  const shown = useMemo(() => {
    const qq = q.trim().toLowerCase();
    if (!qq) return suppliers;
    return suppliers.filter((s) => `${s.name} ${s.country || ''} ${s.producer?.name || ''} ${s.lines.map((l) => l.product_name).join(' ')}`
      .toLowerCase().includes(qq));
  }, [suppliers, q]);

  const biggest = useMemo(() => [...suppliers].filter((s) => s.share_of_spend != null)
    .sort((a, b) => b.share_of_spend - a.share_of_spend)[0], [suppliers]);
  const firstAnswer = useMemo(() => {
    const lines = suppliers.flatMap((s) => s.lines.filter((ln) => ln.status === 'above').map((ln) => ({ ...ln, s })));
    return lines.sort((a, b) => (b.money_per_year || 0) - (a.money_per_year || 0))[0];
  }, [suppliers]);
  const matched = suppliers.filter((s) => s.producer).length;
  const withAbove = suppliers.filter((s) => s.lines_above > 0).length;
  const nContracts = rights?.contracts ? suppliers.reduce((n, s) => n + (s.contracts?.length || 0), 0) : null;
  const trustComputed = trust && Object.values(trust).some((t) => t.scores?.length);

  const exportRows = () => exportCsv(
    'suppliers.csv',
    ['Supplier', 'Country', 'Catalogue producer', 'Producer HQ', 'Lines', SPEND_LABEL, 'Share of spend %',
      PER_YEAR_LABEL, 'Lines above threshold', 'Paid over should-cost % (last 4 quarters)',
      'Avg gap % (all priced quarters)', 'Latest gap %', 'Grade', 'Contracts'],
    shown.map((s) => [
      s.name, s.country || '', s.producer?.name || '', s.producer?.hq || '', s.lines.length,
      s.spend_per_year ?? '', s.share_of_spend ?? '', s.money_per_year ?? '', s.lines_above, s.gap_pct_4q ?? '',
      bench?.[s.id]?.avg_gap_pct ?? '', bench?.[s.id]?.latest_gap_pct ?? '', trust?.[s.id]?.overall_grade ?? '',
      s.contracts ? s.contracts.length : '',
    ]),
  );

  return (
    <div className="ca-page ca-fade-in">
      <div className="jl-head">
        <div className="jl-head-title">
          <h1 className="ca-h1" style={{ margin: 0 }}>Suppliers</h1>
        </div>
        <div className="jl-head-actions">
          {shown.length > 0 && <button type="button" className="ca-btn ca-btn-ghost" onClick={exportRows}>Export CSV</button>}
          {rights?.edit && (
            <button type="button" className="ca-btn ca-btn-primary" onClick={() => setShowForm((v) => !v)} aria-expanded={showForm}>
              {showForm ? 'Cancel' : '+ Add supplier'}
            </button>
          )}
        </div>
      </div>
      {data?.latest_priced_quarter && (
        <p className="jl-lede">Latest quarter with prices: <b>{data.latest_priced_quarter}</b>.</p>
      )}

      {showForm && (
        <form className="ca-card" style={{ marginBottom: 16 }} onSubmit={handleCreate}>
          <div className="ca-card-title">New supplier</div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr)) auto', gap: 12, alignItems: 'flex-end' }}>
            <div>
              <label className="ca-label" htmlFor="sup-name">Name *</label>
              <input id="sup-name" className="ca-input" value={name} onChange={(e) => setName(e.target.value)} placeholder="Supplier name" />
            </div>
            <div>
              <label className="ca-label" htmlFor="sup-country">Country</label>
              <input id="sup-country" className="ca-input" value={country} onChange={(e) => setCountry(e.target.value)} placeholder="e.g. Germany" />
            </div>
            <button type="submit" className="ca-btn ca-btn-primary" disabled={saving || !name.trim()}>
              {saving ? 'Saving…' : 'Create'}
            </button>
          </div>
          <div style={{ fontSize: 10.5, color: 'var(--muted)', marginTop: 8 }}>
            The supplier page then suggests the matching Library producer to confirm.
          </div>
        </form>
      )}

      {loading ? (
        <div className="ca-card jl-empty" role="status"><div className="jl-empty-text">Loading…</div></div>
      ) : loadError ? (
        <div className="ca-card jl-empty">
          <div className="jl-empty-title">Couldn't load the suppliers</div>
          <div className="jl-empty-text">{loadError}</div>
          <button type="button" className="ca-btn ca-btn-ghost ca-btn-sm" onClick={fetchData}>Try again</button>
        </div>
      ) : suppliers.length === 0 ? (
        <div className="ca-card jl-empty">
          <div className="jl-empty-title">No suppliers yet</div>
          <div className="jl-empty-text">
            Each supplier is matched to its Library producer, and its prices are compared with should-cost.
          </div>
          <div style={{ display: 'flex', gap: 8, justifyContent: 'center', flexWrap: 'wrap' }}>
            {rights?.edit && <button type="button" className="ca-btn ca-btn-primary" onClick={() => setShowForm(true)}>+ Add supplier</button>}
            <Link className="ca-btn ca-btn-ghost" to="/intelligence/suppliers">Library producers</Link>
          </div>
        </div>
      ) : (
        <>
          <SummaryBand
            value={biggest ? `${biggest.share_of_spend.toFixed(0)}%` : '—'}
            label={biggest ? `of spend goes to ${biggest.name}, the largest supplier` : 'No spend recorded yet'}
            sub={`${SPEND_LABEL}: ${fmtCompact(data?.totals?.spend_per_year, ccy)} across ${suppliers.length} suppliers`}
            chips={[
              { label: PER_YEAR_LABEL, value: data?.totals?.money_per_year != null ? fmtCompact(data.totals.money_per_year, ccy) : '—', tone: 'amber' },
              { label: `supplier${withAbove === 1 ? '' : 's'} with a line above threshold`, value: withAbove, tone: withAbove ? 'red' : 'grey' },
              { label: 'linked in the Library', value: `${matched}/${suppliers.length}`, tone: matched === suppliers.length ? 'green' : 'amber' },
              ...(nContracts != null ? [{ label: `contract${nContracts === 1 ? '' : 's'} on record`, value: nContracts, tone: 'blue' }] : []),
            ]}
          />

          {firstAnswer && (
            <NextStep
              eyebrow="Above threshold"
              to={lineStep(firstAnswer).primary.to}
              cta={lineStep(firstAnswer).primary.label}
            >
              <b>{firstAnswer.s.name}</b>, <b>{firstAnswer.product_name}</b>: {fmtPrice(firstAnswer.last_price, firstAnswer.currency, firstAnswer.unit)},
              {' '}{fmtPct(firstAnswer.gap_pct)} over should-cost
              {firstAnswer.money_per_year > 0 && <>. {PER_YEAR_LABEL}: <b>{fmtCompact(firstAnswer.money_per_year, firstAnswer.currency)}</b></>}.
              {NEGOTIATION[firstAnswer.negotiation_state] && <> {NEGOTIATION[firstAnswer.negotiation_state]}.</>}
            </NextStep>
          )}

          {rights && !rights.costing && (
            <p className="jl-note"><b>This role can't see prices or should-costs:</b> lines, gaps and spend are hidden.</p>
          )}
          {rights?.costing && (
            <Benchmark suppliers={suppliers} bench={bench} trust={trust} rights={rights} benchLoading={benchLoading} />
          )}
          {rights?.costing && !rights.benchmark && (
            <p className="jl-note">Gap history, trend and grades: owners and admins.</p>
          )}
          {rights?.benchmark && trust && !trustComputed && (
            <div className="jl-note" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
              <span><b>Grades A to F not computed for this team yet.</b> Each supplier is scored on how far and how steadily it prices over should-cost.</span>
              <button type="button" className="ca-btn ca-btn-ghost ca-btn-sm" onClick={computeGrades} disabled={computing}>
                {computing ? 'Computing…' : 'Compute grades'}
              </button>
            </div>
          )}

          <div className="sl-detail-head">
            <h2 className="sl-bench-title">Lines by supplier</h2>
            {suppliers.length > 4 && (
              <div className="jl-filters" style={{ margin: 0 }}>
                <input className="ca-input" type="search" aria-label="Search suppliers, producers or products"
                  placeholder="Search suppliers or products…" value={q} onChange={(e) => setQ(e.target.value)} />
                <span className="jl-filters-right jl-count">{shown.length} of {suppliers.length}</span>
              </div>
            )}
          </div>

          <div className="jl-sups">
            {shown.map((s) => (
              <SupplierCard key={s.id} s={s} rights={rights} onExport={handleExportExcel} onDelete={handleDelete} />
            ))}
            {shown.length === 0 && <div className="ca-card jl-empty"><div className="jl-empty-text">No supplier matches “{q}”.</div></div>}
          </div>
          <p className="jl-foot">
            {PER_YEAR_NOTE} {SPEND_NOTE} Each supplier is linked to its Library producer on its own page; “Library says” is what the catalogue
            records about that producer making that product.
          </p>
        </>
      )}
    </div>
  );
}
