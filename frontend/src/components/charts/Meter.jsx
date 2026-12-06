/* Two flat bars for tables and cards (wsCharts' DriftBar and StackedBar can
 * become these).
 *
 *   <Meter value={16.4} max={40} color="var(--accent2)" width={90} label="16.4% above should-cost" />
 *   <StackedMeter segments={[{ pct: 35, label: 'Hydrochloric acid' }, { pct: 32, label: 'Iron scrap' }]} />
 *
 * Meter: the size of one value against a maximum (its sign is ignored).
 * StackedMeter: shares side by side; colours default to the pie palette. */
import { PIE_VARS } from './Donut';

export function Meter({ value = 0, max = 100, color = 'var(--accent2)', width = 90, height = 8, label }) {
  const pct = Math.max(0, Math.min(100, (Math.abs(Number(value) || 0) / (Number(max) || 1)) * 100));
  return (
    <div className="ui-meter" style={{ width, height }} role={label ? 'img' : undefined} aria-label={label}
      aria-hidden={label ? undefined : true}>
      <div className="ui-meter-fill" style={{ width: `${pct}%`, background: color }} />
    </div>
  );
}

export function StackedMeter({ segments = [], height = 14 }) {
  return (
    <div className="ui-meter is-stacked" style={{ height }}>
      {segments.map((s, i) => (
        <div key={s.key ?? i} className="ui-meter-fill" title={s.label}
          style={{ width: `${Math.max(0, Number(s.pct) || 0)}%`, background: s.color || PIE_VARS[i % PIE_VARS.length] }} />
      ))}
    </div>
  );
}

export default Meter;
