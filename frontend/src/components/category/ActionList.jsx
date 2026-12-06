import { Link } from 'react-router-dom';
import { aboutText, dayLabel, dueWords, dueBucket, DUE_BUCKETS, strategyPath } from './jcat';

/* Open actions across categories, overdue first. Each row says what it
 * concerns and has an Open button that goes where the work is: the
 * negotiation brief, the product home, the makers list, the maker. The target
 * comes from the API (`open`, services.strategy.action_target).
 *
 *   <ActionList actions={rows} today="2026-11-20" agenda />   // grouped by when it is due
 */

function ActionRow({ a, today, showCategory = true }) {
  const about = aboutText(a.about);
  return (
    <li className={`jcat-act${a.overdue ? ' is-overdue' : ''}`}>
      <span className={`jcat-act-dot st-${(a.status || '').toLowerCase().replace(/\s+/g, '-')}`} aria-hidden />
      <div className="jcat-act-main">
        <div className="jcat-act-title">{a.title}</div>
        <div className="jcat-act-meta">
          {about
            ? <span className="jcat-concerns" title="What this action concerns">{about}</span>
            : <span className="jcat-concerns is-none" title="This action names no product or supplier">No product or supplier linked</span>}
          {showCategory && a.category && (
            <Link className="jcat-act-cat" to={strategyPath(a.category.slug, 'actions')}>{a.category.name}</Link>
          )}
          <span>{a.assignee ? a.assignee.name : 'Unassigned'}</span>
          <span>{a.status}</span>
        </div>
      </div>
      <div className={`jcat-act-due${a.overdue ? ' tone-bad' : ''}`}>
        <b>{a.due_date ? dayLabel(a.due_date, today) : '—'}</b>
        <span>{dueWords(a.due_date, today)}</span>
      </div>
      {a.open && (
        <Link className={`ca-btn ${a.open.kind === 'plan' ? 'ca-btn-ghost' : 'ca-btn-primary'} ca-btn-sm jcat-act-open`}
          to={a.open.href} aria-label={`${a.open.label}: ${a.title}`}>
          {a.open.label}
        </Link>
      )}
    </li>
  );
}

export default function ActionList({ actions = [], today, agenda = false, showCategory = true, limit }) {
  if (!agenda) {
    const rows = limit ? actions.slice(0, limit) : actions;
    return (
      <ul className="jcat-acts">
        {rows.map((a) => <ActionRow key={a.id} a={a} today={today} showCategory={showCategory} />)}
      </ul>
    );
  }
  const groups = DUE_BUCKETS.map((b) => ({ ...b, items: actions.filter((a) => dueBucket(a, today) === b.key) }))
    .filter((g) => g.items.length);
  return (
    <div className="jcat-agenda">
      {groups.map((g) => (
        <div key={g.key} className={`jcat-agenda-group is-${g.key}`}>
          <div className="jcat-agenda-label">{g.label}<span>{g.items.length}</span></div>
          <ul className="jcat-acts">
            {g.items.map((a) => <ActionRow key={a.id} a={a} today={today} showCategory={showCategory} />)}
          </ul>
        </div>
      ))}
    </div>
  );
}
