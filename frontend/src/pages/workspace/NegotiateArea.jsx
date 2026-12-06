import { useState, useEffect, useMemo } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import api, { formatApiError } from '../../api';
import { useAuth } from '../../AuthContext';
import { DriftBar } from './wsCharts';
import { GAP_CHIP as STATUS, gapChipKey } from '../../components/lists/listMeta';
import { qLabel } from '../../utils/quarters';
import { dominantCurrency, fmtGapPct, fmtMoney, fmtSignedMoney, PER_YEAR_LABEL, PER_YEAR_NOTE, rowPerYear } from '../../utils/currency';
import { HBars } from '../../components/charts';
import { fmtCompact } from '../../components/lists/listMeta';
import '../../components/lists/views.css';
import { NegStateChip, NEG_STATE } from '../../components/negotiate/answerKit';

/* Journeys build (brief-prep): each line shows its negotiation flag (the
 * team's "In negotiation / Under review / Agreed", read from the cost-model
 * list it already loads), open negotiations sort first, the row opens the
 * product home. A filter narrows to open ones.
 *
 * Fix round: the status chip is the one rule Portfolio uses (listMeta
 * GAP_CHIP: Above threshold / Within threshold / Agreed / At or below
 * should-cost) and money is savings potential (summary per_year).
 *
 * Restore round: savings potential by line as a chart before the table, and
 * one button per row: "Prepare negotiation" (the prep page) on an open
 * negotiation, else "Prepare negotiation brief" (the brief), as staging's
 * one "Prepare" button on every row.
 *
 * ──────────────────────────────────────────────────────────────────────
 * Negotiate — landing lets a buyer pick which product to prep a call for,
 * ranked by money at stake; the detail view (NegotiateDetailArea) renders
 * the existing end-to-end product → gap → exportable brief flow (the same
 * POST /api/costing/brief Brief.jsx and Intelligence already use) in the
 * new IA. No new backend engine — reuses GET /api/portfolio/summary (same
 * source Monitor/Dashboard use) to rank products by money a year.
 *
 * The previous version of this file was a hardcoded demo (fixed product,
 * fabricated price ladder / tornado sensitivity / phased playbook). That
 * "new negotiation smarts" depth is explicitly Wave 3 — removed in favour
 * of the real flow.
 * ──────────────────────────────────────────────────────────────────── */

export default function NegotiateArea() {
  const { activeTeamId } = useAuth();
  const navigate = useNavigate();

  const [summary, setSummary] = useState(null);
  const [costModels, setCostModels] = useState([]);
  const [products, setProducts] = useState([]);
  const [reportCur, setReportCur] = useState('USD');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  // The search lives in the URL so Back from a brief returns to the same list.
  const [params, setParams] = useSearchParams();
  const search = params.get('q') || '';
  const openOnly = params.get('open') === '1';
  const setOpenOnly = (v) => setParams(prev => {
    const next = new URLSearchParams(prev);
    if (v) next.set('open', '1'); else next.delete('open');
    return next;
  }, { replace: true });
  const setSearch = (v) => setParams(prev => {
    const next = new URLSearchParams(prev);
    if (v) next.set('q', v); else next.delete('q');
    return next;
  }, { replace: true });

  useEffect(() => {
    if (!activeTeamId) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    Promise.all([
      api.get('/api/cost-models', { params: { team_id: activeTeamId } }),
      api.get('/api/products', { params: { team_id: activeTeamId } }),
    ])
      .then(([cmRes, pRes]) => {
        if (cancelled) return null;
        setCostModels(cmRes.data);
        setProducts(pRes.data);
        const dominant = dominantCurrency(cmRes.data) || 'USD';
        setReportCur(dominant);
        return api.get('/api/portfolio/summary', { params: { team_id: activeTeamId, reporting_currency: dominant } });
      })
      .then(res => { if (res && !cancelled) setSummary(res.data); })
      .catch(err => { if (!cancelled) setError(formatApiError(err)); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [activeTeamId]);

  const summaryByModel = useMemo(
    () => Object.fromEntries((summary?.models || []).map(m => [m.cost_model_id, m])),
    [summary],
  );

  // One row per cost model (with its gap data), plus a draft row per product
  // that has no cost model yet, so every product has a next action.
  const rows = useMemo(() => {
    const cmRows = costModels.map(cm => {
      const s = summaryByModel[cm.id];
      const status = gapChipKey(s);
      const perYear = rowPerYear(s);
      return {
        kind: 'cm', costModelId: cm.id, productId: cm.product_id,
        name: cm.product_name || 'Unnamed product',
        supplier: cm.supplier_name || null,
        region: cm.region || null,
        // Two cost models for one product and supplier differ by destination
        // (and Incoterm), which the row has to show to tell them apart.
        destination: cm.destination_country || null,
        incoterm: cm.incoterm || null,
        currency: cm.currency || reportCur,
        negState: cm.negotiation_state || 'none',
        status,
        shouldCost: s ? s.current_should_cost : null,
        // Priced at the latest quarter with data, the quarter its brief ends at.
        asOf: s?.as_of_year ? qLabel(s.as_of_year, s.as_of_quarter) : null,
        actual: s ? s.latest_actual_price : null,
        actualPeriod: s?.latest_actual_year ? qLabel(s.latest_actual_year, s.latest_actual_quarter) : null,
        gap: s ? s.gap : null,
        gapPct: s ? s.gap_pct : null,
        perYear,
      };
    });
    const withCm = new Set(costModels.map(cm => cm.product_id));
    const draftRows = products.filter(p => !withCm.has(p.id)).map(p => ({
      kind: 'draft', costModelId: null, productId: p.id,
      name: p.name, supplier: null, region: null, currency: reportCur,
      status: 'draft', negState: 'none', shouldCost: null, actual: null, gap: null, gapPct: null, perYear: null,
    }));
    // Lines someone is already negotiating come first, then by status and money.
    const openRank = (r) => (r.negState === 'in_negotiation' || r.negState === 'under_review' ? 0 : 1);
    return [...cmRows, ...draftRows]
      .sort((a, b) => (openRank(a) - openRank(b)) || (STATUS[a.status].rank - STATUS[b.status].rank)
        || ((b.perYear ?? -1) - (a.perYear ?? -1)));
  }, [costModels, products, summaryByModel, reportCur]);

  const q = search.trim().toLowerCase();
  const isOpen = (r) => r.negState === 'in_negotiation' || r.negState === 'under_review';
  const filtered = rows.filter(r => (!q || `${r.name} ${r.supplier || ''}`.toLowerCase().includes(q))
    && (!openOnly || isOpen(r)));

  const maxAbsGap = Math.max(25, ...rows.map(r => Math.abs(r.gapPct || 0)));
  const negotiable = rows.filter(r => r.kind === 'cm');
  const liveCount = negotiable.filter(r => r.status !== 'draft').length;
  const openCount = negotiable.filter(isOpen).length;
  const agreedCount = negotiable.filter(r => r.negState === 'agreed').length;
  const aboveCount = negotiable.filter(r => r.status === 'above').length;
  // Largest gap among lines priced above should-cost, by savings potential.
  const biggest = [...negotiable].filter(r => r.gap > 0).sort((a, b) => (b.perYear ?? -1) - (a.perYear ?? -1))[0] || null;
  // The chart: the lines with the most savings potential (one currency).
  const chartRows = negotiable.filter(r => r.perYear > 0 && r.currency === reportCur)
    .sort((a, b) => b.perYear - a.perYear).slice(0, 8);

  return (
    <div className="ca-page ca-fade-in">
      <h1 className="ca-h1" style={{ margin: 0 }}>Negotiate</h1>
      <p className="ca-subtitle">Supply lines ranked: open negotiations first, then lines above threshold, then savings potential. A row opens its product page.</p>

      {loading ? (
        <div style={{ padding: 20, color: 'var(--muted)' }}>Loading…</div>
      ) : error ? (
        <div className="ca-card" style={{ color: 'var(--accent2)' }}>Error: {error}</div>
      ) : rows.length === 0 ? (
        <div className="ca-card" style={{ textAlign: 'center', padding: 48 }}>
          <div style={{ color: 'var(--text-secondary)', marginBottom: 16 }}>No products yet. A negotiation needs a should-cost.</div>
          <button className="ca-btn ca-btn-primary" onClick={() => navigate('/cost-models/new')}>New cost model</button>
        </div>
      ) : (
        <>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 12, margin: '14px 0' }}>
            <div className="ca-metric">
              <div className="ca-metric-lbl">Open negotiations</div>
              <div className="ca-metric-val" style={{ color: openCount ? NEG_STATE.in_negotiation.color : undefined }}>{openCount}</div>
              <div style={{ fontSize: 11, color: 'var(--muted)' }}>
                in negotiation or under review{agreedCount ? ` · ${agreedCount} agreed` : ''}
              </div>
            </div>
            <div className="ca-metric">
              <div className="ca-metric-lbl">Above threshold</div>
              <div className="ca-metric-val" style={{ color: aboveCount ? 'var(--accent2)' : undefined }}>{aboveCount}</div>
              <div style={{ fontSize: 11, color: 'var(--muted)' }}>of {liveCount} lines with a live should-cost, no price agreed</div>
            </div>
            <div className="ca-metric">
              <div className="ca-metric-lbl">Biggest gap</div>
              <div className="ca-metric-val" style={{ color: biggest ? 'var(--accent2)' : undefined }}>
                {biggest?.gapPct != null ? fmtGapPct(biggest.gapPct) : '—'}
              </div>
              <div style={{ fontSize: 11, color: 'var(--muted)' }}>
                {biggest ? (
                  <Link className="jb-prodlink" style={{ fontWeight: 400, color: 'var(--text-secondary)' }} to={`/portfolio/${biggest.costModelId}`}>
                    {biggest.name}{biggest.supplier ? ` · ${biggest.supplier}` : ''}
                    {biggest.perYear ? ` · ${fmtMoney(biggest.perYear, biggest.currency, { decimals: 0 })} savings potential` : ''}
                  </Link>
                ) : 'Nothing priced above should-cost'}
              </div>
            </div>
          </div>

          {chartRows.length > 0 && (
            <div className="ca-card" style={{ marginBottom: 14 }}>
              <div className="ca-card-title" title={PER_YEAR_NOTE}>{PER_YEAR_LABEL} by supply line</div>
              <div className="jlv-chart" style={{ margin: 0 }}>
              <HBars
                items={chartRows.map(r => ({
                  key: r.costModelId, id: r.costModelId, label: r.name,
                  sub: [r.supplier || 'No supplier', r.destination].filter(Boolean).join(' → '),
                  value: r.perYear, color: STATUS[r.status]?.color || 'var(--accent2)',
                }))}
                formatValue={(v) => fmtCompact(v, reportCur)} labelWidth={240}
                ariaLabel={`${PER_YEAR_LABEL} by supply line`}
                onItemClick={(it) => navigate(`/negotiate/${it.id}`)}
              />
              </div>
            </div>
          )}

          <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', marginBottom: 12 }}>
            <input className="ca-input" style={{ width: 240 }} placeholder="Search product or supplier…" aria-label="Search product or supplier" value={search} onChange={e => setSearch(e.target.value)} />
            <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 11, color: 'var(--text-secondary)', cursor: 'pointer' }}>
              <input type="checkbox" checked={openOnly} onChange={e => setOpenOnly(e.target.checked)} />
              Open negotiations only ({openCount})
            </label>
          </div>

          <div className="ca-card" style={{ padding: 0, overflow: 'hidden' }}>
            <div className="ca-scroll-x ca-scroll-x--full">
              <table className="ca-table" style={{ width: '100%' }}>
                <thead>
                  <tr>
                    <th style={{ width: 4, padding: 0 }} />
                    <th>Product</th>
                    <th className="center">Should-cost</th>
                    <th className="center">Last price paid</th>
                    <th className="center">Gap</th>
                    <th>Severity</th>
                    <th className="center" title={PER_YEAR_NOTE}>{PER_YEAR_LABEL}</th>
                    <th className="center">Status</th>
                    <th className="center">Negotiation</th>
                    <th className="right">Next step</th>
                  </tr>
                </thead>
                <tbody>
                  {filtered.length === 0 && (
                    <tr><td colSpan={10} style={{ padding: 24, textAlign: 'center', color: 'var(--muted)' }}>
                      {openOnly && !q ? 'No open negotiations.' : 'No products match this search.'}
                    </td></tr>
                  )}
                  {filtered.map(r => {
                    const st = STATUS[r.status];
                    return (
                      <tr key={r.kind === 'cm' ? r.costModelId : `p-${r.productId}`}
                        style={{ cursor: r.kind === 'cm' ? 'pointer' : 'default' }}
                        onClick={() => r.kind === 'cm' && navigate(`/portfolio/${r.costModelId}`)}>
                        <td style={{ width: 4, padding: 0, background: st.color }} />
                        <td>
                          {r.kind === 'cm' ? (
                            <Link className="jb-prodlink" to={`/portfolio/${r.costModelId}`} onClick={e => e.stopPropagation()}
                              title="Open the product home">{r.name}</Link>
                          ) : (
                            <div style={{ fontWeight: 600, color: 'var(--text-secondary)' }}>{r.name}</div>
                          )}
                          <div style={{ fontSize: 11, color: 'var(--muted)' }}>
                            {r.supplier || 'No supplier'}{r.destination ? ` → ${r.destination}` : r.region ? ` · ${r.region}` : ''}{r.incoterm ? ` · ${r.incoterm}` : ''}
                          </div>
                        </td>
                        <td className="center" style={{ fontFamily: "'JetBrains Mono', monospace", color: r.shouldCost != null ? 'var(--accent)' : 'var(--muted)' }}>
                          {r.shouldCost != null ? fmtMoney(r.shouldCost, r.currency) : '—'}
                          {r.asOf && <div style={{ fontSize: 10, color: 'var(--muted)' }}>as of {r.asOf}</div>}
                        </td>
                        <td className="center" style={{ fontFamily: "'JetBrains Mono', monospace", color: r.actual != null ? 'var(--accent4)' : 'var(--muted)' }}>
                          {r.actual != null ? fmtMoney(r.actual, r.currency) : '—'}
                          {r.actualPeriod && <div style={{ fontSize: 10, color: 'var(--muted)' }}>{r.actualPeriod}</div>}
                        </td>
                        <td className="center" style={{ fontFamily: "'JetBrains Mono', monospace", color: r.gap > 0 ? 'var(--accent2)' : r.gap < 0 ? 'var(--accent)' : 'var(--muted)' }}>
                          {r.gap != null ? fmtSignedMoney(r.gap, r.currency, { scale: r.shouldCost }) : '—'}
                          {r.gapPct != null && <div style={{ fontSize: 10, color: 'var(--muted)' }}>{fmtGapPct(r.gapPct)}</div>}
                        </td>
                        <td>{r.gapPct != null ? <DriftBar value={Math.abs(r.gapPct)} max={maxAbsGap} color={st.color} /> : null}</td>
                        <td className="center" style={{ fontFamily: "'JetBrains Mono', monospace", fontWeight: 600, color: r.perYear ? 'var(--text)' : 'var(--muted)' }}>
                          {r.perYear ? fmtMoney(r.perYear, r.currency, { decimals: 0 }) : '—'}
                        </td>
                        <td className="center"><span className="ca-badge" style={{ background: st.bg, color: st.color }}>{st.label}</span></td>
                        <td className="center">{r.kind === 'cm' ? <NegStateChip state={r.negState} hideNone /> : null}</td>
                        <td className="right">
                          {r.kind === 'draft' ? (
                            <button className="ca-btn ca-btn-ghost ca-btn-sm" onClick={(e) => { e.stopPropagation(); navigate('/cost-models/new', { state: { productId: r.productId } }); }}>Complete formula</button>
                          ) : (
                            <div className="jb-rowbtns" onClick={e => e.stopPropagation()}>
                              {isOpen(r) ? (
                                <Link className="ca-btn ca-btn-primary ca-btn-sm" to={`/negotiate/${r.costModelId}/prep`}>Prepare negotiation</Link>
                              ) : (
                                <Link className={`ca-btn ca-btn-sm ${r.status === 'above' ? 'ca-btn-primary' : 'ca-btn-ghost'}`} to={`/negotiate/${r.costModelId}`}>Prepare negotiation brief</Link>
                              )}
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
          <p style={{ fontSize: 11, color: 'var(--muted)', marginTop: 10, lineHeight: 1.6 }}>{PER_YEAR_NOTE}</p>
        </>
      )}
    </div>
  );
}
