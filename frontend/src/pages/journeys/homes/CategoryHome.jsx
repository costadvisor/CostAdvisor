/* Portfolio strategy home: "Portfolio overview" (journeys build, Nov 2026;
 * restore round R1; profiles round, Dec 2026). The Category overview, grown
 * into the head of strategy's picture. Top to bottom, charts first:
 *
 *   1. This month: up to five facts (savings potential and its change on the
 *      previous quarter, lines above threshold, the largest index move under
 *      the portfolio, actions overdue, categories not started), each linking
 *      to the page it comes from;
 *   2. headline figures; spend and savings potential by category;
 *   3. Market events on our products (components/home-events/MarketEvents);
 *   4. markets: the Library's largest cost index moves in the families the
 *      team buys, and market reports on the team's product lines;
 *   5. actions by due week with the actions list (Mine / Team); categories
 *      owned; cost index moves; categories not started.
 *
 * A director ("I set the savings target", prefs.home.focus = 'overpay') and
 * this profile get every category in the chart and the whole team's actions
 * first.
 *
 * Data: GET /api/journeys/home/category?team_id= (one call;
 * backend/app/services/journey_home_category.py). */
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../../../AuthContext';
import { useJourney } from '../../../journeys/JourneyContext';
import { useApi, ErrorState, LoadingPanel, KpiTile, Panel } from '../../../components/intel';
import { HBars } from '../../../components/charts';
import GettingStarted from '../../../components/journeys/GettingStarted';
import OverpayRanking from '../../../components/category/OverpayRanking';
import CategoryCard from '../../../components/category/CategoryCard';
import ActionList from '../../../components/category/ActionList';
import MarketMoves from '../../../components/category/MarketMoves';
import { dayLabel, moneyShort, pctSigned, strategyPath } from '../../../components/category/jcat';
import { PER_YEAR_LABEL, SPEND_LABEL } from '../../../utils/currency';
import { LibraryMovesBars, MarketReports } from './MarketParts';
import MarketEvents from '../../../components/home-events/MarketEvents';
import '../../../styles/j-category.css';
import './homes.css';
import './strategy-home.css';

/* Open actions by due week: overdue, then eight calendar weeks (one bar
 * each, so every week stays labelled), then Later and No date as a note. */
function ActionsByWeek({ weeks = [] }) {
  const cols = weeks.filter((w) => w.key === 'overdue' || w.key.startsWith('w'));
  const later = weeks.find((w) => w.key === 'later')?.count || 0;
  const nodate = weeks.find((w) => w.key === 'nodate')?.count || 0;
  const total = weeks.reduce((s, w) => s + w.count, 0);
  if (!total) return <p className="hm-empty">No open actions.</p>;
  const max = Math.max(1, ...cols.map((w) => w.count));
  return (
    <>
      <HBars
        items={cols.map((w) => ({
          key: w.key,
          label: w.key === 'w0' ? `This week · ${dayLabel(w.start)}` : w.key === 'overdue' ? 'Overdue' : `Week of ${w.label}`,
          value: w.count,
          display: w.count ? `${w.count}${w.mine ? ` · ${w.mine} mine` : ''}` : '0',
          color: w.key === 'overdue' ? 'var(--accent2)' : 'var(--accent4)',
        }))}
        max={max}
        labelWidth={130}
        ariaLabel="Open actions by due week"
      />
      {(later > 0 || nodate > 0) && (
        <p className="hm-note">{[later ? `Later: ${later}` : null, nodate ? `No due date: ${nodate}` : null].filter(Boolean).join(' · ')}</p>
      )}
    </>
  );
}

/* This month: each fact the server found, figure first, worded here so the
 * money reads as it does on the tiles below. Each row opens where it lives. */
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const thresholdLabel = (t) => (t?.unit === 'pct' ? `${Number(t.value).toLocaleString('en-US')}%` : `${Number(t?.value).toLocaleString('en-US')} per unit`);

function monthLine(r, cur) {
  switch (r.key) {
    case 'savings': {
      const ch = r.change;
      const since = ch == null ? ''
        : Math.round(ch) === 0 ? ', unchanged on the previous quarter'
          : `, ${ch > 0 ? '+' : ''}${moneyShort(ch, cur)} on the previous quarter`;
      return { figure: `${moneyShort(r.value, cur)}/yr`, text: `savings potential${since}`, go: 'Portfolio' };
    }
    case 'above_threshold':
      return { figure: `${r.count} of ${r.lines}`, text: `priced lines above the ${thresholdLabel(r.threshold)} threshold`, go: 'Portfolio' };
    case 'index_move':
      return {
        figure: pctSigned(r.move_pct),
        text: `${r.name}, ${r.from_quarter} → ${r.to_quarter}: largest index move under the portfolio; drives ${plural(r.lines, 'line', 'lines')}`,
        go: 'Monitor',
      };
    case 'actions_overdue':
      return { figure: `${r.overdue} of ${r.open}`, text: `open ${r.open === 1 ? 'action' : 'actions'} overdue`, go: 'Actions', down: true };
    case 'not_started':
      return {
        figure: String(r.count),
        text: `${r.count === 1 ? 'category' : 'categories'} not started${r.spend > 0 ? `: ${moneyShort(r.spend, cur)} ${SPEND_LABEL}` : ''}`,
        go: 'Strategy',
      };
    default:
      return null;
  }
}

function ThisMonth({ rows = [], currency, today }) {
  const lines = rows.map((r) => ({ r, l: monthLine(r, currency) })).filter((x) => x.l);
  if (!lines.length) return null;
  return (
    <Panel title="This month" caption={today ? `As of ${dayLabel(today, today)}` : null}>
      <ul className="sh-month">
        {lines.map(({ r, l }) => {
          const body = (
            <>
              <span className="sh-month-fig">{l.figure}</span>
              <span className="sh-month-text">{l.text}</span>
              <span className="sh-month-go" aria-hidden>{l.go} {l.down ? '↓' : '→'}</span>
            </>
          );
          return (
            <li key={r.key}>
              {r.to.startsWith('#')
                ? <a className="sh-month-row" href={r.to}>{body}</a>
                : <Link className="sh-month-row" to={r.to}>{body}</Link>}
            </li>
          );
        })}
      </ul>
    </Panel>
  );
}

/* Markets: the Library's largest cost index moves in the families the team
 * buys (chart), and the market reports on the team's product lines. */
function Markets({ markets }) {
  if (!markets) return null;
  const fams = markets.families || [];
  return (
    <div className="ix-split sh-markets">
      <Panel title="Largest cost index moves"
        caption={[markets.movers?.window, 'product lines in Portfolio'].filter(Boolean).join(' · ')}>
        <LibraryMovesBars movers={markets.movers} ourPids={markets.our_pids || {}} n={5} />
        <p className="hm-note">
          Cost index points over three months, base 100 = Jan 2023. Library products with verified producers
          on the product lines the team buys{fams.length ? ` (${fams.map((f) => f.name).join(', ')})` : ''}.
        </p>
      </Panel>
      <Panel title="Market reports" caption="On the team’s product lines">
        <MarketReports team={{ reports: markets.reports || [] }} />
      </Panel>
    </div>
  );
}

function MyCategories({ home }) {
  const cur = home.currency ?? 'EUR';
  const mine = [...home.mine];
  if (!mine.length) {
    const open = [...home.unowned, ...home.overpay.categories.filter((r) => r.adopted && r.owner && !r.mine)].slice(0, 4);
    return (
      <Panel title="Categories owned" caption="None">
        <p className="hm-empty">No category has you as owner. Categories come from the playbooks the team’s products fall into.</p>
        <div className="hm-actions">
          <Link className="ca-btn ca-btn-primary ca-btn-sm" to="/start">Take ownership of a category</Link>
        </div>
        {open.length > 0 && (
          <ul className="hm-list">
            {open.map((c) => (
              <li key={c.slug}>
                <Link to={strategyPath(c.slug)}>{c.name}</Link>
                <span>{moneyShort(c.spend, cur)} · {c.owner ? `Owner: ${c.owner.name}` : 'No owner'}</span>
              </li>
            ))}
          </ul>
        )}
      </Panel>
    );
  }
  return (
    <section className="hm-section" aria-labelledby="hm-mine-h">
      <header className="hm-section-head">
        <h2 id="hm-mine-h" className="hm-h2">Categories owned</h2>
        <span className="hm-count">{mine.length}</span>
      </header>
      <div className={`jcat-cards${mine.length === 1 ? ' is-single' : ''}`}>
        {mine.map((c) => <CategoryCard key={c.slug} c={c} currency={cur} today={home.today} />)}
      </div>
    </section>
  );
}

/* The actions list (Mine / Team), with the due-week chart before it. The
 * section is the "#actions" target of This month. */
function Actions({ home, director, chart }) {
  const [scope, setScope] = useState(director ? 'team' : 'mine');
  const mine = home.actions.filter((a) => a.mine);
  const rows = scope === 'mine' ? mine : home.actions;
  return (
    <section id="actions" className="hm-section sh-actions" aria-labelledby="hm-acts-h">
      <header className="hm-section-head">
        <h2 id="hm-acts-h" className="hm-h2">Actions</h2>
        <span className="hm-section-aside">Open actions, overdue first</span>
        <div className="jcat-seg hm-seg" role="radiogroup" aria-label="Whose actions">
          {[['mine', `Mine · ${mine.length}`], ['team', `Team · ${home.actions.length}`]].map(([id, label]) => (
            <button key={id} type="button" role="radio" aria-checked={scope === id}
              className={`jcat-seg-btn${scope === id ? ' is-on' : ''}`} onClick={() => setScope(id)}>{label}</button>
          ))}
        </div>
      </header>
      <div className={chart ? 'sh-actions-grid' : undefined}>
        {chart}
        <div className="sh-actions-list">
          {rows.length ? (
            <div className="hm-box"><ActionList actions={rows} today={home.today} agenda /></div>
          ) : (
            <p className="hm-empty">No open actions{scope === 'mine' ? ' assigned to me or in categories I own' : ''}.</p>
          )}
        </div>
      </div>
    </section>
  );
}

function NotStarted({ home }) {
  const rows = home.suggested;
  if (!rows.length) return null;
  const cur = home.currency ?? 'EUR';
  return (
    <Panel title="Categories not started" caption="From the team’s products · largest spend first">
      <div className="hm-table-wrap">
        <table className="hm-table">
          <thead>
            <tr>
              <th scope="col">Category</th>
              <th scope="col" className="num">{SPEND_LABEL}</th>
              <th scope="col" className="num">{PER_YEAR_LABEL}</th>
            </tr>
          </thead>
          <tbody>
            {rows.slice(0, 8).map((c) => (
              <tr key={c.slug}>
                <td><Link to={strategyPath(c.slug)}>{c.name}</Link><span className="hm-sub">{c.family}</span></td>
                <td className="num">{moneyShort(c.spend, cur)}</td>
                <td className="num">{moneyShort(c.above_per_year, cur)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Panel>
  );
}

export default function CategoryHome() {
  const { activeTeamId } = useAuth();
  const { prefs, journey, journeyKey } = useJourney();
  const { data: home, error, loading, reload } = useApi(
    activeTeamId ? '/api/journeys/home/category' : null, { team_id: activeTeamId },
  );
  // Portfolio strategy is the team view: every category, the whole team's actions.
  const director = journeyKey === 'strategic_view' || (prefs?.home?.focus || home?.focus) === 'overpay';

  const head = (
    <header className="hm-head">
      <div className="hm-eyebrow">
        <span className="hm-dot" style={{ '--jc': journey?.color || 'var(--accent4)' }} aria-hidden /> {journey?.name || 'Portfolio strategy'}{director ? ' · Team view' : ''}
      </div>
      <h1 className="ca-h1 hm-h1">Portfolio overview</h1>
      {home && <p className="hm-meta"><span>Last 4 quarters with a volume</span><span>{home.currency ?? 'EUR'}</span></p>}
    </header>
  );

  if (error) {
    return <div className="ca-page hm ca-fade-in">{head}<ErrorState error={error} onRetry={reload} /></div>;
  }
  if (loading || !home) {
    return (
      <div className="ca-page hm ca-fade-in">
        {head}
        <div className="ix-stack"><LoadingPanel lines={3} /><LoadingPanel lines={5} /></div>
      </div>
    );
  }

  // A team with no prices yet has no reporting currency: euros, never "$0".
  const cur = home.currency ?? 'EUR';
  const tot = home.overpay.total || {};
  const cats = home.overpay.categories || [];
  const overdue = home.actions.filter((a) => a.overdue).length;

  // A team with no category, no spend and no action: one empty state, not a
  // page of zero tiles and empty panels.
  if (!cats.length && !(tot.spend > 0) && !home.actions.length && !home.mine.length) {
    return (
      <div className="ca-page hm ca-fade-in">
        {head}
        <GettingStarted />
        <Panel title="No categories yet">
          <p className="hm-empty">
            Categories come from the playbooks of the team’s products. Spend and savings potential appear once
            products have prices and volumes.
          </p>
          <div className="hm-actions">
            <Link className="ca-btn ca-btn-primary ca-btn-sm" to="/start">Take ownership of a category</Link>
          </div>
        </Panel>
      </div>
    );
  }

  const ranking = (
    <Panel key="rank" title="Spend and savings potential by category"
      caption={`${cats.length} ${cats.length === 1 ? 'category' : 'categories'} · ranked by savings potential`}>
      <OverpayRanking data={home.overpay} currency={cur} size={director ? 'large' : 'compact'} />
    </Panel>
  );
  const weeks = (
    <Panel key="weeks" title="Actions by due week" caption={`${home.actions.length} open · team`}>
      <ActionsByWeek weeks={home.actions_by_week} />
    </Panel>
  );

  return (
    <div className="ca-page hm sh ca-fade-in">
      {head}
      <GettingStarted />

      <div className="sh-stack">
        <ThisMonth rows={home.this_month} currency={cur} today={home.today} />

        <div className="ix-kpis hm-kpis">
          <KpiTile label={SPEND_LABEL} value={moneyShort(tot.spend, cur)} size="lg"
            sub={`${cats.filter((c) => c.spend > 0).length} categories with spend`} />
          <KpiTile label={PER_YEAR_LABEL} value={moneyShort(tot.above_per_year, cur)} size="lg"
            tone={tot.above_per_year > 0 ? 'bad' : undefined}
            sub={tot.gap_pct != null ? `${pctSigned(tot.gap_pct)} of spend` : null} />
          <KpiTile label="Categories started" value={`${home.overpay.started} of ${cats.length}`}
            sub={home.overpay.uncovered?.above_per_year > 0 ? `${moneyShort(home.overpay.uncovered.above_per_year, cur)} savings potential outside them` : null} />
          <KpiTile label="Open actions" value={home.actions.length} tone={overdue ? 'bad' : undefined}
            sub={overdue ? `${overdue} overdue` : 'None overdue'} />
        </div>

        {ranking}

        {/* Market events on our products (radar signals), between the
            portfolio and its markets. */}
        <MarketEvents teamId={activeTeamId} />

        <Markets markets={home.markets} />

        {director ? (
          <>
            <Actions home={home} director chart={weeks} />
            <MyCategories home={home} />
          </>
        ) : (
          <>
            <MyCategories home={home} />
            <Actions home={home} chart={weeks} />
          </>
        )}
        <div className="ix-split hm-bottom">
          <Panel title="Cost index moves" caption={home.mine.length ? 'Products in owned categories' : 'Products in started categories'}>
            <MarketMoves rows={home.market} currency={cur} />
          </Panel>
          <NotStarted home={home} />
        </div>
      </div>
    </div>
  );
}
