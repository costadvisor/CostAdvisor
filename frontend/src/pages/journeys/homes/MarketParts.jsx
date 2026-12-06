/* The Market overview's charts and table (J3 home, restore round R1). Chart
 * kit only (components/charts), theme tokens only. Data from
 * GET /api/journeys/home/market (services/journey_home_market.py).
 *
 *   <IndexMovesBars rows={team.index_moves} />     indexes behind our cost models, signed % move
 *   <LibraryMovesBars movers={library.movers} />   largest 3-month cost index moves in the Library
 *   <FollowedProducts team={team} />               each followed product's cost index, 12 months
 *
 * Up (dearer) = --accent2, down (cheaper) = --accent, as on Monitor. */
import { Link, useNavigate } from 'react-router-dom';
import { HBars, Sparkline } from '../../../components/charts';
import { fmt } from '../../../components/intel';
import { moneyShort } from '../../../utils/format';
import {
  CYCLE_WORDS, DIRECTION_WORDS, chemicalHref, indexHref, moveTone, portfolioHref, pts, reportHref,
} from '../../../components/market/marketUtil';

const UP = 'var(--accent2)';
const DOWN = 'var(--accent)';
const toneCls = { up: 'hm-tone-bad', down: 'hm-tone-good', flat: '' };

export function IndexMovesBars({ rows = [] }) {
  const navigate = useNavigate();
  if (!rows.length) return <p className="hm-empty">No index behind the team’s cost models moved between the last two quarters with data.</p>;
  return (
    <HBars
      items={rows.map((r) => ({
        key: `${r.commodity_id}`,
        label: r.name,
        sub: [
          `${r.product_count} ${r.product_count === 1 ? 'line' : 'lines'}`,
          r.per_year != null ? `${moneyShort(r.per_year, r.currency, { signed: true })}/yr` : null,
        ].filter(Boolean).join(' · '),
        value: Math.abs(r.change_pct || 0),
        display: fmt.pct(r.change_pct),
        color: (r.change_pct || 0) > 0 ? UP : DOWN,
        to: indexHref(r.commodity_id, r.region),
      }))}
      labelWidth={170}
      onItemClick={(it) => navigate(it.to)}
      ariaLabel="Index moves in the team's cost models, % change"
    />
  );
}

export function LibraryMovesBars({ movers, ourPids = {}, n = 5 }) {
  const navigate = useNavigate();
  const rows = [...(movers?.up || []).slice(0, n), ...(movers?.down || []).slice(0, n)];
  if (!rows.length) return <p className="hm-empty">No cost index moved by more than half a point over three months.</p>;
  return (
    <HBars
      items={rows.map((r) => ({
        key: r.pid,
        label: r.name,
        sub: [ourPids[r.pid] ? 'In Portfolio' : null, r.family, r.region].filter(Boolean).join(' · '),
        value: Math.abs(r.move_3m || 0),
        display: pts(r.move_3m),
        color: r.move_3m > 0 ? UP : DOWN,
        to: chemicalHref(r.pid, { region: r.region }),
      }))}
      labelWidth={190}
      onItemClick={(it) => navigate(it.to)}
      ariaLabel="Largest cost index moves over three months"
    />
  );
}

function Gap({ m }) {
  const g = m.gap;
  if (!g) {
    return m.cost_model_id
      ? <Link to={portfolioHref(m.cost_model_id)} className="hm-muted-link">No price</Link>
      : <span className="hm-muted">—</span>;
  }
  const cls = g.pct > 5 ? 'hm-tone-bad' : g.pct < -2 ? 'hm-tone-good' : '';
  return (
    <Link to={portfolioHref(g.cost_model_id)} className={cls}
      title={`${g.supplier || 'Supplier'}: price paid against should-cost, ${g.period || ''}`}>
      {fmt.pct(g.pct)}
      <span className="hm-sub">{g.supplier}</span>
    </Link>
  );
}

/* Producers of followed products, in a region we buy in, that are not yet
 * our suppliers. The evidence level always shows; a lead, not a qualified
 * source. Each opens the producer; each product opens its Producers tab. */
export function ProducersNotSuppliers({ team }) {
  const rows = team.makers_to_know || [];
  if (!rows.length) return <p className="hm-empty">No other producer in our purchasing regions is listed for the followed products.</p>;
  return (
    <>
      <ul className="hm-plist">
        {rows.map((m) => (
          <li key={m.producer_id}>
            <div className="hm-plist-main">
              <Link to={`/intelligence/suppliers/${encodeURIComponent(m.producer_id)}`}>{m.name}</Link>
              <span className="hm-sub">
                {[m.hq || 'HQ not stated', m.region_uncertain ? 'region not stated' : (m.regions || []).join(', ')].filter(Boolean).join(' · ')}
              </span>
              <span className="hm-plist-for">
                {m.chemicals.slice(0, 2).map((c) => (
                  <Link key={c.pid} to={chemicalHref(c.pid, { tab: 'makers' })}>{c.name}</Link>
                ))}
                {m.chemicals.length > 2 && <span className="hm-muted">+{m.chemicals.length - 2}</span>}
              </span>
            </div>
            {m.evidence?.label && <span className={`jm-ev jm-ev-${m.evidence.code}`}>{m.evidence.label}</span>}
          </li>
        ))}
      </ul>
      <p className="hm-note">Leads, not qualified sources: check the evidence level first.</p>
    </>
  );
}

/* Market reports covering the product lines of followed products. */
export function MarketReports({ team }) {
  const rows = team.reports || [];
  if (!rows.length) return <p className="hm-empty">No market report covers the product lines of followed products.</p>;
  return (
    <ul className="hm-plist">
      {rows.slice(0, 6).map((r) => (
        <li key={r.slug}>
          <div className="hm-plist-main">
            <Link to={reportHref(r.line.id, r.slug)}>{r.name}</Link>
            <span className="hm-sub">
              {r.as_of_label || 'Undated'} · {r.our_products.slice(0, 2).join(', ')}{r.our_products.length > 2 ? ` +${r.our_products.length - 2}` : ''}
            </span>
          </div>
          {r.out_of_date && (
            <span className="jm-ev jm-ev-weak" title="Some figures no longer match the current data">
              {r.stale_sections} {r.stale_sections === 1 ? 'section' : 'sections'} may be out of date
            </span>
          )}
        </li>
      ))}
    </ul>
  );
}

export function FollowedProducts({ team }) {
  const rows = team.markets || [];
  if (!rows.length) {
    return <p className="hm-empty">No product in Portfolio is linked to a Library formula yet.</p>;
  }
  return (
    <div className="hm-table-wrap">
      <table className="hm-table hm-followed">
        <thead>
          <tr>
            <th scope="col">Product</th>
            <th scope="col" className="hm-col-spark">Cost index, 12 months</th>
            <th scope="col" className="num">Index</th>
            <th scope="col" className="num">3 months</th>
            <th scope="col">Range</th>
            <th scope="col">Next 6 months</th>
            <th scope="col" className="num" title="Price paid against should-cost, the supplier line furthest above">Gap</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((m) => {
            const mk = m.market;
            const tone = moveTone(mk?.move_3m);
            const dir = mk?.direction_6m;
            return (
              <tr key={m.product_id}>
                <td>
                  <Link to={chemicalHref(m.pid, { region: mk?.region })}>{m.name}</Link>
                  <span className="hm-sub">{mk ? mk.region : 'No Library cost index'}</span>
                </td>
                <td className="hm-col-spark">
                  {mk?.spark?.length > 1
                    ? <Sparkline data={mk.spark} width={120} height={28} baseline={100}
                        label={`${m.name}: cost index ${mk.spark_from} to ${mk.spark_to}`} />
                    : <span className="hm-muted">—</span>}
                </td>
                <td className="num">{mk ? fmt.index(mk.index_now) : '—'}</td>
                <td className={`num ${toneCls[tone]}`}>{mk?.move_3m != null ? pts(mk.move_3m) : '—'}</td>
                <td>{mk?.cycle ? CYCLE_WORDS[mk.cycle.position] || '—' : '—'}</td>
                <td className={dir ? toneCls[dir.dir === 'flat' ? 'flat' : dir.dir] : ''}>
                  {dir ? <>{DIRECTION_WORDS[dir.dir]}<span className="hm-sub">{dir.dir === 'flat' ? `to ${dir.to_label}` : `${pts(dir.points)} by ${dir.to_label}`}</span></> : <span className="hm-muted">No forecast</span>}
                </td>
                <td className="num"><Gap m={m} /></td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
