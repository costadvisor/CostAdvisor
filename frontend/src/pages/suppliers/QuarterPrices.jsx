import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import api, { formatApiError } from '../../api';
import QuarterPriceList from '../../components/QuarterPriceList';
import { fmtMoney } from '../../utils/currency';
import { currentQuarter, qLabel, QUARTER_OPTS } from '../../utils/quarters';

const SHOWN = 8;
const qKey = (y, q) => `${y}-${q}`;

/* Prices paid by quarter (what the old Purchases page held): one row per
 * quarter, newest first, one column per line. "Edit" opens that quarter's
 * prices and volumes for the people allowed to change them. Reads
 * GET /api/suppliers/{id}/purchase-history; saves through the prices and
 * volumes endpoints, so every figure on the page moves with it. */
export default function QuarterPrices({ supplierId, lines, rights, onSaved }) {
  const [models, setModels] = useState(null);
  const [error, setError] = useState(null);
  const [open, setOpen] = useState(null);
  const [showAll, setShowAll] = useState(false);
  const [extra, setExtra] = useState([]);
  const [adding, setAdding] = useState(false);
  const cq = currentQuarter();
  const [newQ, setNewQ] = useState(qKey(cq.year, cq.quarter));
  const canEdit = !!(rights?.prices_edit || rights?.volumes_edit);

  const load = useCallback(() => {
    setError(null);
    return api.get(`/api/suppliers/${supplierId}/purchase-history`)
      .then(({ data }) => setModels(data.models || []))
      .catch((err) => setError(formatApiError(err)));
  }, [supplierId]);
  useEffect(() => { load(); }, [load]);

  const lineById = useMemo(() => Object.fromEntries((lines || []).map((ln) => [ln.cost_model_id, ln])), [lines]);

  const quarters = useMemo(() => {
    if (!models) return [];
    const seen = new Map();
    models.forEach((m) => m.rows.forEach((r) => seen.set(qKey(r.year, r.quarter), { year: r.year, quarter: r.quarter })));
    extra.forEach((x) => { if (!seen.has(qKey(x.year, x.quarter))) seen.set(qKey(x.year, x.quarter), x); });
    return [...seen.values()].sort((a, b) => b.year - a.year || b.quarter - a.quarter);
  }, [models, extra]);

  const cell = (m, y, q) => m.rows.find((r) => r.year === y && r.quarter === q) || null;

  const addQuarter = () => {
    const [y, q] = newQ.split('-').map(Number);
    setExtra((prev) => [...prev, { year: y, quarter: q }]);
    setOpen(qKey(y, q));
    setAdding(false);
  };

  const saved = () => load().then(() => onSaved?.());

  if (error && !models) {
    return <div className="sp-card sp-empty" role="alert">Couldn't load the prices paid: {error}</div>;
  }
  if (!models) return <div className="sp-card sp-empty" role="status">Loading the prices paid…</div>;
  if (models.length === 0) {
    return <div className="sp-card sp-empty">Nothing is bought from this supplier yet, so there are no prices to show.</div>;
  }

  const shown = showAll ? quarters : quarters.slice(0, SHOWN);
  return (
    <div className="sp-card">
      {quarters.length === 0 ? (
        <div className="sp-empty">No price or volume recorded yet. {canEdit ? 'Add a quarter to start.' : ''}</div>
      ) : (
        <div className="jl-table-scroll sp-scroll">
          <table className="jl-table sp-qtable">
            <caption className="ca-sr-only">Price paid and volume bought per quarter, one column per line</caption>
            <thead>
              <tr>
                <th scope="col">Quarter</th>
                {models.map((m) => {
                  const ln = lineById[m.cost_model_id];
                  return (
                    <th key={m.cost_model_id} scope="col" className="r sp-qcol">
                      <span className="sp-qhead-name">{m.product_name}</span>
                      <span className="sp-qhead-sub">{[ln?.destination || m.region, m.currency].filter(Boolean).join(' · ')}</span>
                    </th>
                  );
                })}
                {canEdit && <th scope="col"><span className="ca-sr-only">Edit</span></th>}
              </tr>
            </thead>
            <tbody>
              {shown.map(({ year, quarter }) => {
                const key = qKey(year, quarter);
                const isOpen = open === key;
                return (
                  <Fragment key={key}>
                    <tr>
                      <th scope="row" className="sp-qlabel">{qLabel(year, quarter)}</th>
                      {models.map((m) => {
                        const r = cell(m, year, quarter);
                        return (
                          <td key={m.cost_model_id} className="r jl-num sp-qcell">
                            {r?.price != null ? fmtMoney(r.price, m.currency) : <span className="jl-muted">—</span>}
                            {r?.volume != null && (
                              <span className="sp-qvol">{Number(r.volume).toLocaleString('en-US', { maximumFractionDigits: 1 })} {r.unit || lineById[m.cost_model_id]?.unit || ''}</span>
                            )}
                          </td>
                        );
                      })}
                      {canEdit && (
                        <td className="r">
                          <button type="button" className="ca-btn ca-btn-ghost ca-btn-sm" aria-expanded={isOpen}
                            onClick={() => setOpen(isOpen ? null : key)}>
                            {isOpen ? 'Close' : 'Edit'}
                          </button>
                        </td>
                      )}
                    </tr>
                    {isOpen && (
                      <tr className="sp-qedit">
                        <td colSpan={models.length + 2}>
                          <QuarterPriceList
                            year={year}
                            quarter={quarter}
                            canEditPrice={!!rights?.prices_edit}
                            canEditVolume={!!rights?.volumes_edit}
                            products={models.map((m) => {
                              const r = cell(m, year, quarter);
                              const ln = lineById[m.cost_model_id];
                              return {
                                cost_model_id: m.cost_model_id, product_name: m.product_name,
                                product_reference: m.product_reference, region: ln?.destination || m.region,
                                currency: m.currency, unit: ln?.unit, price: r?.price ?? null, volume: r?.volume ?? null,
                              };
                            })}
                            onDataChanged={saved}
                          />
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <div className="sp-qfoot">
        <span>
          {quarters.length > SHOWN && (
            <button type="button" className="ca-btn ca-btn-ghost ca-btn-sm" onClick={() => setShowAll((v) => !v)} aria-expanded={showAll}>
              {showAll ? `Show the latest ${SHOWN}` : `Show all ${quarters.length} quarters`}
            </button>
          )}
          {!canEdit && ' Prices and volumes are read-only for this role.'}
        </span>
        {canEdit && (adding ? (
          <span className="sp-qadd">
            <label className="ca-sr-only" htmlFor="sp-newq">Quarter to add</label>
            <select id="sp-newq" className="ca-select" value={newQ} onChange={(e) => setNewQ(e.target.value)}>
              {QUARTER_OPTS.map((o) => <option key={o.label} value={qKey(o.year, o.quarter)}>{o.label}</option>)}
            </select>
            <button type="button" className="ca-btn ca-btn-primary ca-btn-sm" onClick={addQuarter}>Add</button>
            <button type="button" className="ca-btn ca-btn-ghost ca-btn-sm" onClick={() => setAdding(false)}>Cancel</button>
          </span>
        ) : (
          <button type="button" className="ca-btn ca-btn-ghost ca-btn-sm" onClick={() => setAdding(true)}>+ Add a quarter</button>
        ))}
      </div>
    </div>
  );
}
