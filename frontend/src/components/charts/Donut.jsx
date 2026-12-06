/* A ring of shares (a recipe's cost lines, spend by supplier).
 *
 *   <Donut segments={[{ label: 'Hydrochloric acid', value: 35 }, { label: 'Iron scrap', value: 32 }, …]}
 *     size={150} center="6" centerLabel="cost lines" />
 *
 * segments  [{ label?, value | pct (0..1), color? }]: pct wins when given;
 *           otherwise each value's share of the total. Colours default to the
 *           theme's pie palette (--pie-1 … --pie-9).
 * thickness ring width as a share of the size (default 0.17)
 * center / centerLabel  a figure and a word in the middle
 * Each segment carries its label and share as a tooltip. */
export const PIE_VARS = Array.from({ length: 9 }, (_, i) => `var(--pie-${i + 1})`);

export default function Donut({
  segments = [], size = 150, thickness = 0.17, center, centerLabel, track = 'var(--surface2)',
  ariaLabel = 'Shares', gap = 0,
}) {
  const r = size * (0.5 - thickness / 2 - 0.04);
  const cx = size / 2; const cy = size / 2;
  const sw = size * thickness;
  const circ = 2 * Math.PI * r;
  const total = segments.reduce((s, seg) => s + Math.max(0, Number(seg.value) || 0), 0);
  const shares = segments.map((seg) => (seg.pct != null ? Math.max(0, Number(seg.pct) || 0)
    : total > 0 ? Math.max(0, Number(seg.value) || 0) / total : 0));
  let offset = 0;

  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} role="img" aria-label={ariaLabel}
      style={{ display: 'block' }}>
      <g transform={`rotate(-90 ${cx} ${cy})`}>
        <circle cx={cx} cy={cy} r={r} fill="none" stroke={track} strokeWidth={sw} />
        {segments.map((seg, i) => {
          const len = Math.max(0, circ * shares[i] - gap);
          const el = (
            <circle key={seg.key ?? i} cx={cx} cy={cy} r={r} fill="none"
              stroke={seg.color || PIE_VARS[i % PIE_VARS.length]} strokeWidth={sw}
              strokeDasharray={`${len} ${circ - len}`} strokeDashoffset={-offset}>
              {seg.label && <title>{`${seg.label}: ${(shares[i] * 100).toFixed(0)}%`}</title>}
            </circle>
          );
          offset += circ * shares[i];
          return el;
        })}
      </g>
      {center != null && (
        <text x={cx} y={centerLabel ? cy + 2 : cy + 6} textAnchor="middle" fill="var(--text)"
          fontFamily="var(--font-display)" fontWeight={700} fontSize={size * 0.16}>{center}</text>
      )}
      {centerLabel && (
        <text x={cx} y={cy + size * 0.13} textAnchor="middle" fill="var(--muted)" fontSize={Math.max(9, size * 0.07)}>
          {centerLabel}
        </text>
      )}
    </svg>
  );
}
