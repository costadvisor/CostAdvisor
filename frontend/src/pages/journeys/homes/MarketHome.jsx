/* J3 home: Market overview (journeys build, Nov 2026; restore round R1).
 *
 * Data: GET /api/journeys/home/market[?team_id=] (services/journey_home_market.py).
 * A working dashboard, charts first. With a team: headline figures; index
 * moves in the team's cost models (chart); the Library's largest cost index
 * moves (chart); each followed product's cost index over 12 months (trend
 * lines in a table); actions assigned to the person; producers not yet
 * suppliers; market reports on the team's product lines. Without a team: the
 * Library's figures, its largest moves and the families. The search box in
 * the header opens a product's Library page. One layout (the earlier design
 * versions are retired). */
import { Link } from 'react-router-dom';
import { useAuth } from '../../../AuthContext';
import { useJourney } from '../../../journeys/JourneyContext';
import GettingStarted from '../../../components/journeys/GettingStarted';
import { ErrorState, KpiTile, LoadingPanel, Panel, fmt, useApi } from '../../../components/intel';
import ChemicalSearch from '../../../components/market/ChemicalSearch';
import FamilyMap from '../../../components/market/FamilyMap';
import ActionList from '../../../components/category/ActionList';
import { moneyShort } from '../../../utils/format';
import {
  FollowedProducts, IndexMovesBars, LibraryMovesBars, MarketReports, ProducersNotSuppliers,
} from './MarketParts';
import '../../../styles/j-category.css';
import '../../../styles/j-market.css';
import './homes.css';

function TeamView({ data, library }) {
  const team = data.team;
  const markets = team.markets || [];
  const moves = team.index_moves || [];
  const up = markets.filter((m) => m.market?.move_3m_dir === 'up').length;
  const down = markets.filter((m) => m.market?.move_3m_dir === 'down').length;
  const withYear = moves.filter((r) => r.per_year != null);
  const net = withYear.reduce((s, r) => s + r.per_year, 0);
  const cur = moves[0]?.currency || 'EUR';
  const canCost = !!team.can?.['costing.view'];

  return (
    <>
      <div className="ix-kpis hm-kpis">
        <KpiTile label="Products followed" value={fmt.num(team.tracked_count || 0)} size="lg"
          sub={team.untracked_products ? `${team.untracked_products} more in Portfolio without a Library formula` : 'Portfolio products with a Library formula'} />
        <KpiTile label="Cost index, 3 months" value={`${up} up · ${down} down`}
          sub={library.movers?.window || library.data_month_label} />
        {canCost && (
          <KpiTile label="Index moves on should-cost" value={withYear.length ? `${moneyShort(net, cur, { signed: true })}/yr` : '—'}
            tone={withYear.length ? (net > 0 ? 'bad' : 'good') : undefined}
            sub={!moves[0] ? 'Last two quarters with data' : withYear.length ? `${moves[0].from} → ${moves[0].to}, at last four quarters’ volume` : 'No volume on record'} />
        )}
        <KpiTile label="Producers not yet suppliers" value={fmt.num((team.makers_to_know || []).length)}
          sub="Making followed products in our regions" />
      </div>

      <div className="ix-split hm-charts">
        {canCost && (
          <Panel title="Index moves in our cost models" caption={moves[0] ? `${moves[0].from} → ${moves[0].to}` : 'Last two quarters with data'}>
            <IndexMovesBars rows={moves} />
            {moves.length > 0 && <p className="hm-note">% change of each index; under it, the lines it drives and the effect on their should-cost at the last four quarters’ volume.</p>}
          </Panel>
        )}
        <Panel title="Largest cost index moves" caption={`${library.movers?.window || library.data_month_label} · Library, verified producers`}>
          <LibraryMovesBars movers={library.movers} ourPids={team.our_pids || {}} n={canCost ? 4 : 5} />
          <p className="hm-note">Cost index points over three months, base 100 = Jan 2023.</p>
        </Panel>
      </div>

      <div className="hm-stack">
        {data.my_actions?.length > 0 && (
          <Panel title="My actions" caption={`${data.my_actions.length} open · from Actions Management`}>
            <ActionList actions={data.my_actions} today={data.today} limit={5} />
          </Panel>
        )}
        <section className="hm-section" aria-labelledby="hm-followed-h">
          <header className="hm-section-head">
            <h2 id="hm-followed-h" className="hm-h2">Followed products</h2>
            <span className="hm-count">{team.tracked_count || markets.length}</span>
            <span className="hm-section-aside">
              Largest 3-month move first{(team.tracked_count || 0) > markets.length ? ` · ${markets.length} of ${team.tracked_count} shown` : ''} · cost index base 100 = Jan 2023
            </span>
          </header>
          <FollowedProducts team={team} />
        </section>
        <div className="ix-split hm-bottom">
          <Panel title="Producers not yet suppliers" caption="Make followed products in our purchasing regions">
            <ProducersNotSuppliers team={team} />
          </Panel>
          <Panel title="Market reports" caption="On the product lines of followed products">
            <MarketReports team={team} />
          </Panel>
        </div>
      </div>
    </>
  );
}

function LibraryView({ library, activeTeamId }) {
  const c = library.counts || {};
  return (
    <>
      <div className="ix-kpis hm-kpis">
        <KpiTile label="Products in the Library" value={fmt.num(c.listed)} size="lg" sub={`${c.families} families`} />
        <KpiTile label="With verified producers" value={fmt.num(c.verified)} />
        <KpiTile label="Data to" value={library.data_month_label || '—'} sub="Updated with each content release" />
      </div>
      <div className="ix-split hm-charts">
        <Panel title="Largest cost index moves" caption={`${library.movers?.window || library.data_month_label} · verified producers`}>
          <LibraryMovesBars movers={library.movers} n={6} />
          <p className="hm-note">Cost index points over three months, base 100 = Jan 2023.</p>
        </Panel>
        <Panel title="Families" caption={<Link to="/intelligence/products">All products</Link>}>
          <FamilyMap families={library.families} layout="list" />
        </Panel>
      </div>
      {!activeTeamId && (
        <p className="hm-foot">
          Products added to Portfolio from their Library page show here with their cost index, price gap and index moves.
        </p>
      )}
    </>
  );
}

export default function MarketHome() {
  const { activeTeamId } = useAuth();
  const { journey } = useJourney();
  const { data, error, loading, reload } = useApi('/api/journeys/home/market', { team_id: activeTeamId || undefined });
  const library = data?.library;
  const team = data?.team;

  return (
    <div className="ca-page ca-fade-in hm">
      <header className="hm-head hm-head-row">
        <div>
          <div className="hm-eyebrow"><span className="hm-dot" style={{ '--jc': journey?.color || 'var(--accent)' }} aria-hidden /> {journey?.name || 'New sourcing'}</div>
          <h1 className="ca-h1 hm-h1">Market overview</h1>
          {library && (
            <p className="hm-meta">
              <span>{fmt.num(library.counts?.listed)} products</span>
              <span>Data to {library.data_month_label}</span>
              {team?.name && <span>{team.name}</span>}
            </p>
          )}
        </div>
        <div className="hm-head-search">
          <ChemicalSearch ourPids={team?.our_pids || {}} size="sm" placeholder="Search products by name, CAS number or producer" />
        </div>
      </header>
      <GettingStarted />

      {error && !data && <ErrorState error={error} onRetry={reload} title="Could not load the market overview" />}
      {loading && !data && <div className="ix-split"><LoadingPanel lines={6} /><LoadingPanel lines={6} /></div>}

      {library && (team ? <TeamView data={data} library={library} /> : <LibraryView library={library} activeTeamId={activeTeamId} />)}
    </div>
  );
}
