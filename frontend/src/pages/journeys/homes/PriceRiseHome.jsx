/* Category dashboard: the home of the Category management profile
 * (manage_products). The Price review home (journeys build, Nov 2026; restore
 * round R1) grown into the category manager's dashboard (profiles round,
 * Dec 2026). Charts first. One call (GET /api/journeys/home/price-rise,
 * backend/app/services/journey_home_price.py), top to bottom:
 *   1 Since the last visit   alerts fired, lines above threshold, index moves
 *                            past the threshold (SinceStrip); the page writes
 *                            prefs.home.lastSeenAt once it has loaded
 *   2 headline figures       savings potential, above / within threshold,
 *                            negotiations; then the two charts: savings
 *                            potential by product; price paid vs should-cost
 *   3 Above threshold        the decision lines, each with one next step;
 *     Within threshold       a compact table
 *   4 Index moves under our products  the old rail's index moves and the
 *                            Market overview's index moves in our cost models
 *   5 (the market events panel on our products goes here, full width)
 *   6 Outlook                each index's forward line and its lines' buy
 *                            windows, as on Forecast
 *   7 Followed products      each product's 12-month cost index, as on the
 *                            Market overview (MarketParts.FollowedProducts)
 *   8 Negotiations           the four steps and the linked action;
 *     Upcoming               dated items in the next 90 days */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import api, { formatApiError } from '../../../api';
import { useAuth } from '../../../AuthContext';
import { useJourney } from '../../../journeys/JourneyContext';
import { KpiTile, Panel } from '../../../components/intel';
import GettingStarted from '../../../components/journeys/GettingStarted';
import { useTeamStart } from '../../../components/journeys/teamStart';
import DecisionLine from '../../../components/home-price/DecisionLine';
import WatchBand from '../../../components/home-price/WatchBand';
import NegotiationCard from '../../../components/home-price/NegotiationCard';
import ComingUp from '../../../components/home-price/ComingUp';
import SinceStrip from '../../../components/home-price/SinceStrip';
import IndexMovesPanel from '../../../components/home-price/IndexMovesPanel';
import OutlookPanel from '../../../components/home-price/OutlookPanel';
import { SavingsByProduct, PriceTrend } from '../../../components/home-price/HomeCharts';
import { moneyShort, thresholdText } from '../../../components/home-price/format';
import { STATUS } from '../../../components/lists/listMeta';
import { PER_YEAR_LABEL } from '../../../utils/currency';
import { FollowedProducts } from './MarketParts';
import MarketEvents from '../../../components/home-events/MarketEvents';
import '../../../styles/j-home-price.css';
import './homes.css';
import '../../../components/home-price/products-home.css';

const n = (k, one, many) => `${k} ${k === 1 ? one : many}`;

function Section({ id, title, count, aside, children }) {
  return (
    <section className="hm-section" aria-labelledby={id}>
      <header className="hm-section-head">
        <h2 className="hm-h2" id={id}>{title}</h2>
        {count != null && <span className="hm-count">{count}</span>}
        {aside && <span className="hm-section-aside">{aside}</span>}
      </header>
      {children}
    </section>
  );
}

/* No prices yet: one way in, or the sample company (a team of its own). */
function Empty() {
  const { teams } = useAuth();
  const { openSample, busy, error } = useTeamStart();
  const hasSample = (teams || []).some((t) => (t.name || '').startsWith('Sample: Aquaverde'));
  return (
    <Panel title="No prices recorded">
      <p className="hm-empty">The category dashboard starts once a product has a supplier, a cost model and a price paid.</p>
      <div className="hm-actions">
        <Link className="ca-btn ca-btn-primary ca-btn-sm" to="/start">Add a product</Link>
        <button type="button" className="ca-btn ca-btn-ghost ca-btn-sm" onClick={openSample} disabled={!!busy}>
          {busy ? 'Opening…' : hasSample ? 'Open sample company' : 'Open a sample company'}
        </button>
      </div>
      {error && <p className="hm-error">{error}</p>}
    </Panel>
  );
}

/* Followed products (Market overview's table) with its two headline figures:
 * products followed, and the cost index's 3-month moves up and down. */
function Followed({ followed }) {
  if (!followed) {
    return <p className="hm-empty">The followed products could not be read. The Market overview lists them.</p>;
  }
  const markets = followed.markets || [];
  const up = markets.filter((m) => m.market?.move_3m_dir === 'up').length;
  const down = markets.filter((m) => m.market?.move_3m_dir === 'down').length;
  const win = markets.find((m) => m.market?.window_3m)?.market.window_3m;
  const tracked = followed.tracked_count || markets.length;
  return (
    <>
      <p className="cd-followed-figs">
        <span><b>{tracked}</b> {tracked === 1 ? 'product' : 'products'} followed
          {followed.untracked_products ? `, ${followed.untracked_products} more in Portfolio without a Library formula` : ''}</span>
        <span>Cost index, 3 months: <b>{up}</b> up · <b>{down}</b> down{win ? ` (${win})` : ''}</span>
      </p>
      <FollowedProducts team={followed} />
    </>
  );
}

export default function PriceRiseHome() {
  const { activeTeamId } = useAuth();
  const { journey, savePrefs } = useJourney();
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const seenSaved = useRef(false);

  const load = useCallback(() => {
    if (!activeTeamId) return undefined;
    let cancelled = false;
    setError(null);
    api.get('/api/journeys/home/price-rise', { params: { team_id: activeTeamId } })
      .then(({ data: d }) => { if (!cancelled) setData(d); })
      .catch((e) => { if (!cancelled) setError(formatApiError(e)); });
    return () => { cancelled = true; };
  }, [activeTeamId]);
  useEffect(() => load(), [load]);

  // Once the home has loaded, this visit becomes the "last visit" the next
  // one counts from (the server read the previous value for this load). Once
  // per page load: savePrefs changes with every prefs change.
  useEffect(() => {
    if (!data || seenSaved.current) return;
    seenSaved.current = true;
    savePrefs((latest) => ({ home: { ...(latest.home || {}), lastSeenAt: new Date().toISOString() } }));
  }, [data]); // eslint-disable-line react-hooks/exhaustive-deps

  const thr = data ? thresholdText(data.threshold) : null;
  const header = (
    <header className="hm-head">
      <div className="hm-eyebrow"><span className="hm-dot" style={{ '--jc': journey?.color || 'var(--accent2)' }} aria-hidden /> {journey?.name || 'Category management'}</div>
      <h1 className="ca-h1 hm-h1">Category dashboard</h1>
      {data && (
        <p className="hm-meta">
          {data.latest_price_quarter && <span>Prices to {data.latest_price_quarter}</span>}
          <span title={data.threshold.source === 'team_default' ? 'Team setting, changed on the Alerts page by owners and admins.' : undefined}>
            Threshold {thr} above should-cost
          </span>
          <span>EUR</span>
        </p>
      )}
    </header>
  );

  if (error) {
    return (
      <div className="ca-page hm ca-fade-in">
        {header}
        <Panel title="Could not load the category dashboard">
          <p className="hm-empty">{error}</p>
          <button type="button" className="ca-btn ca-btn-ghost ca-btn-sm" onClick={load}>Retry</button>
        </Panel>
      </div>
    );
  }
  if (!data) {
    return (
      <div className="ca-page hm">
        {header}
        <div className="jhp-skeleton" aria-busy="true" aria-label="Loading"><div /><div /><div /></div>
      </div>
    );
  }

  const { counts, totals } = data;
  const stepOf = Object.fromEntries(data.negotiations.map((x) => [x.cost_model_id, x.step_reached]));
  const negotiations = [...data.negotiations].sort((a, b) => (a.negotiation_state === 'agreed') - (b.negotiation_state === 'agreed'));
  const openNeg = data.negotiations.filter((x) => x.negotiation_state !== 'agreed').length;

  return (
    <div className="ca-page hm ca-fade-in">
      {header}
      <GettingStarted />

      {!counts.lines ? <Empty /> : (
        <div className="cd-flow">
          {/* 1. Since the last visit */}
          <SinceStrip since={data.since} thresholdLabel={thr} thresholdIsPct={data.threshold.unit === 'pct'} />

          {/* 2. Headline figures and the two charts */}
          <div className="ix-kpis hm-kpis">
            <KpiTile label={PER_YEAR_LABEL} value={moneyShort(totals.open_per_year, 'EUR')} size="lg"
              sub={n(counts.needs_decision + (counts.within ?? counts.watch), 'open line above should-cost', 'open lines above should-cost')} />
            <KpiTile label={STATUS.above.label} value={moneyShort(totals.needs_decision_per_year, 'EUR')}
              tone={counts.needs_decision ? 'bad' : undefined} sub={n(counts.needs_decision, 'line', 'lines')} />
            <KpiTile label={STATUS.watch.label} value={moneyShort(totals.within_per_year, 'EUR')}
              tone={totals.within_per_year ? 'warn' : undefined}
              sub={n(counts.within ?? counts.watch, 'line', 'lines')} />
            <KpiTile label="In negotiation" value={openNeg} sub={n(counts.agreed, 'line agreed', 'lines agreed')} />
          </div>

          <div className="ix-split hm-charts">
            <Panel title="Savings potential by product" caption={`${PER_YEAR_LABEL} · largest first`}>
              <SavingsByProduct rows={data.savings_by_product} />
            </Panel>
            <Panel title="Price paid vs should-cost" caption="Top lines by savings potential · by quarter">
              <PriceTrend lines={data.trend} />
            </Panel>
          </div>

          {/* 3. Above threshold, then within threshold */}
          <Section id="hm-above" title={STATUS.above.label} count={data.needs_decision.length}
            aside={`Above ${thr} over should-cost · largest savings potential first`}>
            {data.needs_decision.map((l) => (
              <DecisionLine key={l.cost_model_id} line={l} stepReached={stepOf[l.cost_model_id]} />
            ))}
            {data.needs_decision.length === 0 && <p className="hm-empty">No line is above the {thr} threshold.</p>}
          </Section>

          {data.watch.length > 0 && (
            <Section id="hm-within" title={STATUS.watch.label} count={data.watch.length}
              aside={`Above should-cost, under ${thr} · not in negotiation`}>
              <WatchBand lines={data.watch} />
            </Section>
          )}

          {/* 4. Index moves under our products */}
          <IndexMovesPanel rows={data.index_moves || data.moved} window={data.moved_window}
            pastCount={data.since?.index_moves_past_threshold} thresholdLabel={thr}
            currency={data.reporting_currency} />

          {/* 5. Market events on our products; "New" marks those recorded
              since the previous visit the strip counts from. */}
          <MarketEvents teamId={activeTeamId} since={data.since?.from} />

          {/* 6. Outlook */}
          <OutlookPanel outlook={data.outlook} />

          {/* 7. Followed products */}
          <Section id="hm-followed" title="Followed products" count={data.followed?.tracked_count ?? null}
            aside={`Largest 3-month move first${(data.followed?.tracked_count || 0) > (data.followed?.markets?.length || 0) ? ` · ${data.followed.markets.length} of ${data.followed.tracked_count} shown` : ''} · cost index base 100 = Jan 2023`}>
            <Followed followed={data.followed} />
          </Section>

          {/* 8. Negotiations and upcoming dates */}
          <div className="hm-grid">
            <div className="hm-main">
              <Section id="hm-neg" title="Negotiations" count={negotiations.length}>
                {negotiations.map((x) => <NegotiationCard key={x.cost_model_id} n={x} />)}
                {negotiations.length === 0 && <p className="hm-empty">No line is in negotiation, under review or agreed.</p>}
              </Section>
            </div>
            <aside className="hm-rail">
              <Panel title="Upcoming" caption={`Next ${data.coming_up.horizon_days} days · overdue first`}>
                <ComingUp data={data.coming_up} />
              </Panel>
            </aside>
          </div>

          <p className="hm-foot">
            {data.money_definition}
            {counts.fine > 0 && ` ${n(counts.fine, 'line is', 'lines are')} at or below should-cost.`}
          </p>
        </div>
      )}
    </div>
  );
}
