/* /watchlist: the companies the team follows (profiles round, Phase C1; More ›
 * Watchlist). Competitors, startups, Library producers and others, each with
 * its own dated events.
 *
 *   1. events by type over the last 12 months (chart);
 *   2. Companies (grouped by kind, each with its latest event) or Feed (every
 *      event newest first, with the radar signals on the team suppliers they
 *      are, labelled as such);
 *   3. Follow a company: a Library producer or a company by name;
 *   4. ?company=<id> opens one company: its events, "Record an event".
 *
 * GET /api/watchlist and /api/watchlist/feed. */
import { useCallback, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useAuth } from '../../AuthContext';
import { ErrorState, LoadingPanel, Panel, supplierHref, useApi } from '../../components/intel';
import { HBars } from '../../components/charts';
import { Chip } from '../../components/ui';
import { date, plural } from '../../utils/format';
import AddCompany from './AddCompany';
import CompanyPanel from './CompanyPanel';
import { EVENT_TONE, KIND_GROUP, hostOf, useVocab, webHref } from './watchlistUtil';
import './watchlist.css';

function EventsByType({ feed }) {
  const rows = (feed?.by_type_12m || []).filter((t) => t.count > 0);
  return (
    <Panel title="Events by type" caption={feed ? `Last 12 months · since ${date(feed.since)}` : 'Last 12 months'}>
      {rows.length ? (
        <HBars items={rows.map((t) => ({ key: t.code, label: t.label, value: t.count }))}
          formatValue={(v) => String(v)} labelWidth={150} ariaLabel="Events by type, last 12 months" />
      ) : (
        <p className="wl-empty">No event recorded in the last 12 months.</p>
      )}
    </Panel>
  );
}

const MADE_SHOWN = 4;

function CompanyRow({ c, onOpen }) {
  const e = c.latest_event;
  const facts = [
    c.counts.events ? plural(c.counts.events, 'event') : null,
    c.counts.radar_signals ? plural(c.counts.radar_signals, 'radar signal') : null,
  ].filter(Boolean).join(' · ');
  const made = c.products || [];
  return (
    <li className="wl-co">
      <div className="wl-co-main">
        <div className="wl-co-title">
          <button type="button" className="wl-co-name" onClick={() => onOpen(c.id)}>{c.name}</button>
          {(c.suppliers || []).length > 0 && <span className="wl-tag">Our supplier</span>}
          {c.producer_id && <Link className="wl-co-lib" to={supplierHref(c.producer_id)}>Library page</Link>}
        </div>
        {made.length > 0 && (
          <p className="wl-co-sub">
            Makes {plural(made.length, 'product')} the team buys: {made.slice(0, MADE_SHOWN).map((p) => p.name).join(', ')}
            {made.length > MADE_SHOWN ? `, +${made.length - MADE_SHOWN} more` : ''}
          </p>
        )}
      </div>
      <div className="wl-co-latest">
        {e ? (
          <>
            <span className="wl-co-latest-head">
              <span className="wl-tl-date">{date(e.event_date)}</span>
              <Chip size="sm" tone={EVENT_TONE[e.event_type] || 'neutral'}>{e.type_label}</Chip>
            </span>
            <span className="wl-co-headline">{e.headline}</span>
          </>
        ) : <span className="wl-muted">No event recorded</span>}
      </div>
      <div className="wl-co-facts wl-muted">{facts}</div>
    </li>
  );
}

function Companies({ companies, vocab, onOpen }) {
  const groups = (vocab?.kinds || Object.keys(KIND_GROUP).map((code) => ({ code })))
    .map((k) => ({ code: k.code, rows: companies.filter((c) => c.kind === k.code) }))
    .filter((g) => g.rows.length);
  return (
    <div className="wl-groups">
      {groups.map((g) => (
        <section key={g.code} className="wl-group" aria-labelledby={`wl-g-${g.code}`}>
          <header className="wl-group-head">
            <h2 id={`wl-g-${g.code}`} className="wl-h2">{KIND_GROUP[g.code] || g.code}</h2>
            <span className="wl-count">{g.rows.length}</span>
          </header>
          <ul className="wl-cos">
            {g.rows.map((c) => <CompanyRow key={c.id} c={c} onOpen={onOpen} />)}
          </ul>
        </section>
      ))}
    </div>
  );
}

function Feed({ feed, onOpen }) {
  const items = feed?.items || [];
  if (!items.length) return <p className="wl-empty wl-empty-box">No event recorded yet. Open a company and record its first event.</p>;
  return (
    <ol className="wl-feed">
      {items.map((it) => {
        const href = webHref(it.source_url);
        return (
          <li key={`${it.source}-${it.id}`} className={`wl-feed-item${it.source === 'radar' ? ' is-radar' : ''}`}>
            <span className="wl-feed-date">{date(it.event_date)}</span>
            <div className="wl-feed-main">
              <div className="wl-feed-head">
                <button type="button" className="wl-co-name" onClick={() => onOpen(it.company_id)}>{it.company_name}</button>
                {it.source === 'radar' && <span className="wl-tag">{it.source_label}</span>}
                <Chip size="sm" variant={it.source === 'radar' ? 'outline' : 'soft'}
                  tone={it.source === 'radar' ? 'neutral' : (EVENT_TONE[it.event_type] || 'neutral')}>{it.type_label}</Chip>
              </div>
              <p className="wl-feed-headline">{it.headline}</p>
              {(href || it.supplier) && (
                <p className="wl-feed-foot">
                  {it.supplier && <span className="wl-muted">On supplier {it.supplier.name}</span>}
                  {href && <a href={href} target="_blank" rel="noopener noreferrer">{hostOf(href)}</a>}
                </p>
              )}
            </div>
          </li>
        );
      })}
    </ol>
  );
}

export default function WatchlistPage() {
  const { activeTeamId } = useAuth();
  const vocab = useVocab();
  const [params, setParams] = useSearchParams();
  const view = params.get('view') === 'feed' ? 'feed' : 'companies';
  const openId = params.get('company');
  const [adding, setAdding] = useState(false);

  const list = useApi(activeTeamId ? '/api/watchlist' : null, { team_id: activeTeamId }, { keepPrevious: true });
  const feedApi = useApi(activeTeamId ? '/api/watchlist/feed' : null, { team_id: activeTeamId }, { keepPrevious: true });
  const companies = useMemo(() => list.data?.companies || [], [list.data]);
  const canEdit = !!list.data?.rights?.edit;
  const followedProducers = useMemo(() => new Set(companies.map((c) => c.producer_id).filter(Boolean)), [companies]);
  const reloadList = list.reload;
  const reloadFeed = feedApi.reload;

  const setParam = useCallback((k, v) => {
    setParams((prev) => {
      const q = new URLSearchParams(prev);
      if (v) q.set(k, v); else q.delete(k);
      return q;
    }, { replace: k === 'view' });
  }, [setParams]);
  const open = useCallback((id) => setParam('company', id), [setParam]);
  const close = useCallback(() => setParam('company', null), [setParam]);
  const refresh = useCallback(() => { reloadList(); reloadFeed(); }, [reloadList, reloadFeed]);

  const onAdded = (company) => {
    setAdding(false);
    refresh();
    open(company.id);
  };

  const recent = (feedApi.data?.by_type_12m || []).reduce((s, t) => s + t.count, 0);

  return (
    <div className="ca-page ca-fade-in wl-page">
      <header className="wl-head">
        <div className="wl-head-main">
          <h1 className="ca-h1 wl-h1">Watchlist</h1>
          {list.data && (
            <p className="wl-meta">
              <span>{plural(companies.length, 'company', 'companies')} followed</span>
              <span>{plural(recent, 'event')} in the last 12 months</span>
            </p>
          )}
        </div>
        {canEdit && !adding && (
          <button type="button" className="ca-btn ca-btn-primary" onClick={() => setAdding(true)}>Follow a company</button>
        )}
      </header>

      {adding && (
        <AddCompany teamId={activeTeamId} vocab={vocab} followedProducers={followedProducers}
          onAdded={onAdded} onClose={() => setAdding(false)} />
      )}

      {list.error && !list.data && <ErrorState error={list.error} onRetry={list.reload} title="Could not load the watchlist" />}
      {list.loading && !list.data && <LoadingPanel lines={5} />}

      {list.data && (companies.length === 0 ? (
        <p className="wl-empty wl-empty-box">
          No company followed yet. Follow a Library producer, a competitor or a startup
          {canEdit ? ' with “Follow a company”' : ''}.
        </p>
      ) : (
        <div className="wl-stack">
          <EventsByType feed={feedApi.data} />
          <div className="wl-seg wl-view" role="tablist" aria-label="View">
            {[['companies', `Companies · ${companies.length}`], ['feed', 'Feed']].map(([k, label]) => (
              <button key={k} type="button" role="tab" aria-selected={view === k}
                className={`wl-seg-btn${view === k ? ' is-on' : ''}`}
                onClick={() => setParam('view', k === 'feed' ? 'feed' : null)}>{label}</button>
            ))}
          </div>
          {view === 'companies'
            ? <Companies companies={companies} vocab={vocab} onOpen={open} />
            : <Feed feed={feedApi.data} onOpen={open} />}
        </div>
      ))}

      {openId && activeTeamId && (
        <CompanyPanel companyId={openId} teamId={activeTeamId} vocab={vocab} canEdit={canEdit}
          onClose={close} onChanged={refresh} />
      )}
    </div>
  );
}
