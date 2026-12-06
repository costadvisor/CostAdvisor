import { Link } from 'react-router-dom';
import './costtools.css';

/* The header of one product's cost tools (cost model, Pricing, Evolution,
 * Squeeze): the crumb back to Portfolio and the product page, the title, the
 * page's own actions, and one row of links between the tools. The row replaces
 * the four or five loose buttons each page carried; Evolution and Squeeze are
 * reached only from here, so every tool stays one click away.
 *
 *   <ProductToolsHeader costModelId={id} productName="Ferric chloride 40%"
 *     current="pricing" title="Pricing" subtitle="Kemira · Europe · EUR"
 *     actions={<button …>Export CSV</button>} /> */
export const PRODUCT_TOOLS = [
  { key: 'model', label: 'Cost model', to: (id) => `/cost-models/${id}` },
  { key: 'pricing', label: 'Pricing', to: (id) => `/cost-models/${id}/pricing` },
  { key: 'evolution', label: 'Evolution', to: (id) => `/cost-models/${id}/evolution` },
  { key: 'squeeze', label: 'Squeeze', to: (id) => `/cost-models/${id}/squeeze` },
  { key: 'brief', label: 'Negotiation brief', to: (id) => `/negotiate/${id}` },
];

export default function ProductToolsHeader({ costModelId, productName, current, title, subtitle, actions }) {
  const here = PRODUCT_TOOLS.find((t) => t.key === current);
  return (
    <header className="pt-header">
      <nav aria-label="Breadcrumb" className="pt-crumb">
        <Link to="/portfolio">Portfolio</Link>
        <span aria-hidden>›</span>
        {costModelId
          ? <Link to={`/portfolio/${encodeURIComponent(costModelId)}`}>{productName || 'Product'}</Link>
          : <span>{productName || 'New product'}</span>}
        <span aria-hidden>›</span>
        <span aria-current="page">{here?.label || title}</span>
      </nav>
      <div className="pt-head">
        <div className="pt-head-main">
          <h1 className="ca-h1 pt-title">{title}</h1>
          {subtitle && <p className="ca-subtitle pt-sub">{subtitle}</p>}
        </div>
        {actions && <div className="pt-actions">{actions}</div>}
      </div>
      {costModelId && (
        <nav className="pt-tabs" aria-label="Tools for this product">
          {PRODUCT_TOOLS.map((t) => (t.key === current
            ? <span key={t.key} className="pt-tab is-on" aria-current="page">{t.label}</span>
            : <Link key={t.key} className="pt-tab" to={t.to(costModelId)}>{t.label}</Link>))}
        </nav>
      )}
    </header>
  );
}
