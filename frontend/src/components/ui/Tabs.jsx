import { useRef, useCallback, useEffect } from 'react';
import { useLocation, useSearchParams } from 'react-router-dom';
import cx from './cx';

/* Tabs that live in the URL (?tab=…), as a WAI-ARIA tablist.
 *
 *   const TABS = [{ id: 'answer', label: 'Needs an answer', count: 3 }, { id: 'watch', label: 'Watch' }];
 *   const [view, setView] = useTabParam(TABS.map((t) => t.id), 'answer', 'view');
 *   <Tabs tabs={TABS} value={view} onChange={setView} param="view" idBase="products" />
 *   <TabPanel id="answer" active={view} idBase="products">…</TabPanel>
 *
 * Leave out value/onChange and <Tabs> drives the URL itself; the page reads
 * the active id with useTabParam (both read the same search param).
 * variant: 'line' (underlined, default) | 'pills' (a segmented switch for views).
 * slots: extra class names (list, tab, count, panel) for the older Tabs. */

export function useTabParam(ids, defaultId, param = 'tab') {
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const fallback = defaultId ?? ids[0];
  const raw = params.get(param);
  const active = raw && ids.includes(raw) ? raw : fallback;
  // The entry keeps its state (fromList, fromSearch), or switching tabs would
  // make "Back" forget the page came from a filtered list.
  const setActive = useCallback((id) => {
    setParams((prev) => {
      const next = new URLSearchParams(prev);
      next.set(param, id);
      return next;
    }, { replace: true, state: location.state });
  }, [setParams, param, location.state]);
  return [active, setActive];
}

export function Tabs({
  tabs = [], value, onChange, param = 'tab', idBase = 'ui', ariaLabel = 'Sections', className = '',
  variant = 'line', slots = {},
}) {
  const ids = tabs.map((t) => t.id);
  const [urlActive, setUrlActive] = useTabParam(ids, ids[0], param);
  const controlled = value !== undefined;
  const active = controlled ? value : urlActive;
  const refs = useRef({});
  const listRef = useRef(null);

  // A strip wider than the screen scrolls sideways: bring the selected tab
  // into it (a deep link to the last tab showed 'OPPOR' at 390px). Only the
  // strip scrolls; scrollIntoView would move the page too. Counts and web
  // fonts widen the tabs after the first paint, so it runs again on resize.
  useEffect(() => {
    const list = listRef.current;
    const el = refs.current[active];
    if (!list || !el) return undefined;
    const reveal = () => {
      if (list.scrollWidth <= list.clientWidth) return;
      const l = list.getBoundingClientRect();
      const r = el.getBoundingClientRect();
      if (r.left < l.left) list.scrollLeft += r.left - l.left;
      else if (r.right > l.right) list.scrollLeft += r.right - l.right;
    };
    reveal();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(reveal);
    ro.observe(list);
    Array.from(list.children).forEach((c) => ro.observe(c));
    return () => ro.disconnect();
  }, [active, tabs.length]);

  const select = (id) => {
    if (!controlled) setUrlActive(id);
    onChange?.(id);
  };

  const enabled = tabs.filter((t) => !t.disabled);
  const focusTab = (t) => { if (t) { select(t.id); refs.current[t.id]?.focus(); } };
  const move = (fromId, delta) => {
    const i = enabled.findIndex((t) => t.id === fromId);
    focusTab(enabled[(i + delta + enabled.length) % enabled.length]);
  };

  const onKeyDown = (e, id) => {
    switch (e.key) {
      case 'ArrowRight': e.preventDefault(); move(id, 1); break;
      case 'ArrowLeft': e.preventDefault(); move(id, -1); break;
      case 'Home': e.preventDefault(); focusTab(enabled[0]); break;
      case 'End': e.preventDefault(); focusTab(enabled[enabled.length - 1]); break;
      default: break;
    }
  };

  return (
    <div ref={listRef} role="tablist" aria-label={ariaLabel}
      className={cx('ui-tabs', variant === 'pills' && 'is-pills', slots.list, className)}>
      {tabs.map((t) => {
        const selected = t.id === active;
        return (
          <button
            key={t.id}
            ref={(el) => { refs.current[t.id] = el; }}
            type="button"
            role="tab"
            id={`${idBase}-tab-${t.id}`}
            aria-controls={`${idBase}-panel-${t.id}`}
            aria-selected={selected}
            tabIndex={selected ? 0 : -1}
            disabled={t.disabled}
            className={cx('ui-tab', slots.tab)}
            onClick={() => select(t.id)}
            onKeyDown={(e) => onKeyDown(e, t.id)}
          >
            {t.label}
            {t.count != null && <span className={cx('ui-tab-count', slots.count)}>{t.count}</span>}
          </button>
        );
      })}
    </div>
  );
}

/* Renders only when active (unless keepMounted, which hides instead). */
export function TabPanel({ id, active, idBase = 'ui', keepMounted = false, className = '', slots = {}, children }) {
  const isActive = active === id;
  if (!isActive && !keepMounted) return null;
  return (
    <div
      role="tabpanel"
      id={`${idBase}-panel-${id}`}
      aria-labelledby={`${idBase}-tab-${id}`}
      hidden={!isActive}
      tabIndex={0}
      className={cx('ui-tabpanel', slots.panel, className)}
    >
      {children}
    </div>
  );
}

export default Tabs;
