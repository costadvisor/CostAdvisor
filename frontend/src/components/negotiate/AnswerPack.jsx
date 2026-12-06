/* The printable negotiation brief: /negotiate/:id?print=1 (journeys build).
 *
 * Two packs from one brief:
 *  - Supplier pack (default): safe to hand over. Their price against the
 *    should-cost, the rise over the year against what its costs did, and each
 *    cost line's index move. No floor, no counter range, no other supplier's
 *    price (commercially confidential), no Library talking points (licensed),
 *    no call script and no AI paragraph.
 *  - Internal pack: adds the counter range, the floor, the leverage and the
 *    talking points, for the buyer's own file.
 * The on-screen bar does not print; the page is white so what you see is the
 * printout. */
import { Link, useSearchParams } from 'react-router-dom';
import {
  pct, perUnit, signedPerUnit, roughMoney, fmtQty, fmtDate, talkingPointStats, priceWords, moneyFigures,
} from './answerKit';
import { PER_YEAR_LABEL, SPEND_LABEL } from '../../utils/currency';

const slug = (s) => (s || '').replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '');
const cls = (v) => (v == null || Math.abs(v) < 0.5 ? '' : v > 0 ? 'pp-up' : 'pp-down');

export default function AnswerPack({ b, costModelId, money }) {
  const [params, setParams] = useSearchParams();
  const pack = params.get('pack') === 'internal' ? 'internal' : 'supplier';
  const setPack = (p) => setParams(prev => {
    const n = new URLSearchParams(prev);
    if (p === 'internal') n.set('pack', 'internal'); else n.delete('pack');
    return n;
  }, { replace: true });
  const { currency: cur, unit, current_should_cost: sc } = b;
  const internal = pack === 'internal';
  const hasAsk = b.current_actual_price != null;
  const total = b.drivers.reduce((s, d) => s + (d.component_cost || 0), 0) || sc;
  const tp = talkingPointStats(b.drivers);
  const m = moneyFigures(b, money);
  const year = b.rise_from_label ? `${b.rise_from_label} → ${b.as_of_label}` : 'last year';

  const print = () => {
    const prev = document.title;
    document.title = `${internal ? 'internal' : 'answer'}-pack-${slug(b.product_name)}-${slug(b.supplier_name)}-${b.as_of_label || ''}`;
    window.print();
    setTimeout(() => { document.title = prev; }, 500);
  };

  // Talking points grouped by index (two lines can follow one index).
  const byIndex = [];
  const seen = new Set();
  b.drivers.forEach(d => {
    if (!d.commodity_id || !d.talking_points?.length || seen.has(d.commodity_id)) return;
    seen.add(d.commodity_id);
    byIndex.push(d);
  });

  return (
    <div className="jb-printmode jb-page">
      <div className="jb-printbar">
        <Link to={`/negotiate/${costModelId}`} className="ca-btn ca-btn-ghost ca-btn-sm">← Negotiation brief</Link>
        <div className="jb-seg" role="group" aria-label="Which pack">
          <button type="button" aria-pressed={!internal} onClick={() => setPack('supplier')}>For the supplier</button>
          <button type="button" aria-pressed={internal} onClick={() => setPack('internal')}>Internal</button>
        </div>
        <div className="jb-actions">
          <button type="button" className="ca-btn ca-btn-ghost ca-btn-sm" onClick={print}>Print / save as PDF</button>
          <Link to={`/negotiate/${costModelId}/prep`} className="ca-btn ca-btn-sm ca-btn-primary">Prepare negotiation</Link>
        </div>
      </div>
      <p className="ca-no-print" style={{ fontSize: 11, color: 'var(--muted)', margin: '0 0 12px' }}>
        {internal
          ? 'Internal brief: not to be sent. It shows the counter range, the floor, other suppliers’ prices and licensed Library text.'
          : 'Supplier version: safe to share. It leaves out the counter range, the floor, other suppliers’ prices and the Library’s talking points.'}
      </p>

      <article className="jb-paper">
        <div className="pp-top">
          <div>
            <div className="pp-brand">CostAdvisor · {internal ? 'Internal negotiation brief' : 'Cost review'}
              {internal && <span className="pp-tag">Do not send</span>}
            </div>
            <h1>{b.product_name}</h1>
            <div style={{ fontSize: 11, color: '#444' }}>
              {[b.supplier_name, b.destination_country, b.incoterm].filter(Boolean).join(' · ')}
            </div>
          </div>
          <div className="pp-meta">
            <div>Latest quarter with prices: <strong>{b.as_of_label}</strong></div>
            <div>Prices per {unit}, {cur}</div>
            {/* The reader's own date: an ISO (UTC) date read "20 Nov" at 00:13 in Paris. */}
            <div>Prepared {new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}</div>
          </div>
        </div>

        <div className="pp-kpis">
          <div className="pp-kpi">
            {/* Supplier pack: addressed to them, so "Your price". Internal: what
                we pay, "their ask" only once an ask is logged (priceWords). */}
            <div className="l">{internal ? priceWords(b).label : 'Your price'}</div>
            <div className="v">{hasAsk ? perUnit(b.current_actual_price, cur, unit, sc) : '—'}</div>
            <div className="s">
              {internal && !b.price_is_ask ? `last price paid, ${b.as_of_label}` : b.as_of_label}
              {b.price_change_pct != null && ` · ${pct(b.price_change_pct)} since ${b.rise_from_label}`}
            </div>
          </div>
          <div className="pp-kpi">
            <div className="l">Should-cost</div>
            <div className="v">{perUnit(sc, cur, unit, sc)}</div>
            <div className="s">{b.should_cost_change_pct != null ? `${pct(b.should_cost_change_pct)} since ${b.rise_from_label}` : 'from published indexes'}</div>
          </div>
          <div className="pp-kpi">
            <div className="l">Difference</div>
            <div className="v">{hasAsk ? signedPerUnit(b.gap, cur, unit, sc) : '—'}</div>
            <div className="s">{b.gap_pct != null ? `${Math.abs(b.gap_pct).toFixed(1)}% ${b.gap_pct >= 0 ? "above" : "below"} the should-cost` : ''}</div>
          </div>
        </div>

        {hasAsk && b.price_then != null && b.should_cost_change_pct != null && (
          <p>
            In {b.rise_from_label} the price was {perUnit(b.price_then, cur, unit, sc)}. Since then it has moved{' '}
            {pct(b.price_change_pct)}, while the costs behind this product moved {pct(b.should_cost_change_pct)}.
            Carried forward by its costs, that price is {perUnit(b.fair_price_now, cur, unit, sc)} today.
          </p>
        )}

        <h2>What each cost line&apos;s index did</h2>
        <table>
          <thead>
            <tr>
              <th>Cost line</th><th>Follows index</th><th className="r">Share</th>
              <th className="r">{year}</th><th className="r">Since {b.base_period_label}</th>
            </tr>
          </thead>
          <tbody>
            {b.drivers.map((d, i) => (
              <tr key={i}>
                <td style={{ fontWeight: 600 }}>{d.component_label}</td>
                <td>{d.index_name || 'fixed'}</td>
                <td className="r">{Math.round((d.component_cost / total) * 100)}%</td>
                <td className={`r ${cls(d.window_change_pct)}`}>{d.commodity_id ? pct(d.window_change_pct) : '—'}</td>
                <td className={`r ${cls(d.index_change_pct)}`}>{d.commodity_id ? pct(d.index_change_pct) : '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>

        {internal && (
          <div className="pp-grid">
            <div>
              <h2>Counter range</h2>
              {b.counter ? (
                <table>
                  <tbody>
                    <tr><td>Open at</td><td className="r"><strong>{perUnit(b.counter.open, cur, unit, sc)}</strong></td></tr>
                    <tr><td>Aim to settle at (should-cost)</td><td className="r"><strong>{perUnit(b.counter.target, cur, unit, sc)}</strong></td></tr>
                    <tr><td>Accept no more than{b.counter.ceiling_supplier ? ` (${b.counter.ceiling_supplier})` : ''}</td><td className="r"><strong>{perUnit(b.counter.ceiling, cur, unit, sc)}</strong></td></tr>
                    {b.current_floor != null && <tr><td>Floor, cost before supplier margin</td><td className="r">{perUnit(b.current_floor, cur, unit, sc)}</td></tr>}
                  </tbody>
                </table>
              ) : <p>No counter: the price is not above the should-cost.</p>}
            </div>
            <div>
              <h2>Leverage</h2>
              <table>
                <tbody>
                  {(b.other_suppliers || []).slice(0, 3).map(o => (
                    <tr key={o.cost_model_id}>
                      <td>{o.supplier_name} <span style={{ color: '#666' }}>({[o.destination_country, o.period_label].filter(Boolean).join(', ')})</span></td>
                      <td className="r"><strong>{perUnit(o.price, cur, unit, sc)}</strong></td>
                    </tr>
                  ))}
                  {m.perYear != null && (
                    <tr><td>{PER_YEAR_LABEL} (gap × {fmtQty(m.volume, unit)} bought in the last four quarters)</td><td className="r" style={{ whiteSpace: 'nowrap' }}><strong>about {roughMoney(m.perYear, cur)}</strong></td></tr>
                  )}
                  {m.spend != null && (
                    <tr><td>{SPEND_LABEL} (paid for the same volume: each quarter&apos;s price × its volume)</td><td className="r" style={{ whiteSpace: 'nowrap' }}>about {roughMoney(m.spend, cur)}</td></tr>
                  )}
                  {/* Internal only: leads for a second source, never shown to the supplier. */}
                  {(b.could_supply || []).length > 0 && (
                    <tr><td colSpan={2}>Could also supply (Library): {b.could_supply.slice(0, 3).map(m => m.name).join(', ')}</td></tr>
                  )}
                  {(b.related_actions || []).slice(0, 1).map(a => (
                    <tr key={a.id}><td colSpan={2}>Plan: {a.title} ({a.status}{a.due_date ? `, due ${fmtDate(a.due_date)}` : ''})</td></tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {internal && byIndex.length > 0 && (
          <>
            <h2>Library talking points ({tp.points} across {tp.indexes} indexes)</h2>
            {byIndex.map(d => (
              <div key={d.commodity_id} style={{ marginBottom: 6 }}>
                <div style={{ fontSize: 10.5, fontWeight: 700, color: '#111' }}>{d.index_name}</div>
                {d.talking_points.map((p, i) => (
                  <div key={i} className="pp-tp"><strong>{p.title}</strong>{p.body && <span> — {p.body}</span>}</div>
                ))}
              </div>
            ))}
          </>
        )}

        <div className="pp-foot">
          The should-cost is built bottom-up: each cost line&apos;s share of the formula follows a published index,
          measured from the formula&apos;s base quarter ({b.base_period_label}) to {b.as_of_label}.
          {internal ? ' Talking points are licensed Library content: not to be forwarded.' : ''}
        </div>
      </article>
    </div>
  );
}
