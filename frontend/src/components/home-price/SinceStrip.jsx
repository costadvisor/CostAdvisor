/* "Since the last visit": a slim row of counts at the top of the Category
 * dashboard (profiles round, Dec 2026). Data: home.since
 * (services/journey_home_price._since), counted on the server from the
 * person's previous visit (prefs.home.lastSeenAt, which the page writes once
 * it has loaded); a first visit counts the last seven days.
 *
 *   alerts fired since then        → Alerts
 *   lines above threshold now      → the Above threshold section
 *   index moves past the threshold → Monitor
 */
import { Link } from 'react-router-dom';
import './products-home.css';

const n = (k, one, many) => `${k} ${k === 1 ? one : many}`;

const when = (iso) => {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const day = d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
  const time = d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  return `${day}, ${time}`;
};

/* The section is on this page: scroll to it (the router does not). */
function jumpTo(e, id) {
  const el = document.getElementById(id);
  if (!el) return;
  e.preventDefault();
  el.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function Item({ count, label, sub, tone, to, hash }) {
  const body = (
    <>
      <span className={`cd-since-num${count && tone ? ` ${tone}` : ''}`}>{count}</span>
      <span className="cd-since-label">
        {label}
        {sub && <span className="cd-since-sub">{sub}</span>}
      </span>
    </>
  );
  return (
    <li className="cd-since-item">
      {hash
        ? <a className="cd-since-link" href={`#${hash}`} onClick={(e) => jumpTo(e, hash)}>{body}</a>
        : <Link className="cd-since-link" to={to}>{body}</Link>}
    </li>
  );
}

export default function SinceStrip({ since, thresholdLabel, thresholdIsPct }) {
  if (!since) {
    return <p className="cd-since cd-since-off">The counts since the last visit could not be read.</p>;
  }
  const from = since.first_visit ? `Last ${since.default_days} days` : `Since ${when(since.from) || 'the last visit'}`;
  const quarters = since.index_quarters || [];
  const names = (since.index_moves || []).map((m) => m.name).join(', ');
  return (
    <section className="cd-since" aria-label="Since the last visit">
      <span className="cd-since-from" title={since.first_visit ? 'First visit: the last seven days are counted.' : 'Counted from the previous visit to this page.'}>
        {from}
      </span>
      <ul className="cd-since-items">
        <Item count={since.alerts} label={since.alerts === 1 ? 'alert fired' : 'alerts fired'} tone="warn" to="/alerts" />
        <Item count={since.above_threshold} label={since.above_threshold === 1 ? 'line above threshold' : 'lines above threshold'}
          sub="now" tone="bad" hash="hm-above" />
        <Item count={since.index_moves_past_threshold}
          label={`${since.index_moves_past_threshold === 1 ? 'index move' : 'index moves'} past ${thresholdIsPct ? thresholdLabel : 'the threshold'}`}
          sub={quarters.length ? `in ${quarters.join(', ')}` : 'latest quarter'}
          tone="warn" to="/monitor" />
      </ul>
      {names && <span className="ca-sr-only">{n(since.index_moves_past_threshold, 'index', 'indexes')}: {names}</span>}
    </section>
  );
}
