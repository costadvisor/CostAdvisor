import { Link } from 'react-router-dom';
import { fmtMoney } from '../../utils/currency';
import { perUnit, signedPct, negState } from './phUtils';
import { splitMakers } from './LibraryStrip';

/* "Other suppliers of this product": the team's other lines for the same
 * product with what each charges, then the Library makers serving the
 * line's region that are not our suppliers yet. The full list, with "Add as
 * supplier", is the Options row's "Alternative producers". */
export default function OtherSuppliers({ home, libData }) {
  const rows = home.siblings || [];
  const { couldSupply } = splitMakers(home, libData);
  const libRegion = libData?.market?.region;
  const a = home.answer || {};
  const ccy = home.currency;
  const unit = home.unit;

  return (
    <section className="ph-panel" aria-labelledby="ph-others-title">
      <div className="ph-panel-head">
        <div>
          <div className="ph-panel-kicker">Leverage</div>
          <h2 className="ph-panel-title" id="ph-others-title">Other suppliers of this product</h2>
          <div className="ph-panel-sub">Prices paid to other suppliers for {home.product_name}.</div>
        </div>
      </div>
      <div className="ph-rows">
        <div className="ph-row this">
          <div>
            <div className="ph-row-title">{home.supplier_name || 'This supplier'} <span className="ph-tag">this line</span></div>
            <div className="ph-row-sub">{home.destination_country ? `to ${home.destination_country} · ` : ''}{a.paid_label ? `paid in ${a.paid_label}` : 'no price yet'}{a.gap_pct != null ? ` · ${signedPct(a.gap_pct)} vs should-cost` : ''}</div>
          </div>
          <div className="ph-row-right">
            {a.paid != null
              ? <div className="ph-row-price" style={{ color: 'var(--accent4)' }}>{perUnit(a.paid, ccy, unit)}</div>
              : <Link className="ph-small" to={`/cost-models/${home.cost_model_id}/pricing`}>Add prices paid</Link>}
          </div>
        </div>
        {rows.map((r) => {
          const diff = r.paid != null && a.paid != null && r.currency === ccy ? r.paid - a.paid : null;
          const st = negState(r.negotiation_state);
          return (
            <div className="ph-row" key={r.cost_model_id}>
              <div>
                <div className="ph-row-title">
                  <Link to={`/portfolio/${r.cost_model_id}`}>{r.supplier_name || 'No supplier'}</Link>
                  {st.key !== 'none' && <span className="ph-tag">{st.short}</span>}
                </div>
                <div className="ph-row-sub">
                  {r.destination_country ? `to ${r.destination_country} · ` : ''}
                  {r.paid_label ? `paid in ${r.paid_label}` : 'no price yet'}
                  {r.gap_pct != null ? ` · ${signedPct(r.gap_pct)} vs should-cost` : ''}
                </div>
              </div>
              <div className="ph-row-right">
                {r.paid != null
                  ? <div className="ph-row-price">{perUnit(r.paid, r.currency, unit)}</div>
                  : <div className="ph-small ph-muted">no price yet</div>}
                {diff != null && Math.abs(diff) >= 0.5 && (
                  <div className={`ph-small ${diff < 0 ? 'ph-down' : 'ph-up'}`}>
                    {fmtMoney(Math.abs(diff), ccy, { scale: a.paid })} {diff < 0 ? 'less' : 'more'} than {home.supplier_name || 'this line'}
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>
      {rows.length === 0 && (
        <div className="ph-muted ph-small" style={{ marginTop: 10 }}>
          {home.supplier_name || 'This supplier'} is the only supplier of this product.
        </div>
      )}
      {couldSupply.length > 0 && (
        <>
          <div className="ph-panel-kicker" style={{ marginTop: 18 }}>Could also supply · Library</div>
          <div className="ph-rows">
            {couldSupply.slice(0, 4).map((s) => {
              const prod = (s.producers || [])[0];
              return (
                <div className="ph-row" key={s.name}>
                  <div>
                    <div className="ph-row-title">
                      {prod ? <Link to={`/intelligence/suppliers/${encodeURIComponent(prod.producer_id)}`}>{s.name}</Link> : s.name}
                      <span className="ph-tag">could supply</span>
                    </div>
                    <div className="ph-row-sub">{s.evidence?.label}{s.hq ? ` · headquartered in ${s.hq}` : ''}{libRegion ? ` · serves ${libRegion}` : ''}</div>
                  </div>
                  <div className="ph-row-right ph-small ph-muted">no price yet</div>
                </div>
              );
            })}
          </div>
        </>
      )}
    </section>
  );
}
