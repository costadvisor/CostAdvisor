import { useState, useMemo } from 'react';
import { AXIS, useElementWidth, niceTicks, tickLabel, tipPosition } from './util';

/* Lines (and stacked bars) over labelled periods: the kit's general chart.
 * Accepts wsCharts' MultiLineChart props, so that chart can become this one.
 *
 *   <LineChart xLabels={['Q1-26', 'Q2-26', 'Q3-26']}
 *     series={[
 *       { name: 'Price paid', values: [320, 339, null], color: 'var(--accent4)' },
 *       { name: 'Should-cost', values: [290, 291, 288], color: 'var(--accent)', dashed: true },
 *     ]}
 *     band={{ lo: [null, 280, 276], hi: [null, 302, 300] }}     // a forecast range
 *     splitIndex={2} splitLabel="Forecast"                        // where the forecast starts
 *     refValue={300} refLabel="Target"
 *     formatY={(v) => `€${v}`} height={220} />
 *
 * series   [{ key?, name?, values, color?, dashed?, width?, dots?, area?, smooth?, connectGaps? }]
 *          values line up with xLabels; null leaves a gap (or is skipped with connectGaps)
 * bars     [{ key?, name?, values, color?, opacity? }] stacked columns under the lines
 * band     { lo, hi, color? } a filled range (forecast interval, gap to should-cost)
 * height   pixels; or aspect (height = width × aspect, within minHeight..maxHeight)
 * domain   (lo, hi) => [lo, hi] to set the y range yourself; yIncludeZero for bars
 * tooltip  true (default: period + every series), false, or (i) => node
 * under / over  (scale) => svg nodes drawn below / above the lines, where scale is
 *          { x(i), y(v), left, top, width, height, slot } — selection bands, markers
 * onHover(i | null), onPointClick(i): the nearest period under the pointer
 * Colours are theme tokens; text is real pixels (the width is measured). */

// Axis text a touch larger than the dense index charts (9.5px): these charts
// stand alone on a page. CHAR_W is one mono character at that size.
const AX = { ...AXIS, fontSize: 10.5 };
const CHAR_W = 6.4;

function smoothPath(pts) {
  if (pts.length < 2) return pts.length ? `M${pts[0].x},${pts[0].y}` : '';
  let d = `M${pts[0].x.toFixed(1)},${pts[0].y.toFixed(1)}`;
  for (let i = 0; i < pts.length - 1; i += 1) {
    const p0 = pts[i - 1] || pts[i]; const p1 = pts[i]; const p2 = pts[i + 1]; const p3 = pts[i + 2] || p2;
    const c1x = p1.x + (p2.x - p0.x) / 6; const c1y = p1.y + (p2.y - p0.y) / 6;
    const c2x = p2.x - (p3.x - p1.x) / 6; const c2y = p2.y - (p3.y - p1.y) / 6;
    d += ` C${c1x.toFixed(1)},${c1y.toFixed(1)} ${c2x.toFixed(1)},${c2y.toFixed(1)} ${p2.x.toFixed(1)},${p2.y.toFixed(1)}`;
  }
  return d;
}

const num = (v) => (v == null || !Number.isFinite(Number(v)) ? null : Number(v));

export default function LineChart({
  series = [], bars = [], xLabels = [], band = null,
  height = 220, aspect, minHeight = 180, maxHeight = 360,
  refValue = null, refLabel, splitIndex = null, splitLabel = 'Forecast',
  formatY, formatX, formatValue, domain, yIncludeZero = false, yTickTarget,
  axisLines = false, legend = true, tooltip = true, cursor,
  under, over, onHover, onPointClick, padding,
  ariaLabel = 'Chart', emptyText = 'No data.', className,
}) {
  const [wrapRef, width] = useElementWidth(720);
  const [hover, setHover] = useState(null);

  const S = useMemo(() => series.map((s, i) => ({ key: s.key ?? s.name ?? i, ...s, values: (s.values || []).map(num) })), [series]);
  const B = useMemo(() => bars.map((b, i) => ({ key: b.key ?? b.name ?? i, ...b, values: (b.values || []).map(num) })), [bars]);
  const N = xLabels.length || Math.max(0, ...S.map((s) => s.values.length), ...B.map((b) => b.values.length));
  const slotMode = B.length > 0;

  const stackTops = useMemo(() => {
    if (!B.length) return [];
    return Array.from({ length: N }, (_, i) => B.reduce((sum, b) => sum + Math.max(0, b.values[i] || 0), 0));
  }, [B, N]);

  const all = [
    ...S.flatMap((s) => s.values),
    ...stackTops,
    ...(band ? [...(band.lo || []), ...(band.hi || [])].map(num) : []),
  ].filter((v) => v != null);

  if (N < 2 || all.length < 2) {
    return <div ref={wrapRef} className="ui-chart-empty">{emptyText}</div>;
  }

  let lo = Math.min(...all, refValue ?? Infinity);
  let hi = Math.max(...all, refValue ?? -Infinity);
  if (yIncludeZero || slotMode) lo = Math.min(0, lo);
  if (domain) [lo, hi] = domain(lo, hi);
  else {
    const pad = (hi - lo || Math.abs(hi) || 1) * 0.06;
    if (!(yIncludeZero || slotMode) || lo !== 0) lo -= pad;
    hi += pad;
  }
  if (hi === lo) { hi += 1; lo -= 1; }

  const W = width;
  const H = aspect ? Math.round(Math.min(maxHeight, Math.max(minHeight, W * aspect))) : height;
  const fy = formatY || ((v) => tickLabel(v));
  const ticks = niceTicks(lo, hi, yTickTarget || Math.max(3, Math.round((H - 50) / 40)));
  const longest = Math.max(1, ...ticks.map((t) => String(fy(t)).length));
  const PAD = {
    l: Math.max(36, Math.ceil(longest * CHAR_W) + 12), r: 14, t: 16, b: 28, ...(padding || {}),
  };
  const pw = Math.max(10, W - PAD.l - PAD.r);
  const ph = Math.max(10, H - PAD.t - PAD.b);
  const slot = slotMode ? pw / N : pw / (N - 1);
  const xS = (i) => PAD.l + (slotMode ? slot * (i + 0.5) : (N <= 1 ? pw / 2 : slot * i));
  const yS = (v) => PAD.t + ph * (1 - (v - lo) / (hi - lo || 1));
  const scale = { x: xS, y: yS, left: PAD.l, top: PAD.t, width: pw, height: ph, slot, lo, hi };

  // X labels: as many as fit, never crowded.
  const fx = formatX || ((l) => l);
  const longestX = Math.max(1, ...xLabels.map((l, i) => String(fx(l, i) ?? '').length));
  const fit = Math.max(1, Math.floor(pw / (longestX * CHAR_W + 14)));
  const xStep = Math.max(1, Math.ceil(N / fit));

  const linePath = (s) => {
    const pts = s.values.map((v, i) => (v == null ? null : { x: xS(i), y: yS(v), i }));
    if (s.connectGaps || s.smooth) {
      const kept = pts.filter(Boolean);
      return s.smooth ? smoothPath(kept) : kept.map((p, j) => `${j ? 'L' : 'M'}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join('');
    }
    let d = ''; let pen = false;
    pts.forEach((p) => {
      if (!p) { pen = false; return; }
      d += `${pen ? 'L' : 'M'}${p.x.toFixed(1)},${p.y.toFixed(1)}`;
      pen = true;
    });
    return d;
  };
  const areaPath = (s) => {
    const kept = s.values.map((v, i) => (v == null ? null : { x: xS(i), y: yS(v) })).filter(Boolean);
    if (kept.length < 2) return '';
    // Fill down to zero when zero is on the axis, else to the foot of the plot.
    const base = (yIncludeZero || slotMode) && lo <= 0 && hi >= 0 ? yS(0) : PAD.t + ph;
    const top = s.smooth ? smoothPath(kept) : kept.map((p, j) => `${j ? 'L' : 'M'}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join('');
    return `${top}L${kept[kept.length - 1].x.toFixed(1)},${base.toFixed(1)}L${kept[0].x.toFixed(1)},${base.toFixed(1)}Z`;
  };

  const bandPoly = (() => {
    if (!band) return null;
    const idx = [];
    for (let i = 0; i < N; i += 1) if (num(band.lo?.[i]) != null && num(band.hi?.[i]) != null) idx.push(i);
    if (idx.length < 2) return null;
    const top = idx.map((i) => `${xS(i).toFixed(1)},${yS(num(band.hi[i])).toFixed(1)}`);
    const bottom = idx.slice().reverse().map((i) => `${xS(i).toFixed(1)},${yS(num(band.lo[i])).toFixed(1)}`);
    return [...top, ...bottom].join(' ');
  })();

  const indexAt = (e) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const raw = slotMode ? Math.floor((x - PAD.l) / slot) : Math.round((x - PAD.l) / slot);
    return Math.max(0, Math.min(N - 1, raw));
  };
  const move = (e) => { const i = indexAt(e); setHover(i); onHover?.(i); };
  const leave = () => { setHover(null); onHover?.(null); };
  const click = onPointClick ? (e) => onPointClick(indexAt(e)) : undefined;

  const fv = formatValue || fy;
  const barW = Math.min(slot * 0.6, 36);
  const named = [...S, ...B].filter((s) => s.name);
  const tipW = 180;

  return (
    <div ref={wrapRef} className={`ui-chart${className ? ` ${className}` : ''}`} role="img" aria-label={ariaLabel}>
      <svg width={W} height={H} style={{ display: 'block', cursor }} onMouseMove={move} onMouseLeave={leave} onClick={click}>
        {ticks.map((v) => (
          <g key={`y${v}`}>
            <line x1={PAD.l} x2={PAD.l + pw} y1={yS(v)} y2={yS(v)} stroke="var(--chart-grid)" strokeWidth={0.75} />
            <text x={PAD.l - 6} y={yS(v) + 3} textAnchor="end" {...AX}>{fy(v)}</text>
          </g>
        ))}
        {axisLines && (
          <g>
            <line x1={PAD.l} y1={PAD.t} x2={PAD.l} y2={PAD.t + ph} stroke="var(--border)" />
            <line x1={PAD.l} y1={PAD.t + ph} x2={PAD.l + pw} y2={PAD.t + ph} stroke="var(--border)" />
          </g>
        )}
        {splitIndex != null && splitIndex < N && (
          <g>
            <rect x={xS(splitIndex)} y={PAD.t} width={Math.max(0, PAD.l + pw - xS(splitIndex))} height={ph}
              fill="var(--accent3)" fillOpacity={0.05} />
            <line x1={xS(splitIndex)} y1={PAD.t} x2={xS(splitIndex)} y2={PAD.t + ph}
              stroke="var(--border-light)" strokeDasharray="2 3" />
            {/* The label sits inside the forecast zone; when the zone is too
                narrow for it (a phone, a short forecast) it sits just before
                the split line instead of running off the chart. */}
            {splitLabel && (() => {
              const fits = xS(splitIndex) + 5 + String(splitLabel).length * CHAR_W <= PAD.l + pw;
              return (
                <text x={fits ? xS(splitIndex) + 5 : xS(splitIndex) - 5} y={PAD.t + 10} textAnchor={fits ? 'start' : 'end'}
                  {...AX} fill="var(--accent3-ink, var(--accent3))">{splitLabel}</text>
              );
            })()}
          </g>
        )}
        {bandPoly && <polygon points={bandPoly} fill={band.color || 'var(--chart-fill)'} stroke="none" />}
        {under?.(scale)}
        {B.length > 0 && Array.from({ length: N }, (_, i) => {
          let acc = 0;
          return (
            <g key={`b${i}`}>
              {B.map((b) => {
                const v = Math.max(0, b.values[i] || 0);
                if (!v) return null;
                const y0 = yS(acc); acc += v; const y1 = yS(acc);
                return <rect key={b.key} x={xS(i) - barW / 2} y={y1} width={barW} height={Math.max(0, y0 - y1)}
                  fill={b.color || 'var(--accent4)'} opacity={b.opacity ?? 0.75} rx={1} />;
              })}
            </g>
          );
        })}
        {refValue != null && refValue >= lo && refValue <= hi && (
          <g>
            <line x1={PAD.l} x2={PAD.l + pw} y1={yS(refValue)} y2={yS(refValue)}
              stroke="var(--chart-ref-line)" strokeDasharray="4 4" />
            {refLabel && <text x={PAD.l + pw - 4} y={yS(refValue) - 5} textAnchor="end" {...AX} fill="var(--chart-ref-text)">{refLabel}</text>}
          </g>
        )}
        {S.map((s) => s.area && <path key={`a${s.key}`} d={areaPath(s)} fill={s.color || 'var(--accent4)'} opacity={0.08} />)}
        {S.map((s) => (
          <path key={`l${s.key}`} d={linePath(s)} fill="none" stroke={s.color || 'var(--accent)'}
            strokeWidth={s.width ?? 2} strokeDasharray={s.dashed ? (s.dashed === true ? '6 3' : s.dashed) : undefined}
            strokeLinejoin="round" strokeLinecap="round" />
        ))}
        {S.map((s) => s.dots && s.values.map((v, i) => (v == null ? null : (
          <circle key={`d${s.key}-${i}`} cx={xS(i)} cy={yS(v)} r={typeof s.dots === 'number' ? s.dots : 2.5}
            fill={s.color || 'var(--accent)'} opacity={s.dotOpacity ?? 1} />
        ))))}
        {over?.(scale)}
        {hover != null && (
          <g pointerEvents="none">
            <line x1={xS(hover)} x2={xS(hover)} y1={PAD.t} y2={PAD.t + ph} stroke="var(--muted)" strokeWidth={0.75} strokeDasharray="3 3" />
            {S.map((s) => (s.values[hover] == null ? null : (
              <circle key={`h${s.key}`} cx={xS(hover)} cy={yS(s.values[hover])} r={3.5}
                fill={s.color || 'var(--accent)'} stroke="var(--surface)" strokeWidth={1.5} />
            )))}
          </g>
        )}
        {xLabels.map((l, i) => {
          // Every xStep-th label, and always the last one: a label too close
          // to the last gives way to it.
          const show = i === N - 1 || (i % xStep === 0 && N - 1 - i >= xStep);
          if (!show) return null;
          const x = xS(i);
          const anchor = slotMode ? 'middle' : x <= PAD.l + 1 ? 'start' : x >= PAD.l + pw - 1 ? 'end' : 'middle';
          return <text key={`x${i}`} x={x} y={H - 8} textAnchor={anchor} {...AX}>{fx(l, i)}</text>;
        })}
      </svg>
      {tooltip && hover != null && (
        <div className="ui-chart-tip" style={{ left: tipPosition(xS(hover), W, tipW), top: PAD.t, minWidth: 120, maxWidth: tipW }}>
          {typeof tooltip === 'function' ? tooltip(hover) : (
            <>
              <div className="ui-chart-tip-title">{fx(xLabels[hover], hover)}</div>
              {[...S, ...B].filter((s) => s.values[hover] != null).map((s) => (
                <div key={s.key} className="ui-chart-tip-row">
                  <span className="ui-chart-swatch" style={{ background: s.color || 'var(--accent)' }} />
                  <span className="lbl">{s.name || ''}</span>
                  <span className="val">{fv(s.values[hover])}</span>
                </div>
              ))}
            </>
          )}
        </div>
      )}
      {legend && named.length > 0 && (
        <div className="ui-chart-legend">
          {named.map((s) => (
            <span key={s.key} className="ui-chart-legend-item">
              <span className={`ui-chart-key${s.dashed ? ' dashed' : ''}${s.values && B.includes(s) ? ' bar' : ''}`}
                style={{ '--key': s.color || 'var(--accent)' }} />
              {s.name}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
