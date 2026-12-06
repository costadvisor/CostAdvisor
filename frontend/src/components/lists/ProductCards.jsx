import { Link } from 'react-router-dom';
import LineActions from './LineActions';
import Sparkline from './Sparkline';
import StatusPill from './StatusPill';
import { GapCell, OutcomeLine, PerYear, ProductHead, RowLinks, gapScale } from './ProductsTable';
import { fmtPrice, productHomeHref } from './listMeta';
import { PER_YEAR_LABEL } from '../../utils/currency';

/* Portfolio's Cards layout (staging's Dashboard Cards view): one card per
 * product, each supplier line with a trend of price paid against should-cost
 * over its last priced quarters. */

const TONE = { above: 'red', watch: 'amber', agreed: 'blue', on_target: 'green', below: 'blue' };

export default function ProductCards({ products, onBuild, historyLoading }) {
  const max = gapScale(products);
  return (
    <div className="jl-cards">
      {products.map((p) => (
        <article key={p.product_id} className={`jl-card${p.worst_status === 'above' ? ' is-above' : ''}`}>
          <ProductHead p={p} onBuild={() => onBuild(p)} />
          {p.lines.length === 0 && (
            <p className="jl-card-empty">No cost model yet, so no should-cost.</p>
          )}
          {p.lines.map((ln) => (
            <div key={ln.cost_model_id} className="jl-card-line">
              <div className="jl-card-line-top">
                <Link to={productHomeHref(ln.cost_model_id)} className="jl-line-sup">{ln.supplier_name || 'No supplier'}</Link>
                {ln.destination && <span className="jl-line-dest">→ {ln.destination}</span>}
                <StatusPill status={ln.status} negotiation={ln.negotiation_state} />
                <span className="jl-card-pill"><LineActions line={ln} /><RowLinks ln={ln} /></span>
              </div>
              <OutcomeLine ln={ln} />
              <div className="jl-card-line-mid">
                <div className="jl-card-spark">
                  {ln.history ? (
                    <Sparkline history={ln.history} currency={ln.currency} tone={TONE[ln.status] || 'grey'} />
                  ) : (
                    <span className="jl-spark-none">{historyLoading ? 'Loading trend…' : 'No trend'}</span>
                  )}
                  <span className="jl-spark-key"><i className="k-price" /> paid <i className="k-sc" /> should-cost</span>
                </div>
                <dl className="jl-card-nums">
                  <div><dt>Paid</dt><dd>{ln.last_price == null ? '—' : fmtPrice(ln.last_price, ln.currency, ln.unit)}</dd></div>
                  <div><dt>Should-cost</dt><dd className="jl-sc">{ln.should_cost == null ? '—' : fmtPrice(ln.should_cost, ln.currency, ln.unit)}</dd></div>
                  <div><dt>Gap</dt><dd><GapCell ln={ln} max={max} /></dd></div>
                  <div><dt>{PER_YEAR_LABEL}</dt><dd><PerYear ln={ln} /></dd></div>
                </dl>
              </div>
            </div>
          ))}
        </article>
      ))}
    </div>
  );
}
