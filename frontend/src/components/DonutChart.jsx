import Donut from './charts/Donut';

/* The cost builder's ring of shares. Built on the chart kit's Donut; the
 * props are unchanged: segments [{ pct (0..1), color }], size (default 150). */
export default function DonutChart({ segments, size = 150 }) {
  return <Donut segments={segments} size={size} ariaLabel="Share of each cost line" />;
}
