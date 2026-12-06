import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import api, { formatApiError } from '../../api';
import { useAuth } from '../../AuthContext';
import { useToast } from '../Toast';
import { useApi } from '../intel';
import { BUILDER_PATH, portfolioHref } from './marketUtil';

/* "Add to Portfolio" (J3 step 4). Replaces today's hop from Add to
 * portfolio into the Cost Model Builder. One dialog asks for the region, a
 * price the buyer considers fair and, optionally, a supplier and today's
 * price; then it makes the chemical the team's with the existing endpoints,
 * in the order the builder's own save uses:
 *
 *   (no team)  POST /api/teams/                         name your team, you own it
 *   1. POST /api/products/?team_id=                      linked to this recipe
 *   2. POST /api/suppliers/?team_id=                     only for a new name
 *   3. GET  /api/formulas/{template}/resolve             the recipe at that region
 *      POST /api/cost-models/?team_id=                   pinned to the recipe,
 *                                                        anchored on the fair price
 *   4. PUT  /api/prices/{cost model}/{year}/{quarter}    the fair price as a price
 *                                                        paid in its quarter, then
 *                                                        today's, if given
 *
 * and lands on the product home (/portfolio/:id): "It's ours", with the two
 * prices paid its verdict compares. A cost model needs a starting price (the
 * recipe carries none, and a made-up 100 would read as money), so "I don't
 * know a price yet", or a recipe that does not resolve in that region, lands
 * on the builder prefilled and says why. The builder gets
 * {productId, region, fromTrackIt: true, supplierId}.
 *
 * A maker picked here is added as a supplier under the Library's own name for
 * it (an alias the producer master knows), so the team's new supplier is
 * tagged "our supplier" on that maker straight away. */

const CURRENCIES = ['EUR', 'USD', 'GBP', 'CNY', 'INR'];
const REGION_CURRENCY = { EU: 'EUR', NA: 'USD', CN: 'CNY', IN: 'INR', APAC: 'USD', MEA: 'USD', LA: 'USD', GL: 'USD' };

function quartersUpTo(lastKey) {
  // lastKey "2026-06" → quarters from Q1 2023 to Q2 2026, newest first. No
  // quarter past the source data: a base quarter there has no index value.
  // Until the data month is known there is no list (the defaults wait for it).
  if (!lastKey) return [];
  const [endY, m] = lastKey.split('-').map(Number);
  const endQ = Math.ceil(m / 3);
  const out = [];
  for (let yy = endY; yy >= 2023; yy -= 1) {
    for (let q = 4; q >= 1; q -= 1) {
      if (yy === endY && q > endQ) continue;
      out.push({ year: yy, quarter: q, key: `${yy}-Q${q}`, label: `Q${q} ${yy}` });
    }
  }
  return out;
}

function makersIn(product, regionCode, ourProducers) {
  const rows = [];
  (product.suppliers || []).forEach((s) => {
    const named = (s.producers || []).filter((p) => !p.is_bucket);
    if (named.length !== 1 || s.is_bucket || s.evidence?.code === 'distributor') return;
    const made = s.regions || [];
    if (regionCode && made.length && !made.includes(regionCode)) return;
    const p = named[0];
    rows.push({
      producerId: p.producer_id, name: p.name || s.name, hq: s.hq,
      // The name the Library row is authored under resolves to this producer
      // (it is one of its aliases); the short display name may not.
      supplierName: (s.producers || []).length === 1 && s.name ? s.name : (p.name || s.name),
      evidence: s.evidence?.label, ours: !!ourProducers[p.producer_id], rank: s.display_rank ?? 9,
    });
  });
  const seen = new Set();
  return rows
    .filter((r) => (seen.has(r.producerId) ? false : seen.add(r.producerId)))
    .sort((a, b) => (Number(b.ours) - Number(a.ours)) || (a.rank - b.rank) || a.name.localeCompare(b.name))
    .slice(0, 8);
}

function Field({ label, hint, children, htmlFor }) {
  return (
    <div className="jm-field">
      {htmlFor ? <label className="jm-field-label" htmlFor={htmlFor}>{label}</label> : <span className="jm-field-label">{label}</span>}
      {children}
      {hint && <span className="jm-field-hint">{hint}</span>}
    </div>
  );
}

export default function TrackItDialog({ product, ws, region, onClose }) {
  const { activeTeamId, teams, switchTeam, refreshUser } = useAuth();
  const { addToast } = useToast();
  const navigate = useNavigate();
  const ids = useId();
  const firstRef = useRef(null);
  const name = product.name || product.pid;
  const a = product.add_to_portfolio;
  const team = (teams || []).find((t) => t.id === activeTeamId) || null;

  const regions = product.region_info || [];
  const startRegion = regions.find((r) => r.code === region) || regions.find((r) => r.app_region === a?.default_region) || regions[0];
  const [regionCode, setRegionCode] = useState(startRegion?.code || null);
  const regionRow = regions.find((r) => r.code === regionCode) || startRegion;

  const { data: market } = useApi(`/api/intel/products/${encodeURIComponent(product.pid)}/market`, { region: regionCode });
  const quarters = useMemo(() => quartersUpTo(market?.data_as_of), [market?.data_as_of]);

  const ourProducers = ws?.our_producers || {};
  const makers = useMemo(() => makersIn(product, regionCode, ourProducers), [product, regionCode, ourProducers]);
  const teamSuppliers = ws?.team_suppliers || [];

  const [teamName, setTeamName] = useState('');
  const [supplier, setSupplier] = useState(null); // {kind:'team', id, name} | {kind:'maker', name, producerId, supplierName} | {kind:'typed'}
  const [typed, setTyped] = useState('');
  const [currency, setCurrency] = useState(REGION_CURRENCY[startRegion?.code] || 'EUR');
  const [fairPrice, setFairPrice] = useState('');
  const [fairQ, setFairQ] = useState('');
  const [todayPrice, setTodayPrice] = useState('');
  const [todayQ, setTodayQ] = useState('');
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState([]);
  const [error, setError] = useState(null);
  // What this dialog already made, so a retry reuses it (never a second
  // product or supplier) and "Open the builder" can carry it.
  const [made, setMade] = useState({ productId: null, supplierId: null, supplierName: null });

  // Defaults once the data month is known: fair price a year back, today = latest.
  useEffect(() => {
    if (!quarters.length) return;
    if (!todayQ) setTodayQ(quarters[0].key);
    if (!fairQ) setFairQ((quarters[4] || quarters[quarters.length - 1]).key);
  }, [quarters]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { setCurrency(REGION_CURRENCY[regionCode] || 'EUR'); }, [regionCode]);
  useEffect(() => { firstRef.current?.focus(); }, []);
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape' && !busy) onClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [busy, onClose]);

  const needTeam = !activeTeamId;
  const draftProduct = (ws?.products || []).find((p) => !p.has_cost_model) || null;
  const fair = Number(fairPrice);
  const hasFair = fairPrice !== '' && Number.isFinite(fair) && fair > 0;
  const today = Number(todayPrice);
  const hasToday = todayPrice !== '' && Number.isFinite(today) && today > 0;
  // The verdict compares two prices paid, so they need two quarters.
  const sameQuarter = hasFair && hasToday && !!fairQ && fairQ === todayQ;
  const priceError = (fairPrice !== '' && !hasFair) || (todayPrice !== '' && !hasToday)
    ? 'Prices must be positive numbers.'
    : sameQuarter ? 'The current price needs a different quarter from the base price.' : null;
  const canStart = !busy && !!a && !!regionRow && (!needTeam || teamName.trim().length >= 2);
  const canSubmit = canStart && hasFair && !priceError;

  const step = (label, state = 'done') => setProgress((p) => [...p.filter((x) => x.label !== label), { label, state }]);

  const supplierName = supplier?.kind === 'typed' ? typed.trim() : supplier?.name || null;

  const run = async ({ noPrice = false } = {}) => {
    if (noPrice ? !canStart : !canSubmit) return;
    setBusy(true);
    setError(null);
    setProgress([]);
    let teamId = activeTeamId;
    let productId = null;
    try {
      if (needTeam) {
        const { data } = await api.post('/api/teams/', { name: teamName.trim() });
      // (A retry after a failure below keeps the team made the first time:
      // activeTeamId is set by then, so needTeam is false.)
        teamId = data.id;
        try { localStorage.setItem('ca_active_team', teamId); } catch { /* private mode */ }
        await refreshUser();
        switchTeam(teamId);
        step(`Team “${teamName.trim()}” created, with this account as owner`);
      }
      const params = { params: { team_id: teamId } };
      // Never a second product on the same recipe: reuse the one this dialog
      // already made (a retry), or one the team holds without a cost model.
      const existing = made.productId || (ws?.products || []).find((p) => !p.has_cost_model)?.product_id;
      if (existing) {
        productId = existing;
        step(`${name} is already in Portfolio; completing it`);
      } else {
        const { data: prod } = await api.post('/api/products/', {
          name, unit: a.unit || 't', formula_template_id: a.template_id,
        }, params);
        productId = prod.id;
        step(`${name} added to Portfolio, linked to this formula`);
      }
      setMade((m) => ({ ...m, productId }));

      let supplierId = null;
      if (supplier?.kind === 'team') supplierId = supplier.id;
      else if (supplier?.kind === 'maker') {
        const match = teamSuppliers.find((s) => s.producer_id === supplier.producerId);
        if (match) supplierId = match.id;
      }
      // A maker is added under the Library's own name for it, an alias the
      // producer master resolves, so it is "our supplier" on that maker at once.
      const newName = supplier?.kind === 'maker' ? (supplier.supplierName || supplier.name) : supplierName;
      if (!supplierId && newName && made.supplierName === newName) supplierId = made.supplierId;
      if (!supplierId && newName) {
        try {
          const { data: sup } = await api.post('/api/suppliers/', { name: newName }, { ...params, _quiet403: true });
          supplierId = sup.id;
          setMade((m) => ({ ...m, supplierId: sup.id, supplierName: newName }));
          step(`Supplier ${newName} added`);
        } catch (err) {
          step(`Supplier not added (${formatApiError(err)}); it can be set on the product page`, 'fail');
        }
      }
      setMade((m) => ({ ...m, chosenSupplierId: supplierId }));

      const appRegion = regionRow.app_region || a.default_region || 'Europe';
      if (noPrice) {
        addToast(`${name} is in Portfolio. Enter a base price in the builder to give it a should-cost in money.`, 'info');
        navigate(BUILDER_PATH, { state: { productId, region: appRegion, fromTrackIt: true, supplierId } });
        return;
      }
      const { data: res } = await api.get(`/api/formulas/${a.template_id}/resolve`, {
        params: { team_id: teamId, region: appRegion },
      });
      const lines = res.lines || [];
      if (!lines.length || (res.region_resolved && res.region_resolved !== appRegion)) {
        addToast(`The formula does not resolve in ${regionRow.name}; the builder opens to complete the cost model.`, 'info');
        navigate(BUILDER_PATH, { state: { productId, region: appRegion, fromTrackIt: true, supplierId } });
        return;
      }
      const total = lines.reduce((s, l) => s + Number(l.effective_weight_pct || 0), 0) || 1;
      const fq = quarters.find((q) => q.key === fairQ) || quarters[0];
      const cov = res.coverage;
      const { data: cm } = await api.post('/api/cost-models/', {
        product_id: productId,
        supplier_id: supplierId,
        region: appRegion,
        currency,
        formula: {
          formula_type: 'simple',
          base_price: fair,
          base_year: fq.year,
          base_quarter: fq.quarter,
          // Catalogue recipes carry the margin as a line inside the weights.
          margin_type: 'pct',
          margin_value: 0,
          source_coverage_id: cov?.id || null,
          link_mode: cov?.id ? 'pinned' : null,
          components: lines.map((l) => ({
            label: l.name,
            commodity_name: l.commodity_name || null,
            commodity_id: l.commodity_id ?? null,
            weight: Number(l.effective_weight_pct || 0) / total,
            component_type: l.component_type ?? null,
            depth: l.depth ?? null,
            via_template_id: l.via_template_id ?? null,
            line_region: l.line_region ?? null,
            is_proxy: l.is_proxy ?? null,
          })),
        },
      }, params);
      step(`Cost model created from the formula, ${regionRow.name}, starting at ${fair} ${currency} in ${fq.label}`);

      // Both are prices paid: the fair one in its quarter, today's in its
      // own. The product home's verdict compares the two.
      const paid = [{ q: fq, price: fair }];
      if (hasToday) paid.push({ q: quarters.find((q) => q.key === todayQ) || quarters[0], price: today });
      for (const { q, price } of paid) {
        try {
          await api.put(`/api/prices/${cm.id}/${q.year}/${q.quarter}`, { year: q.year, quarter: q.quarter, price }, { _quiet403: true });
          step(`Price paid recorded: ${price} ${currency} in ${q.label}`);
        } catch (err) {
          step(`Price for ${q.label} not recorded (${formatApiError(err)})`, 'fail');
        }
      }
      addToast(`${name} added to Portfolio with a live should-cost.`, 'success');
      navigate(portfolioHref(cm.id), { state: { trackedFrom: product.pid } });
    } catch (err) {
      setError(productId
        ? `${name} is in Portfolio, but the cost model could not be created: ${formatApiError(err)}. Open the builder to complete it.`
        : `Could not add ${name} to Portfolio: ${formatApiError(err)}`);
      if (productId) step('Cost model not made', 'fail');
      setBusy(false);
    }
  };
  const submit = (e) => { e.preventDefault(); run(); };
  const noPrice = () => run({ noPrice: true });

  const goBuilder = () => navigate(BUILDER_PATH, {
    state: {
      productId: made.productId,
      region: regionRow?.app_region || a?.default_region || 'Europe',
      fromTrackIt: true,
      supplierId: made.chosenSupplierId ?? null,
    },
  });

  return (
    <div className="jm-dlg-back" role="presentation" onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) onClose(); }}>
      <form className="jm-dlg" role="dialog" aria-modal="true" aria-labelledby={`${ids}-t`} onSubmit={submit}>
        <div className="jm-dlg-head">
          <h2 className="jm-dlg-title" id={`${ids}-t`}>{draftProduct ? `Complete ${name} in Portfolio` : `Add ${name} to Portfolio`}</h2>
          <p className="jm-dlg-sub">
            Added to {team ? <strong>{team.name}</strong> : 'the new team'} with a live should-cost from the formula
            ({product.pid}). Required: region and base price. Optional: supplier and current price.
          </p>
        </div>
        <div className="jm-dlg-body">
          {needTeam && (
            <Field label="Team name" htmlFor={`${ids}-team`} hint="This account becomes its owner. Colleagues can be invited later.">
              <input id={`${ids}-team`} ref={firstRef} className="ca-input" value={teamName} maxLength={80}
                onChange={(e) => setTeamName(e.target.value)} placeholder="e.g. NewCo procurement" required />
            </Field>
          )}

          <Field label="Region" hint="Sets the formula’s region and the producers listed below.">
            <div className="jm-choice" role="group" aria-label="Region">
              {regions.map((r, i) => (
                <button key={r.code} type="button" aria-pressed={r.code === regionCode}
                  ref={!needTeam && i === 0 ? firstRef : undefined}
                  onClick={() => { setRegionCode(r.code); setSupplier(null); }}>
                  {r.name}
                </button>
              ))}
            </div>
          </Field>

          <Field label="Supplier (optional)" hint={makers.length ? 'Producers named in the Library for this region. Evidence levels vary: a name here is not a qualification.' : 'No producer is named for this region. Select a supplier or type a name.'}>
            {makers.length > 0 && (
              <div className="jm-choice" role="group" aria-label="Producers in this region">
                {makers.map((m) => (
                  <button key={m.producerId} type="button"
                    aria-pressed={supplier?.kind === 'maker' && supplier.producerId === m.producerId}
                    onClick={() => setSupplier((cur) => (cur?.producerId === m.producerId ? null : {
                      kind: 'maker', name: m.name, producerId: m.producerId, supplierName: m.supplierName,
                    }))}
                    title={[m.hq, m.evidence].filter(Boolean).join(' · ')}>
                    {m.name} <small>{m.ours ? 'Our supplier' : m.evidence}</small>
                  </button>
                ))}
              </div>
            )}
            <div className="jm-row2">
              {teamSuppliers.length > 0 && (
                <select className="ca-select" aria-label="Supplier from Suppliers"
                  value={supplier?.kind === 'team' ? String(supplier.id) : ''}
                  onChange={(e) => {
                    const s = teamSuppliers.find((x) => String(x.id) === e.target.value);
                    setSupplier(s ? { kind: 'team', id: s.id, name: s.name } : null);
                  }}>
                  <option value="">Or a supplier from Suppliers…</option>
                  {teamSuppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                </select>
              )}
              <input className="ca-input" aria-label="Or type a supplier name" placeholder="Or type a name"
                value={typed} maxLength={128}
                onChange={(e) => { setTyped(e.target.value); setSupplier(e.target.value.trim() ? { kind: 'typed' } : null); }} />
            </div>
          </Field>

          <div className="jm-dlg-section">
            <span className="jm-dlg-section-title">Prices</span>
            <Field label="Base price (a fair price paid)" htmlFor={`${ids}-fair`}
              hint={(
                <>
                  The should-cost starts from it and follows the formula’s indexes. Also saved as a price paid in
                  that quarter.{' '}
                  <button type="button" className="jm-linkbtn" onClick={noPrice} disabled={!canStart}>
                    No price yet: open the cost model builder
                  </button>
                </>
              )}>
              <div className="jm-row3">
                <input id={`${ids}-fair`} className="ca-input" inputMode="decimal" placeholder={`e.g. 300 per ${a?.unit || 't'}`}
                  value={fairPrice} onChange={(e) => setFairPrice(e.target.value.replace(',', '.'))}
                  aria-required="true" />
                <select className="ca-select" aria-label="Currency" value={currency} onChange={(e) => setCurrency(e.target.value)}>
                  {CURRENCIES.map((c) => <option key={c} value={c}>{c} / {a?.unit || 't'}</option>)}
                </select>
                <select className="ca-select" aria-label="Quarter of the base price" value={fairQ} onChange={(e) => setFairQ(e.target.value)}>
                  {quarters.map((q) => <option key={q.key} value={q.key}>{q.label}</option>)}
                </select>
              </div>
            </Field>
            <Field label="Current price (optional)" htmlFor={`${ids}-today`} hint="Saved as a price paid in its own quarter; the price check uses it at once.">
              <div className="jm-row3">
                <input id={`${ids}-today`} className="ca-input" inputMode="decimal" placeholder="e.g. 320"
                  value={todayPrice} onChange={(e) => setTodayPrice(e.target.value.replace(',', '.'))} disabled={!hasFair} />
                <span className="jm-field-hint" style={{ alignSelf: 'center' }}>{currency} / {a?.unit || 't'}</span>
                <select className="ca-select" aria-label="Quarter of the current price" value={todayQ} onChange={(e) => setTodayQ(e.target.value)} disabled={!hasFair}>
                  {quarters.map((q) => <option key={q.key} value={q.key}>{q.label}</option>)}
                </select>
              </div>
            </Field>
          </div>

          {priceError && <div className="jm-dlg-err" role="alert">{priceError}</div>}
          {error && <div className="jm-dlg-err" role="alert">{error}</div>}
          {progress.length > 0 && (
            <ul className="jm-dlg-progress" aria-live="polite">
              {progress.map((p) => <li key={p.label} className={p.state}>{p.state === 'fail' ? '✕' : '✓'} {p.label}</li>)}
            </ul>
          )}
        </div>
        <div className="jm-dlg-foot">
          <span className="jm-dlg-what">
            {hasFair
              ? 'Creates the product, the supplier if new, a cost model pinned to this formula and the prices paid, then opens it in Portfolio.'
              : 'A base price is required. Without one, open the cost model builder from the link under it.'}
          </span>
          <div className="jm-next-acts">
            <button type="button" className="ca-btn ca-btn-ghost ca-btn-sm" onClick={onClose} disabled={busy}>Cancel</button>
            {error && made.productId && (
              <button type="button" className="ca-btn ca-btn-ghost ca-btn-sm" onClick={goBuilder}>Open cost model builder</button>
            )}
            <button type="submit" className="ca-btn ca-btn-primary ca-btn-sm" disabled={!canSubmit}>
              {busy ? 'Adding…' : 'Add to Portfolio'}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}
