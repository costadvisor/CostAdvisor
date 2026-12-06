import LineChart from './LineChart';

/* Columns over labelled periods, stacked when there is more than one set.
 *
 *   <BarChart xLabels={['Q1-26', 'Q2-26']}
 *     bars={[{ name: 'Overpaid', values: [12000, 18500], color: 'var(--accent2)' }]}
 *     formatY={(v) => moneyShort(v)} />
 *
 * A preset of LineChart (same props), so bars and lines share axes, tooltips
 * and the theme; pass `series` too to draw a line over the columns. */
export default function BarChart({ bars = [], ...props }) {
  return <LineChart yIncludeZero {...props} bars={bars} />;
}
