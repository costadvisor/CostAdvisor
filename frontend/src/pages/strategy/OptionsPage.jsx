/* /strategy/options: strategic options across the portfolio (profiles round,
 * Dec 2026, C2). Every started category's levers the team has worked on,
 * on one impact × ease chart coloured by category (chosen levers solid, the
 * rest faded), then a table grouped by category. Each row opens its
 * category's Opportunities tab, where the levers are scored.
 *
 * Data: GET /api/strategy/options?team_id= (one call). Money (spend, savings
 * potential) shows only when the API sends it (costing.view). */
import { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../../AuthContext';
import {
  useApi, PageHeader, Panel, EmptyState, ErrorState, LoadingPage, StatusBadge, fmt,
} from '../../components/intel';
import { BubbleQuadrant } from '../../components/charts';
import { moneyShort, strategyPath } from '../../components/category/jcat';
import { SPEND_LABEL } from '../../utils/currency';
import useUrlState from './useUrlState';
import { LEVER_STATUSES } from './tabs/OppShared';
import { OPTIONS_URL, withRefs } from './optionsShared';
import './options.css';

const NO_FILTERS = { category: '', status: '' };

function ActionsCell({ a }) {
  if (!a.total) return <span className="sx-muted">—</span>;
  return (
    <span>
      {a.open} open
      {a.overdue > 0 && <span className="sx-overdue"> · {a.overdue} overdue</span>}
      {a.total > a.open && <span className="sx-muted"> · {a.total - a.open} done</span>}
    </span>
  );
}

function CategoryHead({ c, money, currency }) {
  const bits = [
    c.owner ? `Owner: ${c.owner.name}` : 'No owner',
    c.status !== 'Active' ? c.status : null,
    money && c.spend != null ? `${SPEND_LABEL}: ${moneyShort(c.spend, currency)}` : null,
    money && c.above_per_year != null ? `Savings potential: ${moneyShort(c.above_per_year, currency)}/yr` : null,
    c.actions_open ? `${fmt.plural(c.actions_open, 'open action')}${c.actions_overdue ? `, ${c.actions_overdue} overdue` : ''}` : null,
  ].filter(Boolean);
  return (
    <div className="sx-cat-head">
      <span className="sx-dot" style={{ background: c.color }} aria-hidden />
      <Link className="sx-cat-name" to={strategyPath(c.slug, 'opportunities')}>{c.name}</Link>
      <span className="sx-cat-meta">{bits.join(' · ')}</span>
      <span className="sx-cat-count">{c.chosen} chosen of {c.listed} worked on · {c.lever_count} in the playbook</span>
    </div>
  );
}

export default function OptionsPage() {
  const { activeTeamId } = useAuth();
  const navigate = useNavigate();
  const { data, error, loading, reload } = useApi(activeTeamId ? OPTIONS_URL : null, { team_id: activeTeamId });
  const [filters, setFilters] = useUrlState(NO_FILTERS, 'o_');
  const [sel, setSel] = useState(null);

  const { cats, levers } = useMemo(() => withRefs(data), [data]);
  const shown = levers.filter((l) => (!filters.category || l.category.slug === filters.category)
    && (!filters.status || l.status === filters.status));
  const shownCats = cats.filter((c) => !filters.category || c.slug === filters.category);
  const plotted = shown.filter((l) => l.plotted);
  const filtering = Object.values(filters).some(Boolean);
  const s = data?.summary;
  const cur = data?.currency || 'EUR';

  const header = (
    <PageHeader
      title="Options across categories"
      subtitle="Levers scored or chosen in every started category, with their status and actions."
      meta={s ? [
        fmt.plural(s.categories, 'category', 'categories'),
        fmt.plural(s.levers, 'lever'),
        `${s.chosen} chosen`,
        s.actions_overdue ? `${s.actions_overdue} actions overdue` : null,
      ].filter(Boolean) : undefined}
      actions={(
        <>
          <Link className="ca-btn ca-btn-ghost ca-btn-sm" to="/strategy">All categories</Link>
        </>
      )}
    />
  );

  if (error) return <div className="ix-page ca-fade-in sx">{header}<ErrorState error={error} onRetry={reload} /></div>;
  if (loading || !data) return <div className="ix-page ca-fade-in sx">{header}<LoadingPage panels={2} /></div>;
  if (!cats.length) {
    return (
      <div className="ix-page ca-fade-in sx">
        {header}
        <EmptyState title="No category started"
          body="Options appear here once a category strategy is started and its levers are scored on the Opportunities tab."
          action={<Link className="ca-btn ca-btn-primary ca-btn-sm" to="/strategy">Go to Strategy</Link>} />
      </div>
    );
  }

  const select = (id) => {
    setSel(id);
    const l = levers.find((x) => x.id === id);
    if (!l) return;
    requestAnimationFrame(() => document.getElementById(`sx-row-${l.ref}`)
      ?.scrollIntoView({ behavior: 'smooth', block: 'center' }));
  };
  const notPlotted = shown.length - plotted.length;

  return (
    <div className="ix-page ca-fade-in sx">
      {header}

      <div className="sx-filters" role="group" aria-label="Filter options">
        <span className="ix-toolbar-label">Filter</span>
        <select className="ix-select" value={filters.category} aria-label="Category"
          onChange={(e) => setFilters((f) => ({ ...f, category: e.target.value }))}>
          <option value="">All categories</option>
          {cats.map((c) => <option key={c.slug} value={c.slug}>{c.name}</option>)}
        </select>
        <select className="ix-select" value={filters.status} aria-label="Status"
          onChange={(e) => setFilters((f) => ({ ...f, status: e.target.value }))}>
          <option value="">All statuses</option>
          {LEVER_STATUSES.map((st) => <option key={st} value={st}>{st}</option>)}
        </select>
        {filtering && (
          <button type="button" className="ix-link ix-small" onClick={() => setFilters(NO_FILTERS)}>Clear</button>
        )}
      </div>

      <Panel title="Impact and ease" caption={`${fmt.plural(plotted.length, 'lever')} plotted · coloured by category`}>
        {plotted.length ? (
          <div className="sx-chart">
            <BubbleQuadrant
              points={plotted.map((l) => ({
                id: l.id, number: l.ref, x: l.ease, y: l.impact, color: l.category.color,
                gemstone: l.gemstone, title: `${l.title} (${l.category.name})`,
              }))}
              size={500}
              selectedId={sel}
              dimIds={plotted.filter((l) => !l.chosen).map((l) => l.id)}
              onSelect={select}
              legend={shownCats.map((c) => ({ label: c.name, color: c.color }))}
              ariaLabel="Impact versus ease of implementation, all categories"
            />
          </div>
        ) : (
          <p className="sx-empty">
            {levers.length
              ? 'No lever with an impact and an ease matches these filters.'
              : 'No lever scored or chosen yet. Levers are scored on each category’s Opportunities tab.'}
          </p>
        )}
        <p className="sx-note">
          Solid: chosen · faded: not chosen · numbers match the table rows · +N: same scores.
          {notPlotted > 0 && ` ${fmt.plural(notPlotted, 'lever')} not plotted (no impact or ease, or does not apply).`}
        </p>
      </Panel>

      <Panel title="Options by category" caption="Largest savings potential first · a row opens the category’s Opportunities" flush>
        <div className="sx-table-wrap">
          <table className="ix-table sx-table">
            <thead>
              <tr>
                <th scope="col" className="sx-col-ref">#</th>
                <th scope="col">Lever</th>
                <th scope="col">Status</th>
                <th scope="col" className="num">Impact</th>
                <th scope="col" className="num">Ease</th>
                <th scope="col">Actions</th>
              </tr>
            </thead>
            {shownCats.map((c) => {
              const rows = shown.filter((l) => l.category.slug === c.slug);
              if (filters.status && !rows.length) return null;
              return (
                <tbody key={c.slug} className="sx-group" style={{ '--cat': c.color }}>
                  <tr className="sx-group-row">
                    <td colSpan={6}><CategoryHead c={c} money={data.money} currency={cur} /></td>
                  </tr>
                  {rows.length ? rows.map((l) => (
                    <tr key={l.id} id={`sx-row-${l.ref}`}
                      className={`is-clickable${l.chosen ? ' is-chosen' : ''}${sel === l.id ? ' is-selected' : ''}`}
                      onClick={() => navigate(strategyPath(c.slug, 'opportunities'))}>
                      <td className="sx-col-ref"><span className="sx-ref" style={{ '--cat': c.color }}>{l.ref}</span></td>
                      <td className="sx-col-lever">
                        <Link to={strategyPath(c.slug, 'opportunities')} onClick={(e) => e.stopPropagation()}>{l.title}</Link>
                        <span className="sx-sub">
                          {[`#${l.number} in ${c.name}`, l.gemstone_name, l.custom ? 'Custom' : null,
                            l.applies === false ? 'Does not apply' : null].filter(Boolean).join(' · ')}
                        </span>
                      </td>
                      <td className="sx-col-status">
                        <StatusBadge status={l.status} size="sm" />
                        {l.chosen && <span className="sx-chosen">Chosen</span>}
                      </td>
                      <td className="num sx-col-impact" data-label="Impact">{l.impact ?? '—'}</td>
                      <td className="num sx-col-ease" data-label="Ease">{l.ease ?? '—'}</td>
                      <td className="sx-col-acts" data-label="Actions"><ActionsCell a={l.actions} /></td>
                    </tr>
                  )) : (
                    <tr className="sx-none">
                      <td colSpan={6}>
                        No lever scored or chosen yet.{' '}
                        <Link to={strategyPath(c.slug, 'opportunities')}>Open the Opportunities</Link>
                      </td>
                    </tr>
                  )}
                </tbody>
              );
            })}
          </table>
        </div>
      </Panel>
    </div>
  );
}
