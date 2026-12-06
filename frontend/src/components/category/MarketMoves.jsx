import { Link } from 'react-router-dom';
import { moneyShort, pctSigned, periodLabel, strategyPath } from './jcat';

/* Cost index moves for the products the team buys in its categories: the
 * Library's cost index for each product (the market's shape, not the team's
 * price or should-cost), where it sits in its range, and the content
 * forecast (with its vintage). The last column applies the move to the
 * team's own spend on the product over the last four quarters: a scale for
 * the move, not a forecast. Each product opens its Library page.
 *
 *   <MarketMoves rows={home.market} currency="EUR" /> */

const CYCLE = { high: 'Top of range', low: 'Bottom of range', mid: 'Mid-range' };

const tone = (v) => (v > 0.5 ? 'hm-tone-bad' : v < -0.5 ? 'hm-tone-good' : '');

export default function MarketMoves({ rows = [], currency = 'EUR', limit = 6 }) {
  if (!rows.length) {
    return <p className="hm-empty">No product in these categories has a Library cost index.</p>;
  }
  const asOf = rows[0]?.data_as_of;
  const months = rows[0]?.move_months || 3;
  return (
    <div className="hm-table-wrap">
      <table className="hm-table">
        <thead>
          <tr>
            <th scope="col">Product</th>
            <th scope="col" className="num" title={asOf ? `${months} months to ${periodLabel(asOf)}` : undefined}>Cost index, {months} mo</th>
            <th scope="col">Range</th>
            <th scope="col" className="num">Forecast</th>
            <th scope="col" className="num" title="The cost index move applied to Spend (last 4 quarters) on the product">Spend effect</th>
          </tr>
        </thead>
        <tbody>
          {rows.slice(0, limit).map((m) => (
            <tr key={`${m.pid}-${m.region}`}>
              <td>
                <Link to={`/intelligence/products/${encodeURIComponent(m.pid)}?region=${m.region}`}>{m.product}</Link>
                {m.category?.name && <Link className="hm-sub" to={strategyPath(m.category.slug)}>{m.category.name}</Link>}
              </td>
              <td className={`num ${tone(m.move_pct)}`}>{pctSigned(m.move_pct)}</td>
              <td>{CYCLE[m.cycle_position] || '—'}</td>
              <td className="num" title={m.forecast_vintage ? `Library forecast, ${m.forecast_vintage}` : undefined}>
                {m.forecast_pct != null && !m.flat_forecast ? <>{pctSigned(m.forecast_pct)}<span className="hm-sub">to {periodLabel(m.forecast_to)}</span></> : '—'}
              </td>
              <td className={`num ${tone(m.move_pct)}`}>{m.effect_per_year == null ? '—' : `${moneyShort(m.effect_per_year, currency)}/yr`}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
