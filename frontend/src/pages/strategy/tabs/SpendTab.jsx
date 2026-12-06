import { Link, useNavigate } from 'react-router-dom';
import {
  Panel, KpiTile, EmptyState, ErrorState, LoadingPanel, useApi, fmt, seriesColor, normalizeRegion,
} from '../../../components/intel';
import { Donut, HBars } from '../../../components/charts';
import { SiteColumns, QuarterLines } from '../SpendCharts';
import { quarterLabel } from '../SpendFormat';
import AlternativeProducers from '../AlternativeProducers';
import { curSym, fmtGapPct } from '../../../utils/currency';

/* Spend Analysis: the team's own money on this category's products — the
 * totals and the savings potential, concentration, spend by supplier / site /
 * product, savings potential by product, the should-cost vs actual price
 * evolution, every line bought, and the Library producers that are not yet
 * our suppliers. Never platform prices.
 *
 * The two money figures (one rule on the server, services/strategy):
 *   Spend (last 4 quarters)  = what was paid over the last four quarters
 *                              with a volume (each quarter's price × volume);
 *   Savings potential (/yr)  = (last price paid − should-cost today) × the
 *                              volume of those quarters, lines above
 *                              should-cost only (API `above_per_year`).
 * A product opens its page in the portfolio, a supplier its supplier page.
 * Data: GET /api/strategy/categories/{slug}/spend?team_id=. */

const LEVEL_TONE = {
  unconcentrated: 'good',
  'moderately concentrated': 'warn',
  'highly concentrated': 'bad',
};

const cap = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);

/* Sites carry the app's region name ("Europe"); show the drop code ("EU")
   the Intelligence pages use. */
function siteParts(row) {
  const region = normalizeRegion(row.region);
  if (!row.name) return { label: 'Unspecified site', sub: region };
  const [city, ...rest] = String(row.name).split(',').map((s) => s.trim());
  const country = rest.join(', ');
  return { label: city, sub: [country, region].filter(Boolean).join(' · ') || null };
}

/* The last quarter where both indexes have a value. */
function latestPair(evolution = []) {
  for (let i = evolution.length - 1; i >= 0; i -= 1) {
    const e = evolution[i];
    if (e.should_cost_index != null && e.actual_price_index != null) return e;
  }
  return null;
}

/* Gap to should-cost, coloured from +1% (amber) and +3% (red). */
function gapTone(pct) {
  if (pct == null) return '';
  if (pct >= 3) return 'tone-bad';
  if (pct >= 1) return 'tone-warn';
  return '';
}

function LinesTable({ lines, currency, perYearLabel, from }) {
  return (
    <div className="ix-table-wrap st-lines-wrap">
      <table className="ix-table st-lines">
        <thead>
          <tr>
            <th scope="col">Product · supplier · site</th>
            <th scope="col" className="num">Spend (last 4 quarters)</th>
            <th scope="col" className="num">Price vs should-cost</th>
            <th scope="col" className="num" title="(last price paid − should-cost today) × the volume of the last four quarters">{perYearLabel}</th>
          </tr>
        </thead>
        <tbody>
          {lines.map((l) => (
            <tr key={l.cost_model_id}>
              <td>
                <Link className="st-line-name" to={`/portfolio/${l.cost_model_id}`} state={{ from }}>{l.product}</Link>
                <div className="ix-cell-sub">
                  {l.supplier_id
                    ? <Link className="st-line-sup" to={`/suppliers/${l.supplier_id}`}>{l.supplier}</Link>
                    : (l.supplier || 'No supplier set')}
                  {l.site ? ` · ${l.site}` : ''}
                </div>
              </td>
              <td className="num">
                {l.has_volume ? fmt.money(l.spend, currency) : <span className="ix-muted">No volumes</span>}
                {l.has_volume && <div className="ix-cell-sub">{fmt.share(l.share_pct, { dp: 0 })} of the category</div>}
              </td>
              <td className="num">
                <span className={gapTone(l.gap_pct)}>{fmtGapPct(l.gap_pct)}</span>
                <div className="ix-cell-sub" title={`Last price ${quarterLabel(l.last_price_period)}; should-cost ${quarterLabel(l.should_cost_as_of)}`}>
                  {l.last_price != null && l.should_cost != null
                    ? `${fmt.num(l.last_price, 0)} vs ${fmt.num(l.should_cost, 0)} ${l.currency}/${l.unit || 'unit'}`
                    : 'No price or formula'}
                </div>
              </td>
              <td className="num">
                <b className={gapTone(l.gap_pct)}>{l.above_per_year > 0 ? fmt.money(l.above_per_year, currency) : '—'}</b>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default function SpendTab({ slug, teamId, category }) {
  const navigate = useNavigate();
  const { data, error, loading, reload } = useApi(
    slug && teamId ? `/api/strategy/categories/${encodeURIComponent(slug)}/spend` : null,
    { team_id: teamId },
  );

  if (loading && !data) {
    return (
      <div className="ix-stack">
        <LoadingPanel lines={2} />
        <div className="ix-split"><LoadingPanel chart height={200} /><LoadingPanel chart height={200} /></div>
        <LoadingPanel chart height={240} />
      </div>
    );
  }
  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (!data) return null;

  const cur = data.currency || 'EUR';
  const perYearLabel = `Savings potential (${curSym(cur).trim()}/yr)`;
  // A value that rounds to nothing reads €0, never -€0.
  const money = (v) => fmt.money(typeof v === 'number' && Math.round(v) === 0 ? 0 : v, cur);
  const products = category?.team_products || [];

  if (!data.has_spend) {
    return (
      <div className="ix-stack">
        <EmptyState
          title="No spend recorded for this category"
          body={!products.length
            ? 'No portfolio product is on this category\'s product lines, so there is no spend to show.'
            : 'Spend comes from the prices and volumes recorded on each product line. No product in this category has a price with a volume yet.'}
        />
        {products.length > 0 && <AlternativeProducers products={products} lines={data.lines || []} teamId={teamId} />}
      </div>
    );
  }

  const conc = data.concentration;
  const gap = data.gap || {};
  const pair = latestPair(data.evolution);
  const basePeriod = quarterLabel(data.evolution_base);
  // Where a product page's "Back" link returns to.
  const from = { to: `/strategy/${encodeURIComponent(slug)}?tab=spend`, label: category?.name || 'the category' };
  const homeOf = new Map(products.map((p) => [p.product_id, p.home_cost_model_id]));
  const openProduct = (it) => {
    const cm = homeOf.get(it.key);
    if (cm) navigate(`/portfolio/${cm}`, { state: { from } });
  };

  // A cost model with prices but no volumes still adds a supplier and a site
  // row worth nothing: only rows with spend are drawn and counted, and the
  // supplier count (KPI, caption, donut) is of named suppliers.
  const hasSpend = (r) => Math.round(Number(r.value) || 0) > 0;
  const supplierItems = (data.by_supplier || []).filter(hasSpend).map((s, i) => ({
    key: s.key ?? i,
    supplierId: s.supplier_id,
    label: s.name || 'No supplier set',
    named: !!s.name,
    value: s.value,
    pct: s.pct,
    gapPct: s.gap_pct,
    color: s.name ? seriesColor(i) : 'var(--muted)',
  }));
  const supplierCount = supplierItems.filter((s) => s.named).length;

  const siteItems = (data.by_site || []).filter(hasSpend)
    .map((s) => ({ key: s.key, value: s.value, ...siteParts(s) }));

  const productItems = (data.by_product || []).map((p) => ({
    key: p.product_id,
    label: p.name,
    sub: p.pid,
    value: p.has_volume === false ? null : p.value,
    display: p.has_volume === false ? 'Prices, no volumes' : `${money(p.value)} · ${fmt.share(p.pct, { dp: 1 })}`,
  }));

  // Savings potential by product: the lines above should-cost, added up per product.
  const savingsBy = new Map();
  (data.lines || []).forEach((l) => {
    const row = savingsBy.get(l.product_id) || { key: l.product_id, label: l.product, sub: l.pid, value: 0 };
    row.value += Math.max(0, Number(l.above_per_year) || 0);
    savingsBy.set(l.product_id, row);
  });
  const savingsItems = [...savingsBy.values()].sort((a, b) => b.value - a.value);
  const canOpen = (items) => items.some((it) => homeOf.get(it.key));

  return (
    <div className="ix-stack st-spend">
      <div className="st-spend-top">
        <span className="st-spend-window">
          Spend (last 4 quarters): {data.window || 'the last 4 quarters with a volume, each at that quarter’s price'}, in {cur}.
          {' '}Should-cost: {quarterLabel(gap.as_of)}, from each product&apos;s formula.
        </span>
      </div>

      <div className="ix-kpis st-kpis">
        <KpiTile label="Spend (last 4 quarters)" value={money(data.total)} size="lg"
          sub={`${fmt.plural((data.by_product || []).length, 'product')} · ${fmt.plural(siteItems.length, 'site')}`} />
        <KpiTile label={perYearLabel} value={money(gap.above_per_year)} size="lg"
          tone={gap.gap_pct >= 3 ? 'bad' : gap.gap_pct >= 1 ? 'warn' : undefined}
          sub={gap.gap_pct == null ? 'No formula to compare with' : `${fmtGapPct(gap.gap_pct)} of spend vs should-cost`} />
        <KpiTile label="Suppliers" value={conc ? fmt.num(supplierCount) : '—'} sub="With spend in this category" />
        <KpiTile label="Top supplier share" value={conc ? fmt.share(conc.top_share_pct, { dp: 1 }) : '—'}
          sub={conc?.top_supplier || null} />
        <KpiTile label="Concentration (HHI)" value={conc ? fmt.num(conc.hhi) : '—'}
          sub={conc ? cap(conc.level) : null} tone={conc ? LEVEL_TONE[conc.level] : undefined} />
      </div>

      {data.concentration_note && (
        <div className={`ix-callout ${conc?.level === 'highly concentrated' ? 'warn' : 'info'}`} role="note">
          <div className="ix-callout-label">Supplier concentration</div>
          {data.concentration_note}
        </div>
      )}

      <div className="ix-split">
        <Panel title="Spend by supplier" caption={fmt.plural(supplierCount, 'supplier')}>
          <div className="st-donut-wrap">
            <Donut size={190} thickness={0.2} segments={supplierItems.map((s) => ({ key: s.key, label: s.label, value: s.value, color: s.color }))}
              center={fmt.num(supplierCount)} centerLabel="suppliers" ariaLabel="Spend by supplier" />
            <div className="st-donut-legend st-sup-legend" role="list" aria-label="Spend by supplier">
              <div className="st-sup-head" aria-hidden>
                <span />
                <span>Supplier</span>
                <span className="pc">Share</span>
                <span className="mv">Spend</span>
                <span className="gp" title="Paid above should-cost, as a share of this supplier's spend in the category">vs should-cost</span>
              </div>
              {supplierItems.map((s) => (
                <div key={s.key} className="st-donut-row" role="listitem">
                  <span className="st-dot" style={{ background: s.color }} aria-hidden />
                  {s.supplierId
                    ? <Link className="nm" to={`/suppliers/${s.supplierId}`} title={s.label}>{s.label}</Link>
                    : <span className="nm" title={s.label}>{s.label}</span>}
                  <span className="pc">{fmt.share(s.pct, { dp: 1 })}</span>
                  <span className="mv">{money(s.value)}</span>
                  <span className={`gp ${gapTone(s.gapPct)}`}>{s.gapPct == null ? '—' : fmtGapPct(s.gapPct)}</span>
                </div>
              ))}
            </div>
          </div>
        </Panel>
        <Panel title="Spend by site" caption="Highest to lowest">
          <div className="st-cols">
            <SiteColumns items={siteItems} formatValue={money} />
          </div>
        </Panel>
      </div>

      <div className="ix-split">
        <Panel title="Spend by product" caption="Spend (last 4 quarters) · largest first">
          <HBars items={productItems} labelWidth={220} color="var(--accent)" formatValue={money}
            onItemClick={canOpen(productItems) ? openProduct : undefined} ariaLabel="Spend by product" />
        </Panel>
        <Panel title="Savings potential by product" caption={`${perYearLabel} · largest first`}>
          {savingsItems.some((s) => s.value > 0) ? (
            <HBars items={savingsItems} labelWidth={220} color="var(--accent2)" formatValue={money}
              onItemClick={canOpen(savingsItems) ? openProduct : undefined} ariaLabel="Savings potential by product" />
          ) : (
            <EmptyState variant="bare" title="No product line is priced above its should-cost" />
          )}
        </Panel>
      </div>

      <Panel title="Cost evolution — should-cost vs actual price"
        caption={data.evolution_base ? `Quarterly · both indexes 100 = ${basePeriod}` : 'Quarterly'}>
        {data.evolution?.length > 1 ? (
          <>
            <div className="st-evo-legend">
              <span className="ix-legend-item"><span className="ix-swatch line" style={{ background: 'var(--accent4)' }} />Actual price index (our prices)</span>
              <span className="ix-legend-item"><span className="ix-swatch line st-swatch-dash" />Should-cost index (product formulas)</span>
              <span className="ix-legend-item"><span className="ix-swatch st-swatch-shade" />Actual above should-cost</span>
            </div>
            <QuarterLines
              points={data.evolution}
              height={270}
              ariaLabel="Should-cost index and actual price index by quarter"
              series={[
                { key: 'actual_price_index', label: 'Actual price index', short: 'Actual', color: 'var(--accent4)', shadeAbove: true },
                { key: 'should_cost_index', label: 'Should-cost index', short: 'Should-cost', color: 'var(--accent)', dash: '5 4' },
              ]}
            />
            <p className="st-evo-summary">
              Each product line is indexed on itself, then weighted by spend. The indexes compare movements, not
              price levels; the gap in money is the savings potential above.
              {pair && (
                <>
                  {' '}{quarterLabel(pair.period)}: actual price index <strong>{fmt.index(pair.actual_price_index)}</strong>,
                  {' '}should-cost index <strong>{fmt.index(pair.should_cost_index)}</strong>.
                </>
              )}
            </p>
          </>
        ) : (
          <EmptyState variant="bare" title="Not enough quarters with prices to draw the evolution" />
        )}
      </Panel>

      <Panel title="Lines bought" caption="Largest spend first · a product opens its page in the portfolio" flush>
        <LinesTable lines={data.lines || []} currency={cur} perYearLabel={perYearLabel} from={from} />
      </Panel>

      <AlternativeProducers products={products} lines={data.lines || []} teamId={teamId} />

      {data.fx_gaps?.length > 0 && (
        <div className="ix-note">
          No exchange rate was found for {data.fx_gaps.map((g) => `${g.currency} (${g.period})`).join(', ')}; those values are used unconverted.
        </div>
      )}
    </div>
  );
}
