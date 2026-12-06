/* /sourcing/:id: one sourcing request (profiles round, Phase B), in the
 * owner's order (docs/demos/supplier_sourcing/SPEC.md):
 *
 *   Requirement   product, grade, quantity, Incoterm and destination, needed-by,
 *                 the private target; editable
 *   Suppliers     each invited company with its stage strip and stage control;
 *                 invite more; "Add as supplier" for a Library producer
 *   Quotes        side by side on the requirement's delivered basis, against
 *                 the target, chart first
 *   Decision      shortlist, award, split award (shares capped at 100%)
 *   Activity      what the audit trail holds for the request
 *
 * Data: GET /api/sourcing/requests/{id}; the team's suppliers (GET
 * /api/suppliers/) for the invite list and to find the Supplier record of a
 * row invited as a Library producer; the Library product (GET
 * /api/intel/products/{pid}) for its producers. Every write reloads the
 * request, so the strips, totals and activity stay true. Without the right
 * to edit suppliers (rights.edit false) the page reads only. */
import { useCallback, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import api, { formatApiError } from '../../api';
import { useAuth } from '../../AuthContext';
import { useToast } from '../../components/Toast';
import {
  ErrorState, LoadingPanel, Panel, REGION_LABELS, StatusBadge, normalizeRegion, productHref, useApi,
} from '../../components/intel';
import { producersHref } from '../../components/product/nextStep';
import { STATUS_TONE, labelOf, useVocab } from '../../components/sourcing/sourcingUtil';
import { DASH, date, perUnit, quantity } from '../../utils/format';
import DecisionSection from './DecisionSection';
import QuotesSection from './QuotesSection';
import RequirementFields, { formProblem, toForm, toPatchBody } from './RequirementFields';
import SuppliersSection, { libraryProducers } from './SuppliersSection';
import './sourcing-pages.css';

function when(iso) {
  if (!iso) return DASH;
  const d = new Date(iso);
  const hm = d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  return `${date(iso.slice(0, 10))}, ${hm}`;
}

function Requirement({ request, vocab, teamId, canEdit, onSaved }) {
  const { addToast } = useToast();
  const [form, setForm] = useState(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState(null);
  const r = request;
  const region = normalizeRegion(r.region);

  const save = async (e) => {
    e.preventDefault();
    const bad = formProblem(form);
    if (bad) { setProblem(bad); return; }
    const body = toPatchBody(form, toForm(r));
    if (!Object.keys(body).length) { setForm(null); return; }
    if ('title' in body && !body.title) { setProblem('The request needs a title.'); return; }
    setBusy(true);
    try {
      const { data } = await api.patch(`/api/sourcing/requests/${r.id}`, body, { params: { team_id: teamId } });
      onSaved(data);
      setForm(null);
      setProblem(null);
    } catch (err) {
      addToast(formatApiError(err) || 'The requirement could not be saved.', 'error');
    } finally {
      setBusy(false);
    }
  };

  if (form) {
    return (
      <Panel title="Requirement" id="requirement">
        <form onSubmit={save}>
          <RequirementFields form={form} onChange={setForm} vocab={vocab} idPrefix="edit" />
          {problem && <p className="rq-problem" role="alert">{problem}</p>}
          <div className="rq-actions">
            <button type="submit" className="ca-btn ca-btn-primary ca-btn-sm" disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>
            <button type="button" className="ca-btn ca-btn-ghost ca-btn-sm" disabled={busy}
              onClick={() => { setForm(null); setProblem(null); }}>Cancel</button>
          </div>
        </form>
      </Panel>
    );
  }

  const product = r.pid
    ? <Link to={producersHref(r.pid, region)}>{r.product_name || r.title}</Link>
    : (r.product_name || DASH);
  const items = [
    ['Product', product],
    ['Region', r.region ? (REGION_LABELS[region] || r.region) : DASH],
    ['Grade', r.grade || DASH],
    ['Quantity', r.quantity != null ? quantity(r.quantity, r.quantity_unit) : (r.quantity_unit ? `per ${r.quantity_unit}` : DASH)],
    ['Incoterm', [r.incoterm, r.destination].filter(Boolean).join(' ') || DASH],
    ['Needed by', r.needed_by ? date(r.needed_by) : DASH],
    ['Target (should-cost, private)', r.target_price != null ? perUnit(r.target_price, r.target_currency, r.quantity_unit) : DASH],
  ];
  return (
    <Panel title="Requirement" id="requirement"
      actions={canEdit ? (
        <button type="button" className="ca-btn ca-btn-ghost ca-btn-sm" onClick={() => setForm(toForm(r))}>Edit</button>
      ) : null}>
      <dl className="rq-req">
        {items.map(([k, v]) => (
          <div key={k} className="rq-req-item">
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
        {r.notes && (
          <div className="rq-req-item wide">
            <dt>Notes</dt>
            <dd className="rq-req-notes">{r.notes}</dd>
          </div>
        )}
      </dl>
    </Panel>
  );
}

function activityText(a, vocab) {
  const n = a.new || {};
  const p = a.previous || {};
  switch (a.event) {
    case 'create': return 'Created the request';
    case 'invite': return `Invited ${n.name}`;
    case 'remove': return `Took ${p.name} off the request`;
    case 'status': return `Status: ${labelOf(vocab?.request_statuses, p.status)} → ${labelOf(vocab?.request_statuses, n.status)}`;
    case 'award': return `Awarded ${n.name}${n.award_share_pct != null ? ` ${n.award_share_pct}%` : ''}`;
    case 'decision': return `${n.name}: ${n.decision ? labelOf(vocab?.decisions, n.decision) : 'no decision'}`;
    default: return a.event;
  }
}

function Activity({ activity, vocab }) {
  return (
    <Panel title="Activity" id="activity" caption="Created, invitations, status, decisions and awards">
      {!activity.length ? (
        <p className="rq-empty">Nothing recorded yet.</p>
      ) : (
        <ol className="rq-activity">
          {activity.map((a, i) => (
            <li key={`${a.at}-${i}`}>
              <span className="rq-act-what">{activityText(a, vocab)}</span>
              <span className="rq-act-meta">{[a.by?.name, when(a.at)].filter(Boolean).join(' · ')}</span>
            </li>
          ))}
        </ol>
      )}
    </Panel>
  );
}

function StatusControl({ request, vocab, teamId, canEdit, onSaved }) {
  const { addToast } = useToast();
  const [busy, setBusy] = useState(false);
  const label = labelOf(vocab?.request_statuses, request.status);
  if (!canEdit) return <StatusBadge status={label} tone={STATUS_TONE[request.status]} />;
  const change = async (status) => {
    setBusy(true);
    try {
      const { data } = await api.patch(`/api/sourcing/requests/${request.id}`, { status }, { params: { team_id: teamId } });
      onSaved(data);
    } catch (err) {
      addToast(formatApiError(err) || 'The status could not be saved.', 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <label className="rq-status">
      <span className="ca-label">Status</span>
      <select className="ca-select" value={request.status} disabled={busy} onChange={(e) => change(e.target.value)}>
        {(vocab?.request_statuses || [{ code: request.status, label }]).map((s) => (
          <option key={s.code} value={s.code}>{s.label}</option>
        ))}
      </select>
    </label>
  );
}

export default function RequestPage() {
  const { id } = useParams();
  const { activeTeamId } = useAuth();
  const vocab = useVocab();
  const req = useApi(`/api/sourcing/requests/${encodeURIComponent(id)}`, { team_id: activeTeamId });
  const request = req.data;
  const teamSuppliers = useApi(request ? '/api/suppliers/' : null, { team_id: activeTeamId });
  const library = useApi(request?.pid ? `/api/intel/products/${encodeURIComponent(request.pid)}` : null);
  // Rows invited as a Library producer that were then added as suppliers here.
  const [added, setAdded] = useState({});

  const setRequest = req.setData;
  const refresh = useCallback(async () => {
    const { data } = await api.get(`/api/sourcing/requests/${encodeURIComponent(id)}`, { params: { team_id: activeTeamId } });
    setRequest(data);
  }, [id, activeTeamId, setRequest]);

  const byProducer = useMemo(() => {
    const m = new Map();
    (teamSuppliers.data || []).forEach((s) => { if (s.producer_id && !m.has(s.producer_id)) m.set(s.producer_id, s); });
    return m;
  }, [teamSuppliers.data]);

  const supplierFor = useCallback((row) => {
    if (row.supplier_id != null) return { id: row.supplier_id };
    if (added[row.id]) return added[row.id];
    if (row.producer_id && byProducer.has(row.producer_id)) return byProducer.get(row.producer_id);
    return null;
  }, [added, byProducer]);

  const onAdded = useCallback((row, supplier) => {
    setAdded((a) => ({ ...a, [row.id]: supplier }));
    teamSuppliers.reload();
  }, [teamSuppliers]);

  const producers = useMemo(() => libraryProducers(library.data), [library.data]);

  if (req.error) {
    return (
      <div className="ca-page rq-page">
        <Link className="rq-back" to="/sourcing">Sourcing requests</Link>
        <ErrorState error={req.status === 404 ? 'This sourcing request is not in this team.' : req.error}
          onRetry={req.status === 404 ? undefined : req.reload} title="Could not open the sourcing request" />
      </div>
    );
  }
  if (!request) {
    return <div className="ca-page rq-page"><LoadingPanel lines={8} /></div>;
  }

  const canEdit = !!request.rights?.edit;
  const region = normalizeRegion(request.region);
  const common = { request, vocab, teamId: activeTeamId, canEdit, refresh };

  return (
    <div className="ca-page ca-fade-in rq-page">
      <Link className="rq-back" to="/sourcing">Sourcing requests</Link>
      <header className="rq-head rq-head-row">
        <div className="rq-head-main">
          <div className="rq-eyebrow">Sourcing request</div>
          <h1 className="ca-h1 rq-h1">{request.title}</h1>
          <p className="rq-meta">
            {request.pid && <Link to={productHref(request.pid)}>{request.product_name || request.pid}</Link>}
            {!request.pid && request.product_name && <span>{request.product_name}</span>}
            {request.region && <span>{REGION_LABELS[region] || request.region}</span>}
            {request.needed_by && <span>Needed by {date(request.needed_by)}</span>}
            <span>Created by {request.created_by?.name || 'a former member'}, {date(request.created_at?.slice(0, 10))}</span>
          </p>
        </div>
        <StatusControl {...common} onSaved={setRequest} />
      </header>

      <div className="rq-stack">
        <Requirement {...common} onSaved={setRequest} />
        <SuppliersSection {...common} teamSuppliers={teamSuppliers.data} producers={producers}
          supplierFor={supplierFor} onAdded={onAdded} />
        <QuotesSection {...common} supplierFor={supplierFor} />
        <DecisionSection {...common} />
        <Activity activity={request.activity || []} vocab={vocab} />
      </div>
    </div>
  );
}
