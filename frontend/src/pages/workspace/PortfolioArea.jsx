import { useState, useEffect, useMemo } from 'react';
import { Link, useNavigate, useLocation, useSearchParams } from 'react-router-dom';
import api from '../../api';
import { useAuth } from '../../AuthContext';
import exportCsv from '../../utils/exportCsv';
import { PER_YEAR_LABEL, PER_YEAR_NOTE, SPEND_LABEL, SPEND_NOTE } from '../../utils/currency';
import ProductFormModal from '../../components/ProductFormModal';
import { Tabs, useTabParam } from '../../components/intel/Tabs';
import { useTeamStart } from '../../components/journeys/teamStart';
import useUrlState from '../strategy/useUrlState';
import ProductsTable from '../../components/lists/ProductsTable';
import ProductCards from '../../components/lists/ProductCards';
import WatchView from '../../components/lists/WatchView';
import AheadView from '../../components/lists/AheadView';
import PortfolioOverview from '../../components/lists/PortfolioOverview';
import useWorkingList from '../../components/lists/useWorkingList';
import { familyParam } from '../../components/lists/oldAddresses';
import { STATUS, thresholdText } from '../../components/lists/listMeta';
import '../../styles/j-lists.css';
import '../../components/lists/views.css';

/* ──────────────────────────────────────────────────────────────────────
 * Portfolio: the one list of what we buy (journeys build, Nov 2026;
 * consolidation round; restore round).
 *
 * Every product, its supplier lines beneath it, and per line the live
 * should-cost, the last price paid, the gap, savings potential and status.
 *
 * Three tabs, at /portfolio?view=… (ids kept, so old links still open them):
 *   answer  Overview: headline figures and charts (the staging Dashboard's
 *           headline), then the full list with its filters
 *   watch   Monitor: the same view as /monitor (components/lists/WatchView)
 *   ahead   Forecast: the same view as /forecast (components/lists/AheadView)
 *
 * Data: GET /api/products/working-list (one read, shared with Suppliers);
 * Monitor and Forecast read their own endpoints only while open.
 * ──────────────────────────────────────────────────────────────────── */

const VIEW_IDS = ['answer', 'watch', 'ahead'];

const STATUS_FILTERS = [
  { key: 'all', label: 'All statuses' },
  { key: 'above', label: STATUS.above.label, tone: 'red' },
  { key: 'watch', label: STATUS.watch.label, tone: 'amber' },
  { key: 'agreed', label: 'Agreed', tone: 'blue' },
  { key: 'ok', label: 'At or below should-cost', tone: 'green' },
  { key: 'gaps', label: 'Missing data', tone: 'grey' },
];
const matchStatus = (key, s) => key === 'all'
  || (key === 'above' && s === 'above')
  || (key === 'watch' && s === 'watch')
  || (key === 'agreed' && s === 'agreed')
  || (key === 'ok' && (s === 'on_target' || s === 'below'))
  || (key === 'gaps' && (s === 'no_price' || s === 'no_formula' || s === 'no_model'));

const LAYOUTS = [
  { key: 'table', label: 'Table' },
  { key: 'cards', label: 'Cards' },
];

const SORTS = [
  { key: 'answer', label: 'Above threshold first' },
  { key: 'money', label: 'Savings potential' },
  { key: 'gap', label: 'Gap %' },
  { key: 'name', label: 'Name (A–Z)' },
];

// URL defaults (left out of the URL when unchanged); see strategy/useUrlState.
const PORTFOLIO_FILTERS = { q: '', family: 'all', status: 'all', sort: 'answer', layout: 'table' };
// A product ranks by its most urgent line (listMeta.STATUS rank).
const productRank = (p) => Math.min(99, ...p.lines.map((ln) => STATUS[ln.status]?.rank ?? 99));

// A product showing only some of its lines: its money is the sum of the lines
// it shows (one currency only), as the filters count it.
const withLines = (p, lines) => {
  if (lines.length === p.lines.length) return p;
  const money = lines.reduce((s, ln) => s + Math.max(0, ln.money_per_year || 0), 0);
  return { ...p, lines, money_per_year: p.currency && money > 0 ? money : null };
};

export default function PortfolioArea() {
  const { activeTeamId, teams } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const { openSample, busy: sampleBusy, error: sampleError } = useTeamStart();

  const { data, loading, error, reload } = useWorkingList(activeTeamId);
  const [history, setHistory] = useState(null);     // cost_model_id → history rows (Cards)
  const [templates, setTemplates] = useState([]);   // catalogue formulas, for the add-product modal
  const [showAddProduct, setShowAddProduct] = useState(false);

  const [view, setView] = useTabParam(VIEW_IDS, 'answer', 'view');
  const [, setParams] = useSearchParams();
  const [filters, setFilters] = useUrlState(PORTFOLIO_FILTERS);
  const { q: search, family: familyFilter, status: statusFilter, sort, layout } = filters;
  const cards = layout === 'cards';
  const setField = (k) => (v) => setFilters((f) => ({ ...f, [k]: v }));
  const clearFilters = () => setFilters((f) => ({ ...f, q: '', family: 'all', status: 'all' }));

  // The onboarding tour deep-links here with this flag (a state, not a query
  // param, so it can't be bookmarked into an unexpectedly-reopened modal).
  useEffect(() => {
    if (location.state?.autoOpenAddProduct) {
      setShowAddProduct(true);
      navigate(`${location.pathname}${location.search}${location.hash}`, { replace: true, state: {} });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => { setHistory(null); }, [data]);

  // The catalogue formulas (~2 MB) only feed the add-product form: load them on
  // their own so the list never waits for them.
  useEffect(() => {
    if (!activeTeamId) return;
    api.get('/api/formulas/', { params: { team_id: activeTeamId } })
      .then(({ data: t }) => setTemplates(t))
      .catch(() => setTemplates([]));
  }, [activeTeamId]);

  // Cards draw a trend per line: fetch the per-quarter history only then.
  useEffect(() => {
    if (!cards || view !== 'answer' || history || !activeTeamId || !data) return undefined;
    let cancelled = false;
    api.get('/api/products/working-list', { params: { team_id: activeTeamId, history: true } })
      .then(({ data: d }) => {
        if (cancelled) return;
        const map = {};
        d.products.forEach((p) => p.lines.forEach((ln) => { map[ln.cost_model_id] = ln.history || []; }));
        setHistory(map);
      })
      .catch(() => { if (!cancelled) setHistory({}); });
    return () => { cancelled = true; };
  }, [cards, view, history, activeTeamId, data]);

  // The one sample company (the catalogue-linked Aquaverde the welcome page
  // offers): it opens as a team of its own and becomes the active team, so
  // this page reloads on it. A real team is never filled with example rows.
  const hasSample = (teams || []).some((t) => (t.name || '').startsWith('Sample: Aquaverde'));

  const products = useMemo(() => data?.products || [], [data]);
  const thr = thresholdText(data?.threshold);

  // An old Monitor link carried a family name: read it as the family's id.
  useEffect(() => {
    if (!products.length) return;
    const fixed = familyParam(familyFilter, products);
    if (fixed) setFilters((f) => ({ ...f, family: fixed }));
  }, [products, familyFilter]); // eslint-disable-line react-hooks/exhaustive-deps

  const allLines = useMemo(() => products.flatMap((p) => p.lines.map((ln) => ({ ...ln, product: p }))), [products]);
  const counts = useMemo(() => {
    const c = { above: 0, watch: 0, agreed: 0, ok: 0, gaps: 0 };
    allLines.forEach((ln) => STATUS_FILTERS.forEach((f) => { if (f.key !== 'all' && matchStatus(f.key, ln.status)) c[f.key] += 1; }));
    c.gaps += products.filter((p) => p.lines.length === 0).length;
    return c;
  }, [allLines, products]);

  const families = useMemo(() => {
    const m = new Map();
    products.forEach((p) => {
      const k = p.family?.id ?? 'none';
      if (!m.has(k)) m.set(k, { id: k, name: p.family?.name || 'No family', n: 0 });
      m.get(k).n += 1;
    });
    return [...m.values()].sort((a, b) => (a.id === 'none') - (b.id === 'none') || a.name.localeCompare(b.name));
  }, [products]);

  // Filter lines inside products; a product shows when any line (or, for a
  // product with no cost model, the "missing data" filter) matches.
  const shown = useMemo(() => {
    const qq = search.trim().toLowerCase();
    const out = [];
    products.forEach((p) => {
      if (familyFilter !== 'all' && String(p.family?.id ?? 'none') !== familyFilter) return;
      const pText = `${p.name} ${p.reference || ''} ${p.family?.name || ''}`.toLowerCase();
      if (p.lines.length === 0) {
        if ((statusFilter === 'all' || statusFilter === 'gaps') && (!qq || pText.includes(qq))) out.push(p);
        return;
      }
      const lines = p.lines.filter((ln) => matchStatus(statusFilter, ln.status)
        && (!qq || pText.includes(qq) || `${ln.supplier_name || ''} ${ln.destination || ''}`.toLowerCase().includes(qq)));
      if (!lines.length) return;
      out.push(withLines(p, lines));
    });
    const maxGap = (p) => Math.max(-1e9, ...p.lines.map((ln) => ln.gap_pct ?? -1e9));
    // The server sends products most money first; 'answer' keeps that order
    // within each status (Array.sort is stable).
    if (sort === 'answer') out.sort((a, b) => productRank(a) - productRank(b));
    else if (sort === 'gap') out.sort((a, b) => maxGap(b) - maxGap(a));
    else if (sort === 'name') out.sort((a, b) => a.name.localeCompare(b.name));
    return out;
  }, [products, search, familyFilter, statusFilter, sort]);

  const filtersActive = familyFilter !== 'all' || statusFilter !== 'all' || !!search;

  const buildModel = (p) => navigate('/cost-models/new', { state: { productId: p.product_id } });

  // A status bar on the Overview filters the list below it (a second click
  // clears it). One URL update for both fields.
  const showStatus = (key) => {
    const next = statusFilter === key ? 'all' : key;
    setParams((prev) => {
      const out = new URLSearchParams(prev);
      if (next === 'all') out.delete('status'); else out.set('status', next);
      out.delete('view');
      return out;
    }, { replace: true });
  };

  const exportRows = () => exportCsv(
    'portfolio.csv',
    ['Product', 'Reference', 'Family', 'Supplier', 'Ship-to', 'Currency', 'Unit', 'Should-cost now', 'Should-cost quarter',
      'Last price paid', 'Price quarter', 'Gap', 'Gap %', 'Volume (last 4 quarters with a volume)', PER_YEAR_LABEL,
      SPEND_LABEL, 'Status', 'Negotiation', 'Library page'],
    shown.flatMap((p) => (p.lines.length ? p.lines : [null]).map((ln) => [
      p.name, p.reference || '', p.family?.name || '',
      ln?.supplier_name || '', ln?.destination || '', ln?.currency || '', ln?.unit || p.unit || '',
      ln?.should_cost ?? '', ln?.should_cost_period || '', ln?.last_price ?? '', ln?.last_price_period || '',
      ln?.gap ?? '', ln?.gap_pct ?? '', ln?.volume_4q ?? '', ln?.money_per_year ?? '', ln?.spend_per_year ?? '',
      ln ? (STATUS[ln.status]?.label || ln.status) : STATUS.no_model.label,
      ln && ln.negotiation_state !== 'none' ? ln.negotiation_state : '',
      p.library_pid ? `${window.location.origin}/intelligence/products/${p.library_pid}` : '',
    ])),
  );

  const empty = !loading && !error && products.length === 0;
  const statusRows = STATUS_FILTERS.filter((f) => f.key !== 'all').map((f) => ({
    key: f.key, label: f.label, value: counts[f.key], tone: f.tone, active: statusFilter === f.key,
  }));

  return (
    <div className="ca-page ca-fade-in">
      <div className="jl-head">
        <div className="jl-head-title">
          <h1 className="ca-h1" style={{ margin: 0 }}>Portfolio</h1>
        </div>
        <div className="jl-head-actions">
          {view === 'answer' && shown.length > 0 && <button type="button" className="ca-btn ca-btn-ghost" onClick={exportRows}>Export CSV</button>}
          {/* Record keeping (names, formulas, units, catalogue links) lives there. */}
          <Link className="ca-btn ca-btn-ghost" to="/products">Product records</Link>
          <button type="button" className="ca-btn ca-btn-ghost" onClick={() => setShowAddProduct(true)}>+ Add product</button>
          {/* Staging's Dashboard "+ New Model": a blank cost model. */}
          <Link className="ca-btn ca-btn-primary" to="/cost-models/new">+ New cost model</Link>
        </div>
      </div>
      <p className="jl-lede">
        Should-cost from linked indexes. Prices paid as of <b>{data?.latest_priced_quarter || 'the latest quarter with prices'}</b>.
        {' '}Above threshold: more than {thr} over should-cost, no price agreed.
      </p>

      <ProductFormModal
        isOpen={showAddProduct}
        editing={null}
        templates={templates}
        activeTeamId={activeTeamId}
        onClose={() => setShowAddProduct(false)}
        onSaved={() => { setShowAddProduct(false); reload(); }}
      />

      {loading && !data ? (
        <div className="ca-card jl-empty" role="status"><div className="jl-empty-text">Loading the portfolio…</div></div>
      ) : error ? (
        <div className="ca-card jl-empty">
          <div className="jl-empty-title">The portfolio could not be loaded</div>
          <div className="jl-empty-text">{error}</div>
          <button type="button" className="ca-btn ca-btn-ghost ca-btn-sm" onClick={reload}>Try again</button>
        </div>
      ) : empty ? (
        <div className="ca-card jl-empty">
          <div className="jl-empty-title">No products yet</div>
          <div className="jl-empty-text">
            Add a product with its formula and supplier. Its should-cost then shows against the price paid.
          </div>
          <div style={{ display: 'flex', gap: 8, justifyContent: 'center', flexWrap: 'wrap' }}>
            <button type="button" className="ca-btn ca-btn-primary" onClick={() => setShowAddProduct(true)}>Add a product</button>
            <button type="button" className="ca-btn ca-btn-ghost" onClick={openSample} disabled={!!sampleBusy}
              title="Aquaverde, a sample water utility with products, suppliers and three years of prices, in a separate team">
              {sampleBusy ? 'Opening Aquaverde…' : hasSample ? 'Open the sample company (my copy)' : 'Open the sample company'}
            </button>
          </div>
          <div className="jl-empty-text" style={{ margin: '12px auto 0' }}>
            The sample company opens as a separate team. Nothing is added to this one.
          </div>
          {sampleError && <div className="jl-empty-text" style={{ margin: '8px auto 0', color: 'var(--accent2)' }}>{sampleError}</div>}
        </div>
      ) : (
        <>
          <Tabs
            className="jlv-tabs"
            ariaLabel="Portfolio views"
            idBase="mp"
            value={view}
            onChange={setView}
            tabs={[
              { id: 'answer', label: 'Overview' },
              { id: 'watch', label: 'Monitor' },
              { id: 'ahead', label: 'Forecast' },
            ]}
          />

          {view === 'watch' && (
            <div role="tabpanel" id="mp-panel-watch" aria-labelledby="mp-tab-watch">
              <WatchView teamId={activeTeamId} products={products} threshold={thr} onBuild={buildModel}
                currency={data?.totals?.mixed_currencies ? null : data?.currency} />
            </div>
          )}

          {view === 'ahead' && (
            <div role="tabpanel" id="mp-panel-ahead" aria-labelledby="mp-tab-ahead">
              <AheadView teamId={activeTeamId} data={data} threshold={thr} />
            </div>
          )}

          {view === 'answer' && (
            <div role="tabpanel" id="mp-panel-answer" aria-labelledby="mp-tab-answer">
              <PortfolioOverview teamId={activeTeamId} data={data} statusRows={statusRows}
                onStatus={showStatus} threshold={thr} />

              <h2 className="jlv-h2 jlo-list-h" id="mp-list-h">
                Products and supplier lines
                <span className="jlv-count">{shown.length} of {products.length} products</span>
              </h2>
              <div className="jl-filters">
                <input className="ca-input" type="search" aria-label="Search products or suppliers"
                  placeholder="Search products or suppliers…" value={search} onChange={(e) => setField('q')(e.target.value)} />
                <label className="jl-filters-lbl" htmlFor="mp-status">Status</label>
                <select id="mp-status" className="ca-select" value={statusFilter} onChange={(e) => setField('status')(e.target.value)}>
                  {STATUS_FILTERS.map((f) => (
                    <option key={f.key} value={f.key}>{f.label}{f.key !== 'all' ? ` (${counts[f.key]})` : ''}</option>
                  ))}
                </select>
                <label className="jl-filters-lbl" htmlFor="mp-family">Family</label>
                <select id="mp-family" className="ca-select" value={familyFilter} onChange={(e) => setField('family')(e.target.value)}>
                  <option value="all">All families ({products.length})</option>
                  {families.map((f) => <option key={f.id} value={String(f.id)}>{f.name} ({f.n})</option>)}
                </select>
                <label className="jl-filters-lbl" htmlFor="mp-sort">Sort</label>
                <select id="mp-sort" className="ca-select" value={sort} onChange={(e) => setField('sort')(e.target.value)}>
                  {SORTS.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
                </select>
                {filtersActive && (
                  <button type="button" className="ca-btn ca-btn-ghost ca-btn-sm" onClick={clearFilters}>Clear filters</button>
                )}
                <span className="jl-filters-right jlo-layout" role="group" aria-label="Layout">
                  {LAYOUTS.map((l) => (
                    <button key={l.key} type="button" aria-pressed={layout === l.key}
                      className={`ca-btn ca-btn-sm ${layout === l.key ? 'ca-btn-primary' : 'ca-btn-ghost'}`}
                      onClick={() => setField('layout')(l.key)}>{l.label}</button>
                  ))}
                </span>
              </div>

              {shown.length === 0 ? (
                <div className="ca-card jl-empty">
                  <div className="jl-empty-text">No products match these filters.</div>
                </div>
              ) : cards ? (
                <ProductCards
                  products={shown.map((p) => ({ ...p, lines: p.lines.map((ln) => ({ ...ln, history: history?.[ln.cost_model_id] })) }))}
                  onBuild={buildModel}
                  historyLoading={!history}
                />
              ) : (
                <ProductsTable products={shown} threshold={thr} onBuild={buildModel} />
              )}

              <p className="jlv-defs">{PER_YEAR_NOTE} {SPEND_NOTE}</p>
            </div>
          )}
        </>
      )}
    </div>
  );
}
