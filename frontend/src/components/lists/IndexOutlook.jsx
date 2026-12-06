import { useState, useEffect, useMemo } from 'react';
import { Link } from 'react-router-dom';
import api, { formatApiError } from '../../api';
import { useAuth } from '../../AuthContext';
import { useToast } from '../Toast';
import { qLabel } from '../../utils/quarters';
import exportCsv from '../../utils/exportCsv';
import { fmtNumber } from '../../utils/currency';
import { LineChart } from '../charts';

/* The index outlook: where the indexes under the team's own formulas are
 * heading. Forecast's outlook card (staging), shared by the /forecast page and
 * Portfolio's Forecast tab; the logic is unchanged.
 *
 * Each index is charted as itself, with its own stored projection vintage, its
 * own residual-based interval and its own status. Nothing forward is invented:
 * a series whose projection came back `hold` says so; one never projected says
 * that instead of drawing a flat line. `/api/indexes/{id}/projections/latest`
 * returns null in that case and null is rendered, not smoothed over.
 *
 * Two kinds of forward line, both drawn dashed after the last published value:
 *   source_forecast  the forecast months published with the series in the
 *                    Library, as quarter averages (no stored run: `id` null, no
 *                    interval). Shown first wherever the series carries one.
 *   fitted           our own trend over the series' history, with an interval
 *                    from its residuals (the shaded band).
 * The index page (/indexes/:id) draws the same forward line. */

const STATUS = {
  fitted: { label: 'Our trend', color: 'var(--accent)', bg: 'var(--accent-dim)',
    help: 'Our own straight-line trend over the published history, with a range from how far it missed in the past.' },
  hold: { label: 'Flat hold', color: 'var(--accent3)', bg: 'var(--accent3-dim)',
    help: 'Recent history is flat, or there are too few points to trust a line. No trend is claimed.' },
  no_history: { label: 'No history', color: 'var(--muted)', bg: 'var(--neutral-bg)',
    help: 'Nothing observed to anchor a projection to.' },
  source_forecast: { label: 'Library forecast', color: 'var(--accent)', bg: 'var(--accent-dim)',
    help: 'The forecast months published with the series in the Library, shown as quarter averages. Our own trend is used only for series without one.' },
  none: { label: 'Not projected', color: 'var(--muted)', bg: 'var(--neutral-bg)',
    help: 'Nothing forward yet for this series: no Library forecast, and our trend has not been run on it.' },
  superseded: { label: 'Superseded', color: 'var(--muted)', bg: 'var(--neutral-bg)',
    help: 'Every quarter this trend projected has since been published. A fresh projection gives a forward view.' },
  source_past: { label: 'Library forecast passed', color: 'var(--muted)', bg: 'var(--neutral-bg)',
    help: 'Every month the Library forecast covered has since been published, so nothing forward is left to draw.' },
};

// Runs that carry forward points: our fitted trend and the Library forecast.
const FORWARD = new Set(['fitted', 'source_forecast']);

const num = (v, unit) => (v == null ? '—' : `${fmtNumber(v)}${unit ? ` ${unit}` : ''}`);
const daysSince = (iso) => (iso ? Math.floor((Date.now() - new Date(iso).getTime()) / 86400000) : null);
const qOrd = (y, q) => y * 4 + q;

/* A stored vintage is a snapshot: quarters observed since it ran can sit inside
 * its horizon. A projected point at or before the newest observation is dropped
 * rather than charted (the observed value supersedes it), and `stale` says so. */
function forwardOf(ix, run) {
  if (!run || !FORWARD.has(run.status)) return { points: [], stale: false };
  const hist = ix.points || [];
  if (!hist.length) return { points: [], stale: false };
  const lastObserved = qOrd(hist[hist.length - 1].year, hist[hist.length - 1].quarter);
  const points = (run.points || []).filter((p) => qOrd(p.year, p.quarter) > lastObserved);
  const fittedTo = run.history_to_year != null ? qOrd(run.history_to_year, run.history_to_quarter) : null;
  // Only our own trend can be "fitted before the latest observation"; the
  // Library forecast is published with the series and dated by its vintage.
  return { points, stale: run.status === 'fitted' && fittedTo != null && fittedTo < lastObserved };
}

const statusOf = (ix, run) => {
  const { points } = forwardOf(ix, run);
  // A run whose whole horizon has since been observed has nothing forward left.
  if (run && run.status === 'fitted' && points.length === 0) return STATUS.superseded;
  if (run && run.status === 'source_forecast' && points.length === 0) return STATUS.source_past;
  return STATUS[run ? run.status : 'none'] || STATUS.none;
};

const vintageDate = (iso) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
const vintageMonth = (iso) => new Date(iso).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });

/* What the dashed line is, in words, under the chart. */
function OutlookCaption({ ix, run, hasForward }) {
  if (!hasForward) {
    return <>{statusOf(ix, run).help} The published quarters are charted; no forward line is drawn.</>;
  }
  const { points, stale } = forwardOf(ix, run);
  const last = points[points.length - 1];
  const to = last ? qLabel(last.year, last.quarter) : null;
  if (run.status === 'source_forecast') {
    return (
      <>
        Solid: published quarter averages. Dashed: the Library forecast published with the series
        {run.vintage_at ? ` (${vintageMonth(run.vintage_at)})` : ''}, as quarter averages{to ? ` to ${to}` : ''}.
        It carries no range, so no band is drawn.
      </>
    );
  }
  const age = daysSince(run.vintage_at);
  return (
    <>
      Solid: published quarter averages. Dashed: our own trend, fitted over {run.history_points_used} quarters
      {run.history_from_year != null && ` (${qLabel(run.history_from_year, run.history_from_quarter)} to ${qLabel(run.history_to_year, run.history_to_quarter)})`}
      {to ? `, projected to ${to}` : ''}. The shaded band is the range its past misses suggest, not a scenario.
      {' '}Made {vintageDate(run.vintage_at)}{age > 30 && <span className="jlv-warn"> ({age} days ago)</span>}.
      {stale && (
        <span className="jlv-warn">
          {' '}It was fitted to data ending {qLabel(run.history_to_year, run.history_to_quarter)};
          quarters published since then show as published, not as forecast.
        </span>
      )}
    </>
  );
}

export default function IndexOutlook() {
  const { activeTeamId, user } = useAuth();
  const { addToast } = useToast();
  const [indices, setIndices] = useState([]);
  const [projections, setProjections] = useState({}); // commodity_name -> run | null
  const [selected, setSelected] = useState(null);
  const [loading, setLoading] = useState(true);
  const [projecting, setProjecting] = useState(false);
  const [error, setError] = useState(null);

  const load = () => {
    if (!activeTeamId) return undefined;
    let cancelled = false;
    setLoading(true); setError(null);
    Promise.all([
      api.get('/api/cost-models/', { params: { team_id: activeTeamId } }),
      // Commodity ids (the projection endpoint is keyed on them) and units.
      api.get('/api/indexes'),
    ])
      .then(async ([cmRes, all]) => {
        // The indices under this team's own recipes (each cost model's current
        // formula version, formula_versions[0]), the ones driving most products first.
        const usage = new Map();
        (cmRes.data || []).forEach((cm) => {
          (cm.formula_versions?.[0]?.components || []).forEach((c) => {
            if (!c.commodity_name) return;
            const u = usage.get(c.commodity_name) || { products: new Set(), weight: 0 };
            u.products.add(cm.product_id);
            u.weight += Number(c.weight) || 0;
            usage.set(c.commodity_name, u);
          });
        });
        const names = [...usage.entries()]
          .sort((a, b) => (b[1].products.size - a[1].products.size) || (b[1].weight - a[1].weight))
          .map(([name]) => name);
        // The team's own quarterly values: they include the quarter means of
        // monthly-only series (most recipe indices). One region per card, the
        // one with the newest point.
        const unitByName = new Map((all.data || []).map((c) => [c.name, c.unit]));
        const idByName = new Map((all.data || []).map((c) => [c.name, c.id]));
        const fromYear = new Date().getFullYear() - 4;
        const series = (await Promise.all(names.map(async (name) => {
          try {
            const { data } = await api.get('/api/indexes/values',
              { params: { team_id: activeTeamId, commodity_name: name, from_year: fromYear } });
            const rows = (data || []).filter((r) => r.value != null);
            if (!rows.length) return null;
            const newest = rows.reduce((a, r) => (qOrd(r.year, r.quarter) > qOrd(a.year, a.quarter) ? r : a));
            const points = rows.filter((r) => r.region === newest.region)
              .sort((a, r) => qOrd(a.year, a.quarter) - qOrd(r.year, r.quarter))
              .slice(-16)
              .map((r) => ({ year: r.year, quarter: r.quarter, value: r.value }));
            return {
              commodity_name: name, commodity_id: idByName.get(name) || null, region: newest.region,
              unit: unitByName.get(name) || null,
              points, latest: points[points.length - 1].value,
              products: usage.get(name).products.size,
            };
          } catch {
            return null; // one series failing must not blank the outlook
          }
        }))).filter(Boolean);
        if (cancelled) return;
        setIndices(series);
        setSelected((s) => s || series[0]?.commodity_name || null);

        const results = await Promise.all(series.map(async (ix) => {
          if (!ix.commodity_id) return [ix.commodity_name, null];
          try {
            const { data } = await api.get(`/api/indexes/${ix.commodity_id}/projections/latest`,
              { params: { region: ix.region } });
            return [ix.commodity_name, data || null];
          } catch {
            return [ix.commodity_name, null];
          }
        }));
        if (!cancelled) setProjections(Object.fromEntries(results));
      })
      .catch((err) => { if (!cancelled) setError(formatApiError(err)); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  };

  useEffect(load, [activeTeamId]); // eslint-disable-line react-hooks/exhaustive-deps

  // Staff only: writes a projection run for every series (a platform table).
  const runProjections = async () => {
    setProjecting(true);
    try {
      const { data } = await api.post('/api/indexes/project-all');
      addToast(
        `${data.series_projected} series projected — ${data.fitted} fitted, `
        + `${data.hold} held flat, ${data.no_history} with no history.`,
        'success',
      );
      load();
    } catch (e) {
      addToast(formatApiError(e) || 'Could not run projections.', 'error');
    } finally {
      setProjecting(false);
    }
  };

  const current = indices.find((ix) => ix.commodity_name === selected) || null;
  const run = current ? projections[current.commodity_name] : null;

  // History + projection on one axis, in the series' own units.
  const chart = useMemo(() => {
    if (!current) return null;
    const hist = current.points || [];
    if (hist.length < 2) return null;
    const { points: fwd } = forwardOf(current, run);
    const xLabels = [...hist.map((p) => qLabel(p.year, p.quarter)), ...fwd.map((p) => qLabel(p.year, p.quarter))];
    const nH = hist.length;
    const history = [...hist.map((p) => p.value), ...fwd.map(() => null)];
    // The projection starts at the last observed point so the two lines join.
    const joint = (i, p) => (i === nH - 1 ? p.value : null);
    const forecast = [...hist.map((p, i) => joint(i, p)), ...fwd.map((p) => p.value)];
    const lo = [...hist.map((p, i) => joint(i, p)), ...fwd.map((p) => p.ci_lo)];
    const hi = [...hist.map((p, i) => joint(i, p)), ...fwd.map((p) => p.ci_hi)];
    // The interval is drawn only when the run carries one (our fitted trend);
    // the Library forecast is published without a range.
    const hasBand = fwd.some((p) => p.ci_lo != null && p.ci_hi != null);
    const library = run?.status === 'source_forecast';
    return {
      xLabels, splitIndex: fwd.length ? nH - 1 : null,
      splitLabel: library ? 'Library forecast →' : 'Our trend →',
      band: hasBand ? { lo, hi, color: 'var(--chart-fill)' } : null,
      series: [
        { name: 'Published', color: 'var(--accent)', values: history },
        ...(fwd.length ? [{ name: library ? 'Library forecast' : 'Our trend', color: 'var(--accent4)', values: forecast, dashed: true }] : []),
      ],
    };
  }, [current, run]);

  const exportForecasts = () => exportCsv(
    'index-outlook.csv',
    ['Index', 'Region', 'Unit', 'Status', 'Method', 'Vintage', 'Latest', 'Period', 'Projected', 'Projected period', 'CI low', 'CI high', 'Change %'],
    indices.map((ix) => {
      const r = projections[ix.commodity_name];
      const fwd = forwardOf(ix, r).points;
      const last = fwd.length ? fwd[fwd.length - 1] : null;
      const hp = (ix.points || []).slice(-1)[0];
      return [
        ix.commodity_name, ix.region, ix.unit || '', statusOf(ix, r).label,
        r?.status === 'source_forecast' ? 'Library forecast' : r?.method || '',
        r?.vintage_at || '', ix.latest, hp ? qLabel(hp.year, hp.quarter) : '',
        last?.value ?? '', last ? qLabel(last.year, last.quarter) : '',
        last?.ci_lo ?? '', last?.ci_hi ?? '',
        last && ix.latest ? (((last.value - ix.latest) / ix.latest) * 100).toFixed(1) : '',
      ];
    }),
  );

  if (loading) return <div className="jlv-muted" role="status">Loading the index outlook…</div>;
  if (error) return <div className="jlv-error">The index outlook could not be loaded: {error}</div>;

  return (
    <div className="ca-card">
      <div className="jlv-card-head">
        <span className="jlv-card-note">
          Indexes under the team&apos;s formulas, most used first. Select one for its history and projection.
        </span>
        <span className="jlv-card-actions">
          {user?.is_super_admin && (
            <button type="button" className="ca-btn ca-btn-ghost ca-btn-sm" onClick={runProjections} disabled={projecting}
              title="Staff: fit a fresh projection for every series">
              {projecting ? 'Projecting…' : 'Project forecasts'}
            </button>
          )}
          <button type="button" className="ca-btn ca-btn-ghost ca-btn-sm" onClick={exportForecasts} disabled={!indices.length}>
            Export CSV
          </button>
        </span>
      </div>

      {indices.length === 0 ? (
        <div className="jlv-muted">No index under the team&apos;s cost models has quarterly data yet.</div>
      ) : (
        <>
          <div className="jlv-ix-grid">
            {indices.map((ix) => {
              const r = projections[ix.commodity_name];
              const { points: fwd, stale } = forwardOf(ix, r);
              const st = statusOf(ix, r);
              const last = fwd.length ? fwd[fwd.length - 1] : null;
              const delta = last && ix.latest ? ((last.value - ix.latest) / ix.latest) * 100 : null;
              const on = selected === ix.commodity_name;
              return (
                <button key={ix.commodity_name} type="button" onClick={() => setSelected(ix.commodity_name)}
                  aria-pressed={on} className={`jlv-ix${on ? ' on' : ''}`}>
                  <span className="jlv-ix-name">{ix.commodity_name}</span>
                  <span className="jlv-ix-sub">{ix.region} · drives {ix.products} product{ix.products === 1 ? '' : 's'}</span>
                  <span className="jlv-ix-val">{num(ix.latest, ix.unit)}</span>
                  <span className="jlv-ix-status">
                    <span className="ca-badge" style={{ background: st.bg, color: st.color }} title={st.help}>{st.label}</span>
                    {delta != null && (
                      <span className={`jlv-ix-delta ${delta > 0 ? 'up' : delta < 0 ? 'down' : ''}`}>
                        {delta > 0 ? '+' : ''}{delta.toFixed(1)}%
                      </span>
                    )}
                  </span>
                  {last && (
                    <span className="jlv-ix-sub">
                      by {qLabel(last.year, last.quarter)}
                      {last.ci_lo != null && last.ci_hi != null && ` · ${num(last.ci_lo)}–${num(last.ci_hi)}`}
                    </span>
                  )}
                  {stale && <span className="jlv-ix-stale">fitted before the latest observation</span>}
                </button>
              );
            })}
          </div>

          {chart ? (
            <>
              <LineChart series={chart.series} xLabels={chart.xLabels} band={chart.band}
                splitIndex={chart.splitIndex} splitLabel={chart.splitLabel} height={240}
                formatValue={(v) => num(v, current.unit)}
                ariaLabel={`${current.commodity_name}, ${current.region}: published quarters${chart.splitIndex != null ? ' and the forward line' : ''}`} />
              <p className="jlv-note">
                <OutlookCaption ix={current} run={run} hasForward={chart.splitIndex != null} />
                {current?.commodity_id && (
                  <> <Link className="jlv-link" to={`/indexes/${current.commodity_id}${current.region ? `?region=${encodeURIComponent(current.region)}` : ''}`}>Index page</Link></>
                )}
              </p>
            </>
          ) : (
            <div className="jlv-muted">Not enough history on this series to chart.</div>
          )}
        </>
      )}
    </div>
  );
}
