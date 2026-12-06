/* New sourcing home (profiles round, Dec 2026): "Sourcing".
 *
 * Data: GET /api/journeys/home/market[?team_id=] (services/journey_home_market.py),
 * the Market overview's route, which also carries this home's blocks:
 * `recent` (the person's recent Library lookups, from prefs.home.recent,
 * written by the Library product page) and `team.single_source` /
 * `team.supplier_spread`.
 *
 * Top to bottom:
 *   1. "What do you need to buy?": the Library product search.
 *   2. Products looked up recently: cost index over three months, the regions
 *      with a verified maker and a few names, "In Portfolio", Producers.
 *   3. Alternatives for what we buy: spend by number of suppliers, the
 *      single-source products with verified alternatives in their region, and
 *      producers not yet suppliers (Market overview's panel).
 *   4. Market: the Library's largest cost index moves and market reports on
 *      our product lines (Market overview's panels).
 * Without a team: the search, recent lookups, the Library figures, largest
 * moves and families (Market overview's no-team view).
 *
 * Makers are named, never counted (the Library's house rule). Sourcing
 * requests, qualification and documents come later (Phase B). */
import { Link } from 'react-router-dom';
import { useAuth } from '../../../AuthContext';
import { useJourney } from '../../../journeys/JourneyContext';
import GettingStarted from '../../../components/journeys/GettingStarted';
import { ErrorState, KpiTile, LoadingPanel, Panel, REGION_LABELS, SupplyBadge, fmt, useApi } from '../../../components/intel';
import { HBars, Sparkline } from '../../../components/charts';
import ChemicalSearch from '../../../components/market/ChemicalSearch';
import FamilyMap from '../../../components/market/FamilyMap';
import { ARROW, chemicalHref, moveTone, portfolioHref, pts } from '../../../components/market/marketUtil';
import { producersHref } from '../../../components/product/nextStep';
import { moneyShort } from '../../../utils/format';
import { LibraryMovesBars, MarketReports, ProducersNotSuppliers } from './MarketParts';
import '../../../styles/j-category.css';
import '../../../styles/j-market.css';
import './homes.css';
import './sourcing-home.css';

const TONE_CLS = { up: 'hm-tone-bad', down: 'hm-tone-good', flat: '' };
const BUCKET_COLOR = { one: 'var(--accent3)', two: 'var(--accent4)', three_plus: 'var(--accent)' };
const regionName = (r) => REGION_LABELS[r] || r;

/* Maker names, "region not stated" on hover for the ones the source is unsure of. */
function Names({ names }) {
  return names.map((m, i) => (
    <span key={m.name} title={m.region_uncertain ? `${m.name}: region not stated` : m.name}>
      {i > 0 && ', '}{m.name}{m.ours && <span className="sh-ours"> (our supplier)</span>}
    </span>
  ));
}

/* ── Products looked up recently ─────────────────────────────────────────── */

function RecentCard({ c }) {
  const mk = c.market;
  const tone = moveTone(mk?.move_3m);
  const regions = c.verified_regions || [];
  return (
    <li className="sh-card">
      <div className="sh-card-head">
        <Link className="sh-card-name" to={chemicalHref(c.pid, { region: c.region })}>{c.name}</Link>
        {c.in_portfolio && <span className="jm-buy-badge" title="In this team's Portfolio">In Portfolio</span>}
      </div>
      <div className="sh-card-where">{[c.family, c.line].filter(Boolean).join(' › ') || c.pid}</div>

      <div className="sh-card-index">
        <div className="sh-card-spark">
          {mk?.spark?.length > 1
            ? <Sparkline data={mk.spark} width={132} height={34} baseline={100}
                label={`${c.name}: cost index ${mk.spark_from} to ${mk.spark_to}`} />
            : <span className="hm-muted">No cost index</span>}
        </div>
        {mk && (
          <dl className="sh-card-fig">
            <dt>Cost index, 3 months · {c.region}</dt>
            <dd className={TONE_CLS[tone]}>
              <span aria-hidden>{ARROW[tone]}</span> {mk.move_3m != null ? pts(mk.move_3m) : '—'}
              <span className="sh-card-now">Index {fmt.index(mk.index_now)}</span>
            </dd>
          </dl>
        )}
      </div>

      <div className="sh-card-makers">
        {c.status && <div className="sh-card-status"><SupplyBadge status={c.status} size="sm" /></div>}
        <div className="sh-regions" aria-label="Regions with a verified producer">
          <span className="sh-card-label">Verified in</span>
          {regions.map((r) => (
            <span key={r} className={`sh-region${r === c.region ? ' on' : ''}`} title={regionName(r)}>{r}</span>
          ))}
          {c.verified_region_unstated && <span className="sh-region muted">Region not stated</span>}
          {!regions.length && !c.verified_region_unstated && <span className="sh-card-none">No region found yet</span>}
        </div>
        <div className="sh-card-names">
          {c.makers_here?.length > 0
            ? <>{c.region ? `In ${c.region}: ` : ''}<Names names={c.makers_here} /></>
            : <span className="hm-muted">No verified producer found yet{c.region ? ` in ${c.region}` : ''}</span>}
        </div>
      </div>

      <div className="sh-card-foot">
        <Link className="sh-link" to={producersHref(c.pid, c.region)}>Producers</Link>
      </div>
    </li>
  );
}

function RecentLookups({ cards }) {
  return (
    <section className="hm-section sh-section" aria-labelledby="sh-recent-h">
      <header className="hm-section-head">
        <h2 id="sh-recent-h" className="hm-h2">Products looked up recently</h2>
        {cards.length > 0 && <span className="hm-section-aside">Newest first · cost index base 100 = Jan 2023</span>}
      </header>
      {cards.length > 0 ? (
        <ul className="sh-recent">
          {cards.map((c) => <RecentCard key={c.pid} c={c} />)}
        </ul>
      ) : (
        <p className="hm-empty sh-empty-line">No product looked up yet. Search above by name, CAS number or producer.</p>
      )}
    </section>
  );
}

/* ── Alternatives for what we buy ────────────────────────────────────────── */

function SpreadBars({ spread, currency }) {
  const withSpend = currency != null;
  const total = spread.reduce((s, b) => s + (withSpend ? (b.spend || 0) : b.products), 0);
  if (!spread.some((b) => b.products)) {
    return <p className="hm-empty">No product in Portfolio has a supplier yet.</p>;
  }
  return (
    <HBars
      items={spread.map((b) => {
        const v = withSpend ? (b.spend || 0) : b.products;
        return {
          key: b.key,
          label: b.label,
          sub: [fmt.plural(b.products, 'product'), withSpend && total ? `${Math.round((v / total) * 100)}% of spend` : null]
            .filter(Boolean).join(' · '),
          value: v,
          display: withSpend ? moneyShort(b.spend, currency) : fmt.plural(b.products, 'product'),
          color: BUCKET_COLOR[b.key],
        };
      })}
      labelWidth={150}
      ariaLabel={withSpend ? 'Spend by number of suppliers per product' : 'Products by number of suppliers'}
    />
  );
}

function Alternatives({ row }) {
  if (row.alternatives == null) return <span className="hm-muted">No Library product</span>;
  if (row.alternatives.length) {
    return (
      <>
        <span className="sh-alt-names"><Names names={row.alternatives} /></span>
        <Link className="sh-link" to={producersHref(row.pid, row.region)}>Producers</Link>
      </>
    );
  }
  const elsewhere = row.alternatives_elsewhere || [];
  return (
    <>
      <span className="hm-muted">None found yet in {row.region || 'this region'}</span>
      {elsewhere.length > 0 && (
        <span className="hm-sub">Verified in {elsewhere.join(', ')}</span>
      )}
      <Link className="sh-link" to={producersHref(row.pid, elsewhere.length ? null : row.region)}>Producers</Link>
    </>
  );
}

function SingleSource({ rows, currency }) {
  if (!rows.length) {
    return <p className="hm-empty">Every product in Portfolio with a supplier is bought from two or more.</p>;
  }
  return (
    <div className="hm-table-wrap sh-table-wrap">
      <table className="hm-table sh-single">
        <thead>
          <tr>
            <th scope="col">Product</th>
            <th scope="col">Supplier</th>
            {currency && <th scope="col" className="num">Spend (last 4 quarters)</th>}
            <th scope="col">Verified alternatives</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.product_id}>
              <td>
                <Link to={portfolioHref(r.cost_model_id)}>{r.name}</Link>
                <span className="hm-sub">{[r.region, r.line_count > 1 ? `${r.line_count} supply lines` : null].filter(Boolean).join(' · ')}</span>
              </td>
              <td>{r.supplier || '—'}</td>
              {currency && <td className="num">{r.spend != null ? moneyShort(r.spend, r.currency || currency) : '—'}</td>}
              <td className="sh-col-alt"><Alternatives row={r} /></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function AlternativesSection({ team }) {
  const spread = team.supplier_spread || [];
  const single = team.single_source || [];
  const currency = team.spend_currency;
  const withSupplier = spread.reduce((s, b) => s + b.products, 0);
  const one = spread.find((b) => b.key === 'one');
  const totalSpend = spread.reduce((s, b) => s + (b.spend || 0), 0);
  return (
    <section className="hm-section sh-section" aria-labelledby="sh-alt-h">
      <header className="hm-section-head">
        <h2 id="sh-alt-h" className="hm-h2">Alternatives for what we buy</h2>
      </header>
      <div className="ix-kpis hm-kpis">
        <KpiTile label="Single-source products" value={fmt.num(single.length)} size="lg"
          sub={`Of ${fmt.plural(withSupplier, 'product')} in Portfolio with a supplier`} />
        {currency && (
          <KpiTile label="Spend on single-source products" value={moneyShort(one?.spend || 0, currency)}
            sub={totalSpend ? `Spend (last 4 quarters) · ${Math.round(((one?.spend || 0) / totalSpend) * 100)}% of the total` : 'Spend (last 4 quarters)'} />
        )}
        <KpiTile label="Producers not yet suppliers" value={fmt.num((team.makers_to_know || []).length)}
          sub="Making followed products in our regions" />
      </div>
      <div className="sh-alt-grid">
        <Panel title="Suppliers per product" caption={currency ? 'Spend (last 4 quarters)' : 'Portfolio products'}>
          <SpreadBars spread={spread} currency={currency} />
          <div className="sh-subhead">
            <h3 className="sh-h3">Single-source products</h3>
            <span className="hm-section-aside">Bought from one supplier · verified producers in the same region, other than the supplier</span>
          </div>
          <SingleSource rows={single} currency={currency} />
        </Panel>
        <Panel title="Producers not yet suppliers" caption="Make followed products in our purchasing regions">
          <ProducersNotSuppliers team={team} />
        </Panel>
      </div>
    </section>
  );
}

/* ── Market ──────────────────────────────────────────────────────────────── */

function MarketSection({ team, library }) {
  return (
    <section className="hm-section sh-section" aria-labelledby="sh-market-h">
      <header className="hm-section-head">
        <h2 id="sh-market-h" className="hm-h2">Market</h2>
      </header>
      <div className="ix-split hm-charts sh-market">
        <Panel title="Largest cost index moves" caption={`${library.movers?.window || library.data_month_label} · Library, verified producers`}>
          <LibraryMovesBars movers={library.movers} ourPids={team.our_pids || {}} n={4} />
          <p className="hm-note">Cost index points over three months, base 100 = Jan 2023.</p>
        </Panel>
        <Panel title="Market reports" caption="On the product lines of followed products">
          <MarketReports team={team} />
        </Panel>
      </div>
    </section>
  );
}

/* ── Without a team: the Library ─────────────────────────────────────────── */

function LibraryView({ library }) {
  const c = library.counts || {};
  return (
    <section className="hm-section sh-section" aria-labelledby="sh-lib-h">
      <header className="hm-section-head">
        <h2 id="sh-lib-h" className="hm-h2">Library</h2>
      </header>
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
      <p className="hm-foot">
        Products added to Portfolio from their Library page show here with their suppliers and alternative producers.
      </p>
    </section>
  );
}

export default function SourcingHome() {
  const { activeTeamId } = useAuth();
  const { journey } = useJourney();
  const { data, error, loading, reload } = useApi('/api/journeys/home/market', { team_id: activeTeamId || undefined });
  const library = data?.library;
  const team = data?.team;

  return (
    <div className="ca-page ca-fade-in hm sh">
      <header className="hm-head">
        <div className="hm-eyebrow"><span className="hm-dot" style={{ '--jc': journey?.color || 'var(--accent)' }} aria-hidden /> {journey?.name || 'New sourcing'}</div>
        <h1 className="ca-h1 hm-h1">Sourcing</h1>
        {library && (
          <p className="hm-meta">
            <span>{fmt.num(library.counts?.listed)} products in the Library</span>
            <span>Data to {library.data_month_label}</span>
            {team?.name && <span>{team.name}</span>}
          </p>
        )}
      </header>

      <section className="sh-find" aria-labelledby="sh-find-h" style={{ '--jc': journey?.color || 'var(--accent)' }}>
        <h2 id="sh-find-h" className="sh-find-h">What do you need to buy?</h2>
        <ChemicalSearch ourPids={team?.our_pids || {}} size="lg" placeholder="Search by name, CAS number or producer" />
      </section>

      <GettingStarted />

      {error && !data && <ErrorState error={error} onRetry={reload} title="Could not load the sourcing home" />}
      {loading && !data && <div className="ix-split"><LoadingPanel lines={6} /><LoadingPanel lines={6} /></div>}

      {library && (
        <div className="sh-stack">
          <RecentLookups cards={data.recent || []} />
          {team ? (
            <>
              <AlternativesSection team={team} />
              <MarketSection team={team} library={library} />
            </>
          ) : (
            <LibraryView library={library} />
          )}
        </div>
      )}
    </div>
  );
}
