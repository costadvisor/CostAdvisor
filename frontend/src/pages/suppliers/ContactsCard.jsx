/* The team's contacts at this supplier: name, role, email, phone, notes. */
import { useState } from 'react';
import { useAlert, useConfirm } from '../../components/ConfirmDialog';
import { Empty, Field, FormFoot, send, text } from './recordUi';

function ContactForm({ initial, onCancel, onSave }) {
  const [f, setF] = useState(() => ({
    name: initial?.name || '', role: initial?.role || '', email: initial?.email || '',
    phone: initial?.phone || '', notes: initial?.notes || '',
  }));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const set = (k) => (e) => setF((p) => ({ ...p, [k]: e.target.value }));

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const err = await onSave({
      name: f.name.trim(), role: text(f.role), email: text(f.email), phone: text(f.phone), notes: text(f.notes),
    });
    setBusy(false);
    if (err) setError(err);
  };

  return (
    <form className="sr-form" onSubmit={submit} aria-label={initial ? 'Edit contact' : 'Add contact'}>
      <div className="sr-form-grid">
        <Field label="Name">
          <input className="ca-input" value={f.name} onChange={set('name')} maxLength={200} />
        </Field>
        <Field label="Role">
          <input className="ca-input" value={f.role} onChange={set('role')} maxLength={200} placeholder="e.g. Key account manager" />
        </Field>
        <Field label="Email">
          <input className="ca-input" type="email" value={f.email} onChange={set('email')} maxLength={254} />
        </Field>
        <Field label="Phone">
          <input className="ca-input" type="tel" value={f.phone} onChange={set('phone')} maxLength={64} />
        </Field>
        <Field label="Notes" wide>
          <input className="ca-input" value={f.notes} onChange={set('notes')} />
        </Field>
      </div>
      <FormFoot busy={busy} error={error} onCancel={onCancel} saveLabel={initial ? 'Save' : 'Add contact'} />
    </form>
  );
}

export default function ContactsCard({ supplierId, teamId, record, onChanged }) {
  const confirm = useConfirm();
  const showAlert = useAlert();
  const [editing, setEditing] = useState(null);
  const canEdit = !!record.rights?.edit;
  const list = record.contacts;

  const save = (c) => async (body) => {
    const err = await send(c ? 'patch' : 'post', supplierId, teamId, 'contacts', c?.id, body);
    if (!err) {
      setEditing(null);
      onChanged();
    }
    return err;
  };

  const remove = async (c) => {
    const ok = await confirm({ title: `Remove ${c.name}?`, confirmLabel: 'Remove', danger: true });
    if (!ok) return;
    const err = await send('delete', supplierId, teamId, 'contacts', c.id);
    if (err) showAlert({ title: "Couldn't remove the contact", message: err });
    else onChanged();
  };

  return (
    <div className="sp-card">
      {list.length === 0 && editing !== 'new' && <Empty>No contact recorded.</Empty>}
      {list.length > 0 && (
        <ul className="sr-list">
          {list.map((c) => (editing === c.id ? (
            <li key={c.id} className="sr-list-edit">
              <ContactForm initial={c} onCancel={() => setEditing(null)} onSave={save(c)} />
            </li>
          ) : (
            <li key={c.id} className="sr-contact">
              <div className="sr-contact-who">
                <span className="sr-main">{c.name}</span>
                {c.role && <span className="sr-sub">{c.role}</span>}
              </div>
              <div className="sr-contact-how">
                {c.email && <a href={`mailto:${c.email}`}>{c.email}</a>}
                {c.phone && <a href={`tel:${c.phone.replace(/[^\d+]/g, '')}`}>{c.phone}</a>}
                {!c.email && !c.phone && <span className="jl-muted">No email or phone</span>}
              </div>
              {c.notes && <div className="sr-contact-notes">{c.notes}</div>}
              {canEdit && (
                <div className="sr-actions">
                  <button type="button" className="ca-btn-link" onClick={() => setEditing(c.id)}>Edit</button>
                  <button type="button" className="ca-btn-link sr-danger-link" onClick={() => remove(c)}>Remove</button>
                </div>
              )}
            </li>
          )))}
        </ul>
      )}
      {editing === 'new' && (
        <div className="sr-form-wrap"><ContactForm onCancel={() => setEditing(null)} onSave={save(null)} /></div>
      )}
      {canEdit && editing !== 'new' && (
        <div className="sr-foot">
          <button type="button" className="ca-btn ca-btn-ghost ca-btn-sm" onClick={() => setEditing('new')}>+ Add a contact</button>
        </div>
      )}
    </div>
  );
}
