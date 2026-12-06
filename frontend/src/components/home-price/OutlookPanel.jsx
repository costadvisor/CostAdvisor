/* Outlook (Category dashboard, profiles round): for each index under the
 * team's formulas, its published quarters and its forward line, and the buy
 * window of each supplier line it drives. Data: home.outlook
 * (services/journey_home_price._outlook), the same pieces and rules as
 * Forecast's Index outlook and Buy windows, so the numbers agree.
 *
 * Small multiples, most used index first. Solid = published quarter
 * averages, dashed = the forward line (the Library forecast, or our own
 * trend for a series without one); a series with no forward line is drawn
 * without one and says why. Up (dearer) = --accent2, down = --accent. */
import { Link, useNavigate } from 'react-router-dom';
import { LineChart } from '../charts';
import { Panel } from '../intel';
import { BUY_SIGNAL } from '../BuyWindows';
import { fmtNumber } from '../../utils/currency';
import { pct } from './format';
import './products-home.css';

const PUBLISHED = 'var(--accent)';
const FORWARD = 'var(--accent4)';
const SIGNAL_ORDER = ['expensive', 'neutral', 'cheap', 'insufficient'];
const NO_FORWARD = {
  hold: 'Recent history is flat or too short: no trend is claimed.',
  no_history: 'Nothing observed to anchor a projection to.',
  none: 'No Library forecast, and no trend run yet.',
  superseded: 'Every projected quarter has since been published.',
  source_past: 'Every month the Library forecast covered has since been published.',
};

// Axis ticks: whole numbers from 10 up, so a small chart is not crowded.
const tick = (v) => (Math.abs(v) >= 10 ? Math.round(v).toLocaleString('en-GB') : fmtNumber(v));

const vintageMonth = (iso) => (iso
  ? new Date(iso).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' })
  : null);

function chartOf(ix) {
  const hist = ix.history || [];
  const fwd = ix.forward || [];
  const nH = hist.length;
  const xLabels = [...hist.map((p) => p.period), ...fwd.map((p) => p.period)];
  // The forward line starts on the last published quarter so the two join.
  const join = (i, p) => (i === nH - 1 ? p.value : null);
  const hasBand = fwd.some((p) => p.ci_lo != null && p.ci_hi != null);
  return {
    xLabels,
    splitIndex: fwd.length ? nH - 1 : null,
    band: hasBand ? {
      lo: [...hist.map((p, i) => join(i, p)), ...fwd.map((p) => p.ci_lo)],
      hi: [...hist.map((p, i) => join(i, p)), ...fwd.map((p) => p.ci_hi)],
      color: 'var(--chart-fill)',
    } : null,
    series: [
      { name: 'Published', color: PUBLISHED, values: [...hist.map((p) => p.value), ...fwd.map(() => null)] },
      ...(fwd.length ? [{
        name: ix.status === 'source_forecast' ? 'Library forecast' : 'Our trend',
        color: FORWARD, dashed: true,
        values: [...hist.map((p, i) => join(i, p)), ...fwd.map((p) => p.value)],
      }] : []),
    ],
  };
}

function BuyWindow({ bw }) {
  if (!bw) return <p className="cd-ol-bw cd-muted">Buy window not available.</p>;
  const total = SIGNAL_ORDER.reduce((s, k) => s + (bw.counts?.[k] || 0), 0);
  if (!total) return <p className="cd-ol-bw cd-muted">No supplier line with a buy window.</p>;
  const title = (bw.lines || [])
    .map((l) => `${l.product}${l.supplier ? ` (${l.supplier})` : ''}: ${BUY_SIGNAL[l.signal]?.label || l.signal}${l.deviation_pct != null ? ` ${pct(l.deviation_pct)}` : ''}`)
    .join('\n');
  return (
    <div className="cd-ol-bw" title={title}>
      <span className="cd-ol-bw-label">Buy window · {total} {total === 1 ? 'line' : 'lines'}</span>
      <span className="cd-ol-bw-chips">
        {SIGNAL_ORDER.filter((k) => bw.counts?.[k]).map((k) => (
          <span key={k} className="ca-badge cd-ol-chip" style={{ background: BUY_SIGNAL[k].bg, color: BUY_SIGNAL[k].color }}>
            {bw.counts[k]} {BUY_SIGNAL[k].label.toLowerCase()}
          </span>
        ))}
      </span>
    </div>
  );
}

function IndexCard({ ix }) {
  const navigate = useNavigate();
  const c = chartOf(ix);
  const unit = ix.unit ? ` ${ix.unit}` : '';
  const dir = ix.change_pct == null ? '' : ix.change_pct > 0 ? 'hm-tone-bad' : ix.change_pct < 0 ? 'hm-tone-good' : '';
  const last = ix.forward?.length ? ix.forward[ix.forward.length - 1] : null;
  return (
    <figure className="cd-ol-card">
      <figcaption className="cd-ol-head">
        <button type="button" className="hm-link-btn" title={ix.name} onClick={() => navigate(ix.to)}>{ix.name}</button>
        <span className="hm-multiple-sub">{ix.region} · drives {ix.products} {ix.products === 1 ? 'product' : 'products'}</span>
      </figcaption>
      <div className="cd-ol-figs">
        <span className="cd-ol-now">{fmtNumber(ix.latest)}{unit}<small>{ix.latest_period}</small></span>
        {last ? (
          <span className={`cd-ol-next ${dir}`}>
            {pct(ix.change_pct)}<small>by {ix.to_period} · {fmtNumber(last.value)}</small>
          </span>
        ) : <span className="cd-ol-next cd-muted">{ix.status_label}</span>}
      </div>
      {c.xLabels.length >= 2 ? (
        <LineChart xLabels={c.xLabels} series={c.series} band={c.band} splitIndex={c.splitIndex} splitLabel={null}
          height={104} legend={false} yTickTarget={3}
          formatY={tick} formatValue={(v) => `${fmtNumber(v)}${unit}`}
          ariaLabel={`${ix.name}, ${ix.region}: published quarters${c.splitIndex != null ? ` and the ${ix.status_label.toLowerCase()}` : ''}`} />
      ) : <p className="cd-muted cd-ol-short">Not enough history to chart.</p>}
      <div className="cd-ol-status">
        <span className="cd-ol-src">{ix.status_label}</span>
        {!last && NO_FORWARD[ix.status] && <span className="cd-muted"> · {NO_FORWARD[ix.status]}</span>}
        {ix.stale && <span className="hm-tone-warn"> · fitted before the latest published quarter</span>}
      </div>
      <BuyWindow bw={ix.buy_window} />
    </figure>
  );
}

export default function OutlookPanel({ outlook }) {
  const rows = outlook || [];
  const library = rows.filter((r) => r.status === 'source_forecast');
  const ours = rows.some((r) => r.status === 'fitted' && r.forward?.length);
  const vintage = vintageMonth(library.find((r) => r.vintage_at)?.vintage_at);
  return (
    <Panel title="Outlook" caption={<>Indexes under our formulas, most used first · <Link to="/forecast">Forecast</Link></>}
      className="cd-outlook">
      {outlook == null ? (
        <p className="hm-empty">The outlook could not be read. Forecast shows the same indexes.</p>
      ) : !rows.length ? (
        <p className="hm-empty">No index under the team’s formulas has quarterly data yet.</p>
      ) : (
        <>
          <div className="ui-chart-legend hm-legend cd-ol-legend">
            <span className="ui-chart-legend-item"><span className="ui-chart-key" style={{ '--key': PUBLISHED }} />Published</span>
            <span className="ui-chart-legend-item"><span className="ui-chart-key dashed" style={{ '--key': FORWARD }} />Forecast</span>
          </div>
          <div className="cd-ol-grid">
            {rows.map((ix) => <IndexCard key={`${ix.commodity_id}-${ix.region}`} ix={ix} />)}
          </div>
          <p className="hm-note">
            Solid: published quarter averages.
            {library.length > 0 && ` Dashed: the Library forecast published with the series${vintage ? ` (${vintage})` : ''}, as quarter averages.`}
            {ours && ' Where a series has no Library forecast, the dashed line is our own trend over its history.'}
            {' '}A forecast is an estimate, not a guarantee.
            {' '}Buy window: each supplier line’s should-cost today against its average over the four quarters before;
            {' '}3% or more above reads as expensive now, 3% or more below as cheap now.
          </p>
        </>
      )}
    </Panel>
  );
}
