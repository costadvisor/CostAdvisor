/* /indexes/:commodityId — one index, its own page (consolidation C5).
 *
 * Everything comes from GET /api/indexes/{id}/page (services/index_page):
 * what the index measures, its numbers (published values solid, the Library
 * forecast or our trend projection dashed), current or late (the one
 * series-health rule), the latest move (the one "index moved" rule), the
 * outlook, where the numbers come from, which of the team's products use it,
 * and a next step. Every index shows without a team; the team parts need one.
 * The Index Library popup keeps the team's own controls (overrides, sources). */
import { useCallback, useEffect, useState } from 'react';
import { Link, useLocation, useParams, useSearchParams } from 'react-router-dom';
import api, { formatApiError } from '../../api';
import { useAuth } from '../../AuthContext';
import { useToast } from '../../components/Toast';
import { IndexLineChart, Meter } from '../../components/charts';
import IndexMore from './IndexMore';
import { cameFrom } from '../../components/nav/cameFrom';
import './IndexPage.css';

const fmt = (v) => (v == null ? '—' : Math.abs(v) >= 10 ? v.toFixed(1) : v.toFixed(2));
const pctSigned = (v) => (v == null ? '—' : `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(1)}%`);

function Field({ label, value }) {
  return (
    <>
      <dt>{label}</dt>
      <dd className={value ? '' : 'is-blank'}>{value || 'not recorded yet'}</dd>
    </>
  );
}

/* The chart's points: the store's own (monthly with the Library forecast, or
 * quarterly drawn at mid-quarter), plus our trend projection when that is the
 * outlook shown, dashed after the last published value. */
function chartPoints(data) {
  const pts = data.series.points || [];
  if (data.outlook?.source !== 'app') return pts;
  const extra = (data.outlook.points || []).map((p) => ({
    year: p.year, month: p.quarter * 3 - 1, level: p.value, kind: 'forecast',
  }));
  return [...pts, ...extra];
}

function MoveBlock({ move, team }) {
  if (!move) {
    return <p className="idxpg-text">Not enough published values yet to compare two quarters.</p>;
  }
  const tone = move.direction === 'up' ? 'idxpg-up' : move.direction === 'down' ? 'idxpg-down' : '';
  return (
    <>
      <p className="idxpg-lead">
        <b className={tone}>{pctSigned(move.move_pct)}</b> from {move.from_quarter} to {move.to_quarter}
      </p>
      <p className="idxpg-text">
        Quarter average {fmt(move.from_value)} → {fmt(move.to_value)}.
        {team?.can_view && move.threshold != null && (
          move.crosses
            ? ` Above the team's ${move.threshold}% alert threshold.`
            : ` Within the team's ${move.threshold}% alert threshold.`
        )}
      </p>
    </>
  );
}

function SourceBlock({ source }) {
  return (
    <>
      <p className="idxpg-lead">{source.line}</p>
      <dl className="idxpg-dl" style={{ marginTop: 12 }}>
        <Field label="Publisher" value={source.provider} />
        {source.used_as_stand_in_for && (
          <>
            <dt>Also used as</dt>
            <dd>{source.used_as_stand_in_for}</dd>
          </>
        )}
      </dl>
      {source.url && (
        <p className="idxpg-note">
          <a href={source.url} target="_blank" rel="noopener noreferrer">Open the source ↗</a>
        </p>
      )}
    </>
  );
}

function ProductsBlock({ team }) {
  if (!team) {
    return <p className="idxpg-text">Select a team to see the Portfolio products that use this index.</p>;
  }
  if (!team.can_view) {
    return <p className="idxpg-text">Cost formulas are not visible to this role in {team.name || 'this team'}.</p>;
  }
  if (!team.products.length) {
    return <p className="idxpg-text">No Portfolio cost formula uses this index.</p>;
  }
  return (
    <ul className="idxpg-products">
      {team.products.map((p) => (
        <li key={p.cost_model_id}>
          <div className="idxpg-prod-main">
            <Link to={p.to}>{p.product}{p.supplier ? ` · ${p.supplier}` : ''}</Link>
            <div className="idxpg-prod-sub">
              {[p.destination || p.region, p.cost_lines.join(', ')].filter(Boolean).join(' · ')}
              {p.stand_in ? ' · stand-in index' : ''}
            </div>
          </div>
          <span className="idxpg-share">
            <Meter value={p.share_pct} max={100} width={110} color="var(--accent4)" />
            {p.share_pct}% of cost
          </span>
        </li>
      ))}
    </ul>
  );
}

/* Back to where the person came from (the chemical page, the product page …),
 * named by that page's heading; the index list when there is none. */
function BackLink({ from }) {
  const base = from?.path?.split('?')[0];
  // From the index list (its filters kept), or opened directly: one link.
  if (!from || base === '/index-library') {
    return <Link className="idxpg-back" to={from?.path || '/index-library'}>← Indexes</Link>;
  }
  // A home is named by the menu's word, not its heading.
  const label = base === '/home' ? 'Back to Home' : from.title ? `Back to ${from.title}` : 'Back';
  return (
    <div className="idxpg-backs">
      <Link className="idxpg-back" to={from.path}>← {label}</Link>
      <Link className="idxpg-back idxpg-back-alt" to="/index-library">All indexes</Link>
    </div>
  );
}

function AlertSection({ data, onWatch, busy }) {
  const team = data.team;
  const libraryHref = `/index-library?index=${data.id}${data.region ? `&region=${encodeURIComponent(data.region)}` : ''}`;
  let text;
  let action = null;
  if (!team) {
    text = 'Select a team to set an alert on this index.';
  } else if (!team.can_view) {
    text = 'Alerts need costing access, granted by a team owner or admin.';
  } else if (team.alert) {
    text = `Alert set: fires when ${team.alert.scope === 'this index' ? 'this index' : 'any index in Portfolio cost models'} moves ${team.alert.threshold}% or more in a quarter.`;
    action = <Link className="ca-btn ca-btn-ghost" to="/alerts">Manage alerts</Link>;
  } else {
    text = `No alert on this index. Team threshold: a move of ${team.threshold?.value ?? 10}% or more in a quarter.`;
    action = (
      <button type="button" className="ca-btn ca-btn-primary" onClick={onWatch} disabled={busy}>
        {busy ? 'Saving…' : 'Set alert'}
      </button>
    );
  }
  return (
    <section className="ca-card idxpg-section idxpg-next" aria-labelledby="idxpg-next-h">
      <div>
        <div id="idxpg-next-h" className="ca-card-title" style={{ marginBottom: 6 }}>Alert</div>
        <p className="idxpg-text">{text}</p>
      </div>
      <div className="idxpg-next-actions">
        {action}
        {team?.can_view && <Link className="ca-btn-link" to={libraryHref}>Team values and sources</Link>}
      </div>
    </section>
  );
}

export default function IndexPage() {
  const { commodityId } = useParams();
  const { pathname } = useLocation();
  const [params, setParams] = useSearchParams();
  // Read after App's tracker has recorded this visit (see nav/cameFrom).
  const [from, setFrom] = useState(null);
  useEffect(() => { setFrom(cameFrom(pathname)); }, [pathname]);
  const region = params.get('region') || '';
  const { activeTeamId } = useAuth();
  const { addToast } = useToast();
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    const q = {};
    if (activeTeamId) q.team_id = activeTeamId;
    if (region) q.region = region;
    api.get(`/api/indexes/${encodeURIComponent(commodityId)}/page`, { params: q })
      .then(({ data: d }) => { setData(d); setError(null); })
      .catch((err) => setError(err?.response?.status === 404 ? 'This index does not exist.' : formatApiError(err)));
  }, [commodityId, activeTeamId, region]);

  useEffect(() => { load(); }, [load]);

  const watch = () => {
    setBusy(true);
    api.post('/api/alerts/subscriptions',
      { trigger_type: 'index_move', commodity_id: Number(commodityId), channel: 'email', threshold_pct: null },
      { params: { team_id: activeTeamId } })
      .then(() => { addToast('Alert set for this index', 'success'); load(); })
      .catch((err) => addToast(formatApiError(err), 'error'))
      .finally(() => setBusy(false));
  };

  if (error) {
    return (
      <div className="ca-page idxpg">
        <BackLink from={from} />
        <p className="idxpg-text">{error}</p>
      </div>
    );
  }
  if (!data) return <div className="ca-page idxpg"><BackLink from={from} /><p className="idxpg-text">Loading…</p></div>;

  const m = data.measures;
  const health = data.health;
  const outlook = data.outlook;
  const points = chartPoints(data);
  // A price series (not base 100) gets its own scale; the chart's default
  // padding is sized for index levels and flattens a price of 0.36 $/kg.
  const levels = points.map((p) => p.level).filter((v) => v != null);
  let yDomain;
  if (!m.is_index_level && levels.length) {
    const lo = Math.min(...levels);
    const hi = Math.max(...levels);
    const pad = Math.max((hi - lo) * 0.15, Math.abs(hi) * 0.05);
    yDomain = [lo - pad, hi + pad];
  }
  const forecastWord = outlook?.source === 'library' ? 'Library forecast →' : 'Projection →';
  const sub = [m.what, m.region, m.frequency].filter(Boolean).join(' · ');

  return (
    <div className="ca-page idxpg">
      <BackLink from={from} />
      <header className="idxpg-head">
        <div>
          <h1 className="ca-h1">{data.name}</h1>
          {sub && <div className="idxpg-sub">{sub}</div>}
        </div>
        {health && <span className={`idxpg-chip is-${health.state}`}>{health.label}</span>}
      </header>

      <section className="ca-card idxpg-section" aria-labelledby="idxpg-chart-h">
        <div id="idxpg-chart-h" className="ca-card-title">Index history</div>
        {data.regions.length > 1 && (
          <div className="idxpg-regions" role="group" aria-label="Region">
            {data.regions.map((r) => (
              <button key={r} type="button"
                className={`ca-btn ca-btn-sm ${r === data.region ? 'ca-btn-primary' : 'ca-btn-ghost'}`}
                aria-pressed={r === data.region}
                onClick={() => { params.set('region', r); setParams(params, { replace: true }); }}>
                {r}
              </button>
            ))}
          </div>
        )}
        <IndexLineChart
          series={[{ key: 'index', label: '', color: 'var(--accent4)', points }]}
          baseValue={m.is_index_level ? 100 : null}
          endLabels={false}
          height={260}
          asOfLabel={data.series.last_actual_label ? `Data to ${data.series.last_actual_label}` : 'Last actual'}
          forecastLabel={forecastWord}
          formatValue={fmt}
          yDomain={yDomain}
          ariaLabel={`${data.name} over time`}
          emptyText="No numbers to draw yet."
        />
        <p className="idxpg-note">
          Solid line: published values{data.series.store === 'quarterly' ? ' (quarter averages)' : ' (monthly)'}.
          {outlook?.source && ` Dashed: ${outlook.label}.`}
          {m.is_index_level && ' The thin line marks 100 (January 2023).'}
        </p>
      </section>

      <div className="idxpg-grid">
        <section className="ca-card" aria-labelledby="idxpg-what-h">
          <div id="idxpg-what-h" className="ca-card-title">What it measures</div>
          <dl className="idxpg-dl">
            <Field label="Measures" value={m.what} />
            <Field label="Unit" value={m.unit} />
            <Field label="Currency" value={m.currency} />
            <Field label="Region" value={m.region} />
            <Field label="Frequency" value={m.frequency} />
          </dl>
        </section>

        <section className="ca-card" aria-labelledby="idxpg-health-h">
          <div id="idxpg-health-h" className="ca-card-title">Data status</div>
          {health
            ? <p className="idxpg-lead">{health.text}</p>
            : <p className="idxpg-text">No health reading for this index.</p>}
        </section>

        <section className="ca-card" aria-labelledby="idxpg-move-h">
          <div id="idxpg-move-h" className="ca-card-title">Latest move</div>
          <MoveBlock move={data.move} team={data.team} />
        </section>

        <section className="ca-card" aria-labelledby="idxpg-outlook-h">
          <div id="idxpg-outlook-h" className="ca-card-title">Outlook{outlook?.label && outlook.source ? ` · ${outlook.label}` : ''}</div>
          <p className="idxpg-lead">{outlook?.text}</p>
        </section>
      </div>

      <section className="ca-card idxpg-section" aria-labelledby="idxpg-source-h">
        <div id="idxpg-source-h" className="ca-card-title">Source</div>
        <SourceBlock source={data.source} />
      </section>

      <section className="ca-card idxpg-section" aria-labelledby="idxpg-products-h">
        <div id="idxpg-products-h" className="ca-card-title">
          Portfolio products using this index{data.team?.products?.length ? ` · ${data.team.products.length}` : ''}
        </div>
        <ProductsBlock team={data.team} />
      </section>

      <h2 className="ca-h2 idxpg-more-title">Analysis</h2>
      <IndexMore commodityId={data.id} region={data.region} />

      {/* The page ends with its one action: the alert on this index. */}
      <AlertSection data={data} onWatch={watch} busy={busy} />
    </div>
  );
}
