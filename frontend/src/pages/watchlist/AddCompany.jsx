/* /watchlist › Follow a company: a Library producer (the Library's own
 * producer search, GET /api/intel/suppliers?q=) or a company by name (a
 * startup, a peer). POST /api/watchlist. */
import { useEffect, useState } from 'react';
import api, { formatApiError } from '../../api';
import { useToast } from '../../components/Toast';
import { supplierHref } from '../../components/intel';
import { plural } from '../../utils/format';
import { labelOf } from './watchlistUtil';

const SEARCH_MIN = 2;
const SEARCH_LIMIT = 8;
// The kinds offered for a company added by name, most likely first.
const NAME_KINDS = ['startup', 'competitor', 'producer', 'other'];

function ProducerSearch({ teamId, followedProducers, onAdded }) {
  const { addToast } = useToast();
  const [q, setQ] = useState('');
  const [found, setFound] = useState(null);
  const [busy, setBusy] = useState(null);

  useEffect(() => {
    const term = q.trim();
    if (term.length < SEARCH_MIN) { setFound(null); return undefined; }
    let live = true;
    const t = setTimeout(() => {
      api.get('/api/intel/suppliers', { params: { q: term, limit: SEARCH_LIMIT } })
        .then(({ data }) => { if (live) setFound(data.items || []); })
        .catch(() => { if (live) setFound([]); });
    }, 250);
    return () => { live = false; clearTimeout(t); };
  }, [q]);

  const follow = async (p) => {
    setBusy(p.id);
    try {
      const { data } = await api.post('/api/watchlist', { producer_id: p.id }, { params: { team_id: teamId } });
      onAdded(data);
    } catch (err) {
      addToast(formatApiError(err) || 'Could not follow this producer.', 'error');
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="wl-add-body">
      <label className="ca-label wl-label" htmlFor="wl-search">Library producer</label>
      <input id="wl-search" className="ca-input wl-search" type="search" value={q} autoComplete="off"
        placeholder="Search producers by name" onChange={(e) => setQ(e.target.value)} />
      {found && (found.length ? (
        <ul className="wl-found">
          {found.map((p) => {
            const on = followedProducers.has(p.id);
            return (
              <li key={p.id} className="wl-found-item">
                <span className="wl-found-who">
                  <a href={supplierHref(p.id)} target="_blank" rel="noopener noreferrer" className="wl-found-name">{p.name}</a>
                  <span className="wl-muted">{[p.hq, plural(p.product_count, 'product')].filter(Boolean).join(' · ')}</span>
                </span>
                {on ? <span className="wl-tag">Following</span> : (
                  <button type="button" className="ca-btn ca-btn-primary ca-btn-sm" disabled={busy === p.id}
                    onClick={() => follow(p)}>Follow</button>
                )}
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="wl-empty">No Library producer is named like “{q.trim()}”. Add it by name instead.</p>
      ))}
    </div>
  );
}

function ByName({ teamId, vocab, onAdded }) {
  const { addToast } = useToast();
  const [form, setForm] = useState({ name: '', kind: 'startup', website: '', notes: '' });
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));

  const submit = async (e) => {
    e.preventDefault();
    if (!form.name.trim()) return;
    setBusy(true);
    try {
      const body = { name: form.name, kind: form.kind };
      if (form.website.trim()) body.website = form.website.trim();
      if (form.notes.trim()) body.notes = form.notes.trim();
      const { data } = await api.post('/api/watchlist', body, { params: { team_id: teamId } });
      setForm({ name: '', kind: form.kind, website: '', notes: '' });
      onAdded(data);
    } catch (err) {
      addToast(formatApiError(err) || 'Could not add this company.', 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="wl-add-body wl-form" onSubmit={submit}>
      <div className="wl-field wide">
        <label className="ca-label wl-label" htmlFor="wl-name">Company name</label>
        <input id="wl-name" className="ca-input" value={form.name} maxLength={200} required onChange={set('name')} />
      </div>
      <div className="wl-field">
        <label className="ca-label wl-label" htmlFor="wl-kind">Kind</label>
        <select id="wl-kind" className="ca-select" value={form.kind} onChange={set('kind')}>
          {NAME_KINDS.map((k) => <option key={k} value={k}>{labelOf(vocab?.kinds, k)}</option>)}
        </select>
      </div>
      <div className="wl-field">
        <label className="ca-label wl-label" htmlFor="wl-site">Website</label>
        <input id="wl-site" className="ca-input" type="url" value={form.website} maxLength={500}
          placeholder="https://" onChange={set('website')} />
      </div>
      <div className="wl-field wide">
        <label className="ca-label wl-label" htmlFor="wl-notes">Notes</label>
        <textarea id="wl-notes" className="ca-input wl-notes" rows={2} value={form.notes} onChange={set('notes')} />
      </div>
      <div className="wl-form-actions">
        <button type="submit" className="ca-btn ca-btn-primary ca-btn-sm" disabled={busy || !form.name.trim()}>Add</button>
      </div>
    </form>
  );
}

export default function AddCompany({ teamId, vocab, followedProducers, onAdded, onClose }) {
  const [mode, setMode] = useState('library');
  return (
    <section className="wl-add" aria-labelledby="wl-add-h">
      <header className="wl-add-head">
        <h2 id="wl-add-h" className="wl-h2">Follow a company</h2>
        <div className="wl-seg" role="tablist" aria-label="How to add">
          {[['library', 'Library producer'], ['name', 'By name']].map(([k, label]) => (
            <button key={k} type="button" role="tab" aria-selected={mode === k}
              className={`wl-seg-btn${mode === k ? ' is-on' : ''}`} onClick={() => setMode(k)}>{label}</button>
          ))}
        </div>
        <button type="button" className="ca-btn ca-btn-ghost ca-btn-sm wl-add-close" onClick={onClose}>Close</button>
      </header>
      {mode === 'library'
        ? <ProducerSearch teamId={teamId} followedProducers={followedProducers} onAdded={onAdded} />
        : <ByName teamId={teamId} vocab={vocab} onAdded={onAdded} />}
    </section>
  );
}
