/* A small type-ahead for the guided starts: debounced search, arrow keys,
 * Enter to pick. The list sits under the input (not floating) so a first-run
 * screen never hides its own next button behind a popover.
 *
 *   <TypeAhead id label placeholder search={async q => items} itemView={it => ({ key, name, sub, side })}
 *              onPick={it => …} suggestions={[…]} suggestionsTitle footer={q => node} /> */
import { useEffect, useRef, useState } from 'react';

export default function TypeAhead({
  id, label, placeholder, search, itemView, onPick, autoFocus = false,
  suggestions = null, suggestionsTitle = null, footer = null, minChars = 2, emptyText,
}) {
  const [q, setQ] = useState('');
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(false);
  const [cursor, setCursor] = useState(0);
  const seq = useRef(0);

  useEffect(() => {
    const term = q.trim();
    if (term.length < minChars) { setItems([]); setLoading(false); return undefined; }
    const n = ++seq.current;
    setLoading(true);
    const t = setTimeout(async () => {
      try {
        const res = await search(term);
        if (n === seq.current) { setItems(res || []); setCursor(0); }
      } catch {
        if (n === seq.current) setItems([]);
      } finally {
        if (n === seq.current) setLoading(false);
      }
    }, 220);
    return () => clearTimeout(t);
  }, [q]); // eslint-disable-line react-hooks/exhaustive-deps

  const typed = q.trim().length >= minChars;
  const shown = typed ? items : (suggestions || []);
  const pick = (it) => { onPick(it); setQ(''); setItems([]); };

  const onKey = (e) => {
    if (!shown.length) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); setCursor((c) => Math.min(c + 1, shown.length - 1)); }
    if (e.key === 'ArrowUp') { e.preventDefault(); setCursor((c) => Math.max(c - 1, 0)); }
    if (e.key === 'Enter') { e.preventDefault(); pick(shown[cursor]); }
  };

  return (
    <div className="jo-ta">
      {label && <label className="jo-label" htmlFor={id} style={{ display: 'block', marginBottom: 7 }}>{label}</label>}
      <input id={id} className="ca-input" value={q} placeholder={placeholder} autoComplete="off"
        autoFocus={autoFocus} onChange={(e) => setQ(e.target.value)} onKeyDown={onKey}
        role="combobox" aria-expanded={shown.length > 0} aria-controls={`${id}-list`} />
      {(shown.length > 0 || (typed && !loading) || (footer && typed)) && (
        <ul className="jo-ta-list" id={`${id}-list`} role="listbox">
          {!typed && suggestionsTitle && shown.length > 0 && <li className="jo-group-title" style={{ margin: '4px 8px 6px' }}>{suggestionsTitle}</li>}
          {shown.map((it, i) => {
            const v = itemView(it);
            return (
              <li key={v.key} role="option" aria-selected={i === cursor}>
                <button type="button" className={`jo-ta-opt ${i === cursor ? 'on' : ''}`} onMouseEnter={() => setCursor(i)} onClick={() => pick(it)}>
                  <span className="jo-ta-main">
                    <span className="jo-ta-name">{v.name}</span>
                    {v.sub && <span className="jo-ta-sub">{v.sub}</span>}
                  </span>
                  {v.side && <span className="jo-ta-side">{v.side}</span>}
                </button>
              </li>
            );
          })}
          {typed && !loading && items.length === 0 && <li className="jo-ta-empty">{emptyText || `Nothing matches “${q.trim()}”.`}</li>}
          {typed && footer && <li>{footer(q.trim(), () => { setQ(''); setItems([]); })}</li>}
        </ul>
      )}
      {typed && loading && <div className="jo-hint">Searching…</div>}
    </div>
  );
}
