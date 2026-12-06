/* Index moves under our products (Category dashboard, profiles round): the
 * Price review rail's "Index moves" and the Market overview's "Index moves in
 * our cost models" as one panel. Data: home.index_moves
 * (services/journey_home_price._moved, every index that moved; Alerts reads
 * the same rows).
 *
 *   figures  net effect on should-cost a year (the Market overview's "Index
 *            moves on should-cost"), indexes moved, moves past the threshold
 *   chart    % move per index; under each, the lines it drives and the €/yr
 *            effect (both earlier panels' chart)
 *   table    each index's values at the two quarters, and the line it
 *            moves most (effect per unit and per year), with how many more
 */
import { Link } from 'react-router-dom';
import { Panel } from '../intel';
import { IndexMovesChart } from './HomeCharts';
import { moneyShort, pct, perUnit } from './format';
import './products-home.css';

const n = (k, one, many) => `${k} ${k === 1 ? one : many}`;
const num = (v) => (v == null ? '—' : Number(v).toLocaleString('en-GB', { maximumFractionDigits: 2 }));

export default function IndexMovesPanel({ rows = [], window: win, pastCount, thresholdLabel, currency = 'EUR' }) {
  const net = rows.reduce((s, r) => s + (r.effect_per_year || 0), 0);
  const caption = win?.from ? `${win.from} → ${win.to} · latest quarter with data against the one before` : 'Last two quarters with data';
  return (
    <Panel title="Index moves under our products" caption={caption} className="cd-moves">
      {!rows.length ? (
        <p className="hm-empty">No index behind these lines moved between the last two quarters with data.</p>
      ) : (
        <>
          <dl className="cd-figs">
            <div>
              <dt>Effect on should-cost</dt>
              <dd className={net > 0 ? 'hm-tone-bad' : net < 0 ? 'hm-tone-good' : ''}>
                {moneyShort(net, currency, { signed: true })}/yr
              </dd>
            </div>
            <div>
              <dt>Indexes moved</dt>
              <dd>{rows.length}</dd>
            </div>
            {pastCount != null && (
              <div>
                <dt>Past {thresholdLabel}</dt>
                <dd className={pastCount ? 'hm-tone-warn' : ''}>{pastCount}</dd>
              </div>
            )}
          </dl>
          <div className="cd-moves-body">
            <div className="cd-moves-chart">
              <IndexMovesChart rows={rows} currency={currency} labelWidth={200} />
            </div>
            <div className="hm-table-wrap cd-moves-table">
              <table className="hm-table">
                <thead>
                  <tr>
                    <th scope="col">Index</th>
                    <th scope="col" className="num">{win?.from && win?.to ? `${win.from} → ${win.to}` : 'Values'}</th>
                    <th scope="col">Line most affected</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => {
                    const top = (r.lines || [])[0];
                    const more = (r.lines || []).length - (top ? 1 : 0);
                    return (
                      <tr key={`${r.commodity_id}-${r.region}`}>
                        <td>
                          {r.to ? <Link to={r.to}>{r.name}</Link> : r.name}
                          <span className="hm-sub">{r.region}{r.stand_in ? ' · stand-in index' : ''}</span>
                        </td>
                        <td className="num">
                          {num(r.from_value)} → {num(r.to_value)}
                          <span className={`hm-sub ${(r.move_pct || 0) > 0 ? 'hm-tone-bad' : 'hm-tone-good'}`}>
                            {pct(r.move_pct)}
                            {(r.from_quarter !== win?.from || r.to_quarter !== win?.to) ? ` · ${r.from_quarter} → ${r.to_quarter}` : ''}
                          </span>
                        </td>
                        <td className="cd-line-cell">
                          {top ? (
                            <>
                              <Link to={`/portfolio/${top.cost_model_id}`}>{top.product}</Link>
                              <span className="cd-lines-sup"> · {top.supplier}</span>
                              <span className="hm-sub">
                                {perUnit(top.effect_per_unit, top.currency, top.unit, { signed: true })}
                                {top.effect_per_year ? ` · ${moneyShort(top.effect_per_year, currency, { signed: true })}/yr` : ''}
                                {more > 0 ? ` · ${n(more, 'more line', 'more lines')}` : ''}
                              </span>
                            </>
                          ) : <span className="hm-muted">—</span>}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
          <p className="hm-note">
            % change of each index between the two quarters; under it, the lines it drives and the effect on their
            should-cost at the last four quarters’ volume. A market move, not savings potential.
          </p>
        </>
      )}
    </Panel>
  );
}
