import { useState, useEffect, useMemo } from 'react';
import { Link } from 'react-router-dom';
import api, { formatApiError } from '../api';
import { useAuth } from '../AuthContext';
import { useConfirm, useAlert } from '../components/ConfirmDialog';
import ProductFormModal from '../components/ProductFormModal';
import exportCsv from '../utils/exportCsv';
import { libraryProductHref, productHomeHref } from '../components/lists/listMeta';
import '../styles/j-lists.css';

/* Product records — the record-keeping view (journeys build, Nov 2026):
 * names, formulas, units, families and catalogue links. Prices, gaps and the
 * next step live on Portfolio; each record links to its product home(s)
 * (one per supply line) and its Library page. */
const UNPUBLISHED_LINE = 'Product line not yet published';

export default function Products() {
  const { activeTeamId } = useAuth();
  const confirm = useConfirm();
  const showAlert = useAlert();
  const [products, setProducts] = useState([]);
  const [templates, setTemplates] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);
  const [showForm, setShowForm] = useState(false);
  const [editing, setEditing] = useState(null);
  // product_id → { lines, library_pid } from the working list. Optional: a
  // role without costing access still keeps its records, just no links.
  const [links, setLinks] = useState(null);
  const [canEdit, setCanEdit] = useState(true);

  // A failed load must not fall through to "No products yet". The catalogue
  // recipes (~2 MB) only feed the form, so they load on their own: their
  // failure used to blank the product list too.
  const fetchData = () => {
    if (!activeTeamId) return;
    setLoading(true);
    api.get('/api/products', { params: { team_id: activeTeamId } })
      .then(({ data }) => { setProducts(data); setLoadError(null); })
      .catch(err => setLoadError(formatApiError(err)))
      .finally(() => setLoading(false));
    api.get('/api/formulas/', { params: { team_id: activeTeamId } })
      .then(({ data }) => setTemplates(data))
      .catch(() => setTemplates([]));
    api.get('/api/products/working-list', { params: { team_id: activeTeamId } })
      .then(({ data }) => {
        setLinks(Object.fromEntries(data.products.map(p => [p.product_id, p])));
        setCanEdit(data.can_edit_products !== false);
      })
      .catch(() => setLinks({}));
  };

  useEffect(fetchData, [activeTeamId]);

  const resetForm = () => {
    setEditing(null); setShowForm(false);
  };

  // `editing` now holds the full product (ProductFormModal prefills from it
  // directly) rather than just its id.
  const startEdit = (p) => {
    setEditing(p);
    setShowForm(true);
  };

  const handleDelete = async (id) => {
    const ok = await confirm({
      title: 'Delete this product?',
      message: 'This will also delete all associated cost models.',
      confirmLabel: 'Delete',
      danger: true,
    });
    if (!ok) return;
    try {
      await api.delete(`/api/products/${id}`);
      fetchData();
    } catch (err) {
      showAlert({ title: 'Error', message: formatApiError(err) });
    }
  };

  // The product's place in the supply taxonomy comes resolved on ProductOut:
  // its catalogue product's line, else its cost model's, else a custom line.
  // A family with no line means the line is not published yet.
  const lineLabel = (p) => p.product_line?.name || (p.family ? UNPUBLISHED_LINE : null);
  const sorted = useMemo(() => [...products].sort((a, b) => a.name.localeCompare(b.name)), [products]);

  return (
    <div className="ca-page ca-fade-in">
      <div className="jl-head">
        <div className="jl-head-title">
          <h1 className="ca-h1" style={{ margin: 0 }}>Product records</h1>
        </div>
        <div className="jl-head-actions">
          {products.length > 0 && (
            <button
              className="ca-btn ca-btn-ghost"
              onClick={() => exportCsv('products.csv',
                ['Name', 'Chemical Formula', 'Family', 'Product line', 'Unit', 'Active Content', 'Supply lines', 'Library page'],
                sorted.map(p => [
                  p.name,
                  p.formula || '',
                  p.family?.name || '',
                  lineLabel(p) || '',
                  p.unit,
                  p.active_content != null ? (p.active_content * 100).toFixed(0) + '%' : '',
                  (links?.[p.id]?.lines || []).map(l => [l.supplier_name, l.destination].filter(Boolean).join(' → ')).join('; '),
                  links?.[p.id]?.library_pid ? `${window.location.origin}${libraryProductHref(links[p.id].library_pid)}` : '',
                ])
              )}
            >
              Export CSV
            </button>
          )}
          {canEdit && (
            <button className="ca-btn ca-btn-primary" onClick={() => { setEditing(null); setShowForm(true); }}>
              + Add product
            </button>
          )}
        </div>
      </div>
      <p className="jl-lede">
        Product master data: name, chemical formula, unit and catalogue formula. Prices and savings potential
        are on <Link to="/portfolio" className="jl-lib-link">Portfolio</Link>.
      </p>

      <ProductFormModal
        isOpen={showForm}
        editing={editing}
        templates={templates}
        activeTeamId={activeTeamId}
        onClose={resetForm}
        onSaved={() => { resetForm(); fetchData(); }}
      />

      {loading ? (
        <div style={{ padding: 20, color: 'var(--muted)' }}>Loading...</div>
      ) : loadError ? (
        <div className="ca-card" style={{ textAlign: 'center', padding: 32 }}>
          <div style={{ color: 'var(--accent2)', fontSize: 12, marginBottom: 14 }}>Couldn't load your products — {loadError}</div>
          <button className="ca-btn ca-btn-ghost ca-btn-sm" onClick={fetchData}>Try again</button>
        </div>
      ) : products.length === 0 ? (
        <div className="ca-card jl-empty">
          <div className="jl-empty-title">No products yet</div>
          <div className="jl-empty-text">Add a product you buy, or find it in the Library and track it from there.</div>
          <div style={{ display: 'flex', gap: 8, justifyContent: 'center', flexWrap: 'wrap' }}>
            {canEdit && <button className="ca-btn ca-btn-primary" onClick={() => { setEditing(null); setShowForm(true); }}>+ Add product</button>}
            <Link className="ca-btn ca-btn-ghost" to="/intelligence/products">Find it in the Library</Link>
          </div>
        </div>
      ) : (
        <div className="ca-card">
          <table className="ca-table">
            <thead>
              <tr>
                <th style={{ minWidth: 190 }}>Name</th>
                <th>Formula</th>
                <th style={{ minWidth: 200 }}>Family and product line</th>
                <th>Catalogue recipe</th>
                <th className="center">Unit</th>
                <th className="center">Active content</th>
                <th style={{ minWidth: 230 }}>Product homes</th>
                <th className="center"><span className="ca-sr-only">Edit or delete</span></th>
              </tr>
            </thead>
            <tbody>
              {sorted.map(p => (
                <tr key={p.id}>
                  <td style={{ fontWeight: 600 }}>{p.name}</td>
                  <td style={{ color: 'var(--muted)', fontFamily: "'JetBrains Mono', monospace" }}>{p.formula || '\u2014'}</td>
                  <td>
                    {p.family?.name
                      ? <span className="ca-tag" style={{ whiteSpace: 'nowrap' }}>{p.family.name}</span>
                      : <span style={{ color: 'var(--muted)' }}>{'\u2014'}</span>
                    }
                    {lineLabel(p) && (
                      <div style={{ color: p.product_line ? 'var(--text-secondary)' : 'var(--muted)', fontSize: 10.5, marginTop: 5, lineHeight: 1.4 }}>
                        {lineLabel(p)}
                      </div>
                    )}
                  </td>
                  <td>
                    {links?.[p.id]?.library_pid ? (
                      <Link className="jl-lib-link" to={libraryProductHref(links[p.id].library_pid)}
                        title={links[p.id].library_name ? `Library page: ${links[p.id].library_name}` : 'Library page'}
                        style={{ whiteSpace: 'nowrap' }}>
                        {p.formula_template_code || links[p.id].library_pid} · Library page ↗
                      </Link>
                    ) : p.formula_template_id ? (
                      <span title={p.formula_template_name || ''} style={{
                        fontFamily: "'JetBrains Mono', monospace", fontSize: 10,
                        color: 'var(--text-secondary)', background: 'var(--surface2)',
                        padding: '2px 7px', borderRadius: 4, whiteSpace: 'nowrap',
                      }}>
                        {p.formula_template_code || p.formula_template_name || 'linked'}
                      </span>
                    ) : <span style={{ color: 'var(--muted)', fontSize: 11 }}>not linked</span>}
                  </td>
                  <td className="center">{p.unit}</td>
                  <td className="center">{p.active_content ? `${(p.active_content * 100).toFixed(0)}%` : '\u2014'}</td>
                  <td>
                    {links === null ? <span style={{ color: 'var(--muted)', fontSize: 11 }}>…</span>
                      : links[p.id]?.lines?.length ? (
                        <span className="jl-covers">
                          {links[p.id].lines.map(l => (
                            <Link key={l.cost_model_id} className="jl-cover" to={productHomeHref(l.cost_model_id)}
                              title={`Open the product home for ${p.name} from ${l.supplier_name || 'no supplier'}`}>
                              {l.supplier_name || 'No supplier'}{l.destination && <small>→ {l.destination}</small>}
                            </Link>
                          ))}
                        </span>
                      ) : links[p.id] ? (
                        <Link className="jl-lib-link" to="/cost-models/new" state={{ productId: p.id }}>Build its cost model →</Link>
                      ) : <span style={{ color: 'var(--muted)', fontSize: 11 }}>{'\u2014'}</span>}
                  </td>
                  <td className="center">
                    {canEdit && (
                      <div style={{ display: 'flex', gap: 4, justifyContent: 'center' }}>
                        <button className="ca-btn ca-btn-ghost ca-btn-sm" onClick={() => startEdit(p)}>Edit</button>
                        <button className="ca-btn ca-btn-ghost ca-btn-sm" style={{ color: 'var(--accent2)' }}
                          onClick={() => handleDelete(p.id)}>Delete</button>
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
