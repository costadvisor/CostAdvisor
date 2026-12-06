import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import api, { formatApiError } from '../../api';
import BuyWindows from '../BuyWindows';
import PriorityMatrix from '../PriorityMatrix';
import { HBars } from '../charts';
import IndexOutlook from './IndexOutlook';
import { STATUS, TONE_COLOR, fmtCompact, fmtPct, fmtPrice, productHomeHref } from './listMeta';
import { PER_YEAR_LABEL, PER_YEAR_NOTE } from '../../utils/currency';
import exportCsv from '../../utils/exportCsv';
import './views.css';

/* Forecast: what is coming, before it reaches an invoice (consolidation,
 * Nov 2026; restore round). The /forecast page and Portfolio's Forecast tab
 * render it. From staging's Forecast page and the Dashboard's Matrix and Buy
 * Windows views, on the same endpoints:
 *
 *   Summary tiles                  the working list (passed in as `data`)
 *   Index outlook                  IndexOutlook (stored projection vintages)
 *   Price volatility vs spend      GET /api/portfolio/priority-matrix   (#matrix)
 *   Buy windows                    GET /api/portfolio/buy-windows        (#buy-windows)
 *   Should-cost vs last price      the working list: a gap chart, then the table
 *
 * Each read runs only while this view is open. A link with #matrix or
 * #buy-windows scrolls there once that section's data is in. */

function useRead(url, params) {
  const [state, setState] = useState({ data: null, loading: true, error: null });
  const key = JSON.stringify(params);
  useEffect(() => {
    if (!params) return undefined;
    let cancelled = false;
    setState({ data: null, loading: true, error: null });
    api.get(url, { params })
      .then(({ data }) => { if (!cancelled) setState({ data, loading: false, error: null }); })
      .catch((e) => { if (!cancelled) setState({ data: null, loading: false, error: formatApiError(e) }); });
    return () => { cancelled = true; };
  }, [url, key]); // eslint-disable-line react-hooks/exhaustive-deps
  return state;
}

export default function AheadView({ teamId, data, threshold }) {
  const navigate = useNavigate();
  const { hash } = useLocation();
  const matrixRef = useRef(null);
  const currency = data?.currency;
  const totals = data?.totals || {};
  const buy = useRead('/api/portfolio/buy-windows', teamId ? { team_id: teamId } : null);
  const matrix = useRead('/api/portfolio/priority-matrix',
    teamId ? { team_id: teamId, reporting_currency: currency || 'EUR' } : null);

  // A link to #matrix or #buy-windows: scroll once both reads are in, so the
  // sections above do not push it away.
  useEffect(() => {
    if (!hash || buy.loading || matrix.loading) return;
    const el = hash === '#matrix' ? matrixRef.current : document.getElementById(hash.slice(1));
    if (el) el.scrollIntoView({ block: 'start' });
  }, [hash, buy.loading, matrix.loading]);

  // Every supplier line with a should-cost and a price paid, biggest gap first.
  const lines = useMemo(() => (data?.products || [])
    .flatMap((p) => p.lines.map((ln) => ({ ...ln, product: p })))
    .filter((ln) => ln.should_cost != null)
    .sort((a, b) => (b.gap_pct ?? -1e9) - (a.gap_pct ?? -1e9)), [data]);
  const compared = lines.filter((ln) => ln.gap_pct != null);
  const avgGap = compared.length ? compared.reduce((s, ln) => s + Math.abs(ln.gap_pct), 0) / compared.length : null;
  const nAbove = lines.filter((ln) => ln.status === 'above').length;

  const tiles = [
    { lbl: 'Products', val: totals.products ?? 0, sub: `${totals.lines || 0} supplier lines` },
    { lbl: 'Above threshold', val: nAbove, tone: nAbove ? 'red' : null, sub: `Lines more than ${threshold} over should-cost` },
    { lbl: 'Average gap', val: avgGap != null ? `${avgGap.toFixed(1)}%` : '—',
      sub: `Absolute, across ${compared.length} line${compared.length === 1 ? '' : 's'} with a price` },
    { lbl: PER_YEAR_LABEL, val: totals.money_per_year != null ? fmtCompact(totals.money_per_year, currency) : '—',
      tone: totals.money_per_year > 0 ? 'red' : null, title: PER_YEAR_NOTE,
      sub: totals.mixed_currencies ? 'Lines in other currencies are not added in' : `In ${currency || 'the reporting currency'}` },
  ];

  const toneOf = (ln) => (ln.status === 'above' ? 'red' : ln.status === 'watch' ? 'amber'
    : ln.status === 'agreed' ? 'blue' : (ln.gap_pct ?? 0) <= 0 ? 'green' : 'grey');

  const exportLines = () => exportCsv(
    'should-cost-vs-price.csv',
    ['Reference', 'Product', 'Supplier', 'Ship-to', 'Currency', 'Unit', 'Should-cost', 'Should-cost quarter',
      'Last price paid', 'Price quarter', 'Gap %', 'Status'],
    lines.map((ln) => [
      ln.product.reference || '', ln.product.name, ln.supplier_name || '', ln.destination || ln.region || '',
      ln.currency, ln.unit || '', ln.should_cost, ln.should_cost_period || '', ln.last_price ?? '',
      ln.last_price_period || '', ln.gap_pct ?? '', STATUS[ln.status]?.label || ln.status,
    ]),
  );

  return (
    <div className="jlv">
      <div className="jlo-kpis">
        {tiles.map((t) => (
          <div key={t.lbl} className="ca-metric jlo-kpi" title={t.title}>
            <div className="ca-metric-lbl">{t.lbl}</div>
            <div className="ca-metric-val" style={t.tone ? { color: TONE_COLOR[t.tone] } : undefined}>{t.val}</div>
            <div className="jlo-kpi-sub">{t.sub}</div>
          </div>
        ))}
      </div>

      <section className="jlv-section" aria-labelledby="jlv-outlook">
        <h2 className="jlv-h2" id="jlv-outlook">Index outlook</h2>
        <IndexOutlook />
      </section>

      <section className="jlv-section" id="matrix" ref={matrixRef} aria-labelledby="jlv-matrix">
        <h2 className="jlv-h2" id="jlv-matrix">Price volatility vs spend</h2>
        <p className="jlv-lede">
          Quarter-to-quarter movement of each line&apos;s should-cost, against its spend.
          High spend on a volatile line is where a fixed price or a hedge pays.
        </p>
        <PriorityMatrix data={matrix.data} loading={matrix.loading} error={matrix.error} />
      </section>

      <section className="jlv-section" id="buy-windows" aria-labelledby="jlv-buy">
        <h2 className="jlv-h2" id="jlv-buy">Buy windows</h2>
        <p className="jlv-lede">
          Each line&apos;s should-cost today against its average over the four quarters before.
          The lock-or-hold verdict for one product is on its product page.
        </p>
        <BuyWindows data={buy.data} loading={buy.loading} error={buy.error} />
      </section>

      <section className="jlv-section" id="should-cost-vs-price" aria-labelledby="jlv-vs">
        <div className="jlv-sec-head">
          <h2 className="jlv-h2" id="jlv-vs">Should-cost vs last price paid
            <span className="jlv-count">{compared.length} line{compared.length === 1 ? '' : 's'}</span>
          </h2>
          {lines.length > 0 && <button type="button" className="ca-btn ca-btn-ghost ca-btn-sm" onClick={exportLines}>Export CSV</button>}
        </div>
        {lines.length === 0 ? (
          <div className="jlv-muted">No supplier line has a should-cost yet.</div>
        ) : (
          <div className="ca-card">
            <p className="jlv-lede">Gap of the last price paid to today&apos;s should-cost, per supplier line. Red: above threshold; amber: within threshold; green: at or below should-cost.</p>
            <div className="jlv-chart">
              <HBars
                items={compared.map((ln) => ({
                  key: ln.cost_model_id, label: ln.product.name,
                  sub: [ln.supplier_name || 'No supplier', ln.destination].filter(Boolean).join(' → '),
                  value: Math.abs(ln.gap_pct), display: fmtPct(ln.gap_pct), id: ln.cost_model_id,
                  color: TONE_COLOR[toneOf(ln)],
                }))}
                labelWidth={230} ariaLabel="Gap of the last price paid to should-cost, per supplier line"
                onItemClick={(it) => navigate(productHomeHref(it.id))}
              />
            </div>
            <div className="ca-scroll-x ca-scroll-x--full jlv-contain">
              <table className="ca-table jlv-vs-table">
                <caption className="ca-sr-only">Should-cost today against the last price paid, per supplier line.</caption>
                <thead>
                  <tr>
                    <th scope="col">Ref</th>
                    <th scope="col">Product</th>
                    <th scope="col">Supplier</th>
                    <th scope="col">Ship-to</th>
                    <th scope="col" className="right">Should-cost</th>
                    <th scope="col" className="right">Last price paid</th>
                    <th scope="col" className="right">Gap</th>
                  </tr>
                </thead>
                <tbody>
                  {lines.map((ln) => (
                    <tr key={ln.cost_model_id}>
                      <td className="jlv-mono">{ln.product.reference || '—'}</td>
                      <td><Link className="jlv-link" to={productHomeHref(ln.cost_model_id)}>{ln.product.name}</Link></td>
                      <td>{ln.supplier_name || '—'}</td>
                      <td>{ln.destination || ln.region || '—'}</td>
                      <td className="right jlv-mono">
                        {fmtPrice(ln.should_cost, ln.currency, ln.unit)}
                        {ln.should_cost_period && <span className="jlv-cell-sub">{ln.should_cost_period}</span>}
                      </td>
                      <td className="right jlv-mono">
                        {ln.last_price != null ? fmtPrice(ln.last_price, ln.currency, ln.unit) : '—'}
                        {ln.last_price_period && <span className="jlv-cell-sub">{ln.last_price_period}</span>}
                      </td>
                      <td className="right jlv-mono" style={{ color: ln.gap_pct == null ? 'var(--muted)' : TONE_COLOR[toneOf(ln)] }}>
                        {fmtPct(ln.gap_pct)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
