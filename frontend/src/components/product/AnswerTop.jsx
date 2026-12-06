import { useVariant } from '../../journeys/variants';
import { fmtMoney, PER_YEAR_LABEL, SPEND_LABEL } from '../../utils/currency';
import { aboutMoney, perUnit, signedPct, fmtQty, gapTone } from './phUtils';
import { SAVING_VOLUME } from './OutcomePanel';

// Savings potential (a year at today's gap): only a price above should-cost counts.
export const yearAtGap = (a) => (a?.per_year == null ? null : Math.max(0, a.per_year));

/* The answer first: should-cost now, last price paid, the gap (per unit and
 * %), and the two money figures. One definition each, labelled:
 *   should-cost now          = the engine at the latest quarter with prices (as every list and the brief)
 *   gap                      = last price paid − should-cost now
 *   savings potential        = gap × volume bought in the last four quarters with a volume;
 *                              only a price above should-cost counts (else 0)
 *   spend                    = what was paid over those same quarters: each
 *                              quarter's price × that quarter's volume
 * An agreed line also shows its saving a year (last price paid − agreed
 * price, at the same volume), labelled as a saving.
 * Two designs: A = four cards, B = one verdict sentence. */
export default function AnswerTop({ home }) {
  const v = useVariant('product-top', ['a', 'b'], {
    title: 'Product home: top of page', a: 'Four numbers', b: 'One sentence',
  });
  const a = home.answer || {};
  const ccy = home.currency;
  const unit = home.unit;

  if (a.paid == null) {
    return (
      <div className="ph-empty">
        <div>
          <b style={{ color: 'var(--text)' }}>Should-cost now: {perUnit(a.should_cost, ccy, unit)}</b>
          <span className="ph-muted"> · {a.as_of_label ? `at ${a.as_of_label}, the latest quarter with index data` : ''}</span>
          <div style={{ marginTop: 6 }}>No price paid recorded for {home.supplier_name || 'this supplier'}: no gap to show yet.</div>
        </div>
      </div>
    );
  }

  const done = home.outcome;
  const tone = done ? 'good' : gapTone(a, home.above_threshold);
  const above = a.gap > 0;
  const sameQ = a.paid_label === a.as_of_label;
  const span = a.volume_span ? `${a.volume_span[0]} to ${a.volume_span[1]}` : 'in the last four quarters';
  const yearGap = yearAtGap(a);
  const volNote = a.volume_4q
    ? (above
      ? `(price paid − should-cost) ${perUnit(a.gap, ccy, unit, { scale: a.should_cost })} × ${fmtQty(a.volume_4q, unit)} bought ${span}`
      : `Price paid at or below should-cost: nothing counts. Volume ${fmtQty(a.volume_4q, unit)} bought ${span}`)
    : 'No volumes recorded (Pricing page): no savings potential or spend yet.';
  const spendNote = a.spend != null ? `${SPEND_LABEL}: about ${aboutMoney(a.spend, ccy)}, each quarter's price × that quarter's volume.` : null;

  // Agreed: the answer is the outcome, measured from the last price paid (no
  // supplier ask is stored). The gap stays visible, labelled as the one
  // before the new price, until a price for the new quarter is entered.
  const red = done ? done.reduction_vs_last_paid : null;
  const redUp = red != null && red < 0;     // agreed above the last price paid
  if (done && v === 'b') {
    const redPct = done.last_paid && red != null ? (Math.abs(red) / done.last_paid) * 100 : null;
    return (
      <section className="ph-banner good" aria-label="The answer">
        <div>
          <div className="ph-banner-line">
            Agreed with {home.supplier_name || 'the supplier'}: <em>{perUnit(done.agreed_price, ccy, unit)}</em> from {done.from_label}
            {red != null && <>, <em>{perUnit(Math.abs(red), ccy, unit, { scale: done.agreed_price })}{redPct != null ? ` (${redPct.toFixed(0)}%)` : ''}</em> {redUp ? 'above' : 'below'} the last price paid</>}
            {!redUp && done.reduction_per_year != null ? <>: a saving of about <em>{aboutMoney(done.reduction_per_year, ccy)}</em> a year {SAVING_VOLUME}.</> : '.'}
          </div>
          <div className="ph-banner-sub">
            Last price paid {perUnit(done.last_paid, ccy, unit)} ({done.last_paid_label}). Should-cost now {perUnit(a.should_cost, ccy, unit)}.
            Until a {done.from_label} price is entered, the gap on record is the {a.paid_label} one{' '}
            <span style={{ whiteSpace: 'nowrap' }}>({fmtMoney(a.gap, ccy, { signed: true, scale: a.should_cost })}/{unit})</span>.
          </div>
        </div>
        <div className="ph-banner-side">
          <div className="ph-banner-fig"><div className="v" style={{ color: 'var(--accent)' }}>{perUnit(done.agreed_price, ccy, unit)}</div><div className="l">Agreed</div></div>
          <div className="ph-banner-fig"><div className="v" style={{ color: 'var(--muted)' }}>{perUnit(done.last_paid, ccy, unit)}</div><div className="l">Last price paid</div></div>
        </div>
      </section>
    );
  }

  if (v === 'b') {
    const supplier = home.supplier_name || 'This supplier';
    return (
      <section className={`ph-banner ${tone}`} aria-label="The answer">
        <div>
          <div className="ph-banner-line">
            {above ? (
              <>{supplier}: <em>{perUnit(a.gap, ccy, unit, { scale: a.should_cost })} ({Math.abs(a.gap_pct).toFixed(0)}%)</em> above should-cost
                {yearGap != null ? <>. {PER_YEAR_LABEL}: about <em>{aboutMoney(yearGap, ccy)}</em>.</> : '.'}</>
            ) : (
              <>{supplier}: <em>{perUnit(Math.abs(a.gap), ccy, unit, { scale: a.should_cost })} ({Math.abs(a.gap_pct).toFixed(0)}%)</em> at or below should-cost.</>
            )}
          </div>
          <div className="ph-banner-sub">
            Should-cost {perUnit(a.should_cost, ccy, unit)} against {perUnit(a.paid, ccy, unit)} paid in {a.paid_label}
            {sameQ ? ' (latest quarter with prices)' : ` (should-cost at ${a.as_of_label})`}. {a.volume_4q ? `${PER_YEAR_LABEL}: ${volNote}.` : volNote}
            {spendNote ? <> {spendNote}</> : null}
          </div>
        </div>
        <div className="ph-banner-side">
          <div className="ph-banner-fig"><div className="v" style={{ color: 'var(--accent)' }}>{perUnit(a.should_cost, ccy, unit)}</div><div className="l">Should-cost now</div></div>
          <div className="ph-banner-fig"><div className="v" style={{ color: 'var(--accent4)' }}>{perUnit(a.paid, ccy, unit)}</div><div className="l">Price paid</div></div>
        </div>
      </section>
    );
  }

  return (
    <section className="ph-kpis" aria-label="The answer">
      <div className="ph-kpi">
        <div className="ph-kpi-label">Should-cost now</div>
        <div className="ph-kpi-value sc">{fmtMoney(a.should_cost, ccy)}<small>/{unit}</small></div>
        <div className="ph-kpi-note">At {a.as_of_label}, the latest quarter with {sameQ ? 'prices' : 'index data'}.</div>
      </div>
      <div className="ph-kpi">
        <div className="ph-kpi-label">Last price paid</div>
        <div className="ph-kpi-value paid">{fmtMoney(a.paid, ccy)}<small>/{unit}</small></div>
        <div className="ph-kpi-note">{home.supplier_name || 'Supplier'}, {a.paid_label}.</div>
      </div>
      <div className={`ph-kpi ${done ? '' : `lead ${tone}`}`}>
        <div className="ph-kpi-label">{done ? `Gap at ${a.paid_label}, before the agreement` : 'Gap'}</div>
        <div className={`ph-kpi-value ${done ? '' : tone}`}>{fmtMoney(a.gap, ccy, { signed: true, scale: a.should_cost })}<small>/{unit}</small></div>
        <div className="ph-kpi-note">{signedPct(a.gap_pct)} {above ? 'above' : 'against'} should-cost (price paid − should-cost).</div>
      </div>
      {done ? (
        <div className={`ph-kpi lead ${redUp ? 'warn' : 'good'}`}>
          <div className="ph-kpi-label">{redUp ? 'Agreed: above the last price paid' : 'Agreed: reduction vs last price paid'}</div>
          <div className={`ph-kpi-value ${redUp ? 'warn' : 'good'}`}>{red != null ? perUnit(Math.abs(red), ccy, unit, { scale: done.agreed_price }) : '—'}</div>
          <div className="ph-kpi-note">
            {perUnit(done.agreed_price, ccy, unit)} from {done.from_label} against {perUnit(done.last_paid, ccy, unit)} last paid ({done.last_paid_label})
            {!redUp && done.reduction_per_year != null ? `: a saving of about ${aboutMoney(done.reduction_per_year, ccy)} a year ${SAVING_VOLUME}` : ''}.
          </div>
        </div>
      ) : (
      <div className={`ph-kpi lead ${tone}`}>
        <div className="ph-kpi-label">{PER_YEAR_LABEL}</div>
        <div className={`ph-kpi-value ${tone}`}>{yearGap != null ? aboutMoney(yearGap, ccy) : '—'}</div>
        <div className="ph-kpi-note">{a.volume_4q ? `${volNote}.` : volNote}</div>
        {spendNote && <div className="ph-kpi-note">{spendNote}</div>}
      </div>
      )}
    </section>
  );
}
