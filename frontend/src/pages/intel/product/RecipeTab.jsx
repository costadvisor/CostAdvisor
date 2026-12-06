import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import api, { formatApiError } from '../../../api';
import { useAuth } from '../../../AuthContext';
import { useToast } from '../../../components/Toast';
import { useConfirm } from '../../../components/ConfirmDialog';
import { EmptyState, ErrorState, LoadingPanel, Panel, fmt, useApi } from '../../../components/intel';
import { Donut, PIE_VARS } from '../../../components/charts';
import { BUILDER_PATH, whoCanTrack } from '../../../components/market/marketUtil';
import FormulaDetailModal from '../../../components/FormulaDetailModal';
import FormulaModal from '../../formulas/FormulaModal';
import './RecipeTab.css';

/* The product's Formula tab: its formula for the viewing region, line by
 * line, each line opening the index it follows; the team's own formulas for
 * it; and the actions on them.
 *
 * Where the numbers come from:
 *  - the default formula: the market payload of this page
 *    (GET /api/intel/products/{pid}/market?region=&variant=), which needs no
 *    team and knows a region priced in two variants;
 *  - which formulas exist, and the team's own: GET /api/formulas/?code=, the
 *    same list the Formulas page and the Cost Model Builder read, narrowed to
 *    this product (a group card asks for the members that price its regions);
 *  - a team formula's lines: GET /api/formulas/{id}/resolve, the call the
 *    builder makes when it loads one.
 *
 * Actions: "Use this formula" opens the builder with it loaded at this region
 * (state { templateId, region, variant, productId?, productName,
 * fromTrackIt: true }); "Add to Portfolio" is the page header's. On a team
 * formula, owners and admins get "Edit team formula" (the Formulas page's
 * editor; on a team copy it opens on the region whose lines the tab shows,
 * and saves that region's lines) and "Prices and margins" (the detail view);
 * owners remove. */

const WEIGHT_DP = (w) => (Number.isInteger(Number(w)) ? 0 : 1);

function indexPath(commodityId) {
  return `/indexes/${encodeURIComponent(commodityId)}`;
}

/* One formula line, whichever payload it came from. */
function fromMarket(c) {
  return {
    label: c.label,
    category: c.cost_category || null,
    weight: c.weight_pct,
    kind: c.is_margin ? 'margin' : c.indexed ? 'index' : 'fixed',
    commodityId: c.commodity_id,
    indexName: c.series_name || c.series_key || null,
    proxy: false,
  };
}

const MARGIN_NAME = /margin/i;
function fromResolve(l) {
  return {
    label: l.name,
    category: null,
    weight: l.effective_weight_pct,
    kind: l.component_type === 'index' ? 'index' : MARGIN_NAME.test(l.name) ? 'margin' : 'fixed',
    commodityId: l.commodity_id,
    indexName: l.commodity_name || null,
    proxy: !!l.is_proxy,
  };
}

function Follows({ line }) {
  if (line.kind === 'margin') return <span className="rcp-flat">Supplier margin</span>;
  if (line.kind !== 'index' || !line.commodityId) {
    return <span className="rcp-flat">No public index (held at its weight)</span>;
  }
  return (
    <>
      <Link className="rcp-index" to={indexPath(line.commodityId)} title="Open this index">
        {line.indexName || `Index ${line.commodityId}`}
      </Link>
      {line.proxy && <span className="rcp-tag" title="The exact price is not public: a close index stands in">stand-in</span>}
    </>
  );
}

/* legend: the rows carry the donut's colours (and no weight bar). */
export function RecipeLines({ lines, caption, legend = false }) {
  const total = lines.reduce((s, l) => s + (Number(l.weight) || 0), 0);
  return (
    <div className="ix-table-wrap">
      <table className="ix-table rcp-table">
        {caption && <caption className="rcp-caption">{caption}</caption>}
        <thead>
          <tr>
            <th scope="col">Cost line</th>
            <th scope="col">Index</th>
            <th scope="col" className="num">Weight</th>
          </tr>
        </thead>
        <tbody>
          {lines.map((l, i) => (
            <tr key={`${l.label}-${i}`}>
              <td>
                <div className="rcp-line">
                  {legend && <span className="rcp-swatch" aria-hidden style={{ background: PIE_VARS[i % PIE_VARS.length] }} />}
                  {l.label}
                </div>
                {l.category && <div className="rcp-sub">{l.category}</div>}
              </td>
              <td><Follows line={l} /></td>
              <td className="num">
                <span className="rcp-weight">
                  {!legend && (
                    <span className="rcp-bar" aria-hidden>
                      <span className="rcp-bar-fill" style={{ width: `${Math.max(0, Math.min(100, Number(l.weight) || 0))}%` }} />
                    </span>
                  )}
                  <span className="rcp-w">{fmt.share(l.weight, { dp: WEIGHT_DP(l.weight) })}</span>
                </span>
              </td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <td colSpan={2}>Total</td>
            <td className="num"><span className="rcp-w">{fmt.share(total, { dp: WEIGHT_DP(Math.round(total * 10) / 10) })}</span></td>
          </tr>
        </tfoot>
      </table>
    </div>
  );
}

/* A team formula for this product, at the viewing region. */
function TeamFormula({ formula, appRegion, regionName, variant, teamId, blockedTip, canEdit, canRemove,
  onUse, onEdit, onOpen, onRemove }) {
  const [state, setState] = useState({ lines: null, error: null, resolvedAt: null });
  useEffect(() => {
    let alive = true;
    setState({ lines: null, error: null, resolvedAt: null });
    api.get(`/api/formulas/${formula.id}/resolve`, {
      params: { team_id: teamId, region: appRegion, variant: variant || undefined },
      _quiet403: true,
    })
      .then(({ data }) => {
        if (alive) setState({ lines: (data.lines || []).map(fromResolve), error: null, resolvedAt: data.region_resolved });
      })
      .catch((e) => { if (alive) setState({ lines: [], error: formatApiError(e), resolvedAt: null }); });
    return () => { alive = false; };
  }, [formula.id, formula.updated_at, appRegion, variant, teamId]);

  const priced = state.lines?.length > 0;
  const elsewhere = priced && state.resolvedAt && state.resolvedAt !== appRegion;
  return (
    <div className="rcp-team">
      <div className="rcp-team-head">
        <div>
          <div className="rcp-team-name">{formula.name}</div>
          <div className="rcp-sub">
            {formula.origin_id ? 'Team copy of the default formula' : 'Team formula'}
            {formula.updated_at && <> · changed {fmt.date(formula.updated_at)}</>}
          </div>
          {formula.description && <div className="rcp-desc">{formula.description}</div>}
        </div>
        <div className="rcp-acts">
          {priced && (
            <button type="button" className="ca-btn ca-btn-primary ca-btn-sm" onClick={() => onUse(formula)}
              disabled={!!blockedTip} title={blockedTip || 'Open the cost model builder with this formula loaded'}>
              Use this formula
            </button>
          )}
          {canEdit && (
            <button type="button" className="ca-btn ca-btn-ghost ca-btn-sm"
              onClick={() => onEdit(formula, state.resolvedAt || appRegion)}>
              Edit team formula
            </button>
          )}
          <button type="button" className="ca-btn ca-btn-ghost ca-btn-sm" onClick={() => onOpen(formula)}
            title="Base price and margin by region">
            {canEdit ? 'Prices and margins' : 'Details'}
          </button>
          {canRemove && (
            <button type="button" className="ca-btn ca-btn-ghost ca-btn-sm rcp-remove" onClick={() => onRemove(formula)}>
              Remove
            </button>
          )}
        </div>
      </div>
      {state.lines === null ? <LoadingPanel lines={3} /> : priced ? (
        <RecipeLines lines={state.lines}
          caption={elsewhere ? `Not priced in ${regionName}. Lines shown: ${state.resolvedAt}.` : null} />
      ) : (
        <p className="rcp-note">{state.error ? `Could not load it: ${state.error}` : `No lines for ${regionName}.`}</p>
      )}
    </div>
  );
}

export default function RecipeTab({ product, region, variant, onVariantChange, ws, hasTeam }) {
  const navigate = useNavigate();
  const { activeTeamId, user } = useAuth();
  const { addToast } = useToast();
  const confirm = useConfirm();
  const pid = product.pid;
  const { data, error, loading, reload } = useApi(
    pid ? `/api/intel/products/${encodeURIComponent(pid)}/market` : null,
    { region, variant },
    { keepPrevious: true },
  );

  /* The codes whose formulas price this card: its own, and for a group card
   * each member that prices one of its regions. */
  const codes = useMemo(() => {
    const out = [pid];
    (product.region_info || []).forEach((r) => { if (r.source_pid && !out.includes(r.source_pid)) out.push(r.source_pid); });
    return out;
  }, [pid, product.region_info]);
  const codesKey = codes.join('|');

  const [list, setList] = useState({ rows: null, error: null });
  const loadList = useCallback(() => {
    if (!activeTeamId) { setList({ rows: [], error: null }); return () => {}; }
    let alive = true;
    setList((s) => ({ rows: s.rows, error: null }));
    api.get('/api/formulas/', {
      params: { team_id: activeTeamId, code: codes },
      paramsSerializer: { indexes: null },
      _quiet403: true,
    })
      .then(({ data: rows }) => { if (alive) setList({ rows, error: null }); })
      .catch((e) => {
        if (!alive) return;
        // A role that may not read formulas simply sees no team part.
        setList({ rows: [], error: e?.response?.status === 403 ? null : formatApiError(e) });
      });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTeamId, codesKey]);
  useEffect(() => loadList(), [loadList]);

  const [detail, setDetail] = useState(null);
  const [editing, setEditing] = useState(null);
  const membership = user?.memberships?.find((m) => m.team_id === activeTeamId);
  const role = membership?.role;
  const canEditTeam = !!user?.is_super_admin || role === 'owner' || role === 'admin';
  const canRemoveTeam = !!user?.is_super_admin || role === 'owner';

  const blocked = hasTeam && ws?.team && !ws.team.can_track;
  const blockedTip = blocked ? `Only ${whoCanTrack(ws)} can add products.` : null;
  const ourProduct = (ws?.products || [])[0] || null;

  if (!data && loading) {
    return <div className="rcp" role="status" aria-label="Loading the formula"><LoadingPanel lines={6} /></div>;
  }
  if (!data && error) return <ErrorState error={error} onRetry={reload} title="Could not load the formula" />;
  if (!data) return null;

  if (data.evaluable === false && !(data.components || []).length) {
    return (
      <EmptyState
        title="No formula for this product yet"
        body="It has no weighted cost lines in the catalogue."
      />
    );
  }

  const appRegion = data.app_region;
  const regionInfo = (product.region_info || []).find((r) => r.code === data.region);
  const regionName = regionInfo?.name || appRegion || data.region;
  const lines = (data.components || []).map(fromMarket);
  const rows = list.rows || [];
  const sourcePid = data.source_pid || pid;
  const catalogue = rows.find((t) => !t.team_id && t.code === sourcePid) || null;
  const teamFormulas = rows.filter((t) => t.team_id);
  const trust = data.trust || {};
  const variants = data.variants || [];
  const refreshing = loading || (region && data.region && data.region !== region);

  const openBuilder = (templateId) => navigate(BUILDER_PATH, {
    state: {
      templateId,
      region: appRegion,
      variant: data.variant || null,
      productId: ourProduct?.product_id || undefined,
      productName: product.name || product.full_name || pid,
      fromTrackIt: true,
      pid,
    },
  });

  const copyToTeam = async () => {
    if (!catalogue) return;
    try {
      await api.post(`/api/formulas/${catalogue.id}/fork`, { team_id: activeTeamId });
      addToast('Copied to team formulas', 'success');
      loadList();
    } catch (e) {
      if (e?.response?.status !== 403) addToast(formatApiError(e), 'error');
    }
  };

  const removeFormula = async (formula) => {
    const ok = await confirm({
      title: `Remove ${formula.name} from team formulas?`,
      // Deleting a template sets the links to it to null (products, and the
      // cost models pinned to its regions): their lines stay, the link goes.
      message: 'Cost models made from it keep their lines, but stop following it. The default formula is not affected.',
      confirmLabel: 'Remove',
      danger: true,
    });
    if (!ok) return;
    try {
      await api.delete(`/api/formulas/${formula.id}`);
      addToast('Removed from team formulas', 'success');
      loadList();
    } catch (e) {
      if (e?.response?.status !== 403) addToast(formatApiError(e), 'error');
    }
  };

  const useTip = blockedTip || (!catalogue ? 'Loading…' : 'Open the cost model builder with this formula loaded');
  const segments = lines.map((l) => ({ label: l.label, value: Number(l.weight) || 0 }));

  return (
    <div className={`rcp${refreshing ? ' is-refreshing' : ''}`} aria-busy={refreshing || undefined}>
      {variants.length > 1 && (
        <div className="rcp-variant">
          <label htmlFor="rcp-variant">Formula variant in {regionName}</label>
          <select id="rcp-variant" className="ix-select" value={data.variant || variants[0]}
            onChange={(e) => onVariantChange?.(e.target.value)}>
            {variants.map((v) => <option key={v} value={v}>{v}</option>)}
          </select>
        </div>
      )}

      {(data.warnings || []).length > 0 && (
        <div className="ix-callout warn rcp-callout" role="note">
          {data.warnings.map((w, i) => <div key={`${w.kind}-${i}`}>{w.text}</div>)}
        </div>
      )}

      {data.source_pid && data.source_pid !== pid && (
        <div className="ix-callout info rcp-callout">
          {product.is_group ? 'This group card' : 'This product'} uses the formula of{' '}
          <Link className="ix-link" to={`/intelligence/products/${encodeURIComponent(data.source_pid)}?tab=formula`}>{data.source_pid}</Link>
          {' '}in {regionName}.
        </div>
      )}

      <Panel
        title={`Default formula · ${regionName}${data.variant ? ` · ${data.variant}` : ''}`}
        caption={trust.review_status_label ? `Expert review: ${trust.review_status_label.toLowerCase()}` : null}
        flush
        footer={trust.caveat || null}
      >
        <div className="rcp-split">
          {segments.length > 0 && (
            <figure className="rcp-donut">
              <Donut segments={segments} size={168} center={String(lines.length)}
                centerLabel={lines.length === 1 ? 'cost line' : 'cost lines'}
                ariaLabel={`Cost line weights of the ${regionName} formula`} />
              <figcaption className="rcp-sub">Weight by cost line</figcaption>
            </figure>
          )}
          <div className="rcp-split-table">
            <RecipeLines lines={lines} legend />
          </div>
        </div>
        {/* "Add to Portfolio" is the page header's action; not repeated here. */}
        {hasTeam && (
          <div className="rcp-acts rcp-acts-main">
            <button type="button" className="ca-btn ca-btn-primary ca-btn-sm"
              onClick={() => catalogue && openBuilder(catalogue.id)}
              disabled={!!blockedTip || !catalogue} title={useTip}>
              Use this formula
            </button>
            {blockedTip && <span className="rcp-acts-note">{blockedTip}</span>}
          </div>
        )}
      </Panel>

      {hasTeam && (
        <Panel title="Team formulas" className="rcp-team-panel">
          {list.rows === null ? <LoadingPanel lines={2} /> : list.error ? (
            <ErrorState error={list.error} onRetry={loadList} title="Could not load team formulas" />
          ) : teamFormulas.length ? (
            teamFormulas.map((r) => (
              <TeamFormula key={r.id} formula={r} appRegion={appRegion} regionName={regionName}
                variant={data.variant} teamId={activeTeamId} blockedTip={blockedTip}
                canEdit={canEditTeam} canRemove={canRemoveTeam}
                onUse={(rec) => openBuilder(rec.id)} onEdit={(rec, at) => setEditing({ template: rec, region: at })}
                onOpen={setDetail} onRemove={removeFormula} />
            ))
          ) : (
            <div className="rcp-none">
              <p className="rcp-note">No team formula for this product.</p>
              {canEditTeam && catalogue && (
                <div className="rcp-acts">
                  <button type="button" className="ca-btn ca-btn-ghost ca-btn-sm" onClick={copyToTeam}>
                    Copy to team
                  </button>
                  <span className="rcp-acts-note">A team copy has its own lines, base price and margin per region.</span>
                </div>
              )}
            </div>
          )}
        </Panel>
      )}

      {detail && (
        <FormulaDetailModal
          template={detail}
          activeTeamId={activeTeamId}
          canEdit={canEditTeam}
          onClose={() => { setDetail(null); loadList(); }}
          addToast={addToast}
        />
      )}

      {editing && (
        <FormulaModal
          template={editing.template}
          region={editing.region}
          variant={data.variant || null}
          activeTeamId={activeTeamId}
          canEditPlatform={false}
          canEditTeam={canEditTeam}
          onSaved={() => { setEditing(null); loadList(); }}
          onClose={() => setEditing(null)}
          addToast={addToast}
        />
      )}
    </div>
  );
}
