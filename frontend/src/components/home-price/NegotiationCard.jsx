/* A negotiation on the Price review: the four steps, the linked action from
 * Actions Management, and the one next step for the step reached. An Agreed
 * line shows the recorded outcome instead of the old gap. */
import { Link } from 'react-router-dom';
import { dayParts, daysFromToday, outcomeText, perUnit, pct } from './format';
import { homeNext } from '../product/nextStep';

export function Steps({ steps, closed = false }) {
  // Once the outcome is recorded nothing is "next", even if a step was skipped.
  const firstOpen = closed ? -1 : steps.findIndex((s) => !s.done);
  return (
    <ol className="jhp-steps" aria-label="Steps reached">
      {steps.map((s, i) => (
        <li key={s.key} className={`jhp-step ${s.done ? 'done' : ''} ${i === firstOpen ? 'next' : ''}`}>
          <span className="jhp-step-dot" aria-hidden>{s.done ? '✓' : i + 1}</span>
          <span className="jhp-step-label">{s.label}</span>
        </li>
      ))}
    </ol>
  );
}

function ActionLine({ a }) {
  const due = dayParts(a.due_date);
  const days = daysFromToday(a.due_date);
  return (
    <div className="hm-neg-action">
      <span className="hm-neg-action-kind">{a.exact ? 'Action on this line' : 'Action on this supplier'}</span>
      <Link to={a.to} className="hm-neg-action-title">{a.title}</Link>
      <span className="hm-neg-action-meta">
        {[a.assignee, a.due_date ? `due ${due.label}` : null, a.status].filter(Boolean).join(' · ')}
        {a.overdue && <span className="jhp-chip red sm">Overdue {Math.abs(days)} days</span>}
      </span>
    </div>
  );
}

/* What the line pays now, or, once Agreed, what was agreed. */
export function NegotiationSummary({ n }) {
  const ccy = n.currency;
  if (n.negotiation_state === 'agreed') {
    return (
      <div className="hm-line-sub">
        {n.supplier} · {n.outcome ? outcomeText(n.outcome, ccy, n.unit) : 'Agreed price not recorded'}
      </div>
    );
  }
  return (
    <div className="hm-line-sub">
      {n.supplier} · price {perUnit(n.price, ccy, n.unit)} · should-cost {perUnit(n.should_cost, ccy, n.unit)} ({pct(n.gap_pct)})
    </div>
  );
}

function ActionsFor({ n }) {
  if (n.actions.length > 0) return n.actions.slice(0, 1).map((a) => <ActionLine key={a.id} a={a} />);
  const done = n.actions_done?.[0];
  if (done) {
    return (
      <div className="hm-neg-action">
        <span className="hm-neg-action-kind">Action completed</span>
        <Link to={done.to} className="hm-neg-action-title">{done.title}</Link>
      </div>
    );
  }
  return null;
}

export default function NegotiationCard({ n }) {
  const agreed = n.negotiation_state === 'agreed';
  const next = homeNext(n);
  return (
    <article className={`hm-neg ${agreed ? 'agreed' : ''}`}>
      <div className="hm-neg-head">
        <div>
          <h3 className="hm-line-title"><Link to={`/portfolio/${n.cost_model_id}`}>{n.product}</Link></h3>
          <NegotiationSummary n={n} />
        </div>
        <span className={`jhp-chip ${agreed ? 'mint' : 'blue'}`}>{n.negotiation_label}</span>
      </div>
      <Steps steps={n.steps} closed={agreed} />
      <ActionsFor n={n} />
      {next && (
        <div className="hm-neg-foot">
          {n.flag_set_by && (
            <span className="hm-neg-who">Status set by {n.flag_set_by}{n.flag_set_on ? `, ${dayParts(n.flag_set_on).label}` : ''}</span>
          )}
          <Link className={`ca-btn ${agreed ? 'ca-btn-ghost' : 'ca-btn-primary'} ca-btn-sm`} to={next.to}>{next.label}</Link>
        </div>
      )}
    </article>
  );
}
