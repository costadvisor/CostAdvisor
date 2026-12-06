import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import api, { formatApiError } from '../../api';
import { useConfirm } from '../../components/ConfirmDialog';
import { libraryProducerHref } from '../../components/lists/listMeta';

const CONF_LABEL = { high: 'Strong match', medium: 'Likely match', low: 'Possible match' };

export function Confidence({ level }) {
  if (!level) return null;
  return <span className={`sp-conf sp-conf-${level}`}>{CONF_LABEL[level] || level}</span>;
}

function producerFacts(p) {
  return [
    p.hq && `HQ ${p.hq}`,
    p.product_count > 0 ? `${p.product_count} Library product${p.product_count === 1 ? '' : 's'}` : 'no counted products in the Library yet',
  ].filter(Boolean).join(' · ');
}

/* Pick the producer by hand: the matcher's candidates for the supplier's
 * name first, then a search of the Library by any name. */
function Picker({ supplierId, onPick, busy }) {
  const [q, setQ] = useState('');
  const [res, setRes] = useState(null);
  const [error, setError] = useState(null);

  useEffect(() => {
    const ctrl = new AbortController();
    const t = setTimeout(() => {
      api.get(`/api/suppliers/${supplierId}/producer-match`, { params: q.trim() ? { q: q.trim() } : {}, signal: ctrl.signal })
        .then(({ data }) => { setRes(data); setError(null); })
        .catch((err) => { if (!ctrl.signal.aborted) setError(formatApiError(err)); });
    }, q ? 300 : 0);
    return () => { clearTimeout(t); ctrl.abort(); };
  }, [supplierId, q]);

  const cands = res?.candidates || [];
  return (
    <div className="sp-picker">
      <label className="ca-label" htmlFor="sp-psearch">Find the producer in the Library</label>
      <input id="sp-psearch" className="ca-input sp-picker-search" type="search" value={q}
        placeholder="Type another name, e.g. its group name" onChange={(e) => setQ(e.target.value)} />
      {error && <p className="sp-picker-note sp-late" role="alert">{error}</p>}
      {res && (
        <p className="sp-picker-note">
          {q.trim() ? `Producers named like “${res.query}”.` : `Closest to “${res.supplier_name}”.`}
          {res.note ? ` ${res.note}` : ''}
        </p>
      )}
      {cands.length > 0 && (
        <ul className="sp-cands">
          {cands.map((c) => (
            <li key={c.producer_id}>
              <div>
                <span className="sp-link-name">{c.name}</span><Confidence level={c.confidence} />
                <div className="sp-cand-sub">{producerFacts(c)}{c.reason ? ` · ${c.reason}` : ''}</div>
              </div>
              <span className="sp-link-actions">
                <Link className="ca-btn ca-btn-ghost ca-btn-sm" to={libraryProducerHref(c.producer_id)}>See it ↗</Link>
                <button type="button" className="ca-btn ca-btn-primary ca-btn-sm" disabled={busy} onClick={() => onPick(c)}>
                  This is the one
                </button>
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/* Which catalogue producer this supplier is: linked (stored), suggested (a
 * strong name match not stored yet) or not linked. Owners and admins
 * confirm, change or clear it; everyone else reads it. */
export default function ProducerLink({ supplier: s, rights, onChanged }) {
  const confirm = useConfirm();
  const [picking, setPicking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const state = s.producer_link?.state || (s.producer ? 'linked' : 'none');
  const suggestion = s.producer_link?.suggestion;
  const canLink = !!rights?.link;

  const save = (producerId) => {
    setBusy(true);
    setError(null);
    return api.put(`/api/suppliers/${s.id}/producer`, { producer_id: producerId })
      .then(() => { setPicking(false); onChanged?.(); })
      .catch((err) => setError(formatApiError(err)))
      .finally(() => setBusy(false));
  };

  const unlink = async () => {
    const ok = await confirm({
      title: `Unlink ${s.name} from ${s.producer.name}?`,
      message: 'The supplier page stops showing its Library profile until it is linked again. Prices and contracts are not touched.',
      confirmLabel: 'Unlink',
    });
    if (ok) save(null);
  };

  let body;
  if (state === 'linked') {
    body = (
      <div className="sp-link-state">
        <div>
          <div>{s.name} is <Link className="sp-link-name" to={libraryProducerHref(s.producer.id)}>{s.producer.name}</Link> in the Library.</div>
          <div className="sp-link-why">
            {s.producer.in_library === false
              ? 'That producer no longer has a Library page. Pick it again below.'
              : producerFacts(s.producer)}
          </div>
        </div>
        {canLink && (
          <span className="sp-link-actions">
            <button type="button" className="ca-btn ca-btn-ghost ca-btn-sm" onClick={() => setPicking((v) => !v)} aria-expanded={picking}>
              {picking ? 'Cancel' : 'Change'}
            </button>
            <button type="button" className="ca-btn ca-btn-ghost ca-btn-sm sp-danger" onClick={unlink} disabled={busy}>Unlink</button>
          </span>
        )}
      </div>
    );
  } else if (state === 'suggested' && suggestion) {
    body = (
      <div className="sp-link-state">
        <div>
          <div>
            Probably <Link className="sp-link-name" to={libraryProducerHref(suggestion.producer_id)}>{suggestion.name}</Link> in the Library
            <Confidence level={suggestion.confidence} />
          </div>
          <div className="sp-link-why">{suggestion.reason} {producerFacts(suggestion)}.</div>
          {!canLink && <div className="sp-link-why">Not confirmed yet: an owner or admin can confirm it.</div>}
        </div>
        {canLink && (
          <span className="sp-link-actions">
            <button type="button" className="ca-btn ca-btn-primary ca-btn-sm" disabled={busy} onClick={() => save(suggestion.producer_id)}>
              {busy ? 'Linking…' : 'Yes, link it'}
            </button>
            <button type="button" className="ca-btn ca-btn-ghost ca-btn-sm" onClick={() => setPicking((v) => !v)} aria-expanded={picking}>
              {picking ? 'Cancel' : 'Pick another'}
            </button>
          </span>
        )}
      </div>
    );
  } else {
    body = (
      <div className="sp-link-state">
        <div>
          <div><b>{s.name}</b> is not linked to a Library producer yet.</div>
          <div className="sp-link-why">
            A link shows what else they make, where their plants are, and whether the Library lists them as a maker of what we buy.
            {!canLink && ' An owner or admin can link it.'}
          </div>
        </div>
        {canLink && !picking && (
          <button type="button" className="ca-btn ca-btn-primary ca-btn-sm" onClick={() => setPicking(true)}>Find it in the Library</button>
        )}
      </div>
    );
  }

  return (
    <div className="sp-card sp-card-pad">
      {body}
      {error && <p className="sp-picker-note sp-late" role="alert">{error}</p>}
      {canLink && picking && (
        <Picker supplierId={s.id} busy={busy} onPick={(c) => save(c.producer_id)} />
      )}
    </div>
  );
}
