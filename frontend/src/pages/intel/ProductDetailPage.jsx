import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import WorkspaceStrip from '../../components/market/WorkspaceStrip';
import TrackItDialog from '../../components/market/TrackItDialog';
import useWorkspace from '../../components/market/useWorkspace';
import { useJourney } from '../../journeys/JourneyContext';
import {
  DetailHeader, Tabs, TabPanel, useTabParam, RegionChips, SupplyBadge, EmptyState, ErrorState,
  LoadingPage, useApi, normalizeRegion, fmt, lineFlags, productHref, lineHref, productsHref, linesHref,
  UNPUBLISHED_LINE,
} from '../../components/intel';
import MarketTab from './product/MarketTab';
import ProductIntelTab from './product/ProductIntelTab';
import MakersTab from './product/MakersTab';
import ProductReportTab from './product/ProductReportTab';
import RecipeTab from './product/RecipeTab';
import '../../styles/intel-product.css';
import '../../styles/j-market.css';

/* Intelligence › Products › :pid — the product page shell.
 *
 * One request for the header and the Library tabs (GET /api/intel/products/{pid});
 * "Cost drivers" fetches its own market payload for the viewing region; the
 * Workspace strip and the producers' tags read the team's side
 * (GET /api/intel/products/{pid}/workspace?team_id=). URL state:
 *   ?tab=market|formula|makers|report|intel   ?region=<drop code>   ?variant=<formula variant>
 * `?tab=recipe` (the Formula tab's old id) still opens the Formula tab. The
 * Formula tab reads and uses the product's formula, with the team's own
 * formulas and their editor; the Formulas page lists every formula. */

const ALL_TABS = [
  { id: 'market', label: 'Cost drivers' },
  { id: 'formula', label: 'Formula' },
  { id: 'makers', label: 'Producers' },
  { id: 'report', label: 'Market report' },
  { id: 'intel', label: 'Product details' },
];
// Old tab ids that still open their tab.
const TAB_ALIASES = { recipe: 'formula' };
// Recent lookups kept in prefs.home.recent (the New sourcing home shows six).
const RECENT_KEEP = 8;
const TAB_IDS = [...ALL_TABS.map((t) => t.id), ...Object.keys(TAB_ALIASES)];

/* A region code from the URL, matched against the product's own drop codes
 * (so ?region=gl, GL and GLOBAL all land on "GL"). */
function matchRegion(regions, raw) {
  if (!raw) return null;
  const want = normalizeRegion(raw);
  return regions.find((r) => normalizeRegion(r) === want) || null;
}

function HeaderMeta({ product, regionCount }) {
  const p = product;
  const absorbed = p.absorbed_into_card;
  // A group card usually carries its member's own name, so name it by code.
  const absorbedLabel = absorbed && (absorbed.is_group ? `group ${absorbed.code}` : (absorbed.name || absorbed.code));
  const memberCount = (p.group_members || []).length;
  return (
    <>
      <span className="ix-chip" title="Product ID"><span className="ixd-pid">{p.pid}</span></span>
      {p.form && <span className="ix-chip"><strong>Form</strong> {p.form}</span>}
      {p.cas && <span className="ix-chip"><strong>CAS</strong> {p.cas}</span>}
      {regionCount > 0 && (
        <span className="ix-chip">{fmt.plural(regionCount, 'region')}</span>
      )}
      {p.is_group && (
        <>
          <span className="ix-badge lg st-neutral">Group</span>
          {memberCount > 0 && (
            <span className="ix-chip">represents {fmt.plural(memberCount, 'product')}</span>
          )}
        </>
      )}
      {absorbed && (
        absorbed.exists !== false && absorbed.listed !== false ? (
          <Link className="ix-chip ixd-chip-link" to={productHref(absorbed.code)}
            title={`In the catalogue this product is represented by ${absorbed.code}${absorbed.name ? ` (${absorbed.name})` : ''}`}>
            shown under <strong>{absorbedLabel}</strong>
          </Link>
        ) : (
          <span className="ix-chip">shown under <strong>{absorbedLabel}</strong></span>
        )
      )}
      {lineFlags(p.line?.flags).map((f) => (
        <span key={f.code} className="ix-badge lg plain st-warn">{f.label}</span>
      ))}
    </>
  );
}

/* The supply status in the header: the badge, then its one-line meaning.
 * Never a number. Absorbed, pointer and duplicate cards have no status. */
function StatusLine({ product }) {
  const st = product.status;
  if (!st) return null;
  return (
    <div className="ixd-status">
      <SupplyBadge status={st} size="lg" title={st.label} />
      {st.description && <span className="ixd-status-text">{st.description}</span>}
    </div>
  );
}

/* A pointer or duplicate PID answers with the card it stands for; the page
 * replaced its URL and says so in one line. */
const REDIRECT_TEXT = {
  pointer: 'points to this product',
  duplicate: 'is a duplicate of this product',
};
function RedirectNote({ from }) {
  if (!from?.pid) return null;
  return (
    <div className="ix-callout info ixd-redirect" role="note">
      <span className="ixd-pid">{from.pid}</span> {REDIRECT_TEXT[from.kind] || 'now opens this product'}, so it opens here.
    </div>
  );
}

/* The header's one action, for a product the team does not buy yet: the
 * Track-it dialog makes the product, its supplier and its cost model in one
 * go and lands on the product home. Once the team buys it (or has it as a
 * draft), or when the caller's role may not add products, the team strip
 * under the header carries the action instead, so it is not shown twice. */
function TrackAction({ product, onTrack }) {
  const tip = !product.add_to_portfolio ? 'No formula for this product yet.' : null;
  return (
    <button type="button" className="ca-btn ca-btn-primary ca-btn-sm" onClick={onTrack} disabled={!!tip}
      title={tip || 'Add to Portfolio, with a live should-cost from this formula'}>
      Add to Portfolio
    </button>
  );
}

export default function ProductDetailPage() {
  const { pid } = useParams();
  const location = useLocation();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const [rawTab, setTab] = useTabParam(TAB_IDS);
  const [tracking, setTracking] = useState(false);
  const { data: product, error, status, loading, reload } = useApi(
    pid ? `/api/intel/products/${encodeURIComponent(pid)}` : null,
  );
  const { data: ws, loading: wsLoading, hasTeam } = useWorkspace(product?.pid);
  const hasReport = (product?.reports || []).length > 0;
  const tabs = useMemo(() => ALL_TABS.filter((t) => t.id !== 'report' || hasReport), [hasReport]);
  const tabId = TAB_ALIASES[rawTab] || rawTab;
  const tab = tabId === 'report' && product && !hasReport ? 'market' : tabId;
  const goTab = useCallback((id) => { setTab(id); window.scrollTo({ top: 0, behavior: 'smooth' }); }, [setTab]);

  /* A pointer or duplicate PID is answered with its target: replace the URL
   * with the target's (keeping tab and region), and carry the note across. */
  useEffect(() => {
    const from = product?.redirected_from;
    if (!from || !product.pid || product.pid === pid) return;
    navigate(`${productHref(product.pid)}${location.search}`, { replace: true, state: { redirectedFrom: from } });
  }, [product, pid, navigate, location.search]);
  const redirectedFrom = product?.redirected_from || location.state?.redirectedFrom || null;

  /* The Buy something new checklist ticks from real visits: "What drives its
   * cost" ticks `drivers`, "Who makes it" ticks `makers`. Once per visit per
   * tab, only on the Buy something new profile and only when not already done
   * (one prefs write). */
  const { journeyKey, onboarding, markOnboarding, prefs, savePrefs } = useJourney();
  const ticked = useRef(new Set());
  useEffect(() => {
    if (journeyKey !== 'buy_new' || !product) return;
    const stepKey = tab === 'market' ? 'drivers' : tab === 'makers' ? 'makers' : null;
    if (!stepKey || ticked.current.has(stepKey)) return;
    ticked.current.add(stepKey);
    if ((onboarding?.done || []).includes(stepKey)) return;
    markOnboarding({ doneStep: stepKey });
  }, [journeyKey, tab, product, onboarding, markOnboarding]);

  const regions = useMemo(() => product?.regions || [], [product]);
  const region = matchRegion(regions, params.get('region'))
    || (product?.default_region && matchRegion(regions, product.default_region))
    || regions[0]
    || null;

  /* Products looked up recently, for the New sourcing home: prefs.home.recent,
   * newest first, one entry per product, at most RECENT_KEEP. One write per
   * product per visit, none when it is already first. Built on the latest
   * prefs (savePrefs' function form), so it never undoes the checklist tick
   * above. */
  const recorded = useRef(null);
  useEffect(() => {
    if (!product?.pid || recorded.current === product.pid) return;
    recorded.current = product.pid;
    if (Array.isArray(prefs.home?.recent) && prefs.home.recent[0]?.pid === product.pid) return;
    const entry = { pid: product.pid, name: product.name || product.full_name || product.pid, region, at: new Date().toISOString() };
    savePrefs((latest) => {
      const recent = Array.isArray(latest.home?.recent) ? latest.home.recent : [];
      return { home: { ...(latest.home || {}), recent: [entry, ...recent.filter((r) => r?.pid !== product.pid)].slice(0, RECENT_KEEP) } };
    });
  }, [product, region, prefs, savePrefs]);

  const regionVariants = useMemo(() => {
    const info = (product?.region_info || []).find((r) => r.code === region);
    return info?.variants || [];
  }, [product, region]);
  const rawVariant = params.get('variant');
  const variant = rawVariant && regionVariants.includes(rawVariant) ? rawVariant : null;

  const setRegion = useCallback((code) => {
    const next = matchRegion(regions, code);
    if (!next) return;
    setParams((prev) => {
      const q = new URLSearchParams(prev);
      q.set('region', next);
      q.delete('variant');
      return q;
    }, { replace: true });
  }, [regions, setParams]);

  const setVariant = useCallback((v) => {
    setParams((prev) => {
      const q = new URLSearchParams(prev);
      if (v) q.set('variant', v); else q.delete('variant');
      return q;
    }, { replace: true });
  }, [setParams]);

  if (loading && !product) {
    return <div className="ix-detail-body"><LoadingPage panels={3} /></div>;
  }
  if (status === 404) {
    return (
      <div className="ix-page ix-narrow">
        <EmptyState
          title="Product not found"
          body={<>No product with the code <strong className="ixd-pid">{pid}</strong>.</>}
          action={<Link className="ca-btn ca-btn-ghost ca-btn-sm" to="/intelligence/products">All products</Link>}
        />
      </div>
    );
  }
  if (error || !product) {
    return (
      <div className="ix-page ix-narrow">
        <ErrorState error={error} onRetry={reload} title="Could not load this product" />
      </div>
    );
  }

  const title = product.name || product.full_name || product.pid;
  const subtitle = product.full_name && product.full_name !== title ? product.full_name : null;
  /* Family › Sub-family › Product line › (the product is the title). Each
   * step is null-safe: an unnamed sub-family is skipped, a missing line reads
   * "Product line not yet published" and links nowhere. */
  const fam = product.family;
  const sub = product.subfamily;
  const crumbs = [
    { label: 'Products', to: '/intelligence/products' },
    fam?.name && { label: fam.name, to: productsHref({ family_id: fam.id }) },
    sub?.name && { label: sub.name, to: linesHref({ familyId: fam?.id, subfamilyId: sub.id }) },
    product.line
      ? { label: product.line.name, to: lineHref(product.line.id) }
      : { label: product.line_label || UNPUBLISHED_LINE },
  ];
  // The formula is per region too, so it shares the viewing region.
  const showRegionBar = (tab === 'market' || tab === 'formula') && regions.length > 0;
  /* One place for the team action. The strip shows when the team buys it
   * (its prices, and the link to Portfolio), has it as a draft, or when the
   * caller's role may not add products (it says who can, and offers the
   * producers to an open action). Otherwise the header's "Add to Portfolio". */
  const cannotTrack = !!(hasTeam && ws?.team && !ws.team.can_track);
  const showStrip = !!ws?.tracked || cannotTrack;
  const showAdd = !(hasTeam && wsLoading) && !showStrip;

  return (
    <div className="ixd-page ca-fade-in">
      <DetailHeader
        crumbs={crumbs}
        title={title}
        subtitle={subtitle}
        meta={<HeaderMeta product={product} regionCount={regions.length} />}
        actions={showAdd ? <TrackAction product={product} onTrack={() => setTracking(true)} /> : null}
        tabs={(
          <div className="ixd-tabbar">
            <Tabs tabs={tabs} value={tab} onChange={setTab} idBase="product" ariaLabel="Product sections" />
            {showRegionBar && (
              <div className="ixd-regionbar">
                <RegionChips
                  label="Viewing region"
                  regions={regions}
                  active={region}
                  onSelect={setRegion}
                  ariaLabel="Viewing region"
                />
              </div>
            )}
          </div>
        )}
      >
        <StatusLine product={product} />
        <RedirectNote from={redirectedFrom} />
      </DetailHeader>
      <div className="ix-detail-body">
        {showStrip && (
          <WorkspaceStrip product={product} ws={ws} hasTeam={hasTeam} loading={wsLoading} region={region}
            onTrack={() => setTracking(true)} />
        )}
        <TabPanel id="market" active={tab} idBase="product">
          <MarketTab
            key={product.pid}
            pid={product.pid}
            product={product}
            region={region}
            variant={variant}
            onVariantChange={setVariant}
            onShowIntel={() => goTab('makers')}
          />
        </TabPanel>
        <TabPanel id="formula" active={tab} idBase="product">
          <RecipeTab key={product.pid} product={product} region={region} variant={variant}
            onVariantChange={setVariant} ws={ws} hasTeam={hasTeam} />
        </TabPanel>
        <TabPanel id="makers" active={tab} idBase="product">
          <MakersTab key={product.pid} product={product} ws={ws} hasTeam={hasTeam} region={region}
            onTrack={() => setTracking(true)} onReport={() => goTab('report')} />
        </TabPanel>
        {hasReport && (
          <TabPanel id="report" active={tab} idBase="product">
            {tab === 'report' && (
              <ProductReportTab product={product} />
            )}
          </TabPanel>
        )}
        <TabPanel id="intel" active={tab} idBase="product">
          <ProductIntelTab pid={product.pid} product={product} split />
        </TabPanel>
      </div>
      {tracking && (
        <TrackItDialog product={product} ws={ws} region={region} onClose={() => setTracking(false)} />
      )}
    </div>
  );
}
