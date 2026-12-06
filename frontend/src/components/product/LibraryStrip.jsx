import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import api from '../../api';
import { ordinal } from './phUtils';

/* Library strip: the shared market facts for the product this line is built
 * on, read from the catalogue endpoints (read-only, same numbers as the
 * Library product page). Library figures are a cost index (monthly, Jan
 * 2023 = 100), not this line's price, so the strip shows directions and the
 * index's shape only, never a second % beside the workspace figures above.
 * Its makers and category links live in the page's Options row. */

const QUIET = { validateStatus: (s) => (s >= 200 && s < 300) || s === 404 || s === 403, _quiet403: true };
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const monthLabel = (p) => { if (!p) return ''; const [y, m] = p.split('-'); return `${MONTHS[Number(m) - 1]} ${y}`; };

function Spark({ series }) {
  if (!series?.length) return null;
  const W = 320, H = 64, pad = 4;
  const vals = series.map((p) => p.level);
  const lo = Math.min(...vals), hi = Math.max(...vals);
  const x = (i) => pad + (i / Math.max(1, series.length - 1)) * (W - 2 * pad);
  const y = (v) => H - pad - ((v - lo) / Math.max(0.001, hi - lo)) * (H - 2 * pad);
  const actual = series.map((p, i) => ({ ...p, i })).filter((p) => p.kind === 'actual');
  const lastA = actual[actual.length - 1];
  const fc = series.map((p, i) => ({ ...p, i })).filter((p) => p.kind !== 'actual');
  const path = (pts) => pts.map((p, k) => `${k ? 'L' : 'M'}${x(p.i).toFixed(1)},${y(p.level).toFixed(1)}`).join(' ');
  return (
    <svg className="ph-spark" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img"
      aria-label="Cost index, monthly, with its forecast dashed">
      <path d={path(actual)} fill="none" stroke="var(--accent)" strokeWidth="1.8" vectorEffect="non-scaling-stroke" />
      {fc.length > 0 && lastA && (
        <path d={path([lastA, ...fc])} fill="none" stroke="var(--accent)" strokeWidth="1.8" strokeDasharray="4 3" opacity="0.7" vectorEffect="non-scaling-stroke" />
      )}
    </svg>
  );
}

/* Where the Library's forecast points for this market: the direction word,
 * the month it runs to and the forecast's vintage. One reading for the strip
 * and the product home's "Lock a price or wait?" row, so they cannot differ. */
export function libraryHeading(market) {
  const region = market?.region;
  const series = market?.series_by_region?.[region] || [];
  const actual = series.filter((p) => p.kind === 'actual');
  const fc = series.filter((p) => p.kind !== 'actual');
  const lastA = actual[actual.length - 1];
  const lastF = fc[fc.length - 1];
  if (!lastA || !lastF) return null;
  const pct = (lastF.level / lastA.level - 1) * 100;
  return {
    pct,
    word: pct <= -2 ? 'Pointing lower' : pct >= 2 ? 'Pointing higher' : 'Roughly flat',
    to: monthLabel(lastF.period),
    vintage: market?.forecast?.vintage_label || null,
    // "September 2026" → "Sep 2026", for a one-line mention.
    vintageShort: (market?.forecast?.vintage_label || '').replace(/^([A-Z][a-z]{2})[a-z]+(?= \d{4})/, '$1') || null,
  };
}

/* The catalogue product (makers, report, playbook) and its market read, once
 * per page: the Library strip, the leverage panel and the timing row use it.
 * Null-safe, so the page can call it before its own data has arrived. */
export function useLibraryProduct(home) {
  const pid = home?.library?.pid;
  const homeRegion = home?.region;
  const [detail, setDetail] = useState(null);
  const [market, setMarket] = useState(null);
  const [state, setState] = useState(pid ? 'loading' : 'none');

  useEffect(() => {
    if (!pid) { setState('none'); return undefined; }
    let alive = true;
    setState('loading');
    (async () => {
      try {
        const [d, m0] = await Promise.all([
          api.get(`/api/intel/products/${encodeURIComponent(pid)}`, QUIET),
          api.get(`/api/intel/products/${encodeURIComponent(pid)}/market`, { params: { region: homeRegion }, ...QUIET }),
        ]);
        let m = m0;
        if (m.status === 404) m = await api.get(`/api/intel/products/${encodeURIComponent(pid)}/market`, QUIET);
        if (!alive) return;
        setDetail(d.status === 200 ? d.data : null);
        setMarket(m.status === 200 ? m.data : null);
        setState(d.status === 200 ? 'ok' : 'err');
      } catch {
        if (alive) setState('err');
      }
    })();
    return () => { alive = false; };
  }, [pid, homeRegion]);

  return { state, detail, market };
}

/* Library makers split for this line: the team's suppliers ("our supplier")
 * and verified makers serving the line's region that the team does not buy
 * from yet ("could supply"). Producer match: supplier_trust.team_producer_map. */
export function splitMakers(home, libData) {
  const ours = new Set((home.library?.our_producers || []).map((p) => p.producer_id));
  const makers = libData?.detail?.suppliers || [];
  const region = libData?.market?.region;
  const isOurs = (s) => (s.producers || []).some((p) => ours.has(p.producer_id));
  return {
    all: makers,
    ours: makers.filter(isOurs),
    couldSupply: makers.filter((s) => !isOurs(s) && !s.is_bucket && s.evidence?.code === 'verified'
      && (!region || (s.regions || []).includes(region))),
  };
}

export default function LibraryStrip({ home, libData }) {
  const lib = home.library || {};
  const pid = lib.pid;
  const { state, detail, market } = libData;

  const ours = useMemo(() => new Set((lib.our_producers || []).map((p) => p.producer_id)), [lib.our_producers]);
  const makers = detail?.suppliers || [];
  const ourMakers = makers.filter((s) => (s.producers || []).some((p) => ours.has(p.producer_id)));
  const region = market?.region;
  const series = market?.series_by_region?.[region] || [];
  const heading = libraryHeading(market);
  const dyn = market?.dynamics;
  const cyc = market?.cycle;
  const pageHref = pid ? `/intelligence/products/${encodeURIComponent(pid)}` : null;
  const report = detail?.reports?.[0];

  return (
    <section className="ph-panel ph-lib" aria-labelledby="ph-lib-title">
      <div className="ph-panel-head">
        <div>
          <div className="ph-panel-kicker">Library</div>
          <h2 className="ph-panel-title" id="ph-lib-title">Market</h2>
          <div className="ph-panel-sub">
            {detail?.name || lib.template_name || 'Not linked to a Library formula'}
            {region ? ` · ${region}` : ''}
          </div>
        </div>
        {pageHref && <Link className="ca-btn ca-btn-ghost ca-btn-sm" to={pageHref}>Library page</Link>}
      </div>

      {state === 'none' && (
        <div className="ph-muted ph-small">
          Not built on a Library formula: no shared market data. Link the product to a Library formula in the formula editor.
        </div>
      )}
      {state === 'loading' && <div className="ph-muted ph-small">Loading market facts…</div>}
      {state === 'err' && <div className="ph-muted ph-small">The Library page for {pid} could not be read just now.</div>}

      {state === 'ok' && (
        <>
          {series.length > 0 && (
            <>
              <Spark series={series} />
              <div className="ph-spark-cap">
                Cost index, monthly, Jan 2023 = 100{market?.data_as_of ? `, actuals to ${monthLabel(market.data_as_of)}` : ''}.
                Dashed: forecast{market?.forecast?.vintage_label ? ` of ${market.forecast.vintage_label}` : ''}. Market shape, not this line&apos;s price.
              </div>
            </>
          )}
          <div className="ph-lib-facts" style={{ marginTop: 14 }}>
            <div>
              <div className="ph-fact-label">Last 3 months</div>
              <div className="ph-fact-value">
                {dyn?.short_direction ? `${dyn.short_direction === 'down' ? 'Down' : dyn.short_direction === 'up' ? 'Up' : 'Flat'} ${Math.abs(dyn.short_points ?? 0).toFixed(1)} points` : '—'}
              </div>
              <div className="ph-fact-note">{dyn?.top_driver?.label ? `Main driver: ${dyn.top_driver.label}` : 'Cost index points'}</div>
            </div>
            <div>
              <div className="ph-fact-label">Cycle position</div>
              <div className="ph-fact-value">{cyc?.percentile != null ? `${cyc.position === 'high' ? 'High' : cyc.position === 'low' ? 'Low' : 'Mid-range'} · ${ordinal(cyc.percentile)} percentile` : '—'}</div>
              <div className="ph-fact-note">{cyc?.window_label ? `of its ${cyc.window_label} range` : 'Not enough history'}</div>
            </div>
            <div>
              <div className="ph-fact-label">Outlook</div>
              <div className="ph-fact-value">{heading ? `${heading.word} to ${heading.to}` : 'No forecast'}</div>
              <div className="ph-fact-note">{market?.forecast?.vintage_label ? `Library forecast of ${market.forecast.vintage_label}` : 'No Library forecast yet'}</div>
            </div>
            <div>
              <div className="ph-fact-label">Producers</div>
              <div className="ph-fact-value">{makers.length} in the Library</div>
              <div className="ph-fact-note">
                {ourMakers.length
                  ? <>Our suppliers among them: {ourMakers.map((s) => s.name).join(', ')}</>
                  : 'None of our suppliers matched yet'}
              </div>
            </div>
          </div>
          {report && detail?.line?.id != null && (
            <div className="ph-foot-link">
              <Link to={`/intelligence/lines/${encodeURIComponent(detail.line.id)}?tab=report&report=${encodeURIComponent(report.slug)}`}>Market report: {report.name}</Link>
            </div>
          )}
        </>
      )}
    </section>
  );
}
