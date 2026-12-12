import { useState, useEffect, useCallback } from 'react';
import api, { formatApiError } from '../api';
import { useToast } from './Toast';

/**
 * The editor queue (Wave 4, SCRUM-216 / NEWS-4), first part, plus the card
 * every news view uses to show an item with its sorted verdict (SCRUM-215).
 *
 * Items that cleared their profile's bar wait here, grouped by family, most
 * relevant first. The editor accepts one (optionally rewording the summary),
 * choosing which products' recent developments it goes into: a dated line with
 * the source link is added as a new version, published once approved in
 * Editorial approvals, and the item goes on the market radar as a signal. Or
 * the editor rejects it with a reason, counted on the family's profile.
 */

const mono = { fontFamily: "'JetBrains Mono', monospace" };

export const EVENT_LABEL = {
  new_plant: 'New plant', capacity_change: 'Capacity change', new_supplier: 'New supplier',
  technology: 'Technology', closure: 'Closure', regulation: 'Regulation', m_and_a: 'M&A', other: 'Other',
};

const STATUS = {
  unsorted: { label: 'Unsorted', color: 'var(--muted)', bg: 'var(--surface2)' },
  to_review: { label: 'To review', color: 'var(--accent4)', bg: 'var(--info-bg)' },
  below_threshold: { label: 'Below threshold', color: 'var(--muted)', bg: 'var(--neutral-bg)' },
  accepted: { label: 'Accepted', color: 'var(--accent)', bg: 'var(--success-bg)' },
  rejected: { label: 'Rejected', color: 'var(--accent2)', bg: 'var(--danger-bg)' },
};

const ORIGIN = { web_search: 'Search', feed: 'Feed', sec: 'SEC' };

function Tag({ children, title }) {
  return <span className="ca-tag" title={title} style={{ color: 'var(--text)', marginRight: 4 }}>{children}</span>;
}

/** One news item: what it is, what sorting decided, and how it is tagged. */
export function NewsItemCard({ item, children }) {
  const s = STATUS[item.status] || STATUS.unsorted;
  const tags = [
    ...item.tagged_lines.map(t => ['line', t.name]),
    ...item.tagged_producers.map(t => ['producer', t.name]),
    ...item.tagged_regions.map(t => ['region', t.name]),
  ];
  return (
    <div className="ca-card" style={{ padding: 12, marginBottom: 8 }}>
      <div style={{ display: 'flex', gap: 8, fontSize: 10, flexWrap: 'wrap', alignItems: 'center', marginBottom: 4 }}>
        <span className="ca-badge" style={{ background: s.bg, color: s.color, fontWeight: 600 }}>{s.label}</span>
        {item.event_type && <span className="ca-badge" style={{ fontWeight: 600 }}>{EVENT_LABEL[item.event_type] || item.event_type}</span>}
        {item.relevance !== null && item.relevance !== undefined && <span style={mono}>relevance {item.relevance.toFixed(2)}</span>}
        <span style={{ color: 'var(--muted)' }}>
          {item.published_date || 'date unknown'} · {item.source || '—'} · {ORIGIN[item.origin] || item.origin}
        </span>
      </div>
      <a href={item.url} target="_blank" rel="noopener noreferrer" style={{ fontSize: 13, fontWeight: 600, color: 'var(--text)' }}>
        {item.headline}
      </a>
      {item.summary && <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 4 }}>{item.summary}</div>}
      {item.sort_reason && (
        <div style={{ fontSize: 11, color: 'var(--muted)', marginTop: 4 }}>Why this score: {item.sort_reason}</div>
      )}
      {(tags.length > 0 || item.unresolved_tags.length > 0) && (
        <div style={{ marginTop: 6, fontSize: 11 }}>
          {tags.map(([kind, name]) => <Tag key={`${kind}:${name}`} title={kind}>{name}</Tag>)}
          {item.unresolved_tags.map(t => (
            <span key={t} className="ca-tag" title="Not found in our data"
              style={{ color: 'var(--accent3)', marginRight: 4 }}>? {t}</span>
          ))}
        </div>
      )}
      {item.status === 'unsorted' && item.sort_error && (
        <div style={{ fontSize: 11, color: 'var(--accent2)', marginTop: 4 }}>
          Not sorted yet ({item.sort_attempts} tries): {item.sort_error}. The next run tries again.
        </div>
      )}
      {item.status === 'rejected' && item.reject_reason && (
        <div style={{ fontSize: 11, color: 'var(--muted)', marginTop: 4 }}>
          Rejected by {item.reviewed_by_name || 'an editor'}: {item.reject_reason.replace(/_/g, ' ')}
          {item.reject_note ? ` — ${item.reject_note}` : ''}
        </div>
      )}
      {item.status === 'accepted' && (
        <div style={{ fontSize: 11, color: 'var(--muted)', marginTop: 4 }}>
          Accepted by {item.reviewed_by_name || 'an editor'}
          {item.report_codes.length > 0
            ? ` · added to the recent developments of ${item.report_codes.length} product${item.report_codes.length > 1 ? 's' : ''} (approve in Editorial approvals to publish)`
            : ' · no report updated'}
          {item.signal_id ? ' · on the market radar' : ''}
        </div>
      )}
      {item.status === 'to_review' && item.proposed_for && item.proposed_for.length > 0 && (
        <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 6 }}>
          Proposed for: {item.proposed_for.join(' · ')} › Recent developments
        </div>
      )}
      {children}
    </div>
  );
}

/** The queue's "change tags": product lines (the family's), producers, regions. */
function TagEditor({ item, onSaved, onCancel }) {
  const { addToast } = useToast();
  const [lines, setLines] = useState(null);          // the family's product lines
  const [regions, setRegions] = useState([]);
  const [lineIds, setLineIds] = useState(item.tagged_lines.map(t => Number(t.id)));
  const [producers, setProducers] = useState(item.tagged_producers);
  const [regionCodes, setRegionCodes] = useState(item.tagged_regions.map(t => t.id));
  const [q, setQ] = useState('');
  const [found, setFound] = useState([]);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.get(`/api/news/profiles/${item.family_id}`).then(({ data }) => setLines(data.product_lines)).catch(() => setLines([]));
    api.get('/api/regions/').then(({ data }) => setRegions(data)).catch(() => {});
  }, [item.family_id]);
  useEffect(() => {
    if (q.trim().length < 2) { setFound([]); return undefined; }
    const t = setTimeout(() => api.get('/api/news/producers', { params: { q } })
      .then(({ data }) => setFound(data.filter(p => !producers.some(x => x.id === p.id)))).catch(() => setFound([])), 250);
    return () => clearTimeout(t);
  }, [q, producers]);

  const save = async () => {
    setBusy(true);
    try {
      await api.put(`/api/news/items/${item.id}/tags`, {
        product_line_ids: lineIds, producer_ids: producers.map(p => p.id), region_codes: regionCodes,
      });
      addToast('Tags updated.', 'success');
      onSaved();
    } catch (e) {
      addToast(formatApiError(e) || 'Could not change the tags.', 'error');
    } finally { setBusy(false); }
  };

  const chip = (label, onRemove) => (
    <span key={label} className="ca-tag" style={{ color: 'var(--text)', display: 'inline-flex', gap: 6, marginRight: 4 }}>
      {label}
      <button type="button" aria-label={`Remove ${label}`} onClick={onRemove}
        style={{ background: 'none', border: 0, color: 'var(--muted)', cursor: 'pointer', padding: 0 }}>×</button>
    </span>
  );

  return (
    <div className="ca-card" style={{ marginTop: 10, padding: 12, fontSize: 12 }}>
      <div style={{ fontWeight: 600, marginBottom: 6 }}>Product lines</div>
      {lines === null && <span style={{ color: 'var(--muted)' }}>Loading…</span>}
      {lines && lines.length === 0 && <span style={{ color: 'var(--muted)' }}>This family has no product lines.</span>}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '2px 14px', marginBottom: 10 }}>
        {(lines || []).map(l => (
          <label key={l.id} style={{ display: 'inline-flex', gap: 5, alignItems: 'center' }}>
            <input type="checkbox" checked={lineIds.includes(l.id)}
              onChange={e => setLineIds(e.target.checked ? [...lineIds, l.id] : lineIds.filter(x => x !== l.id))} />
            {l.name}
          </label>
        ))}
      </div>
      <div style={{ fontWeight: 600, marginBottom: 6 }}>Producers</div>
      <div style={{ marginBottom: 6 }}>{producers.map(p => chip(p.name, () => setProducers(producers.filter(x => x.id !== p.id))))}</div>
      <div style={{ position: 'relative', maxWidth: 360, marginBottom: 10 }}>
        <input className="ca-input" style={{ fontSize: 12 }} placeholder="Add a producer…" value={q} onChange={e => setQ(e.target.value)} />
        {found.length > 0 && (
          <div className="ca-card" style={{ position: 'absolute', zIndex: 5, left: 0, right: 0, padding: 4, maxHeight: 200, overflowY: 'auto' }}>
            {found.map(p => (
              <button key={p.id} type="button" className="ca-btn ca-btn-ghost ca-btn-sm"
                style={{ display: 'block', width: '100%', textAlign: 'left' }}
                onClick={() => { setProducers([...producers, p]); setQ(''); setFound([]); }}>{p.name}</button>
            ))}
          </div>
        )}
      </div>
      <div style={{ fontWeight: 600, marginBottom: 6 }}>Regions</div>
      <div style={{ marginBottom: 6 }}>
        {regionCodes.map(c => chip(regions.find(r => r.code === c)?.name || c, () => setRegionCodes(regionCodes.filter(x => x !== c))))}
      </div>
      <select className="ca-select" style={{ fontSize: 12, width: 'auto', marginBottom: 10 }} value=""
        onChange={e => e.target.value && setRegionCodes([...regionCodes, e.target.value])}>
        <option value="">Add a region…</option>
        {regions.filter(r => !regionCodes.includes(r.code)).map(r => <option key={r.code} value={r.code}>{r.name} ({r.code})</option>)}
      </select>
      {item.unresolved_tags.length > 0 && (
        <div style={{ color: 'var(--muted)', marginBottom: 8 }}>
          Saving clears the names Claude gave that we could not match ({item.unresolved_tags.join(', ')}).
        </div>
      )}
      <div style={{ display: 'flex', gap: 6 }}>
        <button className="ca-btn ca-btn-primary ca-btn-sm" disabled={busy || lines === null} onClick={save}>Save tags</button>
        <button className="ca-btn ca-btn-ghost ca-btn-sm" onClick={onCancel}>Cancel</button>
      </div>
    </div>
  );
}

function Decision({ item, reasons, onDone }) {
  const { addToast } = useToast();
  const [mode, setMode] = useState(null);           // null | 'accept' | 'edit' | 'reject' | 'tags'
  const [summary, setSummary] = useState(item.summary || '');
  const [targets, setTargets] = useState(null);     // [{code, name, suggested}]
  const [chosen, setChosen] = useState([]);
  const [reason, setReason] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);

  const open = (m) => {
    setMode(m);
    if (targets === null) {
      api.get(`/api/news/items/${item.id}/targets`).then(({ data }) => {
        setTargets(data);
        setChosen(data.filter(t => t.suggested).map(t => t.code));
      }).catch(() => setTargets([]));
    }
  };

  const send = async (path, body, msg) => {
    setBusy(true);
    try {
      await api.post(`/api/news/items/${item.id}/${path}`, body);
      addToast(msg, 'success');
      onDone();
    } catch (e) {
      addToast(formatApiError(e) || 'That did not work.', 'error');
    } finally { setBusy(false); }
  };

  const accept = () => send('accept', { products: chosen, ...(mode === 'edit' ? { summary } : {}) },
    chosen.length
      ? `Accepted: added to ${chosen.length} product${chosen.length > 1 ? 's' : ''}' recent developments (awaiting approval) and put on the radar.`
      : 'Accepted and put on the radar (no report updated).');

  return (
    <div style={{ marginTop: 10 }}>
      {mode === 'edit' && (
        <textarea className="ca-input" rows={3} style={{ fontSize: 12, marginBottom: 6 }} maxLength={600}
          value={summary} onChange={e => setSummary(e.target.value)} />
      )}
      {(mode === 'accept' || mode === 'edit') && (
        <div style={{ fontSize: 11, marginBottom: 8 }}>
          <div style={{ color: 'var(--text-secondary)', marginBottom: 4 }}>
            Add to the recent developments of (a dated line with the source link, sent for approval):
          </div>
          {targets === null && <span style={{ color: 'var(--muted)' }}>Loading products…</span>}
          {targets && targets.length === 0 && (
            <span style={{ color: 'var(--muted)' }}>This family has no products yet: only the radar signal will be made.</span>
          )}
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '2px 14px', maxHeight: 140, overflowY: 'auto' }}>
            {(targets || []).map(t => (
              <label key={t.code} style={{ display: 'inline-flex', gap: 5, alignItems: 'center' }}>
                <input type="checkbox" checked={chosen.includes(t.code)}
                  onChange={e => setChosen(e.target.checked ? [...chosen, t.code] : chosen.filter(c => c !== t.code))} />
                {t.name}{t.suggested ? '' : <span style={{ color: 'var(--muted)' }}> (other line)</span>}
              </label>
            ))}
          </div>
          <div style={{ color: 'var(--muted)', marginTop: 4 }}>It also goes on the market radar as a signal.</div>
        </div>
      )}
      {mode === 'reject' && (
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 6 }}>
          <select className="ca-select" style={{ fontSize: 12, width: 'auto' }} value={reason} onChange={e => setReason(e.target.value)}>
            <option value="">Why reject it?</option>
            {reasons.map(r => <option key={r.reason} value={r.reason}>{r.label}</option>)}
          </select>
          <input className="ca-input" style={{ fontSize: 12, flex: 1, minWidth: 200 }} maxLength={1000}
            placeholder="Optional note for the profile owner" value={note} onChange={e => setNote(e.target.value)} />
        </div>
      )}
      {mode === 'tags' && <TagEditor item={item} onSaved={() => { setMode(null); setTargets(null); onDone(); }} onCancel={() => setMode(null)} />}
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        {mode === null && <>
          <button className="ca-btn ca-btn-primary ca-btn-sm" disabled={busy} onClick={() => open('accept')}>Accept</button>
          <button className="ca-btn ca-btn-ghost ca-btn-sm" disabled={busy} onClick={() => open('edit')}>Edit then accept</button>
          <button className="ca-btn ca-btn-danger ca-btn-sm" disabled={busy} onClick={() => setMode('reject')}>Reject</button>
          <button className="ca-btn ca-btn-ghost ca-btn-sm" disabled={busy} onClick={() => setMode('tags')}>Change tags</button>
        </>}
        {(mode === 'accept' || mode === 'edit') && <>
          <button className="ca-btn ca-btn-primary ca-btn-sm" disabled={busy || targets === null || (mode === 'edit' && !summary.trim())}
            onClick={accept}>Confirm accept</button>
          <button className="ca-btn ca-btn-ghost ca-btn-sm" onClick={() => setMode(null)}>Cancel</button>
        </>}
        {mode === 'reject' && <>
          <button className="ca-btn ca-btn-danger ca-btn-sm" disabled={busy || !reason}
            onClick={() => send('reject', { reason, note: note || null }, 'Rejected. The reason is counted on the profile.')}>Reject</button>
          <button className="ca-btn ca-btn-ghost ca-btn-sm" onClick={() => setMode(null)}>Cancel</button>
        </>}
      </div>
    </div>
  );
}

export function QueueView() {
  const [data, setData] = useState(null);
  const [reasons, setReasons] = useState([]);
  const [familyId, setFamilyId] = useState('');
  const [err, setErr] = useState(null);

  const load = useCallback(() => {
    api.get('/api/news/queue', { params: familyId ? { family_id: familyId } : {} })
      .then(({ data: d }) => setData(d))
      .catch(e => setErr(formatApiError(e) || 'Could not load the queue.'));
  }, [familyId]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { api.get('/api/news/reject-reasons').then(({ data: d }) => setReasons(d)).catch(() => {}); }, []);

  if (err) return <div className="ca-card" style={{ color: 'var(--accent2)' }}>{err}</div>;
  if (!data) return <div style={{ fontSize: 12, color: 'var(--muted)' }}>Loading…</div>;

  const total = data.families.reduce((n, f) => n + f.waiting, 0);
  const groups = data.items.reduce((g, i) => { (g[i.family_name] = g[i.family_name] || []).push(i); return g; }, {});
  return (
    <>
      <p style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 0 }}>
        News that cleared its profile&apos;s bar, already sorted and tagged. Accept what belongs in the report,
        reject the rest with a reason — reasons are counted on the family&apos;s profile to tune next month&apos;s search.
      </p>
      <div style={{ display: 'flex', gap: 10, alignItems: 'center', marginBottom: 12, flexWrap: 'wrap' }}>
        <span style={{ fontSize: 12, fontWeight: 600 }}>{total} waiting</span>
        <select className="ca-select" style={{ fontSize: 12, width: 'auto', minWidth: 220 }}
          value={familyId} onChange={e => setFamilyId(e.target.value)}>
          <option value="">Every family</option>
          {data.families.map(f => <option key={f.family_id} value={f.family_id}>{f.family_name} ({f.waiting})</option>)}
        </select>
      </div>
      {data.items.length === 0 && (
        <div className="ca-card" style={{ fontSize: 12, color: 'var(--muted)' }}>
          Nothing waiting. New items arrive after a run sorts them (Runs → Run now, or the monthly run).
        </div>
      )}
      {Object.entries(groups).map(([family, items]) => (
        <div key={family} style={{ marginBottom: 18 }}>
          <div className="ca-h2" style={{ fontSize: 14, margin: '0 0 8px' }}>{family} · {items.length} to review</div>
          {items.map(i => (
            <NewsItemCard key={i.id} item={i}>
              <Decision item={i} reasons={reasons} onDone={load} />
            </NewsItemCard>
          ))}
        </div>
      ))}
    </>
  );
}

/** Why a family's items were rejected: shown on its profile, for tuning. */
export function RejectionSummary({ familyId }) {
  const [stats, setStats] = useState(null);
  useEffect(() => {
    api.get(`/api/news/profiles/${familyId}/rejections`).then(({ data }) => setStats(data)).catch(() => {});
  }, [familyId]);
  if (!stats || stats.reviewed === 0) return null;
  return (
    <div className="ca-card" style={{ fontSize: 11, marginBottom: 12 }}>
      <b>Editor feedback:</b> {stats.reviewed} reviewed, {stats.rejected} rejected
      {stats.reasons.length > 0 && <> — {stats.reasons.map(r => `${r.count} ${r.label.toLowerCase()}`).join(' · ')}</>}.
      {stats.recent_notes.length > 0 && (
        <div style={{ color: 'var(--muted)', marginTop: 4 }}>Recent notes: {stats.recent_notes.join(' · ')}</div>
      )}
      {stats.rejected > 0 && (
        <div style={{ color: 'var(--muted)', marginTop: 4 }}>
          Lots of the same reason? Add an exclusion or a blocked site below, then test again.
        </div>
      )}
    </div>
  );
}
