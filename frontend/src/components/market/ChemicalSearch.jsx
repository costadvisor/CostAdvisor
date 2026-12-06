import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import api from '../../api';
import { fmt, productsHref } from '../intel';
import { ARROW, chemicalHref, liftOurs, moveTone } from './marketUtil';

/* "Look up a chemical": a type-ahead over the whole catalogue
 * (GET /api/intel/products?q=, every listed chemical, verified or not, most
 * relevant first). Within a relevance tier the chemicals the team buys come
 * first, so Enter on "ferric chloride" opens the grade we buy. Arrow keys
 * move, Enter opens the first (or highlighted) row; each result says if the
 * team already buys it. Results open on "What drives its cost" (step 2). */

const MAX = 8;
// Fetched a little deeper than shown, so a chemical we buy just below the
// first eight can still be lifted within its tier.
const FETCH = 24;

function useSearch(q) {
  const [state, setState] = useState({ q: '', items: [], total: 0, loading: false });
  useEffect(() => {
    const term = q.trim();
    if (term.length < 2) { setState({ q: term, items: [], total: 0, loading: false }); return undefined; }
    let alive = true;
    setState((s) => ({ ...s, loading: true }));
    const t = setTimeout(() => {
      api.get('/api/intel/products', { params: { q: term, limit: FETCH } })
        .then(({ data }) => { if (alive) setState({ q: term, items: data.items || [], total: data.total || 0, loading: false }); })
        .catch(() => { if (alive) setState({ q: term, items: [], total: 0, loading: false }); });
    }, 180);
    return () => { alive = false; clearTimeout(t); };
  }, [q]);
  return state;
}

function ResultRow({ item, ours, active, id, onHover }) {
  const tone = moveTone(item.trend_pct, 2);
  const where = [item.family?.name, item.line?.name].filter(Boolean).join(' › ');
  return (
    <li role="option" id={id} aria-selected={active} className={`jm-sr-row${active ? ' on' : ''}`} onMouseEnter={onHover}>
      <Link to={chemicalHref(item.pid)} className="jm-sr-link">
        <span className="jm-sr-main">
          <span className="jm-sr-name">{item.name}</span>
          <span className="jm-sr-where">{where || item.pid}</span>
        </span>
        <span className="jm-sr-side">
          {ours && <span className="jm-buy-badge" title="In this team's Portfolio">In Portfolio</span>}
          {item.current_index != null && (
            <span className={`jm-sr-idx jm-${tone}`} title={`Cost index in ${item.sparkline_region}, base 100 = Jan 2023`}>
              {item.sparkline_region} {fmt.index(item.current_index)} <span aria-hidden>{ARROW[tone]}</span>
            </span>
          )}
          <span className="jm-sr-open" aria-hidden>Open</span>
        </span>
      </Link>
    </li>
  );
}

export default function ChemicalSearch({ ourPids = {}, size = 'lg', autoFocus = false, placeholder, examples = [] }) {
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const [cursor, setCursor] = useState(0);
  const { items: found, total, loading, q: searched } = useSearch(q);
  const items = useMemo(() => liftOurs(found, searched, ourPids).slice(0, MAX), [found, searched, ourPids]);
  const navigate = useNavigate();
  const boxRef = useRef(null);
  const listId = useId();
  const inputId = useId();

  useEffect(() => { setCursor(0); }, [searched]);
  useEffect(() => {
    if (!open) return undefined;
    const onDoc = (e) => { if (boxRef.current && !boxRef.current.contains(e.target)) setOpen(false); };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, [open]);

  // Every status, as the type-ahead searched: the grid's count then matches.
  const allHref = useMemo(() => productsHref({ q: q.trim(), status: 'all' }), [q]);
  const showList = open && q.trim().length >= 2;

  const onKey = (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setOpen(true); setCursor((c) => Math.min(c + 1, Math.max(items.length - 1, 0))); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setCursor((c) => Math.max(c - 1, 0)); }
    else if (e.key === 'Enter') {
      e.preventDefault();
      if (items[cursor]) navigate(chemicalHref(items[cursor].pid));
      else if (q.trim()) navigate(allHref);
    } else if (e.key === 'Escape') setOpen(false);
  };

  return (
    <div className={`jm-search jm-search-${size}`} ref={boxRef}>
      <label htmlFor={inputId} className="jm-sr-label">Product search</label>
      <div className="jm-search-box">
        <span className="jm-search-ico" aria-hidden>⌕</span>
        <input
          id={inputId}
          className="jm-search-input"
          type="search"
          role="combobox"
          aria-expanded={showList}
          aria-controls={listId}
          aria-activedescendant={showList && items[cursor] ? `${listId}-${cursor}` : undefined}
          autoComplete="off"
          autoFocus={autoFocus}
          placeholder={placeholder || 'Name, CAS number or producer, e.g. ferric chloride'}
          value={q}
          onChange={(e) => { setQ(e.target.value); setOpen(true); }}
          onFocus={() => setOpen(true)}
          onKeyDown={onKey}
        />
        {loading && <span className="jm-search-spin" aria-hidden />}
      </div>
      {examples.length > 0 && !q && (
        <div className="jm-search-try">
          <span>Examples</span>
          {examples.map((ex) => (
            <button key={ex} type="button" className="jm-try-chip" onClick={() => { setQ(ex); setOpen(true); }}>{ex}</button>
          ))}
        </div>
      )}
      {showList && (
        <div className="jm-sr-pop">
          <ul id={listId} role="listbox" aria-label="Products" className="jm-sr-list">
            {items.map((it, i) => (
              <ResultRow key={it.pid} id={`${listId}-${i}`} item={it} ours={!!ourPids[it.pid]}
                active={i === cursor} onHover={() => setCursor(i)} />
            ))}
          </ul>
          {!loading && items.length === 0 && searched && (
            <p className="jm-sr-empty">No product matches “{searched}”. Search by name, CAS number or producer.</p>
          )}
          {total > items.length && (
            <Link className="jm-sr-all" to={allHref}>All {fmt.num(total)} matches in Products</Link>
          )}
        </div>
      )}
    </div>
  );
}
