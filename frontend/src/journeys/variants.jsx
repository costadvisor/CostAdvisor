/* Design variants (local journeys build): where the right design is unclear,
 * a screen ships two or three versions and this switch picks one. The owner
 * flips between them in the running app to compare, then signs one off.
 *
 *   const v = useVariant('home-buyer', ['a', 'b'], { title: 'Buyer home', a: 'Inbox', b: 'Board' });
 *
 * The choice lives in localStorage (per browser) and can be forced with a
 * query string, e.g. ?v.home-buyer=b — handy for screenshots. The dock, a
 * small button in the top bar, lists the variant areas on the current screen.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';

const KEY = (area) => `ca_variant_${area}`;
const VariantCtx = createContext(null);

function readStored(area) {
  try { return localStorage.getItem(KEY(area)); } catch { return null; }
}

export function VariantProvider({ children }) {
  const [areas, setAreas] = useState({}); // area -> { options, labels, count }
  const [tick, setTick] = useState(0);
  const register = useCallback((area, options, labels) => {
    setAreas((prev) => ({ ...prev, [area]: { options, labels, count: (prev[area]?.count || 0) + 1 } }));
    return () => setAreas((prev) => {
      const cur = prev[area];
      if (!cur) return prev;
      if (cur.count <= 1) { const { [area]: _gone, ...rest } = prev; return rest; }
      return { ...prev, [area]: { ...cur, count: cur.count - 1 } };
    });
  }, []);
  const choose = useCallback((area, value) => {
    try { localStorage.setItem(KEY(area), value); } catch { /* private mode */ }
    setTick((n) => n + 1);
  }, []);
  const value = useMemo(() => ({ areas, register, choose, tick }), [areas, register, choose, tick]);
  return <VariantCtx.Provider value={value}>{children}</VariantCtx.Provider>;
}

export function useVariant(area, options, labels = {}) {
  const ctx = useContext(VariantCtx);
  const { search } = useLocation();
  const key = options.join('|');
  useEffect(() => ctx?.register(area, options, labels), [ctx?.register, area, key]); // eslint-disable-line react-hooks/exhaustive-deps
  const forced = new URLSearchParams(search).get(`v.${area}`);
  const stored = readStored(area);
  void ctx?.tick; // re-render when a variant is chosen
  const pick = [forced, stored].find((x) => x && options.includes(x));
  return pick || options[0];
}

/* The dock: a small round button in the top bar, beside the theme switch
 * (components/nav/JourneyNav). It used to float in the bottom-right corner,
 * where it covered footers, toasts and cards on a phone; in the bar it never
 * covers the page. Its panel drops down from the bar. */
export function VariantDock() {
  const ctx = useContext(VariantCtx);
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  const entries = Object.entries(ctx?.areas || {});
  const shown = entries.length > 0;

  useEffect(() => {
    if (!open) return undefined;
    const down = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); };
    const key = (e) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', down);
    document.addEventListener('keydown', key);
    return () => { document.removeEventListener('mousedown', down); document.removeEventListener('keydown', key); };
  }, [open]);

  if (!shown) return null;
  const label = `Design versions · ${entries.length}`;
  return (
    <div className={`jv-dock ${open ? 'open' : ''}`} ref={ref}>
      {open && (
        <div className="jv-dock-panel" role="dialog" aria-label="Design versions">
          <p className="jv-dock-note"><b className="jv-dock-title">Design versions.</b> This screen comes in more than one design. Switch to compare. Your pick is remembered in this browser.</p>
          {entries.map(([area, { options, labels }]) => {
            const current = readStored(area) || options[0];
            return (
              <div key={area} className="jv-dock-row">
                <div className="jv-dock-area">{labels.title || area}</div>
                <div className="jv-dock-opts">
                  {options.map((o) => (
                    <button key={o} type="button" className={`jv-chip ${o === current ? 'on' : ''}`}
                      onClick={() => ctx.choose(area, o)}>
                      {labels[o] || o.toUpperCase()}
                    </button>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      )}
      <button type="button" className="jv-dock-btn" onClick={() => setOpen((o) => !o)}
        aria-expanded={open} aria-label={label} title={label}>
        <span className="jv-dock-icon" aria-hidden>◐</span>
        <span className="jv-dock-count" aria-hidden>{entries.length}</span>
      </button>
    </div>
  );
}
