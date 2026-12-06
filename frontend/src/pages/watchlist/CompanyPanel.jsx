/* /watchlist?company=<id>: one followed company in a side panel — who it
 * is (Library page, website, the team suppliers it is, the Library products
 * it makes that the team buys), its events newest first with "Record an
 * event", the radar signals on its team suppliers, and its details.
 *
 * GET /api/watchlist/{id}; events: POST/PATCH/DELETE /api/watchlist/{id}/events. */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import api, { formatApiError } from '../../api';
import { useToast } from '../../components/Toast';
import { ErrorState, LoadingPanel, productHref, supplierHref } from '../../components/intel';
import { Chip } from '../../components/ui';
import { date, plural } from '../../utils/format';
import { EVENT_TONE, hostOf, labelOf, todayIso, webHref } from './watchlistUtil';

const BLANK_EVENT = () => ({ event_date: todayIso(), event_type: 'other', headline: '', source_url: '', notes: '' });

function EventForm({ vocab, initial, onSave, onCancel, busy, submitLabel }) {
  const [f, setF] = useState(initial);
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.value }));
  const submit = (e) => {
    e.preventDefault();
    if (!f.headline.trim() || !f.event_date) return;
    onSave({
      event_date: f.event_date,
      event_type: f.event_type,
      headline: f.headline.trim(),
      source_url: f.source_url.trim() || null,
      notes: f.notes.trim() || null,
    });
  };
  return (
    <form className="wl-form wl-event-form" onSubmit={submit}>
      <div className="wl-field">
        <label className="ca-label wl-label" htmlFor="wl-ev-date">Date</label>
        <input id="wl-ev-date" className="ca-input" type="date" value={f.event_date} max={todayIso()} required
          onChange={set('event_date')} />
      </div>
      <div className="wl-field">
        <label className="ca-label wl-label" htmlFor="wl-ev-type">Type</label>
        <select id="wl-ev-type" className="ca-select" value={f.event_type} onChange={set('event_type')}>
          {(vocab?.event_types || []).map((t) => <option key={t.code} value={t.code}>{t.label}</option>)}
        </select>
      </div>
      <div className="wl-field wide">
        <label className="ca-label wl-label" htmlFor="wl-ev-head">Headline</label>
        <input id="wl-ev-head" className="ca-input" value={f.headline} maxLength={300} required onChange={set('headline')} />
      </div>
      <div className="wl-field wide">
        <label className="ca-label wl-label" htmlFor="wl-ev-src">Source link</label>
        <input id="wl-ev-src" className="ca-input" type="url" value={f.source_url} maxLength={1000} placeholder="https://"
          onChange={set('source_url')} />
      </div>
      <div className="wl-field wide">
        <label className="ca-label wl-label" htmlFor="wl-ev-notes">Notes</label>
        <textarea id="wl-ev-notes" className="ca-input wl-notes" rows={2} value={f.notes} onChange={set('notes')} />
      </div>
      <div className="wl-form-actions">
        <button type="submit" className="ca-btn ca-btn-primary ca-btn-sm" disabled={busy || !f.headline.trim()}>{submitLabel}</button>
        {onCancel && <button type="button" className="ca-btn ca-btn-ghost ca-btn-sm" onClick={onCancel}>Cancel</button>}
      </div>
    </form>
  );
}

function Timeline({ events, vocab, canEdit, onEdit, onDelete, editing, busy, onSaveEdit, onCancelEdit }) {
  if (!events.length) return <p className="wl-empty">No event recorded.</p>;
  return (
    <ol className="wl-timeline">
      {events.map((e) => {
        const href = webHref(e.source_url);
        if (editing === e.id) {
          return (
            <li key={e.id} className="wl-tl-item is-editing">
              <EventForm vocab={vocab} busy={busy} submitLabel="Save"
                initial={{ event_date: e.event_date, event_type: e.event_type, headline: e.headline,
                  source_url: e.source_url || '', notes: e.notes || '' }}
                onSave={(body) => onSaveEdit(e, body)} onCancel={onCancelEdit} />
            </li>
          );
        }
        return (
          <li key={e.id} className="wl-tl-item">
            <div className="wl-tl-head">
              <span className="wl-tl-date">{date(e.event_date)}</span>
              <Chip size="sm" tone={EVENT_TONE[e.event_type] || 'neutral'}>{e.type_label}</Chip>
            </div>
            <p className="wl-tl-headline">{e.headline}</p>
            {e.notes && <p className="wl-tl-notes">{e.notes}</p>}
            <div className="wl-tl-foot">
              {href ? <a href={href} target="_blank" rel="noopener noreferrer">{hostOf(href)}</a>
                : e.source_url ? <span className="wl-muted">{e.source_url}</span> : null}
              {e.created_by && <span className="wl-muted">Recorded by {e.created_by.name}</span>}
              {canEdit && (
                <span className="wl-tl-tools">
                  <button type="button" className="ca-btn-link" onClick={() => onEdit(e.id)}>Edit</button>
                  <button type="button" className="ca-btn-link wl-remove" onClick={() => onDelete(e)}>Delete</button>
                </span>
              )}
            </div>
          </li>
        );
      })}
    </ol>
  );
}

function Details({ company, vocab, teamId, canEdit, onSaved }) {
  const { addToast } = useToast();
  const [open, setOpen] = useState(false);
  const [f, setF] = useState(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { setOpen(false); }, [company.id]);
  const start = () => {
    setF({ name: company.name, kind: company.kind, website: company.website || '', notes: company.notes || '' });
    setOpen(true);
  };
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.value }));
  const save = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      const body = { kind: f.kind, website: f.website.trim() || null, notes: f.notes.trim() || null };
      if (!company.producer_id) body.name = f.name;
      const { data } = await api.patch(`/api/watchlist/${company.id}`, body, { params: { team_id: teamId } });
      setOpen(false);
      onSaved(data);
    } catch (err) {
      addToast(formatApiError(err) || 'Could not save.', 'error');
    } finally {
      setBusy(false);
    }
  };
  if (!canEdit) return null;
  if (!open) return <button type="button" className="ca-btn ca-btn-ghost ca-btn-sm" onClick={start}>Edit details</button>;
  return (
    <form className="wl-form wl-details-form" onSubmit={save}>
      {!company.producer_id && (
        <div className="wl-field wide">
          <label className="ca-label wl-label" htmlFor="wl-d-name">Company name</label>
          <input id="wl-d-name" className="ca-input" value={f.name} maxLength={200} required onChange={set('name')} />
        </div>
      )}
      <div className="wl-field">
        <label className="ca-label wl-label" htmlFor="wl-d-kind">Kind</label>
        <select id="wl-d-kind" className="ca-select" value={f.kind} onChange={set('kind')}>
          {(vocab?.kinds || []).map((k) => <option key={k.code} value={k.code}>{k.label}</option>)}
        </select>
      </div>
      <div className="wl-field">
        <label className="ca-label wl-label" htmlFor="wl-d-site">Website</label>
        <input id="wl-d-site" className="ca-input" type="url" value={f.website} maxLength={500} placeholder="https://"
          onChange={set('website')} />
      </div>
      <div className="wl-field wide">
        <label className="ca-label wl-label" htmlFor="wl-d-notes">Notes</label>
        <textarea id="wl-d-notes" className="ca-input wl-notes" rows={2} value={f.notes} onChange={set('notes')} />
      </div>
      <div className="wl-form-actions">
        <button type="submit" className="ca-btn ca-btn-primary ca-btn-sm" disabled={busy}>Save</button>
        <button type="button" className="ca-btn ca-btn-ghost ca-btn-sm" onClick={() => setOpen(false)}>Cancel</button>
      </div>
    </form>
  );
}

export default function CompanyPanel({ companyId, teamId, vocab, canEdit, onClose, onChanged }) {
  const { addToast } = useToast();
  const [c, setC] = useState(null);
  const [error, setError] = useState(null);
  const [recording, setRecording] = useState(false);
  const [editing, setEditing] = useState(null);
  const [busy, setBusy] = useState(false);
  const closeRef = useRef(null);

  const load = useCallback(() => {
    let live = true;
    setError(null);
    api.get(`/api/watchlist/${companyId}`, { params: { team_id: teamId } })
      .then(({ data }) => { if (live) setC(data); })
      .catch((err) => { if (live) setError(err); });
    return () => { live = false; };
  }, [companyId, teamId]);

  useEffect(() => {
    setC(null);
    setRecording(false);
    setEditing(null);
    return load();
  }, [load]);

  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const changed = () => { load(); onChanged(); };

  const record = async (body) => {
    setBusy(true);
    try {
      await api.post(`/api/watchlist/${companyId}/events`, body, { params: { team_id: teamId } });
      setRecording(false);
      changed();
    } catch (err) {
      addToast(formatApiError(err) || 'Could not record the event.', 'error');
    } finally {
      setBusy(false);
    }
  };

  const saveEdit = async (e, body) => {
    setBusy(true);
    try {
      await api.patch(`/api/watchlist/${companyId}/events/${e.id}`, body, { params: { team_id: teamId } });
      setEditing(null);
      changed();
    } catch (err) {
      addToast(formatApiError(err) || 'Could not save the event.', 'error');
    } finally {
      setBusy(false);
    }
  };

  const remove = async (e) => {
    if (!window.confirm(`Delete the event “${e.headline}”?`)) return;
    try {
      await api.delete(`/api/watchlist/${companyId}/events/${e.id}`, { params: { team_id: teamId } });
      changed();
    } catch (err) {
      addToast(formatApiError(err) || 'Could not delete the event.', 'error');
    }
  };

  const unfollow = async () => {
    const n = c.events.length;
    const extra = n ? ` Its ${plural(n, 'recorded event')} will be deleted.` : '';
    if (!window.confirm(`Stop following ${c.name}?${extra}`)) return;
    try {
      await api.delete(`/api/watchlist/${companyId}`, { params: { team_id: teamId } });
      onChanged();
      onClose();
    } catch (err) {
      addToast(formatApiError(err) || 'Could not stop following.', 'error');
    }
  };

  const site = c && webHref(c.website);

  return (
    <div className="wl-drawer-wrap">
      <button type="button" className="wl-drawer-scrim" aria-label="Close" tabIndex={-1} onClick={onClose} />
      <aside className="wl-drawer" role="dialog" aria-modal="true" aria-labelledby="wl-drawer-title">
        <div className="wl-drawer-top">
          <span className="wl-eyebrow">{c ? labelOf(vocab?.kinds, c.kind) : 'Company'}</span>
          <button ref={closeRef} type="button" className="ca-btn ca-btn-ghost ca-btn-sm" onClick={onClose}>Close</button>
        </div>
        {error && !c && <ErrorState error={error} onRetry={load} title="Could not load this company" />}
        {!c && !error && <LoadingPanel lines={5} />}
        {c && (
          <div className="wl-drawer-body">
            <h2 id="wl-drawer-title" className="wl-drawer-title">{c.name}</h2>
            <p className="wl-links">
              {c.producer_id && <Link to={supplierHref(c.producer_id)}>Library page</Link>}
              {site && <a href={site} target="_blank" rel="noopener noreferrer">{hostOf(site)}</a>}
              {(c.suppliers || []).map((s) => (
                <Link key={s.id} to={`/suppliers/${s.id}`}>Supplier: {s.name}</Link>
              ))}
            </p>
            {c.notes && <p className="wl-co-notes">{c.notes}</p>}

            {(c.products || []).length > 0 && (
              <section className="wl-sub">
                <h3 className="wl-h3">Products it makes that the team buys</h3>
                <ul className="wl-products">
                  {c.products.map((p) => (
                    <li key={p.pid}>
                      <Link to={productHref(p.pid)}>{p.name}</Link>
                      <span className="wl-muted">
                        {p.team_products.map((t) => t.name).join(', ')}
                        {p.distributor_only ? ' · distributor' : ''}
                      </span>
                    </li>
                  ))}
                </ul>
              </section>
            )}

            <section className="wl-sub">
              <div className="wl-sub-head">
                <h3 className="wl-h3">Events</h3>
                {canEdit && !recording && (
                  <button type="button" className="ca-btn ca-btn-primary ca-btn-sm" onClick={() => { setRecording(true); setEditing(null); }}>
                    Record an event
                  </button>
                )}
              </div>
              {recording && (
                <div className="wl-record">
                  <EventForm vocab={vocab} busy={busy} submitLabel="Record" initial={BLANK_EVENT()}
                    onSave={record} onCancel={() => setRecording(false)} />
                </div>
              )}
              <Timeline events={c.events} vocab={vocab} canEdit={canEdit} editing={editing} busy={busy}
                onEdit={(id) => { setEditing(id); setRecording(false); }} onDelete={remove}
                onSaveEdit={saveEdit} onCancelEdit={() => setEditing(null)} />
            </section>

            {c.radar_signals.length > 0 && (
              <section className="wl-sub">
                <h3 className="wl-h3">Radar signals on the team supplier</h3>
                <ol className="wl-timeline">
                  {c.radar_signals.map((s) => {
                    const href = webHref(s.source_url);
                    return (
                      <li key={s.id} className="wl-tl-item is-radar">
                        <div className="wl-tl-head">
                          <span className="wl-tl-date">{date(s.event_date)}</span>
                          <span className="wl-tag">{s.source_label}</span>
                          <Chip size="sm" variant="outline">{s.type_label}</Chip>
                        </div>
                        <p className="wl-tl-headline">{s.headline}</p>
                        <div className="wl-tl-foot">
                          {s.supplier && <span className="wl-muted">{s.supplier.name}</span>}
                          {href && <a href={href} target="_blank" rel="noopener noreferrer">{hostOf(href)}</a>}
                        </div>
                      </li>
                    );
                  })}
                </ol>
              </section>
            )}

            {canEdit && (
              <section className="wl-sub wl-manage">
                <Details company={c} vocab={vocab} teamId={teamId} canEdit={canEdit}
                  onSaved={(data) => { setC((prev) => ({ ...prev, ...data })); onChanged(); }} />
                <button type="button" className="ca-btn ca-btn-danger ca-btn-sm" onClick={unfollow}>Stop following</button>
              </section>
            )}
          </div>
        )}
      </aside>
    </div>
  );
}
