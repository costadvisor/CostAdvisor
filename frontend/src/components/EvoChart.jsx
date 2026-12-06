import LineChart from './charts/LineChart';

/* Should-cost against the price paid, period by period (Evolution, Squeeze,
 * the brief). Built on the chart kit's LineChart; the props are unchanged.
 *
 * periods          the period labels ("Q1-26" …)
 * theoretical      should-cost per period: the dashed line
 * actual           price paid per period (0 or less = no price): the solid line
 * refCost          the reference cost: a dashed "REF" line
 * componentSeries  [{ label, values, color, visible }]: visible ones stack as
 *                  columns under the lines (the y-axis then starts at 0)
 * height           the chart's height at 880px wide (default 230); it grows
 *                  and shrinks with the width, within sensible limits
 * currencySymbol   in front of the axis prices (default '$'; pass '€' for EUR)
 * The gap between the two lines is shaded when no columns are shown. */
const fmtPrice = (sym, dp) => (v) => `${sym}${Number(v).toLocaleString('en-US', { minimumFractionDigits: dp, maximumFractionDigits: dp })}`;

export default function EvoChart({ periods, theoretical, actual, refCost, componentSeries, height = 230, currencySymbol = '$' }) {
  const visibleComps = (componentSeries || []).filter((cs) => cs.visible);
  const showBars = visibleComps.length > 0;
  const allVals = [...theoretical, ...actual.filter((v) => v > 0)];
  if (allVals.length === 0 || periods.length < 2) return null;

  const act = actual.map((v) => (v > 0 ? v : null));
  // The axis range the chart has always used: 3% around the data, from 0 with columns.
  const lo = showBars ? 0 : Math.min(...allVals) * 0.97;
  const hi = Math.max(...allVals) * 1.03;
  // Axis decimals from a "nice" step (1, 2 or 5 × 10^n): whole units unless
  // the range is narrow (a €1.4–1.6 range needs two decimals).
  const rawStep = (hi - lo) / 6;
  const mag = rawStep > 0 ? 10 ** Math.floor(Math.log10(rawStep)) : 1;
  const f = rawStep / mag;
  const step = rawStep > 0 ? (f < 1.5 ? 1 : f < 3 ? 2 : f < 7 ? 5 : 10) * mag : 1;
  const tickDp = step >= 1 ? 0 : Math.ceil(-Math.log10(step) - 1e-9);
  const valueDp = Math.max(...allVals) >= 100 ? 0 : 2;

  const band = showBars ? null : {
    lo: act.map((v, i) => (v == null ? null : theoretical[i])),
    hi: act,
    color: 'var(--chart-fill)',
  };

  return (
    <LineChart
      xLabels={periods}
      series={[
        { key: 'theoretical', name: 'Should-cost', values: theoretical, color: 'var(--accent)', dashed: '6 3', width: 2, dots: 2.5, dotOpacity: 0.5 },
        { key: 'actual', name: 'Price paid', values: act, color: 'var(--accent4)', width: 2.5, dots: 3.5, connectGaps: true },
      ]}
      bars={visibleComps.map((cs, i) => ({ key: cs.label ?? i, name: cs.label, values: cs.values.map((v) => v || 0), color: cs.color, opacity: 0.75 }))}
      band={band}
      refValue={refCost} refLabel="REF"
      domain={() => [lo, hi]}
      yTickTarget={6}
      formatY={fmtPrice(currencySymbol, tickDp)}
      formatValue={fmtPrice(currencySymbol, valueDp)}
      aspect={height / 880} minHeight={Math.min(height, 180)} maxHeight={Math.round(height * 1.4)}
      axisLines legend={false}
      ariaLabel="Should-cost and price paid by period"
    />
  );
}
