import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { fmtMoney } from '../../utils/currency';
import { useJourney } from '../../journeys/JourneyContext';
import { perUnit, signedPct, verdictTone, indexHref, shiftQuarter, qLab } from './phUtils';

/* Price change analysis — the J1 step-2 heart. Over a window the buyer picks
 * (default: the last four quarters to the latest price), each cost line's
 * index move and its effect on the should-cost, against what the supplier's
 * own price did. Index moves come from the Pricing page's price-change
 * analyzer; the effect per line from the should-cost breakdown at both ends,
 * so the lines add up to the should-cost move (backend product_home.fair_check). */

const PRESETS = [
  { key: 'last4', label: 'Last 4 quarters' },
  { key: 'last8', label: 'Last 8 quarters' },
  { key: 'first', label: 'Since the first price' },
  { key: 'custom', label: 'Pick quarters' },
];

function verdictSentence(f, supplier, ccy, unit) {
  const m = (v) => perUnit(Math.abs(v), ccy, unit, { scale: f.price_to || f.should_cost_to });
  const v = f.verdict || {};
  if (v.key === 'unknown') {
    return <>Needs a price paid in both {f.from_label} and {f.to_label}: pick a window that starts and ends on a quarter with a price.</>;
  }
  const pc = f.price_change, sc = f.should_cost_change;
  const rose = pc > 0;
  const priceWords = rose ? <>raised the price by <b>{m(pc)}</b> ({signedPct(f.price_change_pct)})</>
    : pc < 0 ? <>cut the price by <b>{m(pc)}</b> ({signedPct(f.price_change_pct)})</>
      : <>kept the price flat</>;
  const costWords = sc > 0 ? <>costs rose <b>{m(sc)}</b> ({signedPct(f.should_cost_change_pct)})</>
    : sc < 0 ? <>costs fell <b>{m(sc)}</b> ({signedPct(f.should_cost_change_pct)})</>
      : <>costs did not move</>;
  if (v.key === 'fair') {
    return <>From {f.from_label} to {f.to_label}, {supplier} {priceWords} while {costWords}. The change is in line with costs.</>;
  }
  if (v.key === 'not_passed') {
    return <>From {f.from_label} to {f.to_label}, {costWords}, but {supplier} {priceWords}. <b>{m(v.unexplained)}</b> of the fall was not passed on.</>;
  }
  return (
    <>From {f.from_label} to {f.to_label}, {supplier} {priceWords}, while {costWords}.{' '}
      {sc > 0 ? <>Costs explain {m(sc)} of it. </> : null}
      <b>{m(v.unexplained)}</b> of the rise is not explained by costs.</>
  );
}

function Bars({ f, ccy, unit, supplier }) {
  const max = Math.max(Math.abs(f.price_change || 0), Math.abs(f.should_cost_change || 0), 0.01);
  const row = (label, sub, from, to, change, pct, cls) => (
    <div className="ph-bar-row">
      <div className="ph-bar-label"><b>{label}</b>{sub}</div>
      <div className="ph-bar-track" aria-hidden>
        {change != null && (
          <div className={`ph-bar-fill ${cls} ${change < 0 ? 'neg' : ''}`}
            style={{ left: 0, width: `${Math.max(1.5, (Math.abs(change) / max) * 100)}%` }} />
        )}
      </div>
      <div className="ph-bar-val">
        {change == null ? '—' : fmtMoney(change, ccy, { signed: true, scale: to })}
        <small>{from != null && to != null ? `${fmtMoney(from, ccy)} → ${fmtMoney(to, ccy)}` : 'no price at one end'}{pct != null ? ` · ${signedPct(pct)}` : ''}</small>
      </div>
    </div>
  );
  return (
    <div className="ph-bars" role="group" aria-label="Price change against cost change">
      {row(`${supplier}'s price`, `price paid, per ${unit}`, f.price_from, f.price_to, f.price_change, f.price_change_pct, 'price')}
      {row('Should-cost', 'what costs did', f.should_cost_from, f.should_cost_to, f.should_cost_change, f.should_cost_change_pct, 'cost')}
    </div>
  );
}

// The window from the first price to the latest price that has index data:
// two prices, both ends priced. Null when there are not two such prices.
function firstToLastPriced(f) {
  const q = (f?.price_quarters || []).filter((x) => !f.data_year
    || x.year * 4 + x.quarter <= f.data_year * 4 + f.data_quarter);
  if (q.length < 2) return null;
  return { from: q[0], to: q[q.length - 1] };
}

export default function FairCheck({ home, fair, loading, onWindow }) {
  const [preset, setPreset] = useState('last4');
  const ccy = home.currency;
  const unit = home.unit;
  const supplier = home.supplier_name || 'The supplier';
  const f = fair;
  const quarters = f?.price_quarters || [];
  const maxEffect = useMemo(() => Math.max(0.01, ...(f?.lines || []).map((l) => Math.abs(l.effect || 0))), [f]);

  // Price-rise checklist: seeing the check ticks its step, once per visit and
  // only while it is still open (one prefs write).
  const { journeyKey, onboarding, markOnboarding } = useJourney();
  const ticked = useRef(false);
  useEffect(() => {
    if (!f || ticked.current) return;
    ticked.current = true;
    if (journeyKey === 'manage_products' && !(onboarding?.done || []).includes('check')) {
      markOnboarding({ doneStep: 'check' });
    }
  }, [f, journeyKey, onboarding, markOnboarding]);

  // Arrival: when the default window has no price at one end but the line has
  // two prices (a line just tracked with a fair price and a price paid), open
  // on 'Since the first price' so it gets a verdict, not "Needs two prices".
  const fellBack = useRef(false);
  useEffect(() => {
    if (!f || fellBack.current || preset !== 'last4' || f.verdict?.key !== 'unknown') return;
    fellBack.current = true;
    const w = firstToLastPriced(f);
    if (w) { setPreset('first'); onWindow(w); }
  }, [f, preset, onWindow]);

  if (!f) return null;

  const choose = (key) => {
    setPreset(key);
    if (key === 'last4') onWindow(null);
    else if (key === 'last8') {
      const fr = shiftQuarter(f.to_year, f.to_quarter, -8);
      onWindow({ from: fr, to: { year: f.to_year, quarter: f.to_quarter } });
    } else if (key === 'first' && quarters.length) {
      onWindow(firstToLastPriced(f) || { from: quarters[0], to: { year: f.to_year, quarter: f.to_quarter } });
    }
  };
  const pick = (which, val) => {
    const [y, q] = val.split('-').map(Number);
    const from = which === 'from' ? { year: y, quarter: q } : { year: f.from_year, quarter: f.from_quarter };
    const to = which === 'to' ? { year: y, quarter: q } : { year: f.to_year, quarter: f.to_quarter };
    onWindow({ from, to });
  };
  const tone = verdictTone(f.verdict?.key);
  const lines = f.lines || [];
  const totalEffect = lines.reduce((s, l) => s + (l.effect || 0), 0);
  const scale = f.should_cost_to;

  return (
    <section className="ph-panel" id="price-check" aria-labelledby="ph-fair-title" style={{ opacity: loading ? 0.6 : 1, transition: 'opacity .2s' }}>
      <div className="ph-panel-head">
        <div>
          <div className="ph-panel-kicker">Price check</div>
          <h2 className="ph-panel-title" id="ph-fair-title">Price change analysis</h2>
          <div className="ph-panel-sub">{supplier}&apos;s price change against each cost line&apos;s index change, same quarters.</div>
        </div>
        <div className="ph-window">
          <div className="ph-seg" role="group" aria-label="Window">
            {PRESETS.map((p) => (
              <button key={p.key} type="button" className={preset === p.key ? 'on' : ''} aria-pressed={preset === p.key}
                onClick={() => choose(p.key)} disabled={p.key === 'first' && !quarters.length}>{p.label}</button>
            ))}
          </div>
          {preset === 'custom' && (
            <>
              <label htmlFor="ph-from">From</label>
              <select id="ph-from" value={`${f.from_year}-${f.from_quarter}`} onChange={(e) => pick('from', e.target.value)}>
                {!quarters.some((x) => x.year === f.from_year && x.quarter === f.from_quarter)
                  && <option value={`${f.from_year}-${f.from_quarter}`}>{f.from_label}</option>}
                {quarters.map((x) => <option key={x.label} value={`${x.year}-${x.quarter}`}>{x.label}</option>)}
              </select>
              <label htmlFor="ph-to">to</label>
              <select id="ph-to" value={`${f.to_year}-${f.to_quarter}`} onChange={(e) => pick('to', e.target.value)}>
                {!quarters.some((x) => x.year === f.to_year && x.quarter === f.to_quarter)
                  && <option value={`${f.to_year}-${f.to_quarter}`}>{f.to_label}</option>}
                {quarters.map((x) => <option key={x.label} value={`${x.year}-${x.quarter}`}>{x.label}</option>)}
              </select>
            </>
          )}
        </div>
      </div>

      <div className="ph-fair-top">
        <Bars f={f} ccy={ccy} unit={unit} supplier={supplier} />
        <div className={`ph-verdict ${tone}`}>
          <div><span className={`ph-chip big ${tone}`}><i aria-hidden /> {f.verdict?.label}</span></div>
          <div className="ph-verdict-text">{verdictSentence(f, supplier, ccy, unit)}</div>
          {f.rebased_in_window && (
            <div className="ph-small ph-muted">A new starting point begins inside this window, so the should-cost restarts from it.</div>
          )}
        </div>
      </div>

      {f.advanced_formula ? (
        <div className="ph-muted ph-small">This line uses an expression formula, so there are no separate cost lines to show. The totals above still come from it.</div>
      ) : (
        <div className="ca-scroll-x ca-scroll-x--full">
          <table className="ph-lines ph-lines-check">
            <thead>
              <tr>
                <th scope="col">Cost line</th>
                <th scope="col" className="num">Weight in formula</th>
                <th scope="col" className="num">Index {f.from_label} → {f.to_label}</th>
                <th scope="col" className="num">Effect on should-cost</th>
              </tr>
            </thead>
            <tbody>
              {lines.map((l, i) => {
                const mv = l.index_move_pct;
                const dir = mv == null ? 'ph-flat' : mv > 0.05 ? 'ph-up' : mv < -0.05 ? 'ph-down' : 'ph-flat';
                const eff = l.effect;
                return (
                  <tr key={`${l.label}-${i}`}>
                    <td>
                      <div className="ph-line-name">{l.label}</div>
                      <div className="ph-line-follows">
                        {l.has_index && l.commodity_id ? (
                          <>follows <Link to={indexHref(l.commodity_id, home.region)}>{l.index_name}</Link></>
                        ) : l.weight_pct == null ? 'margin added on top of the cost lines' : 'fixed: does not move with an index'}
                      </div>
                    </td>
                    <td className="num" data-label="Weight">{l.weight_pct != null ? `${Number(l.weight_pct).toFixed(0)}%` : '—'}</td>
                    <td className={`num ${dir}`} data-label="Index">
                      {l.has_index ? signedPct(mv) : <span className="ph-flat">flat</span>}
                    </td>
                    <td className={`num ${eff > 0.005 ? 'ph-up' : eff < -0.005 ? 'ph-down' : 'ph-flat'}`} data-label="Effect">
                      {eff == null ? '—' : perUnit(eff, ccy, unit, { signed: true, decimals: 2 })}
                      {eff != null && Math.abs(eff) > 0.005 && (
                        <span className={`ph-effect-bar ${eff > 0 ? 'up' : 'down'}`} style={{ width: `${Math.max(3, (Math.abs(eff) / maxEffect) * 44)}px` }} aria-hidden />
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
            <tfoot>
              <tr>
                <td colSpan={3}>Should-cost moved</td>
                <td className={`num ${totalEffect > 0.005 ? 'ph-up' : totalEffect < -0.005 ? 'ph-down' : ''}`}>
                  {perUnit(f.should_cost_change, ccy, unit, { signed: true, decimals: 2 })}
                  <span className="ph-muted" style={{ fontWeight: 400 }}> · {fmtMoney(f.should_cost_from, ccy, { scale })} → {fmtMoney(f.should_cost_to, ccy, { scale })}</span>
                </td>
              </tr>
            </tfoot>
          </table>
        </div>
      )}

      {/* Its links (Evolution, the brief) sit once on the page: the header's
          step and "More on this line". */}
      <div className="ph-fair-foot">
        <p>
          Index moves use the formula&apos;s quarterly index values ({qLab(f.from_year, f.from_quarter)} and {qLab(f.to_year, f.to_quarter)}), the same
          numbers as the price-change analyzer. Effect = how much each line moved the should-cost; the lines add up to the total.
        </p>
      </div>
    </section>
  );
}
