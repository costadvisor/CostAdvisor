/* /sourcing/new: a new sourcing request (profiles round, Phase B).
 *
 *   /sourcing/new?pid=&region=&product_id=&supplier_id=&producer_id=
 *
 * Opened by "Request info, sample or quote" on a producer row (Library
 * product › Producers, Alternative producers) or from Sourcing requests.
 * The requirement is prefilled from GET /api/sourcing/prefill: the product,
 * the region, the unit, the Incoterm and named place of the team's line, and
 * the team's should-cost as the private target with the line it came from.
 * The supplier or producer named in the query is invited on creation.
 * Create (status Open) or Save as draft, then the request page opens. */
import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import api, { formatApiError } from '../../api';
import { useAuth } from '../../AuthContext';
import { useToast } from '../../components/Toast';
import { ErrorState, LoadingPanel, Panel, REGION_LABELS, normalizeRegion, productHref, supplierHref, useApi } from '../../components/intel';
import { producersHref } from '../../components/product/nextStep';
import { requestHref, useVocab } from '../../components/sourcing/sourcingUtil';
import RequirementFields, { formProblem, toCreateBody, toForm } from './RequirementFields';
import './sourcing-pages.css';

const round2 = (v) => (v == null ? '' : String(Math.round(Number(v) * 100) / 100));

function fromPrefill(p) {
  if (!p) return toForm({ target_currency: 'EUR' });
  return toForm({
    title: p.product_name,
    product_id: p.product_id,
    quantity_unit: p.quantity_unit,
    incoterm: p.incoterm,
    destination: p.named_place,
    target_price: round2(p.target_price),
    target_currency: p.target_currency || 'EUR',
  });
}

export default function NewRequest() {
  const { activeTeamId } = useAuth();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const { addToast } = useToast();
  const vocab = useVocab();

  const pid = params.get('pid') || null;
  const region = params.get('region') || null;
  const qProductId = params.get('product_id') || null;
  const supplierId = params.get('supplier_id') ? Number(params.get('supplier_id')) : null;
  const producerId = params.get('producer_id') || null;

  const rights = useApi('/api/sourcing/summary', { team_id: activeTeamId });
  const canEdit = !!rights.data?.rights?.edit;
  const hasProduct = !!(pid || qProductId);
  const prefill = useApi(hasProduct ? '/api/sourcing/prefill' : null,
    { team_id: activeTeamId, pid, region, product_id: qProductId });
  const teamSuppliers = useApi(supplierId != null ? '/api/suppliers/' : null, { team_id: activeTeamId });
  const producer = useApi(producerId ? `/api/intel/suppliers/${encodeURIComponent(producerId)}` : null);
  // Without a Library product: the team's products to pick from.
  const products = useApi(!hasProduct ? '/api/products/' : null, { team_id: activeTeamId });

  const [form, setForm] = useState(null);
  const [invite, setInvite] = useState(true);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState(null);

  // The form starts from the prefill once it arrives (or blank without a product).
  useEffect(() => {
    if (form) return;
    if (hasProduct && !prefill.data && !prefill.error) return;
    setForm(fromPrefill(prefill.data));
  }, [form, hasProduct, prefill.data, prefill.error]);

  const invitee = useMemo(() => {
    if (supplierId != null) {
      const s = (teamSuppliers.data || []).find((x) => x.id === supplierId);
      return s ? { kind: 'supplier', name: s.name, href: `/suppliers/${s.id}` } : null;
    }
    if (producerId && producer.data) {
      return { kind: 'producer', name: producer.data.name, href: supplierHref(producerId) };
    }
    return null;
  }, [supplierId, producerId, teamSuppliers.data, producer.data]);

  const p = prefill.data;
  const teamProducts = p?.team_products
    || (products.data || []).map((x) => ({ id: x.id, name: x.name }));
  const regionName = p?.region || (region ? (REGION_LABELS[normalizeRegion(region)] || region) : null);

  const submit = async (status) => {
    const bad = formProblem(form);
    if (bad) { setProblem(bad); return; }
    setProblem(null);
    const body = { ...toCreateBody(form), status };
    if (p?.pid || pid) body.pid = p?.pid || pid;
    if (p?.region || region) body.region = p?.region || region;
    if (!body.title && !body.product_id && !body.pid) { setProblem('Give the request a title or a product.'); return; }
    if (invite && (supplierId != null || producerId)) {
      body.suppliers = [supplierId != null ? { supplier_id: supplierId } : { producer_id: producerId }];
    }
    setBusy(true);
    try {
      const { data } = await api.post('/api/sourcing/requests', body, { params: { team_id: activeTeamId } });
      navigate(requestHref(data.id), { replace: true });
    } catch (err) {
      setBusy(false);
      addToast(formatApiError(err) || 'The request could not be created.', 'error');
    }
  };

  const loading = !form || rights.loading;

  return (
    <div className="ca-page ca-fade-in rq-page">
      <Link className="rq-back" to="/sourcing">Sourcing requests</Link>
      <header className="rq-head">
        <h1 className="ca-h1 rq-h1">New sourcing request</h1>
        {(p?.product_name || regionName) && (
          <p className="rq-meta">
            {p?.product_name && (p.pid
              ? <Link to={productHref(p.pid)}>{p.product_name}</Link>
              : <span>{p.product_name}</span>)}
            {regionName && <span>{regionName}</span>}
          </p>
        )}
      </header>

      {prefill.error && <ErrorState error={prefill.error} onRetry={prefill.reload} title="Could not read the product" />}
      {loading && !prefill.error && <LoadingPanel lines={6} />}

      {!loading && !canEdit && (
        <Panel title="Requirement">
          <p className="rq-empty">Creating a sourcing request needs the right to edit suppliers.</p>
        </Panel>
      )}

      {!loading && canEdit && (
        <form className="rq-stack" onSubmit={(e) => { e.preventDefault(); submit('open'); }}>
          <Panel title="Requirement" caption={p?.lines ? `From the team's cost model${p.lines > 1 ? 's' : ''}` : null}>
            <RequirementFields form={form} onChange={setForm} vocab={vocab} teamProducts={teamProducts}
              prefill={hasProduct ? p : null} idPrefix="new" />
          </Panel>

          {(supplierId != null || producerId) && (
            <Panel title="Suppliers">
              {invitee ? (
                <label className="rq-invitee">
                  <input type="checkbox" checked={invite} onChange={(e) => setInvite(e.target.checked)} />
                  <span>Invite <Link to={invitee.href}>{invitee.name}</Link></span>
                  <span className="rq-tag">{invitee.kind === 'supplier' ? 'Supplier' : 'Library producer'}</span>
                </label>
              ) : (
                <p className="rq-empty">{teamSuppliers.loading || producer.loading ? 'Loading…' : 'This company could not be found.'}</p>
              )}
            </Panel>
          )}

          {problem && <p className="rq-problem" role="alert">{problem}</p>}
          <div className="rq-actions">
            <button type="submit" className="ca-btn ca-btn-primary" disabled={busy}>
              {busy ? 'Creating…' : 'Create request'}
            </button>
            <button type="button" className="ca-btn ca-btn-ghost" disabled={busy} onClick={() => submit('draft')}>
              Save as draft
            </button>
            <Link className="ca-btn-link rq-cancel" to={pid ? producersHref(pid, region) : '/sourcing'}>Cancel</Link>
          </div>
        </form>
      )}
    </div>
  );
}
