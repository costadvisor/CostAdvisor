/* The Price review's charts (J1 home, restore round R1). Chart kit only
 * (components/charts), theme tokens only.
 *
 *   <SavingsByProduct rows={home.savings_by_product} />   bars, largest first
 *   <PriceTrend lines={home.trend} />                      price paid vs should-cost, small multiples
 *   <IndexMovesChart rows={home.moved} currency="EUR" />   signed % move per index
 *
 * Colours: above threshold = --accent2, within threshold = --accent3 (the
 * status chips' tones); price paid = --accent4, should-cost = --accent dashed
 * (as on Spend Analysis); an index going up = --accent2, down = --accent. */
import { useNavigate } from 'react-router-dom';
import { HBars, LineChart } from '../charts';
import { STATUS } from '../lists/listMeta';
import { curSym } from '../../utils/currency';
import { moneyShort } from '../../utils/format';
import { pct, perUnit } from './format';

const ABOVE = 'var(--accent2)';
const WITHIN = 'var(--accent3)';
const PAID = 'var(--accent4)';
const SHOULD = 'var(--accent)';

function Legend({ items }) {
  return (
    <div className="ui-chart-legend hm-legend">
      {items.map((it) => (
        <span key={it.label} className="ui-chart-legend-item">
          <span className={`ui-chart-key${it.dashed ? ' dashed' : ''}${it.bar ? ' bar' : ''}`} style={{ '--key': it.color }} />
          {it.label}
        </span>
      ))}
    </div>
  );
}

export function SavingsByProduct({ rows = [], limit = 8, currency = 'EUR' }) {
  const navigate = useNavigate();
  if (!rows.length) return <p className="hm-empty">No product is priced above its should-cost.</p>;
  const shown = rows.slice(0, limit);
  const rest = rows.slice(limit);
  const restSum = rest.reduce((s, r) => s + (r.per_year || 0), 0);
  return (
    <>
      <HBars
        items={shown.map((r) => ({
          key: r.product_id,
          label: r.product,
          sub: r.suppliers.join(', '),
          value: r.per_year,
          color: r.above_threshold ? ABOVE : WITHIN,
          to: `/portfolio/${r.cost_model_id}`,
        }))}
        labelWidth={190}
        formatValue={(v) => moneyShort(v, currency)}
        onItemClick={(it) => navigate(it.to)}
        ariaLabel="Savings potential by product"
      />
      <Legend items={[
        { label: STATUS.above.label, color: ABOVE, bar: true },
        { label: STATUS.watch.label, color: WITHIN, bar: true },
      ]} />
      {rest.length > 0 && (
        <p className="hm-note">{rest.length} more {rest.length === 1 ? 'product' : 'products'}: {moneyShort(restSum, currency)} together.</p>
      )}
    </>
  );
}

export function PriceTrend({ lines = [] }) {
  const navigate = useNavigate();
  if (!lines.length) return <p className="hm-empty">No line has two quarters of prices to chart.</p>;
  return (
    <>
      <Legend items={[
        { label: 'Price paid', color: PAID },
        { label: 'Should-cost', color: SHOULD, dashed: true },
      ]} />
      <div className="hm-multiples">
        {lines.map((l) => {
          const sym = curSym(l.currency);
          return (
            <figure key={l.cost_model_id} className="hm-multiple">
              <figcaption className="hm-multiple-head">
                <button type="button" className="hm-link-btn" onClick={() => navigate(`/portfolio/${l.cost_model_id}`)}>
                  {l.product}
                </button>
                <span className="hm-multiple-sub">
                  {l.supplier} · <span className={l.verdict === 'challenge' ? 'hm-tone-bad' : 'hm-tone-warn'}>{pct(l.gap_pct)}</span>
                  {' '}· {perUnit(l.price, l.currency, l.unit)} vs {perUnit(l.should_cost, l.currency, l.unit)}
                </span>
              </figcaption>
              <LineChart
                xLabels={l.points.map((p) => p.period)}
                series={[
                  { name: 'Price paid', values: l.points.map((p) => p.price), color: PAID, dots: 2 },
                  { name: 'Should-cost', values: l.points.map((p) => p.should_cost), color: SHOULD, dashed: true },
                ]}
                height={150}
                legend={false}
                formatY={(v) => `${sym}${Math.round(v)}`}
                formatValue={(v) => perUnit(v, l.currency, l.unit)}
                ariaLabel={`${l.product}, ${l.supplier}: price paid and should-cost by quarter`}
              />
            </figure>
          );
        })}
      </div>
    </>
  );
}

export function IndexMovesChart({ rows = [], currency = 'EUR', labelWidth = 170 }) {
  const navigate = useNavigate();
  if (!rows.length) return null;
  return (
    <HBars
      items={rows.map((r) => ({
        key: `${r.commodity_id}-${r.region}`,
        label: r.name,
        sub: `${r.line_count} ${r.line_count === 1 ? 'line' : 'lines'} · ${moneyShort(r.effect_per_year, currency, { signed: true })}/yr`,
        value: Math.abs(r.move_pct || 0),
        display: pct(r.move_pct),
        color: (r.move_pct || 0) > 0 ? 'var(--accent2)' : 'var(--accent)',
        to: r.to,
      }))}
      labelWidth={labelWidth}
      onItemClick={(it) => it.to && navigate(it.to)}
      ariaLabel="Index moves, % change"
    />
  );
}
