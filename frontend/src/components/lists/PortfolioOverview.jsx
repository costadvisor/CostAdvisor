import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import api from '../../api';
import { Donut, HBars, PIE_VARS } from '../charts';
import { PER_YEAR_LABEL, PER_YEAR_NOTE, SPEND_LABEL, SPEND_NOTE } from '../../utils/currency';
import { TONE_COLOR, fmtCompact } from './listMeta';
import './views.css';

/* Portfolio's Overview: the headline figures and four charts above the list
 * (restore round, Nov 2026: the staging Dashboard's headline, as charts).
 *
 *   Savings potential by category   started categories + "not in a started category"
 *   Savings potential by supplier   top suppliers + the rest
 *   Spend by category               the same groups, as shares
 *   Lines by status                 each bar filters the list below
 * and links to staging's other Dashboard views, now on Forecast (the price
 * volatility matrix and the buy windows).
 *
 * Money comes from two reads that share one engine, so the bars add up to the
 * headline: the list (GET /api/products/working-list, passed in) and the
 * category figures (GET /api/journeys/home/category, the numbers each Strategy
 * page shows). Without the category read (no strategy access), the category
 * charts group by product family instead. */

const TOP = 7;

// The first n rows, then the rest as one "Other …" row.
function topAndRest(rows, n, otherLabel) {
  if (rows.length <= n + 1) return rows;
  const rest = rows.slice(n);
  return [...rows.slice(0, n), {
    key: '__other', label: `${otherLabel} (${rest.length})`,
    savings: rest.reduce((s, r) => s + (r.savings || 0), 0),
    spend: rest.reduce((s, r) => s + (r.spend || 0), 0),
  }];
}

function useCategoryFigures(teamId) {
  const [state, setState] = useState({ data: null, done: false });
  useEffect(() => {
    if (!teamId) return undefined;
    let cancelled = false;
    setState({ data: null, done: false });
    // A role without strategy access gets the family view, without a toast.
    api.get('/api/journeys/home/category', { params: { team_id: teamId, dashboard: false }, _quiet403: true })
      .then(({ data }) => { if (!cancelled) setState({ data, done: true }); })
      .catch(() => { if (!cancelled) setState({ data: null, done: true }); });
    return () => { cancelled = true; };
  }, [teamId]);
  return state;
}

function ChartCard({ title, note, children, id }) {
  return (
    <section className="ca-card jlo-card" aria-labelledby={id}>
      <h2 className="jlo-h" id={id}>{title}</h2>
      {children}
      {note && <p className="jlo-note">{note}</p>}
    </section>
  );
}

/* `statusRows`: [{ key, label, value, tone, active }] from the list's filter.
 * `onStatus(key)`: filter the list to that status. */
export default function PortfolioOverview({ teamId, data, statusRows, onStatus, threshold }) {
  const navigate = useNavigate();
  const cats = useCategoryFigures(teamId);
  const ccy = data?.currency;
  const totals = data?.totals || {};
  const products = useMemo(() => data?.products || [], [data]);
  const lines = useMemo(() => products.flatMap((p) => p.lines.map((ln) => ({ ...ln, product: p }))), [products]);
  const money = (v) => fmtCompact(v, ccy);

  // Savings potential only adds up within the reporting currency (as the
  // server's total); spend is already in it.
  const savingsOf = (ln) => (ln.currency === ccy ? Math.max(0, ln.money_per_year || 0) : 0);

  const bySupplier = useMemo(() => {
    const m = new Map();
    lines.forEach((ln) => {
      const k = ln.supplier_id ?? 'none';
      if (!m.has(k)) m.set(k, { key: String(k), id: ln.supplier_id, label: ln.supplier_name || 'No supplier', savings: 0, spend: 0 });
      const r = m.get(k);
      r.savings += savingsOf(ln);
      r.spend += ln.spend_per_year || 0;
    });
    return [...m.values()];
  }, [lines]); // eslint-disable-line react-hooks/exhaustive-deps

  // Category groups: the started categories and what is in none of them, as
  // the Strategy pages count them; else product families from the list.
  const groups = useMemo(() => {
    const op = cats.data?.overpay;
    const started = (op?.categories || []).filter((r) => r.adopted);
    if (started.length) {
      const rows = started.map((r) => ({
        key: r.slug, label: r.name, to: `/strategy/${r.slug}`, savings: r.above_per_year || 0, spend: r.spend || 0,
      }));
      if ((op.uncovered?.spend || 0) > 0) {
        rows.push({
          key: '__none', label: 'Not in a started category', to: '/strategy',
          savings: op.uncovered.above_per_year || 0, spend: op.uncovered.spend || 0,
        });
      }
      const sum = rows.reduce((s, r) => s + r.spend, 0);
      return { by: 'category', rows, overlap: sum > (op.total?.spend || 0) * 1.005 };
    }
    const m = new Map();
    products.forEach((p) => {
      const k = p.family?.id ?? 'none';
      if (!m.has(k)) m.set(k, { key: String(k), label: p.family?.name || 'No family', savings: 0, spend: 0 });
      const r = m.get(k);
      p.lines.forEach((ln) => { r.savings += savingsOf(ln); r.spend += ln.spend_per_year || 0; });
    });
    return { by: 'family', rows: [...m.values()], overlap: false };
  }, [cats.data, products]); // eslint-disable-line react-hooks/exhaustive-deps

  const groupWord = groups.by === 'category' ? 'category' : 'family';
  // The category read is still out: the two group cards wait for it rather
  // than draw the family grouping and then switch.
  const groupsPending = !cats.done;
  const savingsGroups = topAndRest(
    groups.rows.filter((r) => r.savings > 0).sort((a, b) => b.savings - a.savings), TOP, `Other ${groupWord === 'category' ? 'categories' : 'families'}`,
  );
  const savingsSuppliers = topAndRest(
    bySupplier.filter((r) => r.savings > 0).sort((a, b) => b.savings - a.savings), TOP, 'Other suppliers',
  );
  const spendGroups = topAndRest(
    groups.rows.filter((r) => r.spend > 0).sort((a, b) => b.spend - a.spend), 6, `Other ${groupWord === 'category' ? 'categories' : 'families'}`,
  );
  const spendTotal = spendGroups.reduce((s, r) => s + r.spend, 0);

  const top = [...bySupplier].filter((r) => r.id != null).sort((a, b) => b.spend - a.spend)[0];
  const topShare = top && totals.spend_per_year ? (100 * top.spend) / totals.spend_per_year : null;
  const nSaving = lines.filter((ln) => savingsOf(ln) > 0).length;
  const above = statusRows.find((r) => r.key === 'above');

  const tiles = [
    { lbl: PER_YEAR_LABEL, val: totals.money_per_year != null ? money(totals.money_per_year) : '—', tone: 'red', title: PER_YEAR_NOTE,
      sub: totals.mixed_currencies ? 'Lines in other currencies are not added in' : `${nSaving} line${nSaving === 1 ? '' : 's'} above should-cost` },
    { lbl: SPEND_LABEL, val: money(totals.spend_per_year), title: SPEND_NOTE,
      sub: `${totals.lines || 0} supplier lines · ${totals.products || 0} products` },
    { lbl: 'Above threshold', val: above?.value ?? 0, tone: above?.value ? 'red' : null,
      sub: `Lines more than ${threshold} over should-cost, no price agreed` },
    { lbl: 'Largest supplier', val: topShare != null ? `${topShare.toFixed(0)}%` : '—',
      sub: top ? `${top.label}, share of spend` : 'No spend on record' },
  ];

  return (
    <div className="jlo">
      <div className="jlo-kpis">
        {tiles.map((t) => (
          <div key={t.lbl} className="ca-metric jlo-kpi" title={t.title}>
            <div className="ca-metric-lbl">{t.lbl}</div>
            <div className="ca-metric-val" style={t.tone ? { color: TONE_COLOR[t.tone] } : undefined}>{t.val}</div>
            <div className="jlo-kpi-sub">{t.sub}</div>
          </div>
        ))}
      </div>

      <div className="jlo-grid">
        <ChartCard id="jlo-sav-cat" title={`${PER_YEAR_LABEL} by ${groupsPending ? 'category' : groupWord}`}
          note={groups.overlap ? 'A product in two categories counts in each.' : null}>
          {groupsPending ? <div className="ix-chart-note" role="status">Loading…</div> : (
          <HBars
            items={savingsGroups.map((r) => ({ key: r.key, label: r.label, value: r.savings, to: r.to, color: 'var(--accent2)' }))}
            formatValue={money} labelWidth={170} ariaLabel={`${PER_YEAR_LABEL} by ${groupWord}`}
            emptyText="No line is priced above should-cost."
            onItemClick={groups.by === 'category' ? (it) => it.to && navigate(it.to) : undefined}
          />
          )}
        </ChartCard>

        <ChartCard id="jlo-sav-sup" title={`${PER_YEAR_LABEL} by supplier`}>
          <HBars
            items={savingsSuppliers.map((r) => ({ key: r.key, label: r.label, value: r.savings, id: r.id, color: 'var(--accent2)' }))}
            formatValue={money} labelWidth={170} ariaLabel={`${PER_YEAR_LABEL} by supplier`}
            emptyText="No line is priced above should-cost."
            onItemClick={(it) => it.id != null && navigate(`/suppliers/${it.id}`)}
          />
        </ChartCard>

        <ChartCard id="jlo-spend" title={`${SPEND_LABEL} by ${groupsPending ? 'category' : groupWord}`}
          note={groups.overlap ? 'A product in two categories counts in each, so shares are of the sum shown.' : null}>
          {groupsPending ? <div className="ix-chart-note" role="status">Loading…</div> : spendTotal > 0 ? (
            <div className="jlo-donut">
              <Donut size={150} thickness={0.2} segments={spendGroups.map((r, i) => ({ key: r.key, label: r.label, value: r.spend, color: PIE_VARS[i % PIE_VARS.length] }))}
                ariaLabel={`${SPEND_LABEL} by ${groupWord}`} />
              <ul className="jlo-legend">
                {spendGroups.map((r, i) => (
                  <li key={r.key}>
                    <span className="jlo-swatch" style={{ background: PIE_VARS[i % PIE_VARS.length] }} aria-hidden />
                    <span className="jlo-legend-lbl">{r.label}</span>
                    <span className="jlo-legend-val">{money(r.spend)}</span>
                    <span className="jlo-legend-pct">{((100 * r.spend) / spendTotal).toFixed(0)}%</span>
                  </li>
                ))}
              </ul>
            </div>
          ) : <div className="ix-chart-note">No spend on record.</div>}
        </ChartCard>

        <ChartCard id="jlo-status" title="Supplier lines by status">
          <HBars
            items={statusRows.map((r) => ({
              key: r.key, label: r.label, value: r.value, color: TONE_COLOR[r.tone] || 'var(--muted)',
              sub: r.active ? 'Shown in the list' : undefined,
            }))}
            formatValue={(v) => String(v)} labelWidth={170} ariaLabel="Supplier lines by status"
            onItemClick={(it) => onStatus(it.key)}
          />
        </ChartCard>
      </div>
      <p className="jlo-more">
        On Forecast: <Link className="jlv-link" to="/forecast#matrix">Price volatility vs spend</Link>
        {' · '}<Link className="jlv-link" to="/forecast#buy-windows">Buy windows</Link>
      </p>
    </div>
  );
}
