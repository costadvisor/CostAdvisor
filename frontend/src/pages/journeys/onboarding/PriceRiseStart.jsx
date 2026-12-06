/* J1 guided start — "A supplier just raised the price".
 *
 *   1 Which product and which supplier?  catalogue type-ahead; the supplier
 *     from your own suppliers, the product's makers, any producer, or typed
 *   2 What did you pay, and what do they ask now?  two prices with quarters
 *   → the product home, where "is this rise fair?" is answered.
 *
 * It writes what the catalogue's "Add to portfolio" path writes, in one go:
 * a team product linked to the recipe, a supplier named like the producer
 * (so it is tagged "our supplier"), a cost model from the recipe at the
 * delivery region (GET /api/formulas/{id}/resolve, the builder's own
 * loader), and the two prices. Library recipes carry no base price, so the
 * earlier price is the anchor that turns the index into money. Re-running
 * reuses the product, supplier and model it finds. A team that already has
 * lines can open one instead, with no writes.
 *
 * The quarters default to the latest one the indexes reach (the product's
 * data month, GET /api/intel/products/{pid}/market) and the one a year
 * before, as Track it does: a quarter past the data has no index value.
 * If the cost model cannot be made, the product and supplier this run
 * created are removed again, so a failed start leaves nothing half-made. */
import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import api, { formatApiError } from '../../../api';
import { useAuth } from '../../../AuthContext';
import { JOURNEYS } from '../../../journeys/registry';
import { useStartProgress } from '../../../components/journeys/startProgress';
import { useTeamStart, suggestTeamName } from '../../../components/journeys/teamStart';
import StartShell from './StartShell';
import TypeAhead from './TypeAhead';
import SampleLine from './SampleLine';
import { searchCatalogue, catalogueItemView } from './MarketStart';

const INCOTERMS = ['DAP', 'DDP', 'FCA', 'EXW', 'CPT', 'CIF', 'FOB'];
const CURRENCIES = ['EUR', 'USD', 'GBP', 'CHF'];
const SYM = { EUR: '€', USD: '$', GBP: '£', CHF: 'CHF ' };
const STATE_LABEL = { in_negotiation: ['In negotiation', 'red'], agreed: ['Agreed', 'green'], under_review: ['Under review', 'amber'] };

const qKey = (y, q) => y * 4 + (q - 1);
const qOf = (k) => ({ year: Math.floor(k / 4), quarter: (k % 4) + 1 });
const qLabel = (k) => { const { year, quarter } = qOf(k); return `Q${quarter} ${year}`; };
function nowKey() { const d = new Date(); return qKey(d.getFullYear(), Math.floor(d.getMonth() / 3) + 1); }
/* "2026-06" → the quarter key of Q2 2026; null when unknown. */
function monthKey(ym) {
  const [y, m] = String(ym || '').split('-').map(Number);
  return y && m ? qKey(y, Math.ceil(m / 3)) : null;
}

function QuarterSelect({ id, value, onChange, max }) {
  const opts = [];
  for (let k = max; k >= max - 19; k -= 1) opts.push(k);
  return (
    <select id={id} className="ca-input" value={value} onChange={(e) => onChange(Number(e.target.value))}>
      {opts.map((k) => <option key={k} value={k}>{qLabel(k)}</option>)}
    </select>
  );
}

/* Take back what one run of the start created (product first: a supplier
 * named on no cost model can then go too). Returns the error to show; when
 * the clean-up itself fails, the error carries the product left behind so the
 * page can offer the builder to finish it. */
async function undoRun(created, cause, region) {
  const err = new Error(cause?.response ? formatApiError(cause) : (cause?.message || String(cause)));
  err.cause = cause;
  let leftover = null;
  if (created.product) {
    try { await api.delete(`/api/products/${created.product.id}`, { _quiet403: true }); }
    catch { leftover = created.product; }
  }
  if (created.supplier && !leftover) {
    try { await api.delete(`/api/suppliers/${created.supplier.id}`, { _quiet403: true }); } catch { /* an unused supplier is harmless */ }
  }
  err.undone = !leftover && !!(created.product || created.supplier);
  err.leftover = leftover ? { productId: leftover.id, region } : null;
  return err;
}

async function ensureLine({ teamId, detail, supplierName, region, currency, incoterm, past, ask, yearlyVolume }) {
  const a = detail.add_to_portfolio;
  const q = { params: { team_id: teamId } };
  const [{ data: products }, { data: suppliers }, { data: models }] = await Promise.all([
    api.get('/api/products', q), api.get('/api/suppliers', q), api.get('/api/cost-models', q),
  ]);
  const foundProduct = (products || []).find((p) => p.formula_template_id === a.template_id);
  const foundSupplier = (suppliers || []).find((s) => (s.name || '').trim().toLowerCase() === supplierName.trim().toLowerCase());
  let model = foundProduct && foundSupplier
    ? (models || []).find((m) => m.product_id === foundProduct.id && m.supplier_id === foundSupplier.id && m.region === region)
    : null;

  // The recipe first: if it does not resolve here, nothing has been written yet.
  let rec = null;
  if (!model) {
    rec = (await api.get(`/api/formulas/${a.template_id}/resolve`, { params: { team_id: teamId, region } })).data;
    if (!(rec.lines || []).length) throw new Error(`The formula has no cost lines for ${region}. Select another delivery region.`);
  }

  const created = {}; // what this run added, so a failure can take it back
  let product = foundProduct;
  if (!product) {
    product = (await api.post('/api/products', { name: detail.name, unit: a.unit || 't', formula_template_id: a.template_id }, q)).data;
    created.product = product;
  }
  let supplier = foundSupplier;
  if (!supplier) {
    try {
      supplier = (await api.post('/api/suppliers', { name: supplierName.trim() }, q)).data;
      created.supplier = supplier;
    } catch (e) { throw await undoRun(created, e, region); }
  }

  if (!model) {
    const lines = rec.lines;
    const total = lines.reduce((s, l) => s + (Number(l.effective_weight_pct) || 0), 0) || 1;
    const p0 = qOf(past.k);
    try {
      model = (await api.post('/api/cost-models', {
        product_id: product.id,
        supplier_id: supplier.id,
        region,
        currency,
        incoterm,
        formula: {
          formula_type: 'simple',
          // The earlier price is the anchor: we treat it as fair.
          base_price: past.price,
          base_year: p0.year,
          base_quarter: p0.quarter,
          // Catalogue recipes carry margin as a line inside the weights.
          margin_type: 'pct',
          margin_value: 0,
          incoterm,
          source_coverage_id: rec.coverage?.id || null,
          link_mode: rec.coverage?.id ? 'pinned' : null,
          notes: 'Created by the guided start: base price = the previous price paid.',
          components: lines.map((l) => ({
            label: l.name,
            commodity_name: l.commodity_name || null,
            commodity_id: l.commodity_id ?? null,
            weight: (Number(l.effective_weight_pct) || 0) / total,
            component_type: l.component_type ?? null,
            depth: l.depth ?? null,
            via_template_id: l.via_template_id ?? null,
            line_region: l.line_region ?? null,
            is_proxy: l.is_proxy ?? null,
          })),
        },
      }, q)).data;
    } catch (e) { throw await undoRun(created, e, region); }
  }
  for (const pr of [past, ask]) {
    const { year, quarter } = qOf(pr.k);
    await api.put(`/api/prices/${model.id}/${year}/${quarter}`, { year, quarter, price: pr.price, incoterm });
  }
  const vol = Number(yearlyVolume);
  if (vol > 0) {
    for (let k = ask.k - 3; k <= ask.k; k += 1) {
      const { year, quarter } = qOf(k);
      await api.put(`/api/volumes/${model.id}/${year}/${quarter}`, { year, quarter, volume: vol / 4 });
    }
  }
  return model.id;
}

export default function PriceRiseStart({ layout, step, setStep, params, syncUrl, onFinished }) {
  const j = JOURNEYS.manage_products;
  const navigate = useNavigate();
  const { user, activeTeamId, teams } = useAuth();
  const team = teams.find((t) => t.id === activeTeamId);
  const { finish } = useStartProgress();
  const { createTeam } = useTeamStart();

  const [lines, setLines] = useState(null);
  const [rights, setRights] = useState(null);
  const [teamSuppliers, setTeamSuppliers] = useState([]);
  const [templateOf, setTemplateOf] = useState({}); // product id → catalogue recipe id
  const [teamName, setTeamName] = useState(() => suggestTeamName(user));
  const [pid, setPid] = useState(params.get('pid') || '');
  const [detail, setDetail] = useState(null);
  const [supplier, setSupplier] = useState(params.get('supplier') || '');
  const [region, setRegion] = useState(params.get('region') || '');
  const now = nowKey();
  const [pastK, setPastK] = useState(now - 4);
  const [askK, setAskK] = useState(now);
  const [dataK, setDataK] = useState(null); // latest quarter the indexes reach for this product + region
  const [pickedQ, setPickedQ] = useState(false); // the person chose a quarter: defaults stop moving
  const [pastPrice, setPastPrice] = useState('');
  const [askPrice, setAskPrice] = useState('');
  const [currency, setCurrency] = useState('EUR');
  const [incoterm, setIncoterm] = useState('DAP');
  const [volume, setVolume] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  // What the team already buys, and what this person may write.
  useEffect(() => {
    if (!activeTeamId) { setLines([]); setRights(null); setTeamSuppliers([]); setTemplateOf({}); return undefined; }
    let alive = true;
    const q = { params: { team_id: activeTeamId } };
    Promise.all([
      api.get('/api/cost-models', q).catch(() => ({ data: [] })),
      api.get(`/api/teams/${activeTeamId}/onboarding-status`).catch(() => ({ data: {} })),
      api.get('/api/suppliers', q).catch(() => ({ data: [] })),
      api.get('/api/products', q).catch(() => ({ data: [] })),
    ]).then(([cms, st, sups, prods]) => {
      if (!alive) return;
      const withSupplier = (cms.data || []).filter((m) => m.supplier_id);
      const rank = (m) => (m.negotiation_state === 'in_negotiation' ? 0 : m.negotiation_state === 'under_review' ? 1 : 2);
      setLines(withSupplier.sort((a, b) => rank(a) - rank(b) || (a.product_name || '').localeCompare(b.product_name || '')));
      setRights(st.data?.rights || null);
      setTeamSuppliers(sups.data || []);
      setTemplateOf(Object.fromEntries((prods.data || []).map((p) => [p.id, p.formula_template_id])));
    });
    return () => { alive = false; };
  }, [activeTeamId]);

  // The catalogue card: recipe, makers, regions.
  useEffect(() => {
    if (!pid) { setDetail(null); return undefined; }
    let alive = true;
    api.get(`/api/intel/products/${encodeURIComponent(pid)}`)
      .then(({ data }) => {
        if (!alive) return;
        setDetail(data);
        const regs = data.region_info || [];
        setRegion((cur) => (cur && regs.some((r) => r.app_region === cur) ? cur
          : data.add_to_portfolio?.default_region || regs[0]?.app_region || 'Europe'));
      })
      .catch(() => { if (alive) setDetail(null); });
    return () => { alive = false; };
  }, [pid]);

  useEffect(() => { setCurrency(region === 'NA' ? 'USD' : 'EUR'); }, [region]);

  const canAdd = !activeTeamId || !rights || rights.add_lines;
  const recipe = detail?.add_to_portfolio;
  const regionCode = (detail?.region_info || []).find((r) => r.app_region === region)?.code;
  // The data month of this product in this region: the defaults sit on it.
  const detailPid = detail?.pid || pid;
  useEffect(() => {
    if (!detailPid || !regionCode) { setDataK(null); return undefined; }
    let alive = true;
    api.get(`/api/intel/products/${encodeURIComponent(detailPid)}/market`, { params: { region: regionCode } })
      .then(({ data }) => { if (alive) setDataK(monthKey(data?.data_as_of)); })
      .catch(() => { if (alive) setDataK(null); });
    return () => { alive = false; };
  }, [detailPid, regionCode]);
  const latestK = dataK ?? now;
  useEffect(() => {
    if (pickedQ) return;
    setAskK(latestK);
    setPastK(latestK - 4);
  }, [latestK]); // eslint-disable-line react-hooks/exhaustive-deps
  const pastData = dataK != null && (askK > dataK || pastK > dataK);

  const makers = useMemo(() => {
    const rows = (detail?.suppliers || []).filter((s) => !s.is_bucket && s.name);
    const score = (s) => (s.evidence?.code === 'verified' ? 0 : s.weak ? 2 : 1) + (regionCode && !(s.regions || []).includes(regionCode) ? 3 : 0);
    return rows.sort((a, b) => score(a) - score(b)).slice(0, 10);
  }, [detail, regionCode]);
  const ourNames = new Set(teamSuppliers.map((s) => (s.name || '').toLowerCase()));
  const sym = SYM[currency] || `${currency} `;
  const unit = recipe?.unit || 't';
  const pp = Number(pastPrice); const ap = Number(askPrice);
  const delta = pp > 0 && ap > 0 ? ((ap - pp) / pp) * 100 : null;
  // The same product, supplier and region already in the team: open that line
  // instead of writing over its prices with a different starting point.
  const already = recipe && supplier.trim()
    ? (lines || []).find((m) => templateOf[m.product_id] === recipe.template_id
      && (m.supplier_name || '').trim().toLowerCase() === supplier.trim().toLowerCase()
      && m.region === region)
    : null;

  const setSup = (name) => { setSupplier(name); syncUrl({ supplier: name || null }); };
  const pickChem = (it) => { setPid(it.pid); setSup(''); syncUrl({ pid: it.pid, supplier: null }); };

  const submit = async () => {
    setBusy(true); setError(null);
    try {
      const teamId = activeTeamId || await createTeam(teamName);
      if (!teamId) throw new Error('Could not create the team.');
      const cmId = await ensureLine({
        teamId, detail, supplierName: supplier, region, currency, incoterm,
        past: { k: pastK, price: pp }, ask: { k: askK, price: ap }, yearlyVolume: volume,
      });
      // Landing on the product home's verdict is the checklist's "check" step.
      await finish('manage_products', { steps: ['start', 'check'] });
      const to = `/portfolio/${cmId}`;
      if (onFinished) onFinished(to); else navigate(to);
    } catch (e) {
      const msg = e?.response ? formatApiError(e) : (e?.message || String(e));
      if (e?.leftover) {
        setError(
          <>
            {detail?.name} was added to Portfolio, but its cost model could not be created: {msg}{' '}
            <button type="button" className="jo-link-btn" onClick={() => navigate('/cost-models/new', { state: { productId: e.leftover.productId, region: e.leftover.region, fromTrackIt: true } })}>
              Open cost model builder
            </button>
          </>,
        );
      } else if (e?.undone) {
        setError(`The cost model could not be created; nothing was saved: ${msg}. Try a close grade or another delivery region.`);
      } else {
        setError(msg);
      }
    } finally { setBusy(false); }
  };

  const existing = (lines || []).slice(0, 6);
  const step1 = (
    <>
      {existing.length > 0 && (
        <>
          <div className="jo-group-title" style={{ marginTop: 0 }}>Existing lines in {team?.name}</div>
          <div className="jo-pick-list">
            {existing.map((m) => {
              const st = STATE_LABEL[m.negotiation_state];
              return (
                <Link key={m.id} to={`/portfolio/${m.id}`} className="jo-pick" onClick={() => finish('manage_products', { steps: ['start', 'check'] })}>
                  <span className="jo-pick-name">{m.product_name}</span>
                  <span className="jo-pick-meta">{m.supplier_name} · {m.region}</span>
                  {st && <span><span className={`jo-pill ${st[1]}`}>{st[0]}</span></span>}
                </Link>
              );
            })}
          </div>
          {lines.length > existing.length && <p className="jo-hint">{lines.length - existing.length} more in <Link to="/portfolio">Portfolio</Link>.</p>}
          <div className="jo-or">or add a new line</div>
        </>
      )}
      {!canAdd ? (
        <div className="jo-note warn">
          Role in {team?.name}: view only. Owners and admins add lines.
        </div>
      ) : (
        <>
          {!activeTeamId && (
            <div className="jo-field">
              <label className="jo-label" htmlFor="jo-team">Team name</label>
              <input id="jo-team" className="ca-input" value={teamName} onChange={(e) => setTeamName(e.target.value)} placeholder="e.g. Acme procurement" style={{ maxWidth: 420 }} />
              <div className="jo-hint">Products and prices are kept per team. The creator is the owner.</div>
            </div>
          )}
          <div className="jo-field">
            {detail ? (
              <>
                <span className="jo-label" style={{ display: 'block', marginBottom: 7 }}>Product</span>
                <div className="jo-picked-card">
                  <span className="jo-ta-main">
                    <span className="jo-picked-name">{detail.name}</span>
                    <span className="jo-ta-sub">{[detail.family?.name, detail.subfamily?.name].filter(Boolean).join(' · ')}</span>
                  </span>
                  <button type="button" className="ca-btn ca-btn-ghost ca-btn-sm" onClick={() => { setPid(''); setSup(''); syncUrl({ pid: null, supplier: null }); }}>Change</button>
                </div>
                {!recipe && <div className="jo-note warn" style={{ marginTop: 10 }}>No formula for this product yet, so no should-cost. Select a close grade.</div>}
              </>
            ) : (
              <TypeAhead id="jo-product" label="Product" autoFocus={layout === 'stepper'}
                placeholder="e.g. ferric chloride 40%, caustic soda 50%…" search={searchCatalogue} itemView={catalogueItemView}
                onPick={pickChem} emptyText="No product found. Try the common name or a shorter term." />
            )}
          </div>

          {detail && recipe && (
            <>
              <div className="jo-field">
                <span className="jo-label" style={{ display: 'block', marginBottom: 7 }}>Supplier</span>
                {supplier ? (
                  <div className="jo-picked-card">
                    <span className="jo-ta-main"><span className="jo-picked-name">{supplier}</span>
                      <span className="jo-ta-sub">{ourNames.has(supplier.toLowerCase()) ? 'Existing supplier' : 'New supplier'}</span></span>
                    <button type="button" className="ca-btn ca-btn-ghost ca-btn-sm" onClick={() => setSup('')}>Change</button>
                  </div>
                ) : (
                  <>
                    {teamSuppliers.length > 0 && (
                      <>
                        <div className="jo-hint" style={{ margin: '0 0 6px' }}>Suppliers</div>
                        <div className="jo-chips" style={{ marginBottom: 12 }}>
                          {teamSuppliers.slice(0, 10).map((s) => (
                            <button key={s.id} type="button" className="jo-chip" onClick={() => setSup(s.name)}>{s.name}</button>
                          ))}
                        </div>
                      </>
                    )}
                    {makers.length > 0 && (
                      <>
                        <div className="jo-hint" style={{ margin: '0 0 6px' }}>Producers of {detail.name}</div>
                        <div className="jo-chips" style={{ marginBottom: 12 }}>
                          {makers.map((s) => (
                            <button key={s.name} type="button" className={`jo-chip ${regionCode && !(s.regions || []).includes(regionCode) ? 'dim' : ''}`} onClick={() => setSup(s.name)}>
                              {s.name} <small>{[s.hq, s.evidence?.code === 'verified' ? 'verified' : s.weak ? 'weak evidence' : null].filter(Boolean).join(' · ')}</small>
                            </button>
                          ))}
                        </div>
                      </>
                    )}
                    <TypeAhead id="jo-supplier" placeholder="Other supplier name"
                      search={async (term) => (await api.get('/api/intel/suppliers', { params: { q: term, limit: 6 } })).data?.items || []}
                      itemView={(p) => ({ key: p.producer_id || p.id || p.name, name: p.name, sub: [p.hq_country || p.hq, p.product_count ? `${p.product_count} products` : null].filter(Boolean).join(' · ') })}
                      onPick={(p) => setSup(p.name)}
                      emptyText="Not in the producer list. The name can be used as typed."
                      footer={(term, clear) => (
                        <button type="button" className="jo-ta-opt" onClick={() => { setSup(term); clear(); }}>
                          <span className="jo-ta-main"><span className="jo-ta-name">Use “{term}” as typed</span><span className="jo-ta-sub">Distributor or unlisted producer</span></span>
                        </button>
                      )} />
                  </>
                )}
              </div>
              <div className="jo-field" style={{ maxWidth: 360 }}>
                <label className="jo-label" htmlFor="jo-region">Delivered to</label>
                <select id="jo-region" className="ca-input" value={region} onChange={(e) => { setRegion(e.target.value); syncUrl({ region: e.target.value }); }}>
                  {(detail.region_info || []).map((r) => <option key={r.code} value={r.app_region}>{r.name}</option>)}
                </select>
                <div className="jo-hint">The should-cost uses this region’s formula and indexes.</div>
              </div>
              {already && (
                <div className="jo-note">
                  <b>{already.product_name} from {already.supplier_name}</b> already exists in {team?.name}, with its own base price and prices.
                  <div style={{ marginTop: 10 }}>
                    <Link to={`/portfolio/${already.id}`} className="ca-btn ca-btn-primary ca-btn-sm" onClick={() => finish('manage_products', { steps: ['start', 'check'] })}>Open line</Link>
                  </div>
                </div>
              )}
            </>
          )}
        </>
      )}
    </>
  );

  const step2 = (
    <>
      <div className="jo-prices">
        <div className="jo-price-box">
          <label className="jo-price-title" htmlFor="jo-past">Previous price</label>
          <div className="jo-price-sub">The should-cost base: the should-cost starts from this price and follows the indexes.</div>
          <div className="jo-money">
            <input id="jo-past" className="ca-input" inputMode="decimal" value={pastPrice} onChange={(e) => setPastPrice(e.target.value.replace(',', '.'))} placeholder="0" />
            <span className="jo-money-unit">{currency} / {unit}</span>
          </div>
          <div style={{ marginTop: 10 }}>
            <label className="jo-label" htmlFor="jo-pastq">Quarter</label>
            <QuarterSelect id="jo-pastq" value={pastK} onChange={(k) => { setPickedQ(true); setPastK(k); }} max={Math.max(now, latestK)} />
          </div>
        </div>
        <div className="jo-price-box ask">
          <label className="jo-price-title" htmlFor="jo-ask">New price</label>
          <div className="jo-price-sub">From the price letter, quote or latest invoice.</div>
          <div className="jo-money">
            <input id="jo-ask" className="ca-input" inputMode="decimal" value={askPrice} onChange={(e) => setAskPrice(e.target.value.replace(',', '.'))} placeholder="0" />
            <span className="jo-money-unit">{currency} / {unit}</span>
          </div>
          <div style={{ marginTop: 10 }}>
            <label className="jo-label" htmlFor="jo-askq">From</label>
            <QuarterSelect id="jo-askq" value={askK} onChange={(k) => { setPickedQ(true); setAskK(k); }} max={Math.max(now, latestK) + 2} />
          </div>
        </div>
      </div>
      {delta != null && (
        <div className="jo-delta">
          <span className={`jo-delta-big ${delta < 0 ? 'down' : ''}`}>{delta > 0 ? '+' : ''}{delta.toFixed(1)}%</span>
          <span className="jo-delta-text">
            {supplier || 'Supplier'}: {ap >= pp ? '+' : '−'}{sym}{Math.abs(ap - pp).toFixed(0)}/{unit} against {qLabel(pastK)}.
            The next page compares this change with the index movement for {detail?.name || 'this product'}.
          </span>
        </div>
      )}
      {askK <= pastK && <div className="jo-note warn" style={{ marginTop: 12 }}>The new price quarter must be after the previous price quarter.</div>}
      {pastData && (
        <div className="jo-note warn" style={{ marginTop: 12 }}>
          Index data for {detail?.name || 'this product'} runs to {qLabel(dataK)}. Later quarters carry {qLabel(dataK)} forward; the analysis is most accurate with both prices up to {qLabel(dataK)}.
        </div>
      )}
      <div className="jo-more">
        <div>
          <label className="jo-label" htmlFor="jo-cur">Currency</label>
          <select id="jo-cur" className="ca-input" value={currency} onChange={(e) => setCurrency(e.target.value)}>
            {CURRENCIES.map((c) => <option key={c}>{c}</option>)}
          </select>
        </div>
        <div>
          <label className="jo-label" htmlFor="jo-inco">Incoterm</label>
          <select id="jo-inco" className="ca-input" value={incoterm} onChange={(e) => setIncoterm(e.target.value)}>
            {INCOTERMS.map((c) => <option key={c}>{c}</option>)}
          </select>
        </div>
        <div>
          <label className="jo-label" htmlFor="jo-vol">Yearly volume <span style={{ textTransform: 'none', fontWeight: 500 }}>(optional)</span></label>
          <input id="jo-vol" className="ca-input" inputMode="decimal" value={volume} onChange={(e) => setVolume(e.target.value.replace(',', '.'))} placeholder={`${unit} a year`} />
        </div>
      </div>
      <p className="jo-hint">With a yearly volume the gap is also shown as Savings potential (€/yr).</p>
    </>
  );

  const ready1 =canAdd && !already && (activeTeamId || teamName.trim()) && detail && recipe && supplier.trim() && region;
  const steps = [
    {
      key: 'product',
      rail: 'Product and supplier',
      railSub: detail ? `${detail.name}${supplier ? ` · ${supplier}` : ''}` : 'From the Library',
      title: 'Product and supplier',
      why: 'Select the product as purchased. Its should-cost comes from its formula and public price indexes.',
      body: step1,
      canNext: !!ready1,
      nextLabel: 'Next: prices',
      onNext: () => setStep(1),
    },
    {
      key: 'prices',
      rail: 'Previous and new price',
      railSub: delta != null ? `${delta > 0 ? '+' : ''}${delta.toFixed(1)}% change` : 'Two prices',
      title: 'Previous and new price',
      why: 'The price before the change and the new price.',
      body: step2,
      canNext: !!ready1 && pp > 0 && ap > 0 && askK > pastK,
      nextLabel: 'Analyse price change',
      onNext: submit,
    },
  ];

  return (
    <StartShell journey={j} steps={steps} step={Math.min(step, steps.length - 1)} setStep={setStep} layout={layout}
      busy={busy} error={error} endLabel="price change analysis"
      footer={<SampleLine journeyKey="manage_products" text="Sample company: a price change in negotiation" />} />
  );
}
