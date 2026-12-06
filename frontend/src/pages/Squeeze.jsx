import { useState, useEffect } from 'react';
import { useParams } from 'react-router-dom';
import EvoChart from '../components/EvoChart';
import ProductToolsHeader from './costtools/ProductToolsHeader';
import FileUpload from '../components/FileUpload';
import api, { formatApiError } from '../api';
import exportCsv from '../utils/exportCsv';
import { curSym, fmtMoney, fmtSignedMoney } from '../utils/currency';

export default function Squeeze() {
  const { costModelId } = useParams();
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  const [granularity, setGranularity] = useState('quarterly');
  const [includeMargin, setIncludeMargin] = useState(true);
  const [volumeProjection, setVolumeProjection] = useState('flat');

  const fetchSqueeze = () => {
    if (!costModelId) return;
    setLoading(true);
    api.post('/api/costing/squeeze', {
      cost_model_id: costModelId,
      granularity,
      include_margin: includeMargin,
      volume_projection: volumeProjection,
    })
      .then(({ data }) => { setData(data); setError(null); })
      .catch(err => setError(formatApiError(err)))
      .finally(() => setLoading(false));
  };

  useEffect(fetchSqueeze, [costModelId, granularity, includeMargin, volumeProjection]);

  if (loading && !data) return <div className="ca-page" style={{ color: 'var(--muted)' }}>Loading…</div>;
  if (error) return <div className="ca-page" style={{ color: 'var(--accent2)' }}>Error: {error}</div>;
  if (!data) return null;

  const { periods, product_name, supplier_name, reference_cost, region, currency, unit, cumulative_impact, total_volume } = data;
  const theoretical = periods.map(p => p.theoretical);
  const actual = periods.map(p => p.actual ?? 0);
  const periodLabels = periods.map(p => p.period);
  const sym = curSym(currency);
  const hasProjected = periods.some(p => p.volume_projected);

  const impactBars = periods.filter(p => p.impact !== null);
  const maxImpact = Math.max(...impactBars.map(p => Math.abs(p.impact || 0)), 1);
  // Bar heights in px: a % height inside an auto-height column resolved to 0,
  // so every bar drew as its 2px minimum.
  const BAR_H = 80;

  return (
    <div className="ca-page ca-fade-in">
      <ProductToolsHeader
        costModelId={costModelId}
        productName={product_name}
        current="squeeze"
        title="Squeeze"
        // Built from parts: an empty segment would leave a dangling separator.
        subtitle={[product_name, supplier_name, region].filter(Boolean).join(' \u00B7 ')}
        actions={(
          <>
            <FileUpload endpoint={`/api/volumes/${costModelId}/upload`} onSuccess={fetchSqueeze} label="Upload volumes" />
            <button className="ca-btn ca-btn-ghost ca-btn-sm" onClick={() => exportCsv(
              `squeeze_${product_name}.csv`,
              ['Period', 'Should-cost', 'Price paid', 'Gap', 'Gap %', 'Volume', 'Projected', 'Impact', 'Cumulative'],
              periods.map(p => [p.period, p.theoretical, p.actual, p.gap, p.gap_pct, p.volume, p.volume_projected, p.impact, p.cumulative_impact])
            )}>Export CSV</button>
          </>
        )}
      />

      {/* Settings for the figures below */}
      <div className="pt-filters">
        <div>
          <label className="ca-label" htmlFor="sq-gran">Granularity</label>
          <select id="sq-gran" className="ca-select" value={granularity} onChange={e => setGranularity(e.target.value)}>
            <option value="quarterly">Quarterly</option>
            <option value="monthly">Monthly</option>
          </select>
        </div>
        <div>
          <label className="ca-label" htmlFor="sq-margin">Margin</label>
          <select id="sq-margin" className="ca-select" value={includeMargin ? 'yes' : 'no'}
            onChange={e => setIncludeMargin(e.target.value === 'yes')}>
            <option value="yes">With margin</option>
            <option value="no">Without margin</option>
          </select>
        </div>
        <div>
          <label className="ca-label" htmlFor="sq-vol">Volume projection</label>
          <select id="sq-vol" className="ca-select" value={volumeProjection} onChange={e => setVolumeProjection(e.target.value)}>
            <option value="flat">Flat (last known)</option>
            <option value="seasonal">Seasonal (year on year)</option>
          </select>
        </div>
      </div>

      {/* KPIs */}
      <div className="pt-kpis">
        <div className="ca-metric">
          <div className="ca-metric-lbl">Cumulative impact</div>
          <div className="ca-metric-val" style={{ color: cumulative_impact > 0 ? 'var(--accent2)' : 'var(--accent)' }}>
            {fmtSignedMoney(cumulative_impact, currency, { decimals: 0 })}
          </div>
        </div>
        <div className="ca-metric">
          <div className="ca-metric-lbl">Total volume</div>
          <div className="ca-metric-val">{total_volume.toLocaleString('en-US')} {unit}</div>
        </div>
        <div className="ca-metric">
          <div className="ca-metric-lbl">Base price</div>
          <div className="ca-metric-val" style={{ color: 'var(--accent)' }}>{fmtMoney(reference_cost, currency)}</div>
        </div>
      </div>

      {/* Evolution chart */}
      <div className="ca-card" style={{ marginBottom: 16 }}>
        <div className="ca-card-title">Price paid vs should-cost</div>
        <div className="ca-scroll-x">
          <EvoChart periods={periodLabels} theoretical={theoretical} actual={actual} refCost={reference_cost} currencySymbol={sym} />
        </div>
      </div>

      {/* Impact bar chart */}
      <div className="ca-card" style={{ marginBottom: 16 }}>
        <div className="ca-card-title">Impact by period</div>
        <div className="ca-scroll-x" style={{ padding: '12px 0' }}>
          <div style={{ display: 'flex', alignItems: 'flex-end', gap: 2, height: 120 }}>
            {impactBars.map((p, i) => {
              const h = Math.max(2, Math.round(Math.abs(p.impact) / maxImpact * BAR_H));
              const color = p.impact > 0 ? 'var(--accent2)' : 'var(--accent)';
              return (
                <div key={i} style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', flex: 1, minWidth: 24 }}>
                  <div style={{ fontSize: 8, color: 'var(--muted)', marginBottom: 2 }}>
                    {fmtMoney(Math.abs(p.impact), currency, { decimals: 0 })}
                  </div>
                  <div style={{
                    width: '70%', height: h,
                    background: color, borderRadius: '2px 2px 0 0', opacity: 0.8,
                  }} />
                  <div style={{ fontSize: 7, color: 'var(--muted)', marginTop: 2, whiteSpace: 'nowrap' }}>
                    {p.period}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
        <div className="pt-legend">
          <span><i style={{ background: 'var(--accent2)' }} />Paid above should-cost</span>
          <span><i style={{ background: 'var(--accent)' }} />Paid below should-cost</span>
        </div>
      </div>

      {/* Detail table */}
      <div className="ca-card">
        <div className="ca-card-title">By period</div>
        <div className="ca-scroll-x ca-scroll-x--full">
          <table className="ca-table">
            <thead>
              <tr>
                <th>Metric</th>
                {periods.map(p => <th key={p.period} className="center">{p.period}</th>)}
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>Should-cost</td>
                {periods.map((p, i) => <td key={i} className="center" style={{ color: 'var(--accent)' }}>{fmtMoney(p.theoretical, currency)}</td>)}
              </tr>
              <tr style={{ background: 'var(--success-bg-soft)' }}>
                <td>Price paid</td>
                {periods.map((p, i) => <td key={i} className="center" style={{ color: 'var(--accent4)' }}>{p.actual !== null ? fmtMoney(p.actual, currency) : '\u2014'}</td>)}
              </tr>
              <tr>
                <td>Gap ({sym.trim()})</td>
                {periods.map((p, i) => <td key={i} className="center" style={{ color: p.gap > 0 ? 'var(--accent2)' : p.gap < 0 ? 'var(--accent)' : 'var(--muted)' }}>
                  {p.gap !== null ? fmtSignedMoney(p.gap, currency, { scale: p.theoretical }) : '\u2014'}
                </td>)}
              </tr>
              <tr>
                <td>Volume</td>
                {periods.map((p, i) => <td key={i} className="center" style={{ color: p.volume_projected ? 'var(--muted)' : 'var(--text)' }}>
                  {p.volume !== null ? `${p.volume.toLocaleString('en-US')}${p.volume_projected ? '*' : ''}` : '\u2014'}
                </td>)}
              </tr>
              <tr>
                <td>Impact ({sym.trim()})</td>
                {periods.map((p, i) => <td key={i} className="center" style={{ color: p.impact > 0 ? 'var(--accent2)' : p.impact < 0 ? 'var(--accent)' : 'var(--muted)', fontWeight: 600 }}>
                  {p.impact !== null ? fmtSignedMoney(p.impact, currency, { decimals: 0 }) : '\u2014'}
                </td>)}
              </tr>
              <tr style={{ background: 'var(--neutral-bg-soft)' }}>
                <td>Cumulative</td>
                {periods.map((p, i) => <td key={i} className="center" style={{ fontWeight: 600 }}>
                  {fmtSignedMoney(p.cumulative_impact, currency, { decimals: 0 })}
                </td>)}
              </tr>
            </tbody>
          </table>
        </div>
        {hasProjected && <div style={{ fontSize: 10, color: 'var(--muted)', marginTop: 8 }}>* projected volume</div>}
      </div>
    </div>
  );
}
