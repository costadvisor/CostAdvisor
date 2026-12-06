/* Approvals by product and site: one per supplier, product and site. State
 * (shape + word), condition, review date, order cap, who decided and when.
 * A conditional approval needs its condition: the server says so, and its
 * message is shown as given. */
import { useMemo, useState } from 'react';
import { useAlert, useConfirm } from '../../components/ConfirmDialog';
import { date, quantity } from '../../utils/format';
import { APPROVAL_LOOK, Empty, Field, FormFoot, Mark, blank, labelsOf, num, send, text } from './recordUi';

const productKey = (a) => (a.product_id ? `p:${a.product_id}` : a.pid ? `l:${a.pid}` : '');

function productName(a, names) {
  if (a.product_name) return a.product_name;
  if (a.product_id && names[a.product_id]) return names[a.product_id].name;
  if (a.pid) return <><span className="sr-code">{a.pid}</span> <span className="jl-muted">Library</span></>;
  return '—';
}

function ApprovalForm({ initial, states, groups, names, onCancel, onSave }) {
  const [f, setF] = useState(() => ({
    product: initial ? productKey(initial) : (groups[0]?.items[0] ? `p:${groups[0].items[0].id}` : ''),
    site: initial?.site || '',
    state: initial?.state || 'in_qualification',
    condition: initial?.condition || '',
    review_date: initial?.review_date || '',
    order_cap: initial?.order_cap ?? '',
    order_cap_unit: initial?.order_cap_unit || '',
    notes: initial?.notes || '',
  }));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const set = (k) => (e) => setF((p) => ({ ...p, [k]: e.target.value }));
  const unitOf = (key) => (key.startsWith('p:') ? names[key.slice(2)]?.unit : null);

  const submit = async (e) => {
    e.preventDefault();
    const body = {
      site: text(f.site), state: f.state, condition: text(f.condition),
      review_date: f.review_date || null, order_cap: num(f.order_cap),
      order_cap_unit: num(f.order_cap) == null ? text(f.order_cap_unit) : (text(f.order_cap_unit) || unitOf(f.product) || null),
      notes: text(f.notes),
    };
    if (f.product.startsWith('p:')) {
      body.product_id = f.product.slice(2);
      if (initial?.pid) body.pid = null;
    } else if (f.product.startsWith('l:')) {
      body.pid = f.product.slice(2);
      if (initial?.product_id) body.product_id = null;
    }
    setBusy(true);
    setError(null);
    const err = await onSave(body);
    setBusy(false);
    if (err) setError(err);
  };

  const pidOnly = initial?.pid && !initial?.product_id;
  return (
    <form className="sr-form" onSubmit={submit} aria-label={initial ? 'Change approval' : 'Add approval'}>
      <div className="sr-form-grid">
        <Field label="Product">
          <select className="ca-select" value={f.product} onChange={set('product')}>
            {!f.product && <option value="">Choose a product</option>}
            {pidOnly && <option value={`l:${initial.pid}`}>{initial.pid} (Library)</option>}
            {groups.map((g) => (
              <optgroup key={g.label} label={g.label}>
                {g.items.map((p) => <option key={p.id} value={`p:${p.id}`}>{p.name}</option>)}
              </optgroup>
            ))}
          </select>
        </Field>
        <Field label="Site">
          <input className="ca-input" value={f.site} onChange={set('site')} placeholder="All sites" maxLength={200} />
        </Field>
        <Field label="State">
          <select className="ca-select" value={f.state} onChange={set('state')}>
            {states.map((s) => <option key={s.code} value={s.code}>{s.label}</option>)}
          </select>
        </Field>
        <Field label="Condition" wide hint={f.state === 'conditionally_approved' ? 'Needed for a conditional approval.' : null}>
          <input className="ca-input" value={f.condition} onChange={set('condition')} placeholder="e.g. Lab retest of three lots" />
        </Field>
        <Field label="Review date">
          <input className="ca-input" type="date" value={f.review_date} onChange={set('review_date')} />
        </Field>
        <Field label="Order cap">
          <span className="sr-inline">
            <input className="ca-input" type="number" min="0" step="any" inputMode="decimal" value={f.order_cap}
              onChange={set('order_cap')} aria-label="Order cap quantity" />
            <input className="ca-input sr-unit" value={f.order_cap_unit} onChange={set('order_cap_unit')}
              placeholder={unitOf(f.product) || 't'} maxLength={10} aria-label="Order cap unit" />
          </span>
        </Field>
        <Field label="Notes" wide>
          <input className="ca-input" value={f.notes} onChange={set('notes')} />
        </Field>
      </div>
      <FormFoot busy={busy} error={error} onCancel={onCancel} saveLabel={initial ? 'Save' : 'Add approval'} />
    </form>
  );
}

export default function ApprovalsCard({ supplierId, teamId, record, vocab, lines, products, onChanged }) {
  const confirm = useConfirm();
  const showAlert = useAlert();
  const [editing, setEditing] = useState(null);
  const canEdit = !!record.rights?.edit;
  const stateLabel = labelsOf(vocab.approval_states);
  const today = record.today;

  // Products to approve: the lines bought from this supplier first, then the
  // team's other products.
  const { groups, names } = useMemo(() => {
    const byId = {};
    const mine = [];
    (lines || []).forEach((ln) => {
      if (ln.product_id && !byId[ln.product_id]) {
        byId[ln.product_id] = { id: ln.product_id, name: ln.product_name, unit: ln.unit };
        mine.push(byId[ln.product_id]);
      }
    });
    const others = [];
    (products || []).forEach((p) => {
      if (!byId[p.id]) {
        byId[p.id] = { id: p.id, name: p.name, unit: p.unit };
        others.push(byId[p.id]);
      }
    });
    others.sort((a, b) => a.name.localeCompare(b.name));
    const g = [];
    if (mine.length) g.push({ label: 'Lines with this supplier', items: mine });
    if (others.length) g.push({ label: mine.length ? 'Other products' : 'Products', items: others });
    return { groups: g, names: byId };
  }, [lines, products]);

  const save = (a) => async (body) => {
    const err = await send(a ? 'patch' : 'post', supplierId, teamId, 'approvals', a?.id, body);
    if (!err) {
      setEditing(null);
      onChanged();
    }
    return err;
  };

  const remove = async (a) => {
    const ok = await confirm({
      title: 'Remove this approval?',
      message: `${a.product_name || a.pid || 'The product'}${a.site ? `, ${a.site}` : ''}: ${stateLabel[a.state] || a.state}.`,
      confirmLabel: 'Remove',
      danger: true,
    });
    if (!ok) return;
    const err = await send('delete', supplierId, teamId, 'approvals', a.id);
    if (err) showAlert({ title: "Couldn't remove the approval", message: err });
    else onChanged();
  };

  const list = record.approvals;
  const form = (initial) => (
    <ApprovalForm initial={initial} states={vocab.approval_states} groups={groups} names={names}
      onCancel={() => setEditing(null)} onSave={save(initial)} />
  );

  return (
    <div className="sp-card">
      {list.length === 0 && editing !== 'new' && (
        <Empty>No approval recorded for this supplier.</Empty>
      )}
      {list.length > 0 && (
        <div className="sr-scroll">
          <table className="sr-table">
            <caption className="ca-sr-only">Approvals by product and site</caption>
            <thead>
              <tr>
                <th scope="col">Product</th>
                <th scope="col">Site</th>
                <th scope="col">State</th>
                <th scope="col">Condition</th>
                <th scope="col">Review</th>
                <th scope="col" className="r">Order cap</th>
                <th scope="col">Decided</th>
                {canEdit && <th scope="col"><span className="ca-sr-only">Actions</span></th>}
              </tr>
            </thead>
            <tbody>
              {list.map((a) => {
                const [shape, tone] = APPROVAL_LOOK[a.state] || APPROVAL_LOOK.not_engaged;
                const reviewDue = a.review_date && today && a.review_date <= today;
                if (editing === a.id) {
                  return (
                    <tr key={a.id} className="sr-edit-row"><td colSpan={canEdit ? 8 : 7}>{form(a)}</td></tr>
                  );
                }
                return (
                  <tr key={a.id}>
                    <td data-label="Product" className="sr-main">{productName(a, names)}</td>
                    <td data-label="Site">{a.site || <span className="jl-muted">All sites</span>}</td>
                    <td data-label="State"><Mark shape={shape} tone={tone}>{stateLabel[a.state] || a.state}</Mark></td>
                    <td data-label="Condition" className={blank('sr-wrap', a.condition)}>{a.condition || <span className="jl-muted">—</span>}</td>
                    <td data-label="Review" className={blank('', a.review_date)}>
                      {a.review_date
                        ? <span className={reviewDue ? 'sr-amber' : ''}>{date(a.review_date)}{reviewDue ? ' · due' : ''}</span>
                        : <span className="jl-muted">—</span>}
                    </td>
                    <td data-label="Order cap" className={blank('r jl-num', a.order_cap != null)}>
                      {a.order_cap != null ? quantity(a.order_cap, a.order_cap_unit, { dp: a.order_cap % 1 ? 1 : 0 }) : <span className="jl-muted">—</span>}
                    </td>
                    <td data-label="Decided" className={blank('', a.decided_at)}>
                      {a.decided_at
                        ? <span className="sr-decided">{a.decided_by?.name || '—'}<span className="sr-sub">{date(a.decided_at)}</span></span>
                        : <span className="jl-muted">—</span>}
                    </td>
                    {canEdit && (
                      <td className="sr-actions">
                        <button type="button" className="ca-btn-link" onClick={() => setEditing(a.id)}>Change</button>
                        <button type="button" className="ca-btn-link sr-danger-link" onClick={() => remove(a)}>Remove</button>
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {editing === 'new' && <div className="sr-form-wrap">{form(null)}</div>}
      {canEdit && editing !== 'new' && (
        <div className="sr-foot">
          {groups.length ? (
            <button type="button" className="ca-btn ca-btn-ghost ca-btn-sm" onClick={() => setEditing('new')}>+ Add approval</button>
          ) : (
            <span className="jl-muted">No team product to approve this supplier for yet.</span>
          )}
        </div>
      )}
    </div>
  );
}
