import { useState } from 'react';
import api, { formatApiError } from '../api';

/* One quarter's price paid and volume bought, per line, editable in place.
 * Used by the supplier page's "Prices paid by quarter".
 *   products: [{ cost_model_id, product_name, product_reference, region, currency, unit, price, volume }]
 *   canEditPrice / canEditVolume: the caller's rights (prices.edit, volumes.edit);
 *   a field the role can't change stays read-only, and with neither there is
 *   nothing to edit. */
export default function QuarterPriceList({
  year, quarter, products, onDataChanged, canEditPrice = true, canEditVolume = true,
}) {
  const [edits, setEdits] = useState({});
  const [saving, setSaving] = useState(false);
  // A refused save (e.g. a price of zero) used to go to the console only.
  const [error, setError] = useState(null);
  const canEdit = canEditPrice || canEditVolume;

  const isEditing = (cmId) => cmId in edits;

  const startEdit = (p) => {
    setEdits(prev => ({
      ...prev,
      [p.cost_model_id]: {
        price: p.price != null ? String(p.price) : '',
        volume: p.volume != null ? String(p.volume) : '',
      },
    }));
  };

  const cancelEdit = (cmId) => {
    setEdits(prev => { const next = { ...prev }; delete next[cmId]; return next; });
  };

  const updateEdit = (cmId, field, value) => {
    setEdits(prev => ({ ...prev, [cmId]: { ...prev[cmId], [field]: value } }));
  };

  const callsFor = (cmId, e) => {
    const calls = [];
    if (canEditPrice && e.price !== '') {
      calls.push(api.put(`/api/prices/${cmId}/${year}/${quarter}`, {
        year, quarter, price: parseFloat(e.price),
      }));
    }
    if (canEditVolume && e.volume !== '') {
      calls.push(api.put(`/api/volumes/${cmId}/${year}/${quarter}`, {
        year, quarter, volume: parseFloat(e.volume),
      }));
    }
    return calls;
  };

  const saveOne = async (cmId) => {
    const e = edits[cmId];
    if (!e) return;
    setSaving(true);
    setError(null);
    try {
      await Promise.all(callsFor(cmId, e));
      cancelEdit(cmId);
      onDataChanged?.();
    } catch (err) {
      setError(formatApiError(err));
    } finally {
      setSaving(false);
    }
  };

  const saveAll = async () => {
    setSaving(true);
    setError(null);
    try {
      await Promise.all(Object.entries(edits).flatMap(([cmId, e]) => callsFor(cmId, e)));
      setEdits({});
      onDataChanged?.();
    } catch (err) {
      setError(formatApiError(err));
    } finally {
      setSaving(false);
    }
  };

  const editAll = () => {
    const all = {};
    products.forEach(p => {
      all[p.cost_model_id] = {
        price: p.price != null ? String(p.price) : '',
        volume: p.volume != null ? String(p.volume) : '',
      };
    });
    setEdits(all);
  };

  const handleKeyDown = (e, cmId) => {
    if (e.key === 'Enter') saveOne(cmId);
    if (e.key === 'Escape') cancelEdit(cmId);
  };

  const hasEdits = Object.keys(edits).length > 0;
  const allEditing = Object.keys(edits).length === products.length;
  const inputStyle = { fontSize: 11, padding: '3px 6px', width: 90 };

  return (
    <div style={{ padding: '8px 0' }}>
      {canEdit && (
        <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: 6, gap: 6 }}>
          {!allEditing && (
            <button type="button" className="ca-btn ca-btn-ghost ca-btn-sm" onClick={editAll}>Edit every line</button>
          )}
          {hasEdits && (
            <>
              <button type="button" className="ca-btn ca-btn-primary ca-btn-sm" onClick={saveAll} disabled={saving}>
                {saving ? 'Saving…' : 'Save all'}
              </button>
              <button type="button" className="ca-btn ca-btn-ghost ca-btn-sm" onClick={() => setEdits({})}>Cancel</button>
            </>
          )}
        </div>
      )}
      {error && (
        <div role="alert" style={{ fontSize: 12, color: 'var(--accent2)', marginBottom: 6 }}>Couldn't save: {error}</div>
      )}
      <table className="ca-table" style={{ fontSize: 12 }}>
        <caption className="ca-sr-only">Prices and volumes for Q{quarter} {year}</caption>
        <thead>
          <tr>
            <th scope="col">Product</th>
            <th scope="col">Reference</th>
            <th scope="col">Delivered to</th>
            <th scope="col">Price paid</th>
            <th scope="col">Volume bought</th>
            {canEdit && <th scope="col" className="center" style={{ width: 120 }}><span className="ca-sr-only">Actions</span></th>}
          </tr>
        </thead>
        <tbody>
          {products.map(p => {
            const editing = isEditing(p.cost_model_id);
            const e = edits[p.cost_model_id];
            return (
              <tr key={p.cost_model_id}>
                <td style={{ fontWeight: 500, fontSize: 11 }}>{p.product_name}</td>
                <td style={{ color: 'var(--text-secondary)', fontSize: 11 }}>{p.product_reference || '—'}</td>
                <td style={{ color: 'var(--muted)', fontSize: 11 }}>{p.region}</td>
                <td>
                  {editing && canEditPrice ? (
                    <input className="ca-input" style={inputStyle} value={e.price} inputMode="decimal"
                      aria-label={`Price paid for ${p.product_name}, in ${p.currency}${p.unit ? ` per ${p.unit}` : ''}`}
                      onChange={ev => updateEdit(p.cost_model_id, 'price', ev.target.value)}
                      onKeyDown={ev => handleKeyDown(ev, p.cost_model_id)}
                      placeholder={`${p.currency}${p.unit ? `/${p.unit}` : ''}`} autoFocus />
                  ) : (
                    <span style={{ fontSize: 11 }}>
                      {p.price != null ? `${p.price.toLocaleString()} ${p.currency}` : '—'}
                    </span>
                  )}
                </td>
                <td>
                  {editing && canEditVolume ? (
                    <input className="ca-input" style={inputStyle} value={e.volume} inputMode="decimal"
                      aria-label={`Volume bought of ${p.product_name}${p.unit ? `, in ${p.unit}` : ''}`}
                      onChange={ev => updateEdit(p.cost_model_id, 'volume', ev.target.value)}
                      onKeyDown={ev => handleKeyDown(ev, p.cost_model_id)}
                      placeholder={p.unit || 'Volume'} />
                  ) : (
                    <span style={{ fontSize: 11 }}>
                      {p.volume != null ? `${p.volume.toLocaleString()}${p.unit ? ` ${p.unit}` : ''}` : '—'}
                    </span>
                  )}
                </td>
                {canEdit && (
                  <td className="center">
                    {editing ? (
                      <>
                        <button type="button" className="ca-btn ca-btn-ghost ca-btn-sm" onClick={() => saveOne(p.cost_model_id)}
                          disabled={saving}>{saving ? '…' : 'Save'}</button>
                        <button type="button" className="ca-btn ca-btn-ghost ca-btn-sm" style={{ marginLeft: 4 }}
                          onClick={() => cancelEdit(p.cost_model_id)}>Cancel</button>
                      </>
                    ) : (
                      <button type="button" className="ca-btn ca-btn-ghost ca-btn-sm" onClick={() => startEdit(p)}>Edit</button>
                    )}
                  </td>
                )}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
