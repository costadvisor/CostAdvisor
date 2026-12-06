/* The request page's Suppliers: one row per invited company with its stage
 * strip and a stage control, "Invite a supplier" (a team supplier, a Library
 * producer of the product, or a company by name), and "Add as supplier" on a
 * row invited only as a Library producer, so it gets a Supplier record
 * (approvals, documents); after that the name opens its supplier page. */
import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import api, { formatApiError } from '../../api';
import { useConfirm } from '../../components/ConfirmDialog';
import { useToast } from '../../components/Toast';
import { Panel, normalizeRegion, supplierHref } from '../../components/intel';
import { SupplierStrip } from '../../components/sourcing/StageStrip';
import { labelOf } from '../../components/sourcing/sourcingUtil';

/* The Library producers of the request's product: one entry per named
 * company (never a group of unnamed makers), with the regions it makes it in. */
export function libraryProducers(product) {
  const out = new Map();
  (product?.suppliers || []).forEach((s) => {
    if (s.is_bucket) return;
    (s.producers || []).forEach((p) => {
      if (!p.producer_id || p.is_bucket || out.has(p.producer_id)) return;
      out.set(p.producer_id, {
        producer_id: p.producer_id,
        name: p.name || s.name,
        regions: s.regions || [],
        unsure: !!s.region_uncertain,
        distributor: s.evidence?.code === 'distributor',
      });
    });
  });
  return [...out.values()];
}

function RowName({ row, supplier }) {
  if (supplier) {
    return (
      <>
        <Link className="rq-row-name" to={`/suppliers/${supplier.id}`}>{row.name}</Link>
        <span className="rq-tag">Supplier</span>
      </>
    );
  }
  if (row.producer_id) {
    return (
      <>
        <Link className="rq-row-name" to={supplierHref(row.producer_id)}>{row.name}</Link>
        <span className="rq-tag">Library producer</span>
      </>
    );
  }
  return (
    <>
      <span className="rq-row-name">{row.name}</span>
      <span className="rq-tag dashed">Not in the Library</span>
    </>
  );
}

function AddAsSupplier({ row, teamId, onAdded }) {
  const { addToast } = useToast();
  const [busy, setBusy] = useState(false);
  const add = async () => {
    setBusy(true);
    try {
      const { data } = await api.post('/api/suppliers/from-producer', { producer_id: row.producer_id },
        { params: { team_id: teamId } });
      onAdded(row, data.supplier);
      addToast(`${data.supplier.name} ${data.created ? 'added as a supplier' : 'is already a supplier'}.`, 'success');
    } catch (err) {
      addToast(formatApiError(err) || `Could not add ${row.name}.`, 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <button type="button" className="ca-btn ca-btn-ghost ca-btn-sm" onClick={add} disabled={busy}
      aria-label={`Add ${row.name} as supplier`}>
      {busy ? 'Adding…' : 'Add as supplier'}
    </button>
  );
}

function InviteForm({ request, teamId, teamSuppliers, producers, onInvited }) {
  const { addToast } = useToast();
  const [pick, setPick] = useState('');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const here = normalizeRegion(request.region);

  const onRequest = useMemo(() => ({
    suppliers: new Set(request.suppliers.map((r) => r.supplier_id).filter((x) => x != null)),
    producers: new Set(request.suppliers.map((r) => r.producer_id).filter(Boolean)),
  }), [request.suppliers]);

  const ours = (teamSuppliers || []).filter((s) => !onRequest.suppliers.has(s.id)
    && !(s.producer_id && onRequest.producers.has(s.producer_id)));
  const ourProducerIds = new Set((teamSuppliers || []).map((s) => s.producer_id).filter(Boolean));
  const lib = producers.filter((p) => !onRequest.producers.has(p.producer_id) && !ourProducerIds.has(p.producer_id));
  const libHere = here ? lib.filter((p) => p.unsure || p.regions.includes(here)) : lib;
  const libElse = here ? lib.filter((p) => !(p.unsure || p.regions.includes(here))) : [];
  const ourNames = new Set(ours.filter((s) => s.producer_id && producers.some((p) => p.producer_id === s.producer_id)).map((s) => s.id));

  const submit = async (e) => {
    e.preventDefault();
    let body = null;
    if (pick === 'name') {
      if (!name.trim()) return;
      body = { name: name.trim() };
    } else if (pick.startsWith('s:')) {
      body = { supplier_id: Number(pick.slice(2)) };
    } else if (pick.startsWith('p:')) {
      body = { producer_id: pick.slice(2) };
    }
    if (!body) return;
    setBusy(true);
    try {
      await api.post(`/api/sourcing/requests/${request.id}/suppliers`, body, { params: { team_id: teamId } });
      setPick('');
      setName('');
      await onInvited();
    } catch (err) {
      addToast(formatApiError(err) || 'The supplier could not be invited.', 'error');
    } finally {
      setBusy(false);
    }
  };

  const regionsText = (p) => (p.unsure ? 'region not stated' : p.regions.join(', '));
  return (
    <form className="rq-invite" onSubmit={submit}>
      <label className="ca-label rq-label" htmlFor="rq-invite-pick">Invite a supplier</label>
      <div className="rq-invite-row">
        <select id="rq-invite-pick" className="ca-select" value={pick} onChange={(e) => setPick(e.target.value)}>
          <option value="">Choose a company</option>
          {ours.length > 0 && (
            <optgroup label="Team suppliers">
              {[...ours].sort((a, b) => (ourNames.has(b.id) - ourNames.has(a.id)) || a.name.localeCompare(b.name))
                .map((s) => (
                  <option key={s.id} value={`s:${s.id}`}>{s.name}{ourNames.has(s.id) ? ' · makes this product' : ''}</option>
                ))}
            </optgroup>
          )}
          {libHere.length > 0 && (
            <optgroup label={`Library producers of this product${here ? ` · ${here}` : ''}`}>
              {libHere.map((p) => (
                <option key={p.producer_id} value={`p:${p.producer_id}`}>{p.name} · {regionsText(p)}{p.distributor ? ' · distributor' : ''}</option>
              ))}
            </optgroup>
          )}
          {libElse.length > 0 && (
            <optgroup label="Library producers of this product · other regions">
              {libElse.map((p) => (
                <option key={p.producer_id} value={`p:${p.producer_id}`}>{p.name} · {regionsText(p)}{p.distributor ? ' · distributor' : ''}</option>
              ))}
            </optgroup>
          )}
          <option value="name">Another company, by name</option>
        </select>
        {pick === 'name' && (
          <input className="ca-input rq-invite-name" value={name} onChange={(e) => setName(e.target.value)}
            maxLength={200} placeholder="Company name" aria-label="Company name" autoFocus />
        )}
        <button type="submit" className="ca-btn ca-btn-primary ca-btn-sm"
          disabled={busy || !pick || (pick === 'name' && !name.trim())}>
          {busy ? 'Inviting…' : 'Invite'}
        </button>
      </div>
    </form>
  );
}

export default function SuppliersSection({
  request, vocab, teamId, canEdit, teamSuppliers, producers, supplierFor, onAdded, refresh,
}) {
  const { addToast } = useToast();
  const confirm = useConfirm();
  const [saving, setSaving] = useState(null);
  const rows = request.suppliers;

  const setStage = async (row, stage) => {
    setSaving(row.id);
    try {
      await api.patch(`/api/sourcing/requests/${request.id}/suppliers/${row.id}`, { stage }, { params: { team_id: teamId } });
      await refresh();
    } catch (err) {
      addToast(formatApiError(err) || 'The stage could not be saved.', 'error');
    } finally {
      setSaving(null);
    }
  };

  const remove = async (row) => {
    const ok = await confirm({
      title: `Take ${row.name} off this request?`,
      message: 'Its stage, quote and decision on this request are removed. The Supplier record is kept.',
      confirmLabel: 'Take off',
      danger: true,
    });
    if (!ok) return;
    try {
      await api.delete(`/api/sourcing/requests/${request.id}/suppliers/${row.id}`, { params: { team_id: teamId } });
      await refresh();
    } catch (err) {
      addToast(formatApiError(err) || 'The supplier could not be taken off.', 'error');
    }
  };

  return (
    <Panel title="Suppliers" id="suppliers"
      caption={rows.length ? `${rows.length} invited · stage per supplier` : null}>
      {rows.length === 0 ? (
        <p className="rq-empty">No supplier invited yet.</p>
      ) : (
        <ul className="rq-rows">
          {rows.map((row) => {
            const sup = supplierFor(row);
            return (
              <li key={row.id} className="rq-row">
                <div className="rq-row-who">
                  <RowName row={row} supplier={sup} />
                  {row.decision && (
                    <span className="rq-row-decision">
                      {labelOf(vocab?.decisions, row.decision)}
                      {row.decision === 'awarded' && row.award_share_pct != null ? ` ${row.award_share_pct}%` : ''}
                    </span>
                  )}
                </div>
                <div className="rq-row-strip">
                  <SupplierStrip stage={row.stage} stages={vocab?.stages} />
                </div>
                {canEdit && (
                  <div className="rq-row-tools">
                    <select className="ca-select rq-stage-select" value={row.stage} disabled={saving === row.id}
                      aria-label={`Stage for ${row.name}`} onChange={(e) => setStage(row, e.target.value)}>
                      {(vocab?.stages || [{ code: row.stage, label: labelOf(null, row.stage) }]).map((s) => (
                        <option key={s.code} value={s.code}>{s.label}</option>
                      ))}
                    </select>
                    {!sup && row.producer_id && <AddAsSupplier row={row} teamId={teamId} onAdded={onAdded} />}
                    <button type="button" className="ca-btn-link rq-remove" onClick={() => remove(row)}
                      aria-label={`Take ${row.name} off this request`} title="Take off this request">
                      Remove
                    </button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {canEdit && (
        <InviteForm request={request} teamId={teamId} teamSuppliers={teamSuppliers} producers={producers}
          onInvited={refresh} />
      )}
    </Panel>
  );
}
