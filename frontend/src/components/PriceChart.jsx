import LineChart from './charts/LineChart';
import { niceStep } from './charts/util';

/**
 * A price series with a hover readout (stock-app style): the point's date,
 * value and the change from the point before. Built on the chart kit's
 * LineChart; the props are unchanged.
 *
 * Props:
 *   series : ascending array of { date: 'YYYY-MM-DD', rate: number, label? }
 *            `label` (e.g. "Q3-23") replaces the date on the axis and tooltip,
 *            so a quarterly series reads as the quarters the table names.
 *   color  : optional line colour (defaults to red rising / green falling, the
 *            app's index colouring)
 */
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export default function PriceChart({ series, color }) {
  if (!series || series.length < 2) {
    return <div className="ui-chart-empty">Not enough data to chart.</div>;
  }
  const N = series.length;
  const vals = series.map((d) => Number(d.rate));
  const maxRaw = Math.max(...vals);
  const up = vals[N - 1] >= vals[0];
  const stroke = color || (up ? 'var(--accent2)' : 'var(--accent)');
  const dec = maxRaw < 2 ? 4 : maxRaw < 100 ? 2 : 0;

  // Axis labels by the span: months over ~7 months, days below. Fixed
  // English month names, so the axis reads the same in every browser.
  const spanDays = (new Date(series[N - 1].date) - new Date(series[0].date)) / 86400000;
  const axisDate = (ds) => {
    const [y, m, d] = String(ds).split('-').map(Number);
    if (!y || !m) return ds;
    return spanDays > 200 ? `${MONTHS[m - 1]} ’${String(y).slice(2)}` : `${String(d).padStart(2, '0')} ${MONTHS[m - 1]}`;
  };
  // "1.1k" only when the gridline step is coarse enough for one decimal to
  // still separate neighbouring labels.
  const step = niceStep((maxRaw - Math.min(...vals)) * 1.12, 5);
  const fmtY = (v) => (v >= 1000 && step >= 100 ? `${(v / 1000).toFixed(step >= 1000 ? 0 : 1)}k` : v.toFixed(dec));

  const tooltip = (i) => {
    const hp = series[i];
    const prev = i > 0 ? series[i - 1] : null;
    const delta = prev ? Number(hp.rate) - Number(prev.rate) : null;
    const pct = prev && Number(prev.rate) ? (delta / Number(prev.rate)) * 100 : null;
    return (
      <>
        <div className="ui-chart-tip-title num">{Number(hp.rate).toFixed(4)}</div>
        <div className="muted">{hp.label || hp.date}</div>
        {delta != null && (
          <div className={`num ${delta >= 0 ? 'up' : 'down'}`}>
            {delta >= 0 ? '▲' : '▼'} {Math.abs(delta).toFixed(4)} ({pct >= 0 ? '+' : ''}{pct?.toFixed(2)}%) vs prev
          </div>
        )}
      </>
    );
  };

  return (
    <LineChart
      xLabels={series.map((d) => d.label || d.date)}
      formatX={(l, i) => series[i].label || axisDate(series[i].date)}
      series={[{ key: 'rate', values: vals, color: stroke, width: 1.6, area: true }]}
      formatY={fmtY}
      aspect={220 / 760} minHeight={190} maxHeight={320}
      tooltip={tooltip} legend={false}
      ariaLabel="Price over time"
    />
  );
}
