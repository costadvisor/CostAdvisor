import { Link } from 'react-router-dom';
import { GapCell, OutcomeLine, PerYear } from '../../components/lists/ProductsTable';
import LineActions from '../../components/lists/LineActions';
import StatusPill from '../../components/lists/StatusPill';
import { fmtCompact, fmtPrice, productHomeHref } from '../../components/lists/listMeta';
import { producersHref } from '../../components/product/nextStep';
import { PER_YEAR_LABEL, PER_YEAR_NOTE, SPEND_LABEL, SPEND_NOTE } from '../../utils/currency';

const EVIDENCE_TONE = { verified: 'good', weak: 'warn' };

/* What we buy from this supplier: one row per line (cost model). Each opens
 * the product page; "Alternative producers" opens the Library producers of
 * the product, preset to the line's region (restore round R-FLOW). "Library
 * says" only speaks when the supplier is linked to its Library producer (the
 * server leaves it empty otherwise). */
export default function LinesTable({ supplier: s }) {
  return (
    <div className="sp-card jl-table-scroll sp-scroll">
      <table className="jl-table">
        <caption className="ca-sr-only">What we buy from {s.name}</caption>
        <thead>
          <tr>
            <th scope="col">Product</th>
            <th scope="col" title="Whether the Library lists this producer as a maker of this chemical">Library says</th>
            <th scope="col" className="r">Should-cost now</th>
            <th scope="col" className="r">Last price paid</th>
            <th scope="col" className="r">Gap</th>
            <th scope="col" className="r" title={PER_YEAR_NOTE}>{PER_YEAR_LABEL}</th>
            <th scope="col" className="r" title={SPEND_NOTE}>{SPEND_LABEL}</th>
            <th scope="col">Status</th>
            <th scope="col"><span className="ca-sr-only">Next step</span></th>
          </tr>
        </thead>
        <tbody>
          {s.lines.map((ln) => (
            <tr key={ln.cost_model_id} className={`jl-line-row${ln.status === 'above' ? ' is-above' : ''}`}>
              <td>
                <Link className="sp-prod" to={productHomeHref(ln.cost_model_id)}>{ln.product_name}</Link>
                <span className="sp-dest">{[ln.destination && `→ ${ln.destination}`, ln.incoterm].filter(Boolean).join(' · ')}</span>
                {ln.library_pid && (
                  <Link className="sp-alt" to={producersHref(ln.library_pid, ln.region)}>Alternative producers</Link>
                )}
              </td>
              <td>
                {!s.producer ? <span className="jl-evi" title="Link the supplier to its Library producer to see this">—</span>
                  : ln.maker_evidence ? <span className={`jl-evi ${EVIDENCE_TONE[ln.maker_evidence.code] || ''}`}>{ln.maker_evidence.label}</span>
                    : <span className="jl-evi">Not listed as a maker</span>}
              </td>
              <td className="r jl-num">
                {ln.should_cost == null ? <span className="jl-muted">—</span> : (
                  <>{fmtPrice(ln.should_cost, ln.currency, ln.unit)}<span className="jl-sub">{ln.should_cost_period}</span></>
                )}
              </td>
              <td className="r jl-num">
                {ln.last_price == null ? <span className="jl-muted">none yet</span> : (
                  <>{fmtPrice(ln.last_price, ln.currency, ln.unit)}<span className="jl-sub">{ln.last_price_period}</span></>
                )}
              </td>
              <td className="r jl-num"><GapCell ln={ln} /></td>
              <td className="r jl-num"><PerYear ln={ln} /></td>
              <td className="r jl-num">{ln.spend_per_year != null ? fmtCompact(ln.spend_per_year, ln.currency) : <span className="jl-muted">—</span>}</td>
              <td><StatusPill status={ln.status} negotiation={ln.negotiation_state} /><OutcomeLine ln={ln} /></td>
              <td className="r"><LineActions line={ln} compact /></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
