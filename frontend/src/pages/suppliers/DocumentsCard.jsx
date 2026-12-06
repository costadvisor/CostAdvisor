/* Trust & documents: the checklist in the vocabulary's order (SDS, TDS, CoA,
 * ISO 9001 … other). A type with nothing stored shows as missing. Each row:
 * status (shape + word), reference or link, issued, expires, and the expiry
 * warning the server works out (expired in red, within 60 days in amber).
 * "Request" on a missing row sets it to requested; the server stamps the
 * date. */
import { useState } from 'react';
import { useAlert, useConfirm } from '../../components/ConfirmDialog';
import { date } from '../../utils/format';
import { DOC_STATUS_LOOK, Field, FormFoot, Mark, blank, isLink, labelsOf, send, text } from './recordUi';

function DocumentForm({ initial, types, statuses, onCancel, onSave }) {
  const [f, setF] = useState(() => ({
    doc_type: initial?.doc_type || 'other',
    title: initial?.title || '',
    status: initial?.status || 'received',
    reference: initial?.reference || '',
    issued: initial?.issued || '',
    expires: initial?.expires || '',
  }));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const set = (k) => (e) => setF((p) => ({ ...p, [k]: e.target.value }));

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const err = await onSave({
      doc_type: f.doc_type, title: text(f.title), status: f.status, reference: text(f.reference),
      issued: f.issued || null, expires: f.expires || null,
    });
    setBusy(false);
    if (err) setError(err);
  };

  return (
    <form className="sr-form" onSubmit={submit} aria-label={initial?.id ? 'Edit document' : 'Add document'}>
      <div className="sr-form-grid">
        <Field label="Document">
          <select className="ca-select" value={f.doc_type} onChange={set('doc_type')}>
            {types.map((t) => <option key={t.code} value={t.code}>{t.label}</option>)}
          </select>
        </Field>
        <Field label="Title">
          <input className="ca-input" value={f.title} onChange={set('title')} maxLength={200}
            placeholder={f.doc_type === 'other' ? 'e.g. Food-contact declaration' : 'Optional'} />
        </Field>
        <Field label="Status">
          <select className="ca-select" value={f.status} onChange={set('status')}>
            {statuses.map((s) => <option key={s.code} value={s.code}>{s.label}</option>)}
          </select>
        </Field>
        <Field label="Reference or link" wide>
          <input className="ca-input" value={f.reference} onChange={set('reference')} maxLength={500}
            placeholder="Certificate number, file name or https://…" />
        </Field>
        <Field label="Issued">
          <input className="ca-input" type="date" value={f.issued} onChange={set('issued')} />
        </Field>
        <Field label="Expires">
          <input className="ca-input" type="date" value={f.expires} onChange={set('expires')} />
        </Field>
      </div>
      <FormFoot busy={busy} error={error} onCancel={onCancel} saveLabel={initial?.id ? 'Save' : 'Add document'} />
    </form>
  );
}

function Expiry({ d }) {
  if (!d.expires) return <span className="jl-muted">—</span>;
  const n = d.days_to_expiry;
  if (d.expiry_warning === 'expired') {
    return (
      <span className="sr-red">
        <Mark shape="square" tone="red">Expired</Mark>
        <span className="sr-sub">{date(d.expires)}{n != null ? ` · ${-n} day${n === -1 ? '' : 's'} ago` : ''}</span>
      </span>
    );
  }
  if (d.expiry_warning === 'within_60_days') {
    return (
      <span className="sr-amber">
        <Mark shape="diamond" tone="amber">{n === 0 ? 'Expires today' : `In ${n} day${n === 1 ? '' : 's'}`}</Mark>
        <span className="sr-sub">{date(d.expires)}</span>
      </span>
    );
  }
  return <span>{date(d.expires)}</span>;
}

export default function DocumentsCard({ supplierId, teamId, record, vocab, onChanged }) {
  const confirm = useConfirm();
  const showAlert = useAlert();
  const [editing, setEditing] = useState(null);   // a row key, or 'new'
  const [busyKey, setBusyKey] = useState(null);
  const canEdit = !!record.rights?.edit;
  const typeLabel = labelsOf(vocab.document_types);
  const statusLabel = labelsOf(vocab.document_statuses);

  // One row per stored document; a type with none gets one missing row.
  const rows = [];
  (vocab.document_types || []).forEach((t) => {
    const stored = record.documents.filter((d) => d.doc_type === t.code);
    if (stored.length) stored.forEach((d) => rows.push({ key: d.id, doc: d }));
    else rows.push({ key: `type:${t.code}`, doc: { doc_type: t.code, status: 'missing' } });
  });
  record.documents.filter((d) => !typeLabel[d.doc_type]).forEach((d) => rows.push({ key: d.id, doc: d }));

  const done = (err) => {
    if (err) return err;
    setEditing(null);
    onChanged();
    return null;
  };

  const request = async (row) => {
    setBusyKey(row.key);
    const err = row.doc.id
      ? await send('patch', supplierId, teamId, 'documents', row.doc.id, { status: 'requested' })
      : await send('post', supplierId, teamId, 'documents', null, { doc_type: row.doc.doc_type, status: 'requested' });
    setBusyKey(null);
    if (err) showAlert({ title: "Couldn't request the document", message: err });
    else onChanged();
  };

  const remove = async (d) => {
    const ok = await confirm({
      title: `Remove ${d.title || typeLabel[d.doc_type] || 'this document'}?`,
      message: d.reference ? `Reference: ${d.reference}` : undefined,
      confirmLabel: 'Remove',
      danger: true,
    });
    if (!ok) return;
    const err = await send('delete', supplierId, teamId, 'documents', d.id);
    if (err) showAlert({ title: "Couldn't remove the document", message: err });
    else onChanged();
  };

  const formFor = (row, preset) => (
    <DocumentForm initial={{ ...row.doc, ...preset }} types={vocab.document_types} statuses={vocab.document_statuses}
      onCancel={() => setEditing(null)}
      onSave={async (body) => done(row.doc.id
        ? await send('patch', supplierId, teamId, 'documents', row.doc.id, body)
        : await send('post', supplierId, teamId, 'documents', null, body))} />
  );

  const cols = canEdit ? 6 : 5;
  return (
    <div className="sp-card">
      <div className="sr-scroll">
        <table className="sr-table sr-docs">
          <caption className="ca-sr-only">Documents checklist</caption>
          <thead>
            <tr>
              <th scope="col">Document</th>
              <th scope="col">Status</th>
              <th scope="col">Reference</th>
              <th scope="col">Issued</th>
              <th scope="col">Expires</th>
              {canEdit && <th scope="col"><span className="ca-sr-only">Actions</span></th>}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const d = row.doc;
              const [shape, tone] = DOC_STATUS_LOOK[d.status] || DOC_STATUS_LOOK.missing;
              if (editing?.key === row.key) {
                return <tr key={row.key} className="sr-edit-row"><td colSpan={cols}>{formFor(row, editing.preset)}</td></tr>;
              }
              return (
                <tr key={row.key} className={d.expiry_warning === 'expired' ? 'is-alert' : ''}>
                  <td data-label="Document" className="sr-main">
                    {typeLabel[d.doc_type] || d.doc_type}
                    {d.title && <span className="sr-sub">{d.title}</span>}
                  </td>
                  <td data-label="Status">
                    <Mark shape={shape} tone={tone}>{statusLabel[d.status] || d.status}</Mark>
                    {d.status === 'requested' && d.requested_at && <span className="sr-sub">{date(d.requested_at)}</span>}
                  </td>
                  <td data-label="Reference" className={blank('sr-wrap', d.reference)}>
                    {d.reference
                      ? (isLink(d.reference)
                        ? <a href={d.reference} target="_blank" rel="noopener noreferrer" className="sr-ref">{d.reference.replace(/^https?:\/\//i, '')}</a>
                        : <span className="sr-ref">{d.reference}</span>)
                      : <span className="jl-muted">—</span>}
                  </td>
                  <td data-label="Issued" className={blank('', d.issued)}>{d.issued ? date(d.issued) : <span className="jl-muted">—</span>}</td>
                  <td data-label="Expires" className={blank('', d.expires)}><Expiry d={d} /></td>
                  {canEdit && (
                    <td className="sr-actions">
                      {d.status === 'missing' && (
                        <button type="button" className="ca-btn ca-btn-ghost ca-btn-sm" disabled={busyKey === row.key}
                          onClick={() => request(row)}>{busyKey === row.key ? 'Requesting…' : 'Request'}</button>
                      )}
                      {d.status === 'requested' && (
                        <button type="button" className="ca-btn ca-btn-ghost ca-btn-sm"
                          onClick={() => setEditing({ key: row.key, preset: { status: 'received' } })}>Received</button>
                      )}
                      <button type="button" className="ca-btn-link"
                        onClick={() => setEditing({ key: row.key, preset: d.id ? undefined : { status: 'received' } })}>
                        {d.id ? 'Edit' : 'Add'}
                      </button>
                      {d.id && (
                        <button type="button" className="ca-btn-link sr-danger-link" onClick={() => remove(d)}>Remove</button>
                      )}
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {editing?.key === 'new' && (
        <div className="sr-form-wrap">{formFor({ doc: { doc_type: 'other', status: 'received' } })}</div>
      )}
      {canEdit && editing?.key !== 'new' && (
        <div className="sr-foot">
          <button type="button" className="ca-btn ca-btn-ghost ca-btn-sm" onClick={() => setEditing({ key: 'new' })}>+ Add a document</button>
        </div>
      )}
    </div>
  );
}
