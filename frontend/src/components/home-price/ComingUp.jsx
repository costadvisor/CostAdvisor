/* Upcoming: dated items in the next 90 days, overdue first. Read straight
 * from contracts, open radar windows and action due dates (the radar's
 * nightly run does not happen locally). With no contract on file it says so,
 * with one link to Contracts for roles that may add one. Used by the Price
 * review and Monitor. `topSupplier` is accepted for older callers. */
import { Link } from 'react-router-dom';
import { dayParts, daysFromToday } from './format';

function when(item) {
  const d = daysFromToday(item.date);
  if (d == null) return '';
  if (d < 0) return `${Math.abs(d)} days overdue`;
  if (d === 0) return 'today';
  if (d === 1) return 'tomorrow';
  return `in ${d} days`;
}

export default function ComingUp({ data, limit = 5 }) {
  const items = data?.items || [];
  const shown = items.slice(0, limit);
  const noContracts = data && data.can_view_contracts && data.contracts_on_file === 0;
  return (
    <>
      {shown.length === 0 && !noContracts && (
        <p className="jhp-empty">Nothing dated in the next {data?.horizon_days || 90} days.</p>
      )}
      {shown.length > 0 && (
        <ul className="jhp-cal">
          {shown.map((it, i) => {
            const p = dayParts(it.date);
            const overdue = it.overdue;
            return (
              <li key={`${it.kind}-${i}`} className={`jhp-cal-row ${overdue ? 'overdue' : ''}`}>
                <div className="jhp-cal-date" aria-hidden>
                  <span className="jhp-cal-day">{p.day}</span>
                  <span className="jhp-cal-mon">{p.mon}</span>
                </div>
                <div className="jhp-cal-body">
                  <div className="jhp-cal-kind">
                    {it.kind_label}
                    <span className={overdue ? 'jhp-red' : ''}> · {when(it)}</span>
                    {it.status && it.kind === 'action' && <span> · {it.status}</span>}
                  </div>
                  <div className="jhp-cal-title">{it.title}</div>
                  {it.about && <div className="jhp-cal-about">{it.about}</div>}
                  <Link className="jhp-inline-link" to={it.to}>{it.cta}</Link>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {items.length > shown.length && (
        <p className="jhp-section-note">{items.length - shown.length} more in the next {data?.horizon_days || 90} days.</p>
      )}
      {noContracts && (
        <div className="jhp-callout">
          <div className="jhp-callout-title">No contract dates on file</div>
          <p>Notice deadlines and contract ends appear here once a contract is recorded.</p>
          {data.can_edit_contracts
            ? <Link className="ca-btn ca-btn-ghost ca-btn-sm" to="/contracts">Add contract</Link>
            : <span className="jhp-section-note">Team owners and admins record contracts.</span>}
        </div>
      )}
    </>
  );
}
