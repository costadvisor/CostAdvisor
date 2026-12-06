import { Link } from 'react-router-dom';
import { KraljicBadge } from '../intel';
import { moneyShort, pctSigned, dayLabel, dueWords, gapTone, strategyPath } from './jcat';
import { PER_YEAR_LABEL, SPEND_LABEL } from '../../utils/currency';

/* One category the person owns, as a card on the category overview: the
 * money, the concentration, the opportunities and actions, the next due date.
 * One link: the category page. */
export default function CategoryCard({ c, currency: cur, today }) {
  const currency = cur ?? 'EUR';
  // The Opportunities tab's own counts (services.strategy.lever_counts).
  const opps = `${c.chosen_levers || 0} selected · ${c.to_decide ?? c.open_levers} to review`;
  const acts = c.actions_open
    ? `${c.actions_open} open${c.actions_overdue ? ` · ${c.actions_overdue} overdue` : ''}`
    : 'None';
  return (
    <article className="jcat-card hm-card" aria-label={c.name}>
      <header className="jcat-card-head">
        <div>
          <div className="jcat-card-family">{c.family}</div>
          <h3 className="jcat-card-title"><Link to={strategyPath(c.slug)}>{c.name}</Link></h3>
        </div>
        <KraljicBadge kraljic={c.kraljic} />
      </header>

      <dl className="hm-card-money">
        <div>
          <dt>{SPEND_LABEL}</dt>
          <dd>{moneyShort(c.spend, currency)}</dd>
        </div>
        <div>
          <dt>{PER_YEAR_LABEL}</dt>
          <dd className={gapTone(c.gap_pct)}>{moneyShort(c.above_per_year, currency)} <small>{pctSigned(c.gap_pct)}</small></dd>
        </div>
      </dl>

      <dl className="jcat-card-facts">
        <div>
          <dt>Top supplier</dt>
          <dd>{c.top_supplier ? <>{c.top_supplier.name} <b>{Math.round(c.top_supplier.share_pct)}%</b></> : '—'}</dd>
        </div>
        <div><dt>Opportunities</dt><dd>{opps}</dd></div>
        <div><dt>Actions</dt><dd className={c.actions_overdue ? 'tone-bad' : ''}>{acts}</dd></div>
        <div>
          <dt>Next due</dt>
          <dd className={c.next_due?.overdue ? 'tone-bad' : ''}>
            {c.next_due ? <><b>{dayLabel(c.next_due.date, today)}</b> · {dueWords(c.next_due.date, today)}</> : '—'}
          </dd>
        </div>
      </dl>
      {c.next_due && <p className="jcat-card-next" title={c.next_due.title}>{c.next_due.title}</p>}

      <footer className="jcat-card-foot">
        <Link className="ca-btn ca-btn-ghost ca-btn-sm" to={strategyPath(c.slug)}>Open category</Link>
      </footer>
    </article>
  );
}
