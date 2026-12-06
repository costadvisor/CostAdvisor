/* One line above threshold on the Price review: status, the figures (price
 * paid, should-cost, gap, savings potential), the reason, one next step.
 * The next step's words come from the one next-step rule (product/nextStep). */
import { Link } from 'react-router-dom';
import { STATUS } from '../lists/listMeta';
import { homeNext } from '../product/nextStep';
import { PER_YEAR_LABEL } from '../../utils/currency';
import { moneyShort, perUnit, pct, qty } from './format';

/* The status in the words every list uses (listMeta.STATUS). */
const VERDICT = {
  challenge: { label: STATUS.above.label, cls: 'red' },
  watch: { label: STATUS.watch.label, cls: 'amber' },
  fine: { label: STATUS.on_target.label, cls: 'mint' },
};

export function VerdictChip({ verdict }) {
  const v = VERDICT[verdict] || VERDICT.fine;
  return <span className={`jhp-chip ${v.cls}`}>{v.label}</span>;
}

/* "In negotiation · step 3 of 4": the step to take next. */
export function StateChip({ line, stepReached }) {
  if (!line.negotiation_label) return null;
  const reached = stepReached ?? line.step_reached;
  const step = reached != null && reached < 4 ? ` · step ${reached + 1} of 4` : '';
  return <span className="jhp-chip blue">{line.negotiation_label}{step}</span>;
}

export default function DecisionLine({ line, stepReached }) {
  const ccy = line.currency;
  const next = homeNext(line);
  const volume = line.volume_4q
    ? `${qty(line.volume_4q, line.unit)}, last ${line.volume_quarters === 4 ? 'four' : line.volume_quarters} quarters`
    : 'No volume on record';
  return (
    <article className="hm-line" aria-label={`${line.product}, ${line.supplier || 'supplier'}`}>
      <div className="hm-line-id">
        <div className="hm-line-chips">
          <VerdictChip verdict={line.verdict} />
          <StateChip line={line} stepReached={stepReached} />
        </div>
        <h3 className="hm-line-title"><Link to={`/portfolio/${line.cost_model_id}`}>{line.product}</Link></h3>
        <div className="hm-line-sub">{[line.supplier, line.region, line.incoterm].filter(Boolean).join(' · ')}</div>
      </div>
      <dl className="hm-line-figs">
        <div><dt>Price paid</dt><dd>{perUnit(line.price, ccy, line.unit)}</dd></div>
        <div><dt>Should-cost</dt><dd>{perUnit(line.should_cost, ccy, line.unit)}</dd></div>
        <div><dt>Gap</dt><dd className="hm-tone-bad">{perUnit(line.gap, ccy, line.unit, { signed: true })} ({pct(line.gap_pct)})</dd></div>
        <div title={volume}>
          <dt>{PER_YEAR_LABEL}</dt>
          <dd className="hm-line-money">{line.volume_4q ? moneyShort(line.per_year_reporting ?? line.per_year, 'EUR') : '—'}</dd>
        </div>
      </dl>
      <div className="hm-line-act">
        {next && <Link className="ca-btn ca-btn-primary ca-btn-sm" to={next.to}>{next.label}</Link>}
      </div>
      {line.why && <p className="hm-line-why">{line.why}</p>}
    </article>
  );
}
