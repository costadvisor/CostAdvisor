/* The pieces of "the answer" (journeys build, package brief-prep): the brief,
 * the prep page and the printable answer pack share them, so the three can
 * never show two versions of one number.
 *
 * Every figure comes from the brief/prep endpoints (costing_engine,
 * negotiation_prep). Library talking points are licensed text: rendered here
 * as the index popup renders dossier pointers (title — body), never copied. */
import { Fragment, useState } from 'react';
import { Link } from 'react-router-dom';
import { fmtMoney, fmtPerUnit, PER_YEAR_LABEL, SPEND_LABEL } from '../../utils/currency';
import { HBars } from '../charts';
import '../../styles/j-brief.css';

/* ── Formatting ─────────────────────────────────────────────────────── */

export const perUnit = (v, cur, unit, scale) => fmtPerUnit(v, cur, unit, { scale });
export const signedPerUnit = (v, cur, unit, scale) => fmtPerUnit(v, cur, unit, { scale, signed: true });
export const pct = (v, dp = 1) => (v == null || !Number.isFinite(Number(v)) ? '—'
  : `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(dp)}%`);
export const pctClass = (v) => (v == null || Math.abs(v) < 0.5 ? 'flat' : v > 0 ? 'up' : 'down');
// Whole thousands for a yearly figure: "about €110k".
export const roughMoney = (v, cur) => {
  if (v == null) return '—';
  const a = Math.abs(v);
  if (a >= 1e6) return `${fmtMoney(v / 1e6, cur, { decimals: 1 })}m`;
  if (a >= 1e4) return `${fmtMoney(Math.round(v / 1e3), cur, { decimals: 0 })}k`;
  return fmtMoney(v, cur, { decimals: 0 });
};
export const fmtQty = (v, unit) => (v == null ? '—'
  : `${Math.round(v).toLocaleString('en-US')} ${unit || ''}`.trim());
export const fmtDate = (iso) => {
  if (!iso) return '';
  const d = new Date(`${iso}T00:00:00`);
  return Number.isNaN(d.getTime()) ? iso
    : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
};

/* One index has one page (C5): /indexes/<id>[?region=]. */
export const indexHref = (commodityId, region) => (commodityId
  ? `/indexes/${commodityId}${region ? `?region=${encodeURIComponent(region)}` : ''}`
  : null);

/* ── Negotiation flag (cost_models.negotiation_state) ──────────────── */

export const NEG_STATE = {
  none: { label: 'No flag', color: 'var(--muted)' },
  in_negotiation: { label: 'In negotiation', color: 'var(--accent3)' },
  under_review: { label: 'Under review', color: 'var(--accent4)' },
  agreed: { label: 'Agreed', color: 'var(--accent)' },
};

export function NegStateChip({ state, hideNone = false }) {
  const s = NEG_STATE[state || 'none'] || NEG_STATE.none;
  if (hideNone && (!state || state === 'none')) return <span style={{ color: 'var(--muted)' }}>—</span>;
  return (
    <span className={`jb-chip${state && state !== 'none' ? '' : ' muted'}`} style={{ color: s.color }}>
      <i aria-hidden /> {s.label}
    </span>
  );
}

/* ── The price being answered ──────────────────────────────────────── */

/* The price on these pages is the last price paid (actual_prices), not a
 * quote. "Supplier ask" only when the brief says an ask was logged
 * (price_is_ask); none is stored yet, so it reads "Last price paid". */
export const priceWords = (b) => (b?.price_is_ask
  ? { label: 'Supplier ask', lower: 'supplier ask' }
  : { label: 'Last price paid', lower: 'last price paid' });

// One value when both ends print the same ("€291/t", not "€291–€291/t").
export const counterText = (c, cur, unit, scale) => {
  const lo = perUnit(c.open, cur, unit, scale), hi = perUnit(c.ceiling, cur, unit, scale);
  return lo === hi ? lo : `${perUnit(c.open, cur, null, scale)}–${hi}`;
};

/* Why the most to accept is what it is. With no alternative between the
 * should-cost and the price paid, name the suppliers that are on record
 * (cheapest first) rather than say there are none. */
export function ceilingWhy(b, short = false) {
  const c = b.counter, cur = b.currency, unit = b.unit, sc = b.current_should_cost;
  if (c?.ceiling_basis === 'alternative') {
    return short ? `price paid to ${c.ceiling_supplier || 'another supplier'}`
      : `Price already paid to ${c.ceiling_supplier || 'another supplier'} for the same product. Above it, moving volume costs less.`;
  }
  const o = (b.other_suppliers || []).find(x => x.price != null);
  if (!o) {
    return short ? 'no alternative on record'
      : 'No other supplier of this product is on record, so the should-cost is also the most to accept.';
  }
  const name = o.supplier_name || 'Another supplier';
  const said = o.price <= sc
    ? `${name} charges ${perUnit(o.price, cur, unit, sc)}, below the should-cost`
    : `${name} charges more (${perUnit(o.price, cur, unit, sc)})`;
  return short ? said : `${said}, so the should-cost is the most to accept.`;
}

/* ── Price ladder: floor … counter … the price paid on one scale ───── */

export function PriceLadder({ floor, target, ask, counter, cur, unit, askLabel = 'Last price paid' }) {
  if (ask == null || target == null) return null;
  const pts = [floor, target, ask, counter?.open, counter?.ceiling].filter(v => v != null);
  const lo = Math.min(...pts), hi = Math.max(...pts);
  const pad = (hi - lo) * 0.04 || 1;
  const x = (v) => `${((v - (lo - pad)) / (hi - lo + 2 * pad)) * 100}%`;
  const scale = target;
  return (
    <div className="jb-ladder" role="img"
      aria-label={`Price scale: floor ${perUnit(floor, cur, unit, scale)}, should-cost ${perUnit(target, cur, unit, scale)}, ${askLabel.toLowerCase()} ${perUnit(ask, cur, unit, scale)}`}>
      <div className="jb-ladder-track" />
      <div className="jb-ladder-gap" style={{ left: x(target), width: `calc(${x(ask)} - ${x(target)})` }} />
      {counter && (
        <div className="jb-ladder-band" style={{ left: x(counter.open), width: `max(10px, calc(${x(counter.ceiling)} - ${x(counter.open)}))` }} />
      )}
      {counter && (
        <div className="jb-ladder-mark up" style={{ left: x((counter.open + counter.ceiling) / 2), color: 'var(--accent)' }}>
          <span className="l">Counter</span>
          <span className="v">{counterText(counter, cur, unit, scale)}</span>
        </div>
      )}
      <div className="jb-ladder-mark up" style={{ left: x(ask), color: 'var(--accent2)' }}>
        <span className="l">{askLabel}</span>
        <span className="v">{perUnit(ask, cur, unit, scale)}</span>
      </div>
      {floor != null && floor < target && (
        <div className="jb-ladder-mark down" style={{ left: x(floor), color: 'var(--accent4)' }}>
          <span className="v">{perUnit(floor, cur, unit, scale)}</span>
          <span className="l">Floor</span>
        </div>
      )}
      <div className="jb-ladder-mark down" style={{ left: x(target), color: 'var(--accent)' }}>
        <span className="v">{perUnit(target, cur, unit, scale)}</span>
        <span className="l">Should-cost</span>
      </div>
    </div>
  );
}

/* ── The recommended counter, every bound a named number ───────────── */

export function CounterSteps({ b, compact = false }) {
  const { counter: c, currency: cur, unit, current_should_cost: sc } = b;
  if (!c) return null;
  if (compact) {
    const rows = [
      ['Open at', c.open, 'var(--accent)', c.open_basis === 'fair_rise'
        ? `${b.rise_from_label} price moved by its costs`
        : c.open_basis === 'floor' ? 'the floor: last year’s price moved by its costs is lower still' : 'the should-cost'],
      ['Aim to settle at', c.target, 'var(--accent)', 'the should-cost'],
      ['Accept no more than', c.ceiling, 'var(--accent3)', ceilingWhy(b, true)],
    ];
    if (b.current_floor != null && b.current_floor < sc) {
      rows.push(['Floor', b.current_floor, 'var(--accent4)', 'cost before supplier margin, never a target']);
    }
    return (
      <ul className="jb-mini">
        {rows.map(([label, v, color, why]) => (
          <li key={label} style={{ gridTemplateColumns: 'minmax(0,1fr) auto' }}>
            <div style={{ minWidth: 0 }}>
              <div className="jb-line-name">{label}</div>
              <div className="jb-line-idx">{why}</div>
            </div>
            <span className="jb-pct" style={{ color, fontSize: 15 }}>{perUnit(v, cur, unit, sc)}</span>
          </li>
        ))}
      </ul>
    );
  }
  const openWhy = c.open_basis === 'fair_rise'
    ? <>The {b.rise_from_label} price ({perUnit(b.price_then, cur, unit, sc)}) carried forward by its cost change ({pct(b.should_cost_change_pct)}).</>
    : c.open_basis === 'floor'
      ? <>The floor. Last year&apos;s price carried forward by its costs is lower still, but below the floor the supplier loses money.</>
      : <>The should-cost: what the published indexes support today.</>;
  const ceilWhy = ceilingWhy(b);
  return (
    <>
      <div className="jb-counter">
        <div className="jb-counter-step">
          <div className="n">1 · Open at</div>
          <div className="v" style={{ color: 'var(--accent)' }}>{perUnit(c.open, cur, unit, sc)}</div>
          <div className="why">{openWhy}</div>
        </div>
        <div className="jb-counter-step">
          <div className="n">2 · Aim to settle at</div>
          <div className="v" style={{ color: 'var(--accent)' }}>{perUnit(c.target, cur, unit, sc)}</div>
          <div className="why">The should-cost, built line by line from the indexes below.</div>
        </div>
        <div className="jb-counter-step">
          <div className="n">3 · Accept no more than</div>
          <div className="v" style={{ color: 'var(--accent3)' }}>{perUnit(c.ceiling, cur, unit, sc)}</div>
          <div className="why">{ceilWhy}</div>
        </div>
      </div>
      {b.current_floor != null && b.current_floor < sc && (
        <div className="jb-note">
          Floor {perUnit(b.current_floor, cur, unit, sc)}: cost before the supplier&apos;s margin. A sanity check, never a target.
        </div>
      )}
    </>
  );
}

/* ── Library talking points, rendered as the index popup renders them ─ */

export function TalkingPoints({ points, indexName, href }) {
  if (!points?.length) return null;
  return (
    <div className="jb-tp-box">
      <div className="jb-tp-head">
        <span>LIBRARY TALKING POINTS · {indexName}</span>
        {href && <Link className="jb-link" to={href}>Index page</Link>}
      </div>
      {points.map((p, i) => (
        <div key={i} className="jb-tp-item">
          <strong>{p.title}</strong>
          {p.body && <span> — {p.body}</span>}
        </div>
      ))}
    </div>
  );
}

// 4 indexes, 10 points: counted per index, since two lines can follow one index.
export const talkingPointStats = (drivers) => {
  const byIndex = new Map();
  (drivers || []).forEach(d => { if (d.commodity_id && d.talking_points?.length) byIndex.set(d.commodity_id, d.talking_points.length); });
  return { indexes: byIndex.size, points: [...byIndex.values()].reduce((a, b) => a + b, 0) };
};

/* ── Cost decomposition: each cost line's share of the should-cost ──── */

// A phone gives a chart's labels less room, so its bars keep some width.
export const narrowScreen = () => typeof window !== 'undefined' && !!window.matchMedia?.('(max-width: 600px)').matches;

/* Staging's "Cost Decomposition" chart, on the chart kit: one bar per cost
 * line, its length the line's share of today's should-cost (the same share
 * the cost-lines table prints), largest first. */
export function CostDecomposition({ b }) {
  const { currency: cur, unit, current_should_cost: sc, drivers = [] } = b;
  const total = drivers.reduce((s, d) => s + (d.component_cost || 0), 0) || sc;
  if (!drivers.length || !total) return null;
  const items = [...drivers]
    .filter((d) => d.component_cost != null)
    .sort((x, y) => (y.component_cost || 0) - (x.component_cost || 0))
    .map((d) => {
      const share = (d.component_cost / total) * 100;
      return {
        key: d.component_label, label: d.component_label, sub: d.index_name || 'fixed, no index',
        value: share, display: `${perUnit(d.component_cost, cur, unit, sc)} · ${Math.round(share)}%`,
        color: d.commodity_id ? 'var(--accent4)' : 'var(--muted)',
      };
    });
  return (
    <HBars items={items} max={100} labelWidth={narrowScreen() ? 120 : 210}
      ariaLabel={`Cost decomposition: each cost line's share of the should-cost of ${perUnit(sc, cur, unit, sc)}`} />
  );
}

/* ── Cost lines: what each index did ────────────────────────────────── */

export function CostLines({ b, compact = false }) {
  const [open, setOpen] = useState(() => new Set());
  const { currency: cur, unit, current_should_cost: sc, drivers } = b;
  const total = drivers.reduce((s, d) => s + (d.component_cost || 0), 0) || sc;
  const toggle = (i) => setOpen(prev => { const n = new Set(prev); if (n.has(i)) n.delete(i); else n.add(i); return n; });
  const year = b.rise_from_label ? `${b.rise_from_label}→${b.as_of_label}` : 'Last year';
  // The product's Library page shows a monthly cost index (Jan 2023 = 100),
  // so the same input can read differently there (iron scrap −2.9% here,
  // +4.6% on the Library page). Say which measure this is.
  const footnote = (
    <div className="jb-note jb-lines-note">
      Index moves are quarter averages since {b.base_period_label}. The Library chart uses Jan 2023 = 100, so its figures differ.
    </div>
  );

  if (compact) {
    return (
      <>
      <ul className="jb-mini">
        <li aria-hidden style={{ gridTemplateColumns: 'minmax(0,1fr) auto auto', paddingTop: 0 }}>
          <span className="jb-lev-h">Cost line · share</span>
          <span className="jb-lev-h" style={{ textAlign: 'right' }}>{year}</span>
          <span className="jb-lev-h" style={{ textAlign: 'right' }}>since {b.base_period_label}</span>
        </li>
        {drivers.map((d, i) => {
          const href = indexHref(d.commodity_id, d.region);
          const n = d.talking_points?.length || 0;
          return (
            <li key={i} style={{ gridTemplateColumns: 'minmax(0,1fr) auto auto' }}>
              <div style={{ minWidth: 0 }}>
                <div className="jb-line-name">{d.component_label}
                  <span style={{ color: 'var(--muted)', fontWeight: 400 }}> · {Math.round((d.component_cost / total) * 100)}%</span>
                </div>
                <div className="jb-line-idx">
                  {d.index_name ? <>follows {href ? <Link to={href}>{d.index_name}</Link> : d.index_name}</> : 'fixed, no index'}
                  {n > 0 && <> · <button type="button" className="jb-tp-btn" style={{ padding: '2px 7px' }}
                    aria-expanded={open.has(i)} onClick={() => toggle(i)}>{n} talking point{n === 1 ? '' : 's'}</button></>}
                </div>
                {open.has(i) && <div style={{ marginTop: 8 }}><TalkingPoints points={d.talking_points} indexName={d.index_name} href={href} /></div>}
              </div>
              <span className={`jb-pct ${pctClass(d.window_change_pct)}`} style={{ textAlign: 'right', minWidth: 64 }} title={`Index move ${year}`}>{d.commodity_id ? pct(d.window_change_pct) : '—'}</span>
              <span className={`jb-pct ${pctClass(d.index_change_pct)}`} style={{ textAlign: 'right', minWidth: 64 }} title={`Index move since ${b.base_period_label}`}>{d.commodity_id ? pct(d.index_change_pct) : '—'}</span>
            </li>
          );
        })}
      </ul>
      {footnote}
      </>
    );
  }

  // Under 600 px each row stacks (name, then share · index moves · € effect),
  // labelled from data-label, instead of a table wider than the phone.
  return (
    <div style={{ overflowX: 'auto' }}>
      <table className="jb-lines">
        <thead>
          <tr>
            <th scope="col">Cost line</th>
            <th scope="col" className="r">Share of today&apos;s should-cost</th>
            <th scope="col" className="r">Index, {year}</th>
            <th scope="col" className="r">Index since {b.base_period_label}</th>
            <th scope="col" className="r">Should-cost moved since {b.base_period_label}</th>
            <th scope="col" className="r">Library</th>
          </tr>
        </thead>
        <tbody>
          {drivers.map((d, i) => {
            const href = indexHref(d.commodity_id, d.region);
            const n = d.talking_points?.length || 0;
            const isOpen = open.has(i);
            return (
              <Fragment key={i}>
                <tr className={isOpen ? 'jb-open' : undefined}>
                  <td>
                    <div className="jb-line-name">{d.component_label}</div>
                    <div className="jb-line-idx">
                      {d.index_name
                        ? <>follows {href ? <Link to={href}>{d.index_name}</Link> : d.index_name}{d.is_proxy ? ' (stand-in)' : ''}</>
                        : 'fixed, no index'}
                    </div>
                  </td>
                  <td className="r" data-label="Share" style={{ color: 'var(--text-secondary)' }}>{Math.round((d.component_cost / total) * 100)}%</td>
                  <td className={`r${d.commodity_id ? '' : ' jb-none'}`} data-label={year}><span className={`jb-pct ${pctClass(d.window_change_pct)}`}>{d.commodity_id ? pct(d.window_change_pct) : '—'}</span></td>
                  <td className={`r${d.commodity_id ? '' : ' jb-none'}`} data-label={`since ${b.base_period_label}`}><span className={`jb-pct ${pctClass(d.index_change_pct)}`}>{d.commodity_id ? pct(d.index_change_pct) : '—'}</span></td>
                  <td className={`r${d.commodity_id ? '' : ' jb-none'}`} data-label="Should-cost"><span className={`jb-pct ${pctClass(d.contribution_to_gap)}`}>{d.commodity_id ? signedPerUnit(d.contribution_to_gap, cur, unit, sc) : '—'}</span></td>
                  <td className={`r${n > 0 ? '' : ' jb-none'}`}>
                    {n > 0
                      ? <button type="button" className="jb-tp-btn" aria-expanded={isOpen} onClick={() => toggle(i)}>
                          {n} talking point{n === 1 ? '' : 's'} {isOpen ? '▴' : '▾'}
                        </button>
                      : <span style={{ color: 'var(--muted)', fontSize: 11 }}>{d.commodity_id ? 'none yet' : ''}</span>}
                  </td>
                </tr>
                {isOpen && (
                  <tr className="jb-tp-row"><td colSpan={6} className="jb-tp"><TalkingPoints points={d.talking_points} indexName={d.index_name} href={href} /></td></tr>
                )}
              </Fragment>
            );
          })}
        </tbody>
      </table>
      {footnote}
    </div>
  );
}

/* ── Leverage: other suppliers' prices, other producers, strategy actions ─ */

export function Leverage({ b, compact = false }) {
  const { currency: cur, unit, current_should_cost: sc } = b;
  const others = b.other_suppliers || [];
  const actions = b.related_actions || [];
  // The product home's "could supply" list, top three.
  const makers = (b.could_supply || []).slice(0, 3);
  return (
    <div className={compact ? '' : 'jb-grid3'} style={compact ? { display: 'grid', gap: 10 } : undefined}>
      <div className="jb-lev">
        <div className="jb-lev-h">Other suppliers&apos; prices</div>
        {others.length === 0 ? (
          <div className="jb-lev-t">No other supplier of this product on record.</div>
        ) : others.slice(0, 3).map(o => (
          <div key={o.cost_model_id} className="jb-lev-row">
            <div style={{ minWidth: 0 }}>
              <Link className="jb-prodlink" to={`/portfolio/${o.cost_model_id}`}>{o.supplier_name || 'Unnamed supplier'}</Link>
              <div className="jb-lev-t">{[o.destination_country, o.incoterm, o.period_label].filter(Boolean).join(' · ')}</div>
            </div>
            <div style={{ textAlign: 'right' }}>
              <div className="jb-lev-big" style={{ fontSize: 16 }}>{perUnit(o.price, cur, unit, sc)}</div>
              {o.gap_pct != null && <div className="jb-lev-t">{pct(o.gap_pct)} vs its should-cost</div>}
            </div>
          </div>
        ))}
        {others.length > 0 && b.current_actual_price != null && others[0].price != null
          && perUnit(Math.abs(b.current_actual_price - others[0].price), cur, unit, sc) !== perUnit(0, cur, unit, sc) && (
          <div className="jb-lev-t">
            {b.supplier_name || 'This supplier'}: {perUnit(Math.abs(b.current_actual_price - others[0].price), cur, unit, sc)}{' '}
            {b.current_actual_price > others[0].price ? 'above' : 'below'} {others[0].supplier_name || 'the cheapest other supplier'}.
          </div>
        )}
      </div>
      <div className="jb-lev">
        <div className="jb-lev-h">Other producers</div>
        {makers.length > 0 ? (
          <>
            {makers.map(m => (
              <div key={m.name} className="jb-lev-row">
                <div style={{ minWidth: 0 }}>
                  {m.producer_id
                    ? <Link className="jb-prodlink" to={`/intelligence/suppliers/${encodeURIComponent(m.producer_id)}`}>{m.name}</Link>
                    : <span className="jb-prodlink">{m.name}</span>}
                  <div className="jb-lev-t">{[m.evidence, m.hq && `headquartered in ${m.hq}`].filter(Boolean).join(' · ')}</div>
                </div>
                <span className="jb-tag">could supply</span>
              </div>
            ))}
            <div className="jb-lev-t">Library makers not yet our suppliers: a lead for a reference quote, not a qualified source.</div>
          </>
        ) : (
          <div className="jb-lev-t">
            {b.catalogue_pid
              ? <>No verified Library maker serving this region outside our suppliers.</>
              : <>Not linked to a Library formula: no maker list.</>}
          </div>
        )}
        {/* The full list, with "Add as supplier", is the Options row's
            "Alternative producers" at the top of the page. */}
      </div>
      <div className="jb-lev">
        <div className="jb-lev-h">Strategy actions</div>
        {actions.length === 0 ? (
          <div className="jb-lev-t">No open Strategy action names this line or supplier.</div>
        ) : actions.slice(0, 2).map(a => (
          <div key={a.id} className="jb-lev-row" style={{ display: 'block' }}>
            <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text)' }}>{a.title}</div>
            <div className="jb-lev-t">
              {a.status}{a.due_date && <> · due {fmtDate(a.due_date)}</>}
              {a.overdue && <span style={{ color: 'var(--accent2)', fontWeight: 600 }}> · overdue</span>}
            </div>
          </div>
        ))}
        {actions[0]?.playbook_slug && (
          <Link className="jb-link" to={`/strategy/${actions[0].playbook_slug}?tab=actions`}>Actions Management</Link>
        )}
      </div>
    </div>
  );
}

/* ── Money: the two labelled figures (consolidation C6) ───────────── */

/* Savings potential = (last price paid − should-cost today) × the
 * volume bought in the last four quarters with a volume; only a price above
 * should-cost counts. "Spend" = what was paid over those same quarters, each
 * quarter's price × that quarter's volume (utils/currency SPEND_NOTE).
 * Read from the product page's answer (GET /api/portfolio/product-home/:id,
 * services/product_home.line_answer), so the brief, the product page and the
 * lists show one figure. Until it arrives, or in another currency, the
 * brief's own fields stand in for the year at today's gap; the brief has no
 * per-quarter volumes, so Spend waits for the answer (`spendPending`) rather
 * than being estimated another way. */
export function moneyFigures(b, money) {
  const a = money?.answer;
  if (a && a.paid != null && (!money.currency || money.currency === b.currency)) {
    return {
      perYear: a.per_year == null ? null : Math.max(0, a.per_year),
      spend: a.spend ?? null, spendPending: false, gap: a.gap, paid: a.paid, volume: a.volume_4q,
      span: a.volume_span ? `${a.volume_span[0]} to ${a.volume_span[1]}` : null,
    };
  }
  const vol = b.volume_last_4q;
  return {
    perYear: b.annual_cost_now == null ? null : Math.max(0, b.annual_cost_now),
    // Still loading (money null) vs. not available here (failed, or the brief
    // is in another currency than the line): the product page has it.
    spend: null, spendPending: !money && !!vol, spendElsewhere: !!money && !!vol,
    gap: b.gap, paid: b.current_actual_price, volume: vol, span: null,
  };
}

export function MoneyPair({ b, money }) {
  const cur = b.currency;
  if (b.current_actual_price == null || !(b.gap > 0)) return null;
  const m = moneyFigures(b, money);
  const bought = `${fmtQty(m.volume, b.unit)} bought ${m.span || 'in the last four quarters'}`;
  return (
    <div className="jb-money">
      <div className="jb-lev">
        <div className="jb-lev-h">{PER_YEAR_LABEL}</div>
        {m.perYear != null ? (
          <>
            <div className="jb-money-v">about {roughMoney(m.perYear, cur)}</div>
            <div className="jb-lev-t">(Price paid − should-cost) {perUnit(m.gap, cur, b.unit, b.current_should_cost)} × the {bought}.</div>
          </>
        ) : (
          <div className="jb-lev-t">Needs recorded volumes.</div>
        )}
      </div>
      <div className="jb-lev">
        <div className="jb-lev-h">{SPEND_LABEL}</div>
        {m.spend != null ? (
          <>
            <div className="jb-money-v" style={{ color: 'var(--text)' }}>about {roughMoney(m.spend, cur)}</div>
            <div className="jb-lev-t">Paid for the same {fmtQty(m.volume, b.unit)}: each quarter&apos;s price × that quarter&apos;s volume.</div>
          </>
        ) : m.spendPending
          ? <div className="jb-lev-t">Loading…</div>
          : m.spendElsewhere
            ? <div className="jb-lev-t">Shown on the product page, in the line&apos;s own currency.</div>
            : <div className="jb-lev-t">Needs recorded volumes.</div>}
      </div>
    </div>
  );
}

/* ── Who wrote the summary ─────────────────────────────────────────── */

export function SummarySource({ source }) {
  return (
    <span className="jb-src" title={source === 'ai'
      ? 'A language model rewrote the rule-based summary. The numbers come from the engine; check the wording before quoting it.'
      : 'No language model was reachable, so this is the rule-based summary.'}>
      {source === 'ai' ? 'Written by AI from the numbers above. Check before quoting.' : 'Written by rules from the numbers above.'}
    </span>
  );
}

/* ── The next step, at the end of every screen ─────────────────────── */

export function NextStep({ title, sub, to, label, children }) {
  return (
    <div className="jb-next ca-no-print">
      <div style={{ minWidth: 0 }}>
        <div className="jb-next-t">{title}</div>
        {sub && <div className="jb-next-s">{sub}</div>}
      </div>
      <div className="jb-actions">
        {children}
        {to && <Link to={to} className="ca-btn ca-btn-primary">{label}</Link>}
      </div>
    </div>
  );
}
