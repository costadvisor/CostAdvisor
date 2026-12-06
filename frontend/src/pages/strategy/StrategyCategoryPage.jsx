import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useAuth } from '../../AuthContext';
import { useJourney } from '../../journeys/JourneyContext';
import api, { formatApiError } from '../../api';
import {
  DetailHeader, Tabs, TabPanel, useTabParam, StatusBadge, KraljicBadge, EmptyState, ErrorState,
  LoadingPage, Skeleton, useApi, fmt,
} from '../../components/intel';
import CategoryControls from './CategoryControls';
import AnalysisTab from './tabs/AnalysisTab';
import SpendTab from './tabs/SpendTab';
import OpportunitiesTab from './tabs/OpportunitiesTab';
import ActionsTab from './tabs/ActionsTab';
import '../../styles/strategy.css';
import './strategy-r1.css';

/* One strategy category (a playbook) for the active team: a short sticky
 * header (name, Kraljic position, status and owner, the four tabs), then the
 * team's products in the category as a strip that scrolls with the page.
 *
 * Restore round (R1): the staging design (4b5f765) — Strategic Analysis,
 * Spend Analysis, Opportunities, Actions Management, in that order — with the
 * later fixes kept: product chips open the product's page in the portfolio,
 * the money uses the two named figures, the one-page plan is "Export plan"
 * on Actions Management. Tab ids are unchanged, so old ?tab= links work.
 * Data: GET /api/strategy/categories/{slug}?team_id=. */

const TAB_IDS = ['analysis', 'spend', 'opportunities', 'actions'];

function StartButton({ slug, teamId, onAdopted }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const start = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.post(`/api/strategy/categories/${encodeURIComponent(slug)}/adopt`, null, { params: { team_id: teamId } });
      onAdopted();
    } catch (err) {
      setError(formatApiError(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <span className="ix-row" style={{ gap: 8 }}>
      {error && <span className="st-sugg-error" role="alert">{error}</span>}
      <button type="button" className="ca-btn ca-btn-primary ca-btn-sm" onClick={start} disabled={busy}>
        {busy ? 'Starting…' : 'Start strategy'}
      </button>
    </span>
  );
}

/* The team's products in this category: a strip at the top of the body, so
 * the sticky header stays one row plus the tabs. A chip opens the product's
 * page in the portfolio (its largest line, with a way back here); a product
 * with no line yet opens its Library card. */
function ProductChips({ products = [], catalogueCount, from }) {
  if (!products.length) {
    return (
      <div className="st-products-strip">
        <span className="ix-muted ix-small">
          No portfolio product is on this category&apos;s product lines
          {catalogueCount ? ` (${fmt.plural(catalogueCount, 'catalogue product')} are)` : ''}.
        </span>
      </div>
    );
  }
  return (
    <div className="st-products-strip">
      <span className="st-products-label">Products · {products.length}</span>
      {products.map((p) => (
        <Link key={p.product_id} className="st-product-chip" state={p.home_cost_model_id ? { from } : undefined}
          to={p.home_cost_model_id ? `/portfolio/${p.home_cost_model_id}`
            : p.pid ? `/intelligence/products/${encodeURIComponent(p.pid)}` : '/portfolio'}
          title={[p.pid, p.template_name, p.line_name].filter(Boolean).join(' · ') || undefined}>
          {p.name}
        </Link>
      ))}
    </div>
  );
}

/* The sticky rail on Strategic Analysis and the panels' scroll margin sit
 * under the header, whose height depends on the title and the width: measure
 * it and expose it as --ix-dh-h on the page. */
function useHeaderHeightVar(ref, active) {
  useLayoutEffect(() => {
    const root = ref.current;
    const el = root?.querySelector('.ix-dh');
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    const apply = () => root.style.setProperty('--ix-dh-h', `${Math.round(el.getBoundingClientRect().height)}px`);
    apply();
    const ro = new ResizeObserver(apply);
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref, active]);
}

export default function StrategyCategoryPage() {
  const { slug } = useParams();
  const { activeTeamId } = useAuth();
  const [tab, setTab] = useTabParam(TAB_IDS);
  const pageRef = useRef(null);
  const url = activeTeamId && slug ? `/api/strategy/categories/${encodeURIComponent(slug)}` : null;
  const { data, error, status, loading, reload, setData } = useApi(url, { team_id: activeTeamId });

  // A quiet re-read after a custom opportunity is added or deleted (the tab count), without
  // the loading state a reload would show: the open tab keeps its place.
  const refresh = useCallback(async () => {
    if (!url) return;
    try {
      const res = await api.get(url, { params: { team_id: activeTeamId } });
      setData(res.data);
    } catch { /* the counts stay as they were; the tab shows its own error */ }
  }, [url, activeTeamId, setData]);

  const tabs = [
    { id: 'analysis', label: 'Strategic Analysis' },
    { id: 'spend', label: 'Spend Analysis' },
    { id: 'opportunities', label: 'Opportunities', count: data?.lever_count ?? undefined },
    { id: 'actions', label: 'Actions Management' },
  ];

  const notFound = !!error && status === 404;
  useHeaderHeightVar(pageRef, !notFound);

  // The home's first-week list ticks from real visits (no UI here): Spend
  // Analysis ticks "see where you stand", Strategic Analysis "read the market".
  const { journeyKey, onboarding, markOnboarding } = useJourney();
  const loaded = !!data && data.playbook_slug === slug;
  useEffect(() => {
    if (!loaded || journeyKey !== 'strategic_view') return;
    const step = tab === 'spend' ? 'stand' : tab === 'analysis' ? 'market' : null;
    if (step && !(onboarding?.done || []).includes(step)) markOnboarding({ doneStep: step });
    // Keyed on the visit (tab, category), not on the prefs this write changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, slug, loaded, journeyKey]);

  if (notFound) {
    return (
      <div className="ix-page ca-fade-in">
        <EmptyState
          title="Strategy category not found"
          body={`There is no playbook called "${slug}".`}
          action={<Link className="ca-btn ca-btn-ghost ca-btn-sm" to="/strategy">Back to Strategy</Link>}
        />
      </div>
    );
  }

  const onSaved = (row) => setData((d) => (d ? {
    ...d,
    record: { ...(d.record || {}), status: row.status, owner: row.owner },
  } : d));

  const adopted = !!data?.adopted;
  const header = (
    <DetailHeader
      backTo="/strategy"
      crumbs={[
        { label: 'Strategy', to: '/strategy' },
        data?.family ? { label: data.family } : null,
      ]}
      title={data ? data.name : <Skeleton width={260} height={20} />}
      subtitle={data ? (
        <span className="st-dh-sub">
          <KraljicBadge kraljic={data.kraljic} />
          {!adopted && <StatusBadge status="Not started" />}
          {data.playbook_last_updated && <span>Playbook updated {fmt.date(data.playbook_last_updated)}</span>}
        </span>
      ) : null}
      actions={data ? (adopted
        ? <CategoryControls slug={slug} teamId={activeTeamId} record={data.record} onSaved={onSaved} />
        : <StartButton slug={slug} teamId={activeTeamId} onAdopted={reload} />) : null}
      tabs={<Tabs tabs={tabs} value={tab} onChange={setTab} idBase="strategy" ariaLabel="Category sections" />}
    />
  );

  let body;
  if (!activeTeamId || (loading && !data)) {
    body = <LoadingPage panels={3} />;
  } else if (error) {
    body = <ErrorState error={error} onRetry={reload} />;
  } else {
    const from = { to: `/strategy/${encodeURIComponent(slug)}`, label: data.name };
    body = (
      <>
        <ProductChips products={data.team_products} catalogueCount={data.catalogue_products?.length} from={from} />
        {!adopted && (
          <div className="ix-callout info st-notadopted" role="note">
            <strong>Not started.</strong>{' '}
            The analysis and the playbook can be read. Starting the strategy saves objectives,
            opportunity scores and actions for {data.name}.
          </div>
        )}
        <TabPanel id="analysis" active={tab} idBase="strategy">
          <AnalysisTab slug={slug} teamId={activeTeamId} category={data} />
        </TabPanel>
        <TabPanel id="spend" active={tab} idBase="strategy">
          <SpendTab slug={slug} teamId={activeTeamId} category={data} />
        </TabPanel>
        <TabPanel id="opportunities" active={tab} idBase="strategy">
          <OpportunitiesTab slug={slug} teamId={activeTeamId} onChanged={refresh} />
        </TabPanel>
        <TabPanel id="actions" active={tab} idBase="strategy">
          <ActionsTab slug={slug} teamId={activeTeamId} categoryName={data.name} />
        </TabPanel>
      </>
    );
  }

  return (
    <div className="ca-fade-in st-category" ref={pageRef}>
      {header}
      <div className="ix-detail-body">{body}</div>
    </div>
  );
}
