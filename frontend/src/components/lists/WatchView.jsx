import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import api, { formatApiError } from '../../api';
import ComingUp from '../home-price/ComingUp';
import RadarView from '../RadarView';
import { HBars } from '../charts';
import ProductsTable from './ProductsTable';
import { fmtCompact, fmtPct, productHomeHref } from './listMeta';
import { familyParam } from './oldAddresses';
import { PER_YEAR_LABEL } from '../../utils/currency';
import { quarterKey } from '../home-price/format';
import { moneyShort } from '../../utils/format';
import '../../styles/j-home-price.css';
import './views.css';

/* Monitor: what to keep an eye on, with dates (consolidation, Nov 2026;
 * restore round). The /monitor page and Portfolio's Monitor tab render it.
 *
 *   Family filter      staging Monitor's family filter, on the family id
 *   Index moves        the indexes under our lines, as a chart; each bar opens
 *                      its index page (the J1 home keeps the per-line detail)
 *   Coming up          notice dates, radar windows, action due dates (90 days)
 *   Radar              every open window, its coverage and market signals
 *                      (staging's Monitor "Radar" view; kept high on the page)
 *   Price drift        every line against its should-cost, as on staging's
 *                      Monitor: above threshold first, then within threshold,
 *                      then the rest, each with its gap bar
 *   Prices awaited     lines with no price yet for their should-cost quarter
 *
 * The index moves, the dates and each line's reason come from
 * GET /api/journeys/home/price-rise (one read, the J1 home's); the lines are
 * the working list's rows. The family filter narrows the moves, the lines and
 * the prices awaited; the dates and the radar are team-wide. */

const isAwaited = (ln) => !!ln.should_cost_period
  && (!ln.last_price_period || quarterKey(ln.last_price_period) < quarterKey(ln.should_cost_period));

/* `currency`: the list's reporting currency, or null when its lines are in
 * several currencies (then no total is added up). */
export default function WatchView({ teamId, products, threshold, onBuild, currency }) {
  const location = useLocation();
  const navigate = useNavigate();
  const radarRef = useRef(null);
  const [home, setHome] = useState(null);
  const [error, setError] = useState(null);
  const [params, setParams] = useSearchParams();
  const family = params.get('family') || 'all';
  const setFamily = (v) => setParams((prev) => {
    const out = new URLSearchParams(prev);
    if (!v || v === 'all') out.delete('family'); else out.set('family', v);
    return out;
  }, { replace: true });

  useEffect(() => {
    if (!teamId) return undefined;
    let cancelled = false;
    setHome(null); setError(null);
    api.get('/api/journeys/home/price-rise', { params: { team_id: teamId, dashboard: false } })
      .then(({ data }) => { if (!cancelled) setHome(data); })
      .catch((e) => { if (!cancelled) setError(formatApiError(e)); });
    return () => { cancelled = true; };
  }, [teamId]);

  // An old Monitor link carried a family name: read it as the family's id.
  useEffect(() => {
    if (!products.length) return;
    const fixed = familyParam(family, products);
    if (fixed) setFamily(fixed);
  }, [products, family]); // eslint-disable-line react-hooks/exhaustive-deps

  // A radar link lands with #radar: scroll once the sections above it have
  // their content, so it does not slide away.
  useEffect(() => {
    if (location.hash === '#radar' && radarRef.current && (home || error)) {
      radarRef.current.scrollIntoView({ block: 'start' });
    }
  }, [location.hash, home, error]);

  const families = useMemo(() => {
    const m = new Map();
    products.forEach((p) => {
      const k = p.family?.id ?? 'none';
      if (!m.has(k)) m.set(k, { id: k, name: p.family?.name || 'No family', n: 0 });
      m.get(k).n += 1;
    });
    return [...m.values()].sort((a, b) => (a.id === 'none') - (b.id === 'none') || a.name.localeCompare(b.name));
  }, [products]);
  const inFamily = useMemo(() => products.filter((p) => family === 'all' || String(p.family?.id ?? 'none') === family),
    [products, family]);
  const familyLines = useMemo(() => new Set(inFamily.flatMap((p) => p.lines.map((ln) => ln.cost_model_id))), [inFamily]);

  // Every line, as staging's Monitor drift table listed them: above threshold
  // first, then within threshold, then the rest; a product's savings potential
  // is the sum of its lines above should-cost.
  const rank = (ln) => ({ above: 0, watch: 1, agreed: 2, ok: 3 }[ln.status] ?? 4);
  const watch = useMemo(() => inFamily
    .map((p) => {
      const lines = [...p.lines].sort((a, b) => rank(a) - rank(b));
      const money = lines.reduce((s, ln) => s + Math.max(0, ln.money_per_year || 0), 0);
      return { ...p, lines, money_per_year: p.currency && money > 0 ? money : null };
    })
    .filter((p) => p.lines.length)
    .sort((a, b) => rank(a.lines[0]) - rank(b.lines[0])
      || (b.money_per_year || 0) - (a.money_per_year || 0)), [inFamily]);
  // Each overpaid line's reason, as plain facts from the J1 home payload
  // ("Price +16.4% over should-cost …; above the 10% threshold.").
  const whyOf = useMemo(() => new Map([...(home?.needs_decision || []), ...(home?.watch || [])]
    .filter((ln) => ln.why).map((ln) => [ln.cost_model_id, ln.why])), [home]);
  const watchLines = useMemo(() => watch.flatMap((p) => p.lines).filter((ln) => ln.status === 'above' || ln.status === 'watch'), [watch]);
  const allLines = useMemo(() => watch.reduce((n, p) => n + p.lines.length, 0), [watch]);
  const nAbove = watchLines.filter((ln) => ln.status === 'above').length;
  const watchTotal = currency ? watchLines.reduce((s, ln) => s + Math.max(0, ln.money_per_year || 0), 0) : 0;
  const awaited = useMemo(() => inFamily.flatMap((p) => p.lines.filter(isAwaited).map((ln) => ({ ...ln, product: p }))),
    [inFamily]);

  // Index moves on the family's lines: each index keeps only those lines, and
  // its effect is theirs.
  const moved = useMemo(() => {
    const rows = home?.moved || [];
    if (family === 'all') return rows;
    return rows.map((r) => {
      const lines = (r.lines || []).filter((l) => familyLines.has(l.cost_model_id));
      return {
        ...r, lines, line_count: lines.length,
        effect_per_year: lines.reduce((s, l) => s + (l.effect_per_year || 0), 0),
      };
    }).filter((r) => r.lines.length);
  }, [home, family, familyLines]);

  const topSupplier = home?.needs_decision?.[0]?.supplier || home?.watch?.[0]?.supplier;
  const win = home?.moved_window;

  return (
    <div className="jlv">
      <div className="jl-filters jlv-filters">
        <label className="jl-filters-lbl" htmlFor="mon-family">Family</label>
        <select id="mon-family" className="ca-select" value={family} onChange={(e) => setFamily(e.target.value)}>
          <option value="all">All families ({products.length})</option>
          {families.map((f) => <option key={f.id} value={String(f.id)}>{f.name} ({f.n})</option>)}
        </select>
        {family !== 'all' && <span className="jl-count">Dates and the radar cover every family.</span>}
      </div>

      <div className="jlv-pair">
        <section className="jlv-section jlv-boxed" aria-labelledby="jlv-moved">
          <h2 className="jlv-h2" id="jlv-moved">
            Index moves{win?.from && win?.to ? <span className="jlv-count">{win.from} → {win.to}</span> : null}
          </h2>
          {error ? <div className="jlv-error">The index moves could not be loaded: {error}</div>
            : !home ? <div className="jlv-muted" role="status">Loading…</div>
              : moved.length === 0 ? <div className="jlv-muted">No index under these lines moved.</div>
                : (
                  <>
                    <div className="jlv-chart">
                      <HBars
                        items={moved.map((r) => ({
                          key: `${r.commodity_id}-${r.region}`, label: r.name,
                          sub: `${r.line_count} line${r.line_count === 1 ? '' : 's'} · ${moneyShort(r.effect_per_year, home.reporting_currency || currency || 'EUR', { signed: true })}/yr`,
                          value: Math.abs(r.move_pct || 0), display: fmtPct(r.move_pct), to: r.to,
                          color: (r.move_pct || 0) > 0 ? 'var(--accent2)' : 'var(--accent)',
                        }))}
                        labelWidth={190} ariaLabel="Index moves, % change"
                        onItemClick={(it) => it.to && navigate(it.to)}
                      />
                    </div>
                    <table className="jlv-moved-lines">
                      <caption className="jlv-note">
                        Supply lines each index drives, and the effect on their should-cost at the last four quarters&apos; volume. A market move, not savings potential.
                      </caption>
                      <tbody>
                        {moved.map((r) => {
                          const ccy = home.reporting_currency || currency || 'EUR';
                          const top = [...(r.lines || [])].sort((a, b) => Math.abs(b.effect_per_year || 0) - Math.abs(a.effect_per_year || 0));
                          return top.slice(0, 3).map((l, i) => (
                            <tr key={`${r.commodity_id}-${r.region}-${l.cost_model_id}`}>
                              <th scope="row">{i === 0 ? r.name : ''}</th>
                              <td><Link to={`/portfolio/${l.cost_model_id}`}>{l.product}</Link> · {l.supplier}</td>
                              <td className="num">{moneyShort(l.effect_per_year, ccy, { signed: true })}/yr</td>
                            </tr>
                          )).concat(top.length > 3 ? [(
                            <tr key={`${r.commodity_id}-${r.region}-more`}>
                              <th scope="row" />
                              <td colSpan={2}><Link to={r.to}>{top.length - 3} more lines on the index page</Link></td>
                            </tr>
                          )] : []);
                        })}
                      </tbody>
                    </table>
                  </>
                )}
        </section>
        <section className="jlv-section jlv-boxed" aria-labelledby="jlv-coming">
          <h2 className="jlv-h2" id="jlv-coming">Coming up</h2>
          <p className="jlv-lede">Notice deadlines, radar windows and action due dates, next {home?.coming_up?.horizon_days || 90} days. Overdue first.</p>
          {error ? <div className="jlv-error">The dates could not be loaded: {error}</div>
            : !home ? <div className="jlv-muted" role="status">Loading…</div>
              : <ComingUp data={home.coming_up} topSupplier={topSupplier} limit={8} />}
        </section>
      </div>

      <section className="jlv-section" id="radar" ref={radarRef} aria-labelledby="jlv-radar">
        <h2 className="jlv-h2" id="jlv-radar">Radar</h2>
        <p className="jlv-lede">
          Windows with a date: contract notices, index moves past the threshold, buy windows and market signals,
          each with the products it touches.
        </p>
        <RadarView />
      </section>

      <section className="jlv-section" aria-labelledby="jlv-little">
        <h2 className="jlv-h2" id="jlv-little">
          Price drift <span className="jlv-count">{allLines} line{allLines === 1 ? '' : 's'}</span>
        </h2>
        <p className="jlv-lede">
          Above should-cost: {nAbove} above the {threshold} threshold, {watchLines.length - nAbove} within it.
          {watchTotal > 0 && <> {PER_YEAR_LABEL}: <b>{fmtCompact(watchTotal, currency)}</b>.</>}
        </p>
        {watch.length ? (
          <ProductsTable products={watch} threshold={threshold} onBuild={onBuild} lineNote={(ln) => whyOf.get(ln.cost_model_id)} />
        ) : (
          <div className="jlv-muted">No supply lines in this family.</div>
        )}
      </section>

      {awaited.length > 0 && (
        <section className="jlv-section" aria-labelledby="jlv-awaited">
          <h2 className="jlv-h2" id="jlv-awaited">Prices awaited <span className="jlv-count">{awaited.length}</span></h2>
          <p className="jlv-lede">Should-cost priced at a newer quarter than the last price paid.</p>
          <ul className="jlv-awaited">
            {awaited.map((ln) => (
              <li key={ln.cost_model_id}>
                <Link className="jlv-link" to={productHomeHref(ln.cost_model_id)}>{ln.product.name} · {ln.supplier_name || 'No supplier'}</Link>
                <span className="jlv-muted-inline">
                  {ln.should_cost_period} awaited{ln.last_price_period ? ` · last price ${ln.last_price_period}` : ' · no price yet'}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

    </div>
  );
}
