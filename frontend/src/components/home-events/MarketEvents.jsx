/* Market events on our products (profiles round, Phase A).
 *
 * One call: GET /api/journeys/home/events?team_id=&since=
 * (backend/app/services/market_events.py). Radar market signals the team may
 * see, live and dated in the last 120 days, newest first. Each item carries
 * the team's supply lines it touches (the radar's own matching rule) and one
 * next step: a line above threshold opens its negotiation brief, another line
 * its product page, an event touching no line the radar in Monitor.
 *
 * Shared by the Category management and Portfolio strategy homes:
 *   <MarketEvents teamId={teamId} since={lastLookedIso} />
 *   <MarketEvents teamId={teamId} compact />     // a rail: fewer items, no body text
 *
 * since    an ISO datetime; events recorded after it are marked New and counted.
 * compact  four items before "Show all", two lines per item, no body text. */
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import api, { formatApiError } from '../../api';
import { Panel, REGION_LABELS, normalizeRegion } from '../intel';
import { Chip } from '../ui';
import { STATUS } from '../lists/listMeta';
import { date } from '../../utils/format';
import './events.css';

const RADAR_HREF = '/monitor#radar';
// The filter chips, in order. "Other" is added when it has events, so no
// event sits only under All.
const CHIPS = [
  ['supply', 'Supply and capacity'],
  ['regulation', 'Regulation and tariffs'],
  ['producers', 'Producers'],
  ['innovation', 'Innovation'],
];
const LANE_TONE = {
  supply: 'warn', regulation: 'info', producers: 'neutral', innovation: 'accent', other: 'neutral',
};

function sourceHref(url) {
  const u = typeof url === 'string' ? url.trim() : '';
  return /^https?:\/\//i.test(u) ? u : null;
}

function regionText(code) {
  if (!code) return null;
  return REGION_LABELS[normalizeRegion(code)] || code;
}

function Lines({ item, max }) {
  const shown = item.lines.slice(0, max);
  const more = item.lines_total - shown.length;
  if (!item.lines_total) return <p className="mev-lines mev-muted">No supply line matched</p>;
  return (
    <p className="mev-lines">
      {shown.map((ln, i) => (
        <span key={ln.cost_model_id}>
          {i > 0 && <span className="mev-sep">; </span>}
          <Link to={`/portfolio/${ln.cost_model_id}`} className="mev-line-link">
            {[ln.product, ln.supplier].filter(Boolean).join(' · ')}
          </Link>
          {ln.above_threshold && <span className="mev-above"> · {STATUS.above.label}</span>}
        </span>
      ))}
      {more > 0 && <span className="mev-muted"> (+{more} more)</span>}
    </p>
  );
}

function EventItem({ item, compact }) {
  const href = sourceHref(item.source_url);
  const meta = [date(item.as_of_date), regionText(item.region)].filter(Boolean).join(' · ');
  return (
    <li className="mev-item">
      <div className="mev-item-head">
        <Chip size="sm" tone={LANE_TONE[item.lane] || 'neutral'}>{item.type_label}</Chip>
        {item.is_new && <Chip size="sm" variant="outline" tone="info">New</Chip>}
        <span className="mev-meta">{meta}</span>
      </div>
      <h3 className="mev-headline">{item.headline}</h3>
      {!compact && item.body && <p className="mev-body">{item.body}</p>}
      <Lines item={item} max={compact ? 2 : 5} />
      <div className="mev-foot">
        {href && (
          <a className="mev-source" href={href} target="_blank" rel="noopener noreferrer">Source</a>
        )}
        <Link className="ca-btn ca-btn-ghost ca-btn-sm mev-next" to={item.next.to}>{item.next.label}</Link>
      </div>
    </li>
  );
}

export default function MarketEvents({ teamId, since, title = 'Market events on our products', compact = false }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [lane, setLane] = useState('all');
  const [showAll, setShowAll] = useState(false);

  useEffect(() => {
    if (!teamId) return undefined;
    let live = true;
    // A new team or date: drop the last answer so one team's events never
    // show under another while the new call runs.
    setData(null);
    setError(null);
    setLane('all');
    setShowAll(false);
    const params = { team_id: teamId };
    if (since) params.since = since;
    api.get('/api/journeys/home/events', { params })
      .then((r) => { if (live) setData(r.data); })
      .catch((e) => { if (live) setError(formatApiError(e)); });
    return () => { live = false; };
  }, [teamId, since]);

  const items = useMemo(
    () => (data?.items || []).filter((it) => lane === 'all' || it.lane === lane),
    [data, lane],
  );

  if (!teamId) return null;

  const days = data?.days ?? 120;
  const limit = compact ? 4 : 8;
  const shown = showAll ? items : items.slice(0, limit);
  const caption = data
    ? [`Last ${days} days`, data.new_since ? `${data.new_since} new` : null].filter(Boolean).join(' · ')
    : null;
  const chips = data?.counts?.other ? [...CHIPS, ['other', 'Other']] : CHIPS;

  return (
    <Panel title={title} caption={caption} className={`mev${compact ? ' is-compact' : ''}`}>
      {error && <p className="mev-error" role="alert">Market events could not be loaded: {error}</p>}
      {!error && !data && <p className="mev-muted" role="status">Loading…</p>}
      {!error && data && data.total === 0 && (
        <p className="mev-empty">
          No market events on these products in the last {days} days.{' '}
          <Link to={RADAR_HREF}>Record a market event</Link>
        </p>
      )}
      {!error && data && data.total > 0 && (
        <>
          <div className="mev-chips" role="group" aria-label="Filter by type">
            <Chip size="sm" onClick={() => { setLane('all'); setShowAll(false); }} selected={lane === 'all'}>
              All <span className="mev-count">{data.total}</span>
            </Chip>
            {chips.map(([key, label]) => (
              <Chip key={key} size="sm" onClick={() => { setLane(key); setShowAll(false); }} selected={lane === key}>
                {label} <span className="mev-count">{data.counts?.[key] ?? 0}</span>
              </Chip>
            ))}
          </div>
          {items.length === 0 ? (
            <p className="mev-muted">No events of this type in the last {days} days.</p>
          ) : (
            <ul className="mev-list">
              {shown.map((it) => <EventItem key={it.id} item={it} compact={compact} />)}
            </ul>
          )}
          {items.length > shown.length && (
            <button type="button" className="mev-more" onClick={() => setShowAll(true)}>
              Show all {items.length}
            </button>
          )}
        </>
      )}
    </Panel>
  );
}
