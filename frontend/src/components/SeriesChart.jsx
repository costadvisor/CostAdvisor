import { useState, useMemo, useEffect, useRef } from 'react';
import LineChart from './charts/LineChart';

/**
 * Interactive line chart (stock-app style), used by the Index Library drill-in
 * for BOTH FX daily series and quarterly index series. Built on the chart
 * kit's LineChart; the props are unchanged.
 *
 * Features: hover crosshair + tooltip, a trailing-window range selector, and
 * two-point selection (click point A then point B) that shades the band and
 * reports the selected slice back via `onWindowChange` for statistics. The
 * first click anchors A with a marker line + ring and previews the band to the
 * cursor, so a half-made selection is visible instead of silent.
 *
 * Props:
 *   points        : ascending array of { label, value, date? }
 *                   (date present → x-axis/annualisation use calendar dates;
 *                    absent → uses the `label`, e.g. "Q1-26")
 *   comparePoints : optional second series (Compare mode), aligned by label: dashed
 *   markedLabels  : labels to ring (overridden values)
 *   rangeOptions  : [[label, count], ...] trailing-window presets; count in
 *                   points (e.g. days for FX, quarters for index). Infinity = All.
 *   valueDecimals : optional fixed decimals (else auto by magnitude)
 *   unit          : optional unit string for the tooltip
 *   onWindowChange: (slice) => void — called with the effective slice (the
 *                   selection if two points are picked, else the full window)
 */
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export default function SeriesChart({ points, comparePoints, markedLabels, color, rangeOptions, valueDecimals, unit, onWindowChange }) {
  const opts = rangeOptions && rangeOptions.length ? rangeOptions : [['All', Infinity]];
  // Default to a readable window, not 'All'. 'All' on an FX daily series plots
  // ~1,660 points across ~660px — over-plotted to the point of being a smear.
  // Prefer the largest preset at or under ~400 points, else the second-widest.
  const [rangeIdx, setRangeIdx] = useState(() => {
    const readable = opts.map(([, n]) => n).filter((n) => n !== Infinity && n <= 400);
    if (readable.length) return opts.findIndex(([, n]) => n === Math.max(...readable));
    return Math.max(0, opts.length - 2);
  });
  const [hover, setHover] = useState(null);
  const [selA, setSelA] = useState(null);
  const [selB, setSelB] = useState(null);

  const all = useMemo(
    () => (points || []).filter((p) => p && p.value != null && Number.isFinite(Number(p.value))),
    [points],
  );

  const count = opts[Math.min(rangeIdx, opts.length - 1)][1];
  const windowed = useMemo(
    () => (count === Infinity ? all : all.slice(Math.max(0, all.length - count))),
    [all, count],
  );

  // Effective slice: the A–B selection if both set, else the whole window.
  const selLo = selA != null && selB != null ? Math.min(selA, selB) : null;
  const selHi = selA != null && selB != null ? Math.max(selA, selB) : null;
  const slice = useMemo(
    () => (selLo != null ? windowed.slice(selLo, selHi + 1) : windowed),
    [windowed, selLo, selHi],
  );

  // Emit the slice only when the window/selection actually changes — `points`
  // (hence `slice`) is a fresh array each parent render, so guarding on a stable
  // key avoids an infinite setState↔render loop with the parent's stats state.
  const lastKey = useRef(null);
  useEffect(() => {
    const key = `${count}|${selLo}|${selHi}|${windowed.length}`;
    if (lastKey.current === key) return;
    lastKey.current = key;
    onWindowChange?.(slice);
  }, [count, selLo, selHi, windowed.length, slice, onWindowChange]);

  // Optional second series (Compare mode) — aligned to the primary by label.
  const compareByLabel = useMemo(() => {
    const m = {};
    (comparePoints || []).forEach((p) => { if (p && p.value != null) m[p.label] = Number(p.value); });
    return m;
  }, [comparePoints]);
  const hasCompare = (comparePoints || []).length > 0;
  const markedSet = useMemo(() => new Set(markedLabels || []), [markedLabels]);

  const N = windowed.length;
  const vals = windowed.map((d) => Number(d.value));
  const cmpVals = hasCompare ? windowed.map((d) => compareByLabel[d.label] ?? null) : [];
  const finiteCmp = cmpVals.filter((v) => v != null);
  const maxRaw = N ? Math.max(...vals, ...finiteCmp) : 1;
  const dec = valueDecimals != null ? valueDecimals : (maxRaw < 2 ? 4 : maxRaw < 100 ? 2 : 0);
  const fmtVal = (v) => (v >= 1000 ? `${(v / 1000).toFixed(1)}k` : v.toFixed(dec));

  const clear = () => { setSelA(null); setSelB(null); };
  const rangeRow = opts.length > 1 && (
    <div className="ui-chart-ranges">
      {opts.map(([label], i) => (
        <button key={label} type="button"
          className={`ca-btn ca-btn-sm ${i === rangeIdx ? 'ca-btn-primary' : 'ca-btn-ghost'}`}
          onClick={() => { setRangeIdx(i); clear(); setHover(null); }}>
          {label}
        </button>
      ))}
    </div>
  );

  if (N < 2) {
    return (
      <div>
        {rangeRow}
        <div className="ui-chart-empty">Not enough data to chart.</div>
      </div>
    );
  }

  const stroke = color || 'var(--accent4)'; // primary line (Default=blue / Custom=orange via prop)
  const cmpStroke = 'var(--accent3)'; // compare (Custom) line — orange dashed

  // Axis dates in fixed English: "Dec ’19" over a multi-year span (the
  // apostrophe tells the year from a day of the month), "05 Dec" below.
  const spanDays = windowed[0].date && windowed[N - 1].date
    ? (new Date(windowed[N - 1].date) - new Date(windowed[0].date)) / 86400000 : 0;
  const fmtX = (label, i) => {
    const d = windowed[i];
    if (!d?.date) return d?.label ?? label;
    const [y, m, day] = String(d.date).split('-').map(Number);
    return spanDays > 200 ? `${MONTHS[m - 1]} ’${String(y).slice(2)}` : `${String(day).padStart(2, '0')} ${MONTHS[m - 1]}`;
  };

  // Three-click cycle: anchor A → commit A–B → clear both. Clicking a completed
  // span used to re-anchor A at the click instead, which read as the band
  // "sliding" from the old end point to the new click rather than resetting.
  const onPointClick = (idx) => {
    if (selA != null && selB != null) { clear(); return; }
    if (selA == null) { setSelA(idx); return; }
    setSelB(idx);
  };

  // A picked, B not yet: anchor the first point and preview the band to the
  // cursor, so the span being measured is visible before it is committed.
  // `selA < N` guards a stale index if `points` shrinks under a live selection.
  const pending = selA != null && selB == null && selA < N;

  const under = ({ x, top, height }) => (selLo != null ? (
    <g>
      <rect x={Math.min(x(selLo), x(selHi))} y={top} width={Math.abs(x(selHi) - x(selLo))} height={height}
        fill="var(--accent4)" opacity={0.12} />
      {[selLo, selHi].map((si, k) => (
        <line key={k} x1={x(si)} y1={top} x2={x(si)} y2={top + height} stroke="var(--accent4)" strokeWidth={1} />
      ))}
    </g>
  ) : pending && (
    <g>
      {/* fainter than the committed band (0.12) so pending reads as provisional */}
      {hover != null && (
        <rect x={Math.min(x(selA), x(hover))} y={top} width={Math.abs(x(hover) - x(selA))} height={height}
          fill="var(--accent4)" opacity={0.07} />
      )}
      <line x1={x(selA)} y1={top} x2={x(selA)} y2={top + height} stroke="var(--accent4)" strokeWidth={1} />
    </g>
  ));

  const over = ({ x, y }) => (
    <g>
      {/* override markers: a ringed dot at the custom value */}
      {markedSet.size > 0 && windowed.map((d, i) => {
        if (!markedSet.has(d.label)) return null;
        const v = hasCompare ? compareByLabel[d.label] : Number(d.value);
        if (v == null) return null;
        return <circle key={`mk-${i}`} cx={x(i)} cy={y(v)} r={6} fill="var(--accent3)" stroke="var(--surface)" strokeWidth={2.5} />;
      })}
      {/* selection end points: a hollow ring while A is pending, solid once committed */}
      {selLo != null ? [selLo, selHi].map((si, k) => (
        <circle key={k} cx={x(si)} cy={y(vals[si])} r={3.5} fill="var(--accent4)" stroke="var(--surface)" strokeWidth={1.5} />
      )) : pending && (
        <circle cx={x(selA)} cy={y(vals[selA])} r={4.5} fill="var(--surface)" stroke="var(--accent4)" strokeWidth={2} />
      )}
    </g>
  );

  const tooltip = (i) => {
    const hp = windowed[i];
    const prev = i > 0 ? windowed[i - 1] : null;
    const delta = prev ? Number(hp.value) - Number(prev.value) : null;
    const pct = prev && Number(prev.value) ? (delta / Number(prev.value)) * 100 : null;
    return (
      <>
        <div className="ui-chart-tip-title num">{Number(hp.value).toFixed(dec)}{unit ? `/${unit}` : ''}</div>
        <div className="muted">{hp.date || hp.label}</div>
        {delta != null && (
          <div className={`num ${delta >= 0 ? 'up' : 'down'}`}>
            {delta >= 0 ? '▲' : '▼'} {Math.abs(delta).toFixed(dec)} ({pct >= 0 ? '+' : ''}{pct?.toFixed(2)}%) vs prev
          </div>
        )}
      </>
    );
  };

  const clearBtn = <button type="button" className="ca-btn-link" onClick={clear}>clear</button>;

  return (
    <div className="ca-fade-in">
      {rangeRow}
      <LineChart
        xLabels={windowed.map((d) => d.label)}
        formatX={fmtX}
        series={[
          { key: 'primary', name: 'Default', values: vals, color: stroke, width: 1.8, smooth: true, dots: 2.2, area: !hasCompare },
          ...(hasCompare ? [{ key: 'compare', name: 'Custom', values: cmpVals, color: cmpStroke, width: 1.8, smooth: true, dots: 2.2, dashed: '6 4' }] : []),
        ]}
        formatY={fmtVal}
        aspect={220 / 760} minHeight={190} maxHeight={320}
        under={under} over={over}
        onHover={setHover} onPointClick={onPointClick}
        tooltip={tooltip} legend={hasCompare} cursor="crosshair"
        ariaLabel="Series over time"
      />
      <div className="ui-chart-note">
        {selLo != null
          ? <>Selected {windowed[selLo].date || windowed[selLo].label} → {windowed[selHi].date || windowed[selHi].label} · {clearBtn}</>
          : pending
            ? <>Selected {windowed[selA].date || windowed[selA].label} → pick an end point · {clearBtn}</>
            : 'Click two points on the chart to analyse a span.'}
      </div>
    </div>
  );
}
