import { fmtMoney } from '../../utils/currency';

/* Price paid (solid) against should-cost (dashed) over the last priced
 * quarters. Real quarters only: a line with fewer than two prices draws
 * nothing and says so. */
export default function Sparkline({ history, currency, tone = 'amber', width = 132, height = 34 }) {
  const pts = (history || []).filter((h) => h.price != null);
  if (pts.length < 2) {
    return <span className="jl-spark-none">Not enough prices for a trend</span>;
  }
  const vals = pts.flatMap((h) => [h.price, h.should_cost].filter((v) => v != null));
  const lo = Math.min(...vals);
  const hi = Math.max(...vals);
  const pad = (hi - lo) * 0.12 || hi * 0.02 || 1;
  const y = (v) => height - 3 - ((v - (lo - pad)) / ((hi + pad) - (lo - pad))) * (height - 6);
  const x = (i) => 2 + (i / (pts.length - 1)) * (width - 4);
  const path = (key) => pts
    .map((h, i) => (h[key] == null ? null : `${x(i).toFixed(1)},${y(h[key]).toFixed(1)}`))
    .filter(Boolean)
    .join(' ');
  const first = pts[0];
  const last = pts[pts.length - 1];
  const label = `Price paid ${fmtMoney(first.price, currency)} in ${first.period} to ${fmtMoney(last.price, currency)} in ${last.period}; `
    + `should-cost ${fmtMoney(first.should_cost, currency)} to ${fmtMoney(last.should_cost, currency)}`;
  return (
    <svg className={`jl-spark jl-spark-${tone}`} width={width} height={height} viewBox={`0 0 ${width} ${height}`} role="img" aria-label={label}>
      <title>{label}</title>
      <polyline className="jl-spark-sc" points={path('should_cost')} fill="none" />
      <polyline className="jl-spark-price" points={path('price')} fill="none" />
      <circle className="jl-spark-dot" cx={x(pts.length - 1)} cy={y(last.price)} r="2.6" />
    </svg>
  );
}
