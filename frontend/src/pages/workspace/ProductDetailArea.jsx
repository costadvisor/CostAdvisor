import { useState, useEffect, useCallback, useRef } from 'react';
import { useParams, useNavigate, useLocation, Link } from 'react-router-dom';
import api, { formatApiError } from '../../api';
import { useAlert } from '../../components/ConfirmDialog';
import { QUARTER_OPTS, qLabel } from '../../utils/quarters';
import { PIE_COLORS } from '../../utils/constants';
import { StackedBar } from './wsCharts';
import { BuySignalBadge, LockHoldBadge } from '../../components/BuyWindows';
import { decimalsFor, fmtMoney, fmtNumber } from '../../utils/currency';
import ProductHeader from '../../components/product/ProductHeader';
import AnswerTop from '../../components/product/AnswerTop';
import FairCheck from '../../components/product/FairCheck';
import OtherSuppliers from '../../components/product/OtherSuppliers';
import LibraryStrip, { useLibraryProduct, libraryHeading } from '../../components/product/LibraryStrip';
import Thread from '../../components/product/Thread';
import { renegotiatePayload, formulaForPeriod, indexHref, signedPct, fmtDate } from '../../components/product/phUtils';
import '../../styles/j-product-home.css';

/* ──────────────────────────────────────────────────────────────────────
 * One product home (journeys build, Nov 2026). /portfolio/:id is THE page for
 * a product line (one product from one supplier). It answers first — should-
 * cost now against the price paid, and whether the latest rise is fair — then
 * shows the leverage (other suppliers, the Library), the one thread of the
 * line (status changes, claims, notes, the outcome and the Strategy actions,
 * in date order, with the box to add to it), how the should-cost is built,
 * and the line's tools. Restore round: the header carries the one next step
 * and the Options row (category strategy, alternative producers); the tools
 * (Evolution, Brief, Squeeze, Negotiate) sit right under the formula as on
 * staging, and the thread follows. The formula editor (the builder) is one click
 * away as a secondary action.
 *
 * Data: GET /api/portfolio/product-home/:id (backend services/product_home.py)
 * plus the cost model itself for the formula and its versions, and the
 * thread (GET /api/cost-models/:id/thread). No new engine.
 * ──────────────────────────────────────────────────────────────────── */

// One mount per line: the route keeps the component when only the id changes
// (the "other suppliers" links do exactly that), and every panel's state —
// the picked window, the outcome steps, an open breakdown — belongs to a line.
export default function ProductDetailArea() {
  const { costModelId } = useParams();
  return <ProductHome key={costModelId} />;
}

function ProductHome() {
  const { costModelId } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const showAlert = useAlert();

  const [home, setHome] = useState(null);
  const [fair, setFair] = useState(null);
  const [fairLoading, setFairLoading] = useState(false);
  const [win, setWin] = useState(null);                  // { from, to } or null = default window
  const [cm, setCm] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [buySignal, setBuySignal] = useState(null);       // buy-window signal (backward)
  const [lockHold, setLockHold] = useState(null);         // lock/hold verdict (forward, Scrum 70)
  const [timingLoaded, setTimingLoaded] = useState(false);
  // What the thread's add box shows; #outcome opens it on the outcome form.
  const [composeMode, setComposeMode] = useState(() => ((location.hash || '') === '#outcome' ? 'outcome' : 'note'));
  const scrolled = useRef(false);
  // The Library product behind this line, read once for the leverage row and
  // the timing row (null-safe until the home arrives).
  const libData = useLibraryProduct(home);

  const loadHome = useCallback(() => api.get(`/api/portfolio/product-home/${costModelId}`), [costModelId]);

  const loadAll = useCallback((quiet = false) => {
    if (!quiet) { setLoading(true); setError(null); }
    return Promise.all([loadHome(), api.get(`/api/cost-models/${costModelId}`)])
      .then(([h, c]) => {
        setHome(h.data);
        setCm(c.data);
        if (!win) setFair(h.data.fair_check);
      })
      .catch((err) => setError(formatApiError(err)))
      .finally(() => setLoading(false));
  }, [costModelId, loadHome, win]);

  useEffect(() => {
    scrolled.current = false;
    setWin(null);
    loadAll();
    setTimingLoaded(false);
    // Timing signals: best-effort, absent for models without history or forecasts.
    Promise.allSettled([
      api.get(`/api/portfolio/buy-windows/${costModelId}`),
      api.get(`/api/portfolio/buy-windows/${costModelId}/verdict`),
    ]).then(([b, l]) => {
      setBuySignal(b.status === 'fulfilled' ? b.value.data : null);
      setLockHold(l.status === 'fulfilled' ? l.value.data : null);
      setTimingLoaded(true);
    });
  }, [costModelId]); // eslint-disable-line react-hooks/exhaustive-deps

  // A new window re-reads only the price check.
  const changeWindow = (w) => {
    setWin(w);
    setFairLoading(true);
    const params = w ? { from_year: w.from.year, from_quarter: w.from.quarter, to_year: w.to.year, to_quarter: w.to.quarter } : {};
    api.get(`/api/portfolio/product-home/${costModelId}`, { params })
      .then(({ data }) => setFair(data.fair_check))
      .catch((err) => showAlert({ title: 'Could not check that window', message: formatApiError(err) }))
      .finally(() => setFairLoading(false));
  };

  const goAnchor = useCallback((anchor) => {
    // The outcome form is a mode of the thread's add box: open it first, then
    // scroll once it has rendered.
    if (anchor === 'outcome') setComposeMode('outcome');
    setTimeout(() => {
      const el = document.getElementById(anchor);
      if (!el) return;
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
      const input = el.querySelector('input:not([type="checkbox"])') || el.querySelector('button');
      if (input) setTimeout(() => input.focus({ preventScroll: true }), 400);
    }, 0);
  }, []);

  // /portfolio/:id#outcome — the router does not scroll to an anchor that
  // renders after the data arrives, so scroll once it is there.
  useEffect(() => {
    if (!home || scrolled.current) return;
    const anchor = (location.hash || '').replace('#', '');
    if (anchor) {
      scrolled.current = true;
      setTimeout(() => goAnchor(anchor), 150);
    }
  }, [home, location.hash, goAnchor]);

  if (loading && !home) return <div className="ca-page ca-fade-in"><div style={{ padding: 20, color: 'var(--muted)' }}>Loading…</div></div>;
  if (error) return <div className="ca-page ca-fade-in"><div className="ca-card" style={{ color: 'var(--accent2)' }}>Error: {error}</div></div>;
  if (!home || !cm) return null;

  const fv = cm.formula_versions?.[0] || null;
  if (!fv) {
    return (
      <div className="ca-page ca-fade-in ph-page">
        <ProductHeader home={home} onAnchor={goAnchor} />
        <div className="ph-empty">
          <div>No formula yet: no should-cost to compare with.</div>
          <button className="ca-btn ca-btn-primary" onClick={() => navigate(`/cost-models/${costModelId}`)}>Build formula</button>
        </div>
      </div>
    );
  }

  return (
    <div className="ca-page ca-fade-in ph-page">
      <ProductHeader home={home} onAnchor={goAnchor} />
      <AnswerTop home={home} />
      {home.answer?.paid != null && <FairCheck home={home} fair={fair} loading={fairLoading} onWindow={changeWindow} />}

      <LeverageRow home={home} libData={libData} />

      <HowItIsBuilt
        home={home} cm={cm} costModelId={costModelId} buySignal={buySignal} lockHold={lockHold} timingLoaded={timingLoaded}
        libData={libData} onSaved={() => loadAll(true)} showAlert={showAlert} navigate={navigate}
      />

      <Thread home={home} cm={cm} mode={composeMode} onMode={setComposeMode} onHomeChanged={() => loadAll(true)} />
    </div>
  );
}

// The team's other suppliers beside the Library's market for the chemical;
// both read the same catalogue product once (loaded by the page).
function LeverageRow({ home, libData }) {
  return (
    <div className="ph-grid2">
      <OtherSuppliers home={home} libData={libData} />
      <LibraryStrip home={home} libData={libData} />
    </div>
  );
}

/* How the should-cost is built: the starting point (editable), the formula
 * (each line linked to its index), the timing signals and the itemised
 * breakdown. Secondary to the answer above, so it sits below it. */
function HowItIsBuilt({ home, cm, costModelId, buySignal, lockHold, timingLoaded, libData, onSaved, showAlert, navigate }) {
  const fv = cm.formula_versions[0];
  const a = home.answer || {};
  const asOf = { y: a.as_of_year, q: a.as_of_quarter };
  // The version that prices "now" (an agreed price can start a later one).
  const nowFv = asOf.y ? formulaForPeriod(cm.formula_versions, asOf.y, asOf.q) : fv;
  const upcoming = nowFv && nowFv !== fv ? fv : null;
  const basePrice = Number(nowFv.base_price);
  const liveVal = a.should_cost;
  const deltaPct = liveVal != null && basePrice ? ((liveVal - basePrice) / basePrice) * 100 : null;
  const unit = home.unit;

  const [editing, setEditing] = useState(false);
  const [spPrice, setSpPrice] = useState('');
  const [spPeriod, setSpPeriod] = useState('');
  const [saving, setSaving] = useState(false);
  const [breakdown, setBreakdown] = useState(null);
  const [breakdownErr, setBreakdownErr] = useState(null);

  // Edit the starting point shown (the one pricing today). A later agreed
  // starting point is changed from the outcome panel.
  const startEdit = () => {
    setSpPrice(String(nowFv.base_price));
    setSpPeriod(`${nowFv.base_year}-${nowFv.base_quarter}`);
    setEditing(true);
  };
  const saveStartingPoint = async () => {
    const price = Number(spPrice);
    if (!price || price <= 0) { showAlert({ title: 'Invalid price', message: 'Base price must be a positive number.' }); return; }
    const [yy, qq] = spPeriod.split('-').map(Number);
    // renegotiate upserts on (base_year, base_quarter): same quarter updates in
    // place; a new quarter records a new formula version (which becomes current).
    setSaving(true);
    try {
      await api.post(`/api/cost-models/${costModelId}/renegotiate`, renegotiatePayload(nowFv, price, yy, qq));
      setEditing(false);
      setBreakdown(null);
      onSaved();
    } catch (err) {
      showAlert({ title: 'Could not save', message: formatApiError(err) });
    } finally {
      setSaving(false);
    }
  };
  // The euro breakdown is shown with the formula, not behind a toggle; it is
  // read again after a save (setBreakdown(null) above).
  useEffect(() => {
    if (breakdown || breakdownErr) return;
    let alive = true;
    api.post('/api/costing/should-cost/breakdown', { cost_model_id: costModelId, target_year: asOf.y, target_quarter: asOf.q })
      .then(({ data }) => { if (alive) setBreakdown(data); })
      .catch((err) => { if (alive) setBreakdownErr(formatApiError(err)); });
    return () => { alive = false; };
  }, [costModelId, asOf.y, asOf.q, breakdown, breakdownErr]);

  const compWeightSum = (nowFv.components || []).reduce((s, c) => s + (Number(c.weight) || 0), 0);
  const marginRemainder = Math.max(0, 1 - compWeightSum);
  const segments = [
    ...(nowFv.components || []).map((c, i) => ({ label: c.label, pct: (Number(c.weight) || 0) * 100, color: PIE_COLORS[i % PIE_COLORS.length] })),
    ...(marginRemainder > 0.001 ? [{ label: 'Margin / other', pct: marginRemainder * 100, color: 'var(--muted)' }] : []),
  ];
  const buyOk = buySignal?.signal && buySignal.signal !== 'insufficient';
  const lockOk = lockHold?.verdict && lockHold.verdict !== 'insufficient';
  // No workspace forecast for these indexes: say what the Library's forecast
  // for the chemical says (the strip above reads the same), or hide the row.
  const libHeading = libData?.state === 'ok' ? libraryHeading(libData.market) : null;
  const contract = home.contract;

  return (
    <section aria-labelledby="ph-built-title">
      <div className="ph-panel-head" style={{ marginBottom: 12 }}>
        <div>
          <div className="ph-panel-kicker">Detail</div>
          <h2 className="ph-panel-title" id="ph-built-title">How the should-cost is built</h2>
        </div>
        <button type="button" className="ca-btn ca-btn-ghost ca-btn-sm" onClick={() => navigate(`/cost-models/${costModelId}`)}>{home.can_edit ? 'Edit formula' : 'See the formula'}</button>
      </div>
      <div className="ph-built">
        <div className="ph-panel">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
            <div className="ph-panel-kicker" style={{ marginBottom: 0 }}>Starting point</div>
            {!editing && home.can_edit && <button className="ca-btn ca-btn-ghost ca-btn-sm" onClick={startEdit}>Edit</button>}
          </div>
          {editing ? (
            <>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                <div>
                  <label className="ca-label" htmlFor="ph-sp-price">Base price ({cm.currency}{unit ? ` / ${unit}` : ''})</label>
                  <input id="ph-sp-price" className="ca-input" type="number" step="any" min={0} value={spPrice} onChange={(e) => setSpPrice(e.target.value)} />
                </div>
                <div>
                  <label className="ca-label" htmlFor="ph-sp-q">Base quarter</label>
                  <select id="ph-sp-q" className="ca-select" value={spPeriod} onChange={(e) => setSpPeriod(e.target.value)}>
                    {QUARTER_OPTS.map((o) => <option key={o.label} value={`${o.year}-${o.quarter}`}>{o.label}</option>)}
                  </select>
                </div>
              </div>
              <div style={{ fontSize: 11, color: 'var(--muted)', margin: '10px 0' }}>
                Changing the quarter records a new starting point (a new formula version); keeping the same quarter updates it in place.
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                <button className="ca-btn ca-btn-primary ca-btn-sm" onClick={saveStartingPoint} disabled={saving}>{saving ? 'Saving…' : 'Save'}</button>
                <button className="ca-btn ca-btn-ghost ca-btn-sm" onClick={() => setEditing(false)} disabled={saving}>Cancel</button>
              </div>
            </>
          ) : (
            <>
              <div style={{ display: 'flex', alignItems: 'baseline', gap: 18, flexWrap: 'wrap' }}>
                <div>
                  <div style={{ fontFamily: 'var(--font-display)', fontSize: 26, fontWeight: 700 }}>{fmtMoney(basePrice, cm.currency)}</div>
                  <div style={{ fontSize: 10, color: 'var(--muted)', textTransform: 'uppercase' }}>Base price{unit ? ` / ${unit}` : ''}</div>
                </div>
                <div>
                  <div style={{ fontFamily: 'var(--font-display)', fontSize: 26, fontWeight: 700 }}>{qLabel(nowFv.base_year, nowFv.base_quarter)}</div>
                  <div style={{ fontSize: 10, color: 'var(--muted)', textTransform: 'uppercase' }}>Base quarter</div>
                </div>
              </div>
              {deltaPct != null && (
                <div style={{ fontSize: 12, marginTop: 10, color: 'var(--text-secondary)' }}>
                  Should-cost has moved <span className={deltaPct > 0 ? 'ph-up' : deltaPct < 0 ? 'ph-down' : ''}>{signedPct(deltaPct)}</span> since then (to {fmtMoney(liveVal, cm.currency)} at {a.as_of_label}).
                </div>
              )}
              {upcoming && (
                <div className="ph-chip good" style={{ marginTop: 10 }}>
                  Next starting point: {fmtMoney(Number(upcoming.base_price), cm.currency)} from {qLabel(upcoming.base_year, upcoming.base_quarter)}
                </div>
              )}
            </>
          )}
          <div className="ph-timing">
            <div className="ph-panel-kicker" style={{ marginBottom: 0 }}>Timing</div>
            <div className="ph-timing-row">
              <div className="k">Buy window<small>Costs now against their last 4 quarters</small></div>
              <div>
                {!timingLoaded ? <span className="ph-muted ph-small">…</span>
                  : buyOk ? <BuySignalBadge signal={buySignal.signal} deviationPct={buySignal.deviation_pct} />
                    : <span className="ph-muted ph-small">Not enough history yet</span>}
              </div>
            </div>
            {(!timingLoaded || lockOk || libHeading) && (
              <div className="ph-timing-row">
                <div className="k">Lock or wait
                  <small>{lockOk || !timingLoaded ? "Forecast of this line's indexes" : 'Library forecast for this product'}</small>
                </div>
                <div>
                  {!timingLoaded ? <span className="ph-muted ph-small">…</span>
                    : lockOk ? <LockHoldBadge verdict={lockHold.verdict} deviationPct={lockHold.deviation_pct} horizonQuarters={lockHold.horizon_quarters} />
                      : (
                        <span className="ph-small" title="The workspace forecast covers the quarterly index store only; this is the Library's market forecast for the product, not this line's price.">
                          Library forecast{libHeading.vintageShort ? ` (${libHeading.vintageShort})` : ''}: {libHeading.word.toLowerCase()} to {libHeading.to}
                        </span>
                      )}
                </div>
              </div>
            )}
            {contract && (contract.covered || contract.can_edit) && (
              <div className="ph-timing-row">
                <div className="k">Contract notice date<small>Last day to give notice or renegotiate</small></div>
                <div className="ph-small">
                  {contract.covered ? (
                    <Link to={`/contracts?contract=${encodeURIComponent(contract.covered.id)}`}>
                      {contract.covered.notice_deadline
                        ? <>{fmtDate(contract.covered.notice_deadline)}{contract.covered.days_to_notice != null
                          ? (contract.covered.days_to_notice >= 0 ? ` · in ${contract.covered.days_to_notice} days` : ' · passed')
                          : ''}</>
                        : <>Contract{contract.covered.reference ? ` ${contract.covered.reference}` : ''}: no notice date yet</>}
                    </Link>
                  ) : (
                    <Link to={`/contracts?new=1&cost_model=${encodeURIComponent(costModelId)}`}>Add contract notice date</Link>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>

        <div className="ph-panel">
          <div className="ph-panel-kicker">Formula · {nowFv.formula_type === 'advanced' ? 'expression' : 'cost lines and weights'}</div>
          {nowFv.formula_type === 'advanced' ? (
            <div style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 13, background: 'var(--surface2)', padding: 12, borderRadius: 'var(--radius)', overflowX: 'auto' }}>
              {nowFv.expression || <span style={{ color: 'var(--muted)' }}>No expression.</span>}
            </div>
          ) : (
            <>
              {segments.length > 0 && <div style={{ margin: '6px 0 12px' }}><StackedBar segments={segments} height={12} /></div>}
              <table className="ph-lines">
                <thead><tr><th>Cost line</th><th>Follows index</th><th className="num">Weight</th></tr></thead>
                <tbody>
                  {(nowFv.components || []).map((c, i) => (
                    <tr key={c.id ?? i}>
                      <td>
                        <span style={{ display: 'inline-block', width: 8, height: 8, borderRadius: 2, background: PIE_COLORS[i % PIE_COLORS.length], marginRight: 8 }} />
                        <span className="ph-line-name">{c.label}</span>
                      </td>
                      <td className="ph-line-follows" style={{ fontSize: 12 }}>
                        {c.commodity_id ? <Link to={indexHref(c.commodity_id, home.region)}>{c.commodity_name || `index #${c.commodity_id}`}</Link>
                          : <span className="ph-muted">fixed, no index</span>}
                      </td>
                      <td className="num">{((Number(c.weight) || 0) * 100).toFixed(1)}%</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {Number(nowFv.margin_value) > 0 && (
                <div className="ph-small ph-muted" style={{ marginTop: 8 }}>
                  Plus a margin of {nowFv.margin_type === 'pct' ? `${Number(nowFv.margin_value)}%` : fmtMoney(Number(nowFv.margin_value), cm.currency)} on top of the cost lines.
                </div>
              )}
            </>
          )}
        </div>
      </div>
      {/* The line's tools, right under the formula as on staging: Evolution,
          Brief, Squeeze and Negotiate, then its prices and documents. One
          row, kept whole even where the header's step opens one of them. */}
      <nav className="ph-panel" style={{ padding: '14px 20px', marginTop: 12 }} aria-label="Tools for this line">
        <div className="ph-tools" style={{ alignItems: 'center' }}>
          <span className="ph-panel-kicker" style={{ margin: '0 6px 0 0' }}>Tools</span>
          <Link className="ca-btn ca-btn-ghost ca-btn-sm" to={`/cost-models/${costModelId}/evolution`}>Evolution</Link>
          <Link className="ca-btn ca-btn-ghost ca-btn-sm" to={`/negotiate/${costModelId}`}>Brief</Link>
          <Link className="ca-btn ca-btn-ghost ca-btn-sm" to={`/cost-models/${costModelId}/squeeze`}>Squeeze</Link>
          <Link className="ca-btn ca-btn-ghost ca-btn-sm" to={`/negotiate/${costModelId}/prep`}>Negotiate</Link>
          <Link className="ca-btn ca-btn-ghost ca-btn-sm" to={`/cost-models/${costModelId}/pricing`}>Prices &amp; volumes</Link>
          <Link className="ca-btn ca-btn-ghost ca-btn-sm" to={`/supplier-documents?product=${encodeURIComponent(costModelId)}`}>Quotes &amp; price lists</Link>
        </div>
      </nav>
      <div style={{ marginTop: 12 }}>
        <div className="ph-panel-kicker" style={{ marginBottom: 0 }}>Should-cost breakdown{a.as_of_label ? ` · ${a.as_of_label}` : ''}</div>
        <ShouldCostBreakdownTable breakdown={breakdown} error={breakdownErr} currency={cm.currency} asOf={a.as_of_label}
          rowsHint={(nowFv.components || []).length} />
      </div>
    </section>
  );
}

const SOURCE_LABEL = {
  composite: 'composite', fixed: 'fixed', team_override: 'override',
  scraped_region: 'scraped', scraped_global: 'scraped (global)',
  scraped_any_region: 'scraped (other region)', scraped_temporal_carry_forward: 'scraped (carried)',
  // The as-of quarter is usually published monthly data: without these the
  // raw enum (monthly_actual) showed on every line.
  monthly_actual: 'monthly', monthly_partial_quarter: 'monthly (partial quarter)',
  monthly_carry_forward: 'carried forward',
};

// Scrum 17 — itemized should-cost: index name, weight, base/current value, ratio,
// contribution, and source, with a footer that sums to exactly the should-cost shown
// above (mirrors FormulaDetailModal's resolved-recipe table pattern).
function ShouldCostBreakdownTable({ breakdown, error, currency, asOf, rowsHint = 0 }) {
  if (error) return <div className="ca-card" style={{ marginTop: 10, color: 'var(--accent2)', fontSize: 12 }}>Error: {error}</div>;
  // While it loads, hold about the table's height (head, one row per cost
  // line, the three total rows), so a link to #outcome or #price-check that
  // scrolled before it arrived stays on its target.
  if (!breakdown) {
    return (
      <div style={{ marginTop: 10, color: 'var(--muted)', fontSize: 12, minHeight: rowsHint ? (rowsHint + 4) * 42 : undefined }}>
        Loading…
      </div>
    );
  }

  const mono = { fontFamily: "'JetBrains Mono', monospace" };
  // One fixed-locale money scale for the whole column (the should-cost's), so
  // the lines visibly add up to the footer. Index levels are plain numbers.
  const dp = decimalsFor(breakdown.should_cost);
  const money = (v) => fmtMoney(v, currency, { decimals: dp });
  // The "live" figure is often the latest index month carried to this quarter;
  // say so rather than let "as of Q4 2026" imply fresh data.
  const indexed = breakdown.components.filter(c => c.has_data && c.source);
  const allCarried = indexed.length > 0 && indexed.every(c => /carry_forward/.test(c.source));

  return (
    <div style={{ marginTop: 10, border: '1px solid var(--border)', borderRadius: 8, overflow: 'hidden', background: 'var(--surface)' }}>
      <div className="ca-scroll-x ca-scroll-x--full">
        <table className="ca-table" style={{ margin: 0 }}>
          <thead>
            <tr>
              <th>Component</th>
              <th style={{ textAlign: 'right' }}>Weight</th>
              <th style={{ textAlign: 'right' }}>Base value</th>
              <th style={{ textAlign: 'right' }}>Current value</th>
              <th style={{ textAlign: 'right' }}>× Ratio</th>
              <th style={{ textAlign: 'right' }}>Contribution</th>
              <th>Source</th>
            </tr>
          </thead>
          <tbody>
            {breakdown.components.length === 0 && (
              <tr><td colSpan={7} style={{ padding: 16, textAlign: 'center', color: 'var(--muted)', fontSize: 12 }}>
                Advanced (expression) formula — no discrete weighted components to break down.
              </td></tr>
            )}
            {breakdown.components.map((c, i) => (
              <tr key={i}>
                <td style={{ fontSize: 12 }}>
                  {/* Scrum 27 — a line that came through a nested cost model is
                      indented and named. */}
                  {c.via_cost_model_name && (
                    <span style={{ color: 'var(--accent4)', marginRight: 6 }} title={`Resolved from the nested cost model "${c.via_cost_model_name}"`}>
                      ↳
                    </span>
                  )}
                  {c.label}
                  {c.commodity_name ? <span style={{ color: 'var(--muted)' }}> · {c.commodity_name}</span> : null}
                  {c.via_cost_model_name && (
                    <div style={{ fontSize: 10, color: 'var(--muted)', marginLeft: 14 }}>
                      via {c.via_cost_model_name}
                    </div>
                  )}
                </td>
                <td style={{ ...mono, fontSize: 11, textAlign: 'right' }}>{c.weight_pct.toFixed(1)}%</td>
                <td style={{ ...mono, fontSize: 11, textAlign: 'right', color: 'var(--muted)' }}>{fmtNumber(c.base_value)}</td>
                <td style={{ ...mono, fontSize: 11, textAlign: 'right', color: 'var(--muted)' }}>{fmtNumber(c.current_value)}</td>
                <td style={{ ...mono, fontSize: 11, textAlign: 'right' }}>
                  {c.has_data ? (
                    <span style={{ color: c.ratio > 1 ? 'var(--accent2)' : c.ratio < 1 ? 'var(--accent)' : 'var(--text-secondary)' }}>
                      {c.ratio.toFixed(3)}
                    </span>
                  ) : (
                    <span title="No index data — line rides flat" style={{ color: 'var(--accent3)' }}>flat</span>
                  )}
                </td>
                <td style={{ ...mono, fontSize: 11, textAlign: 'right', fontWeight: 600 }}>{money(c.contribution)}</td>
                <td style={{ fontSize: 10, color: 'var(--muted)' }}>{c.source ? (SOURCE_LABEL[c.source] || c.source) : '—'}</td>
              </tr>
            ))}
            <tr>
              <td colSpan={5} style={{ fontSize: 11, fontWeight: 600, textAlign: 'right', color: 'var(--text-secondary)' }}>Indexed cost (Σ components)</td>
              <td style={{ ...mono, fontSize: 12, fontWeight: 700, textAlign: 'right' }}>{money(breakdown.cost_before_margin)}</td>
              <td />
            </tr>
            <tr>
              <td colSpan={5} style={{ fontSize: 11, textAlign: 'right', color: 'var(--text-secondary)' }}>+ Margin ({breakdown.margin_type})</td>
              <td style={{ ...mono, fontSize: 11, textAlign: 'right' }}>{money(breakdown.margin_amount)}</td>
              <td />
            </tr>
            {breakdown.incoterm_adjustment != null && (
              <tr>
                <td colSpan={5} style={{ fontSize: 11, textAlign: 'right', color: 'var(--text-secondary)' }}>
                  + Incoterm adjustment{breakdown.normalized_to_incoterm ? ` (→ ${breakdown.normalized_to_incoterm})` : ''}
                </td>
                <td style={{ ...mono, fontSize: 11, textAlign: 'right' }}>{money(breakdown.incoterm_adjustment)}</td>
                <td />
              </tr>
            )}
            <tr>
              <td colSpan={5} style={{ fontSize: 12, fontWeight: 700, textAlign: 'right' }}>= Should-cost</td>
              <td style={{ ...mono, fontSize: 13, fontWeight: 700, textAlign: 'right', color: 'var(--accent)' }}>{money(breakdown.should_cost)}</td>
              <td />
            </tr>
          </tbody>
        </table>
      </div>
      {allCarried && (
        <div style={{ padding: '8px 12px', fontSize: 11, color: 'var(--muted)', borderTop: '1px solid var(--border)' }}>
          No index has published {asOf} values yet: every line carries its latest month forward.
        </div>
      )}
      {breakdown.data_gaps.length > 0 && (
        <div style={{ padding: '8px 12px', fontSize: 11, color: 'var(--accent3)', borderTop: '1px solid var(--border)' }}>
          {breakdown.data_gaps.length} component{breakdown.data_gaps.length > 1 ? 's' : ''} missing index data and rode flat: {breakdown.data_gaps.map(g => g.component_label).join(', ')}.
        </div>
      )}
    </div>
  );
}
