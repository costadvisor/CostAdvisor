/* The requirement's fields, shared by the new-request page and the request
 * page's Requirement section: title, product, grade, quantity and unit,
 * Incoterm, destination, needed-by, the private target, notes.
 *
 * `form` holds the inputs as strings; `toCreateBody` and `toPatchBody` turn
 * them into the API's body (numbers parsed, an emptied field sent as null on
 * an update, unchanged fields left out). */
import { Link } from 'react-router-dom';
import { perUnit } from '../../utils/format';

export const FIELDS = ['title', 'product_id', 'grade', 'quantity', 'quantity_unit', 'incoterm', 'destination',
  'needed_by', 'target_price', 'target_currency', 'notes'];
const NUMBERS = new Set(['quantity', 'target_price']);
const UPPER = new Set(['incoterm', 'target_currency']);

const str = (v) => (v === null || v === undefined ? '' : String(v));

/* A request (or a prefill) as form strings. */
export function toForm(src = {}) {
  const f = {};
  FIELDS.forEach((k) => { f[k] = str(src[k]); });
  return f;
}

function clean(k, v) {
  const t = String(v ?? '').trim();
  if (!t) return null;
  if (NUMBERS.has(k)) {
    const n = Number(t.replace(',', '.'));
    return Number.isFinite(n) ? n : NaN;
  }
  return UPPER.has(k) ? t.toUpperCase() : t;
}

/* A field the form can't send, or null. */
export function formProblem(form) {
  for (const k of NUMBERS) {
    const v = clean(k, form[k]);
    if (v !== null && (Number.isNaN(v) || v <= 0)) {
      return k === 'quantity' ? 'The quantity must be a number above zero.' : 'The target must be a number above zero.';
    }
  }
  const cur = clean('target_currency', form.target_currency);
  if (cur && !/^[A-Z]{3}$/.test(cur)) return 'A currency is a three-letter code, such as EUR.';
  return null;
}

export function toCreateBody(form) {
  const out = {};
  FIELDS.forEach((k) => {
    const v = clean(k, form[k]);
    if (v !== null) out[k] = v;
  });
  return out;
}

export function toPatchBody(form, initial) {
  const out = {};
  FIELDS.forEach((k) => {
    const v = clean(k, form[k]);
    const was = clean(k, initial[k]);
    if (v !== was) out[k] = v;
  });
  return out;
}

function Field({ label, hint, children, wide = false, id }) {
  return (
    <div className={`rq-field${wide ? ' wide' : ''}`}>
      <label className="ca-label rq-label" htmlFor={id}>{label}</label>
      {children}
      {hint && <div className="rq-hint">{hint}</div>}
    </div>
  );
}

/* The should-cost line the target came from. */
export function TargetSource({ prefill }) {
  const src = prefill?.target_source;
  if (!src) {
    if (prefill?.costing_visible && prefill?.has_cost_model === false) {
      return <>No cost model for this product{prefill.region ? ` in ${prefill.region}` : ''}: no should-cost to set as target.</>;
    }
    return null;
  }
  return (
    <>
      Should-cost {src.period} · {perUnit(prefill.target_price, prefill.target_currency, prefill.target_unit)}
      {' · '}{[src.supplier_name, src.region].filter(Boolean).join(', ')} line
      {' · '}<Link to={`/portfolio/${encodeURIComponent(src.cost_model_id)}`}>Cost model</Link>
    </>
  );
}

export default function RequirementFields({ form, onChange, vocab, teamProducts = [], prefill = null, idPrefix = 'sr' }) {
  const set = (k) => (e) => onChange({ ...form, [k]: e.target.value });
  const id = (k) => `${idPrefix}-${k}`;
  return (
    <div className="rq-fields">
      <Field label="Title" id={id('title')} wide>
        <input id={id('title')} className="ca-input" value={form.title} onChange={set('title')} maxLength={200}
          placeholder={prefill?.product_name || 'What is being sourced'} />
      </Field>
      {teamProducts.length > 0 && (
        <Field label="Team product" id={id('product_id')}>
          <select id={id('product_id')} className="ca-select" value={form.product_id} onChange={set('product_id')}>
            <option value="">None</option>
            {teamProducts.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </Field>
      )}
      <Field label="Grade" id={id('grade')}>
        <input id={id('grade')} className="ca-input" value={form.grade} onChange={set('grade')} maxLength={200}
          placeholder="e.g. 40% solution, technical" />
      </Field>
      <Field label="Quantity" id={id('quantity')}>
        <div className="rq-pair">
          <input id={id('quantity')} className="ca-input" inputMode="decimal" value={form.quantity}
            onChange={set('quantity')} placeholder="per year" />
          <input className="ca-input rq-unit" aria-label="Quantity unit" value={form.quantity_unit}
            onChange={set('quantity_unit')} maxLength={10} placeholder="t" />
        </div>
      </Field>
      <Field label="Incoterm" id={id('incoterm')}>
        <select id={id('incoterm')} className="ca-select" value={form.incoterm} onChange={set('incoterm')}>
          <option value="">Not set</option>
          {(vocab?.incoterms || []).map((c) => <option key={c} value={c}>{c}</option>)}
          {form.incoterm && !(vocab?.incoterms || []).includes(form.incoterm) && (
            <option value={form.incoterm}>{form.incoterm}</option>
          )}
        </select>
      </Field>
      <Field label="Destination (named place)" id={id('destination')}>
        <input id={id('destination')} className="ca-input" value={form.destination} onChange={set('destination')}
          maxLength={128} placeholder="Site or port, e.g. Rotterdam" />
      </Field>
      <Field label="Needed by" id={id('needed_by')}>
        <input id={id('needed_by')} type="date" className="ca-input" value={form.needed_by} onChange={set('needed_by')} />
      </Field>
      <Field label="Target (should-cost, private)" id={id('target_price')}
        hint={prefill ? <TargetSource prefill={prefill} /> : 'Seen by the team only, never by suppliers.'}>
        <div className="rq-pair">
          <input id={id('target_price')} className="ca-input" inputMode="decimal" value={form.target_price}
            onChange={set('target_price')} placeholder="per unit" />
          <input className="ca-input rq-unit" aria-label="Target currency" value={form.target_currency}
            onChange={set('target_currency')} maxLength={3} placeholder="EUR" />
        </div>
      </Field>
      <Field label="Notes" id={id('notes')} wide>
        <textarea id={id('notes')} className="ca-input rq-notes" value={form.notes} onChange={set('notes')} rows={3}
          placeholder="Specification, packaging, documents needed" />
      </Field>
    </div>
  );
}
