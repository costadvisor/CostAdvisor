/* Where the person came from, for a "back" link that returns there (fix round).
 *
 * Links into a page such as /indexes/:id come from many screens (the chemical
 * page's Recipe tab, the product page, the homes, the brief). Rather than every
 * one of them passing router state, App records it once:
 *   - on every click (capture phase, before the link navigates) it notes the
 *     page the click happened on: its address and its heading (<h1>);
 *   - when the path changes, the page before becomes "came from" for the new
 *     one, kept in sessionStorage so it survives a reload and a region switch
 *     (which replaces the query string and drops router state).
 * A change of query string on the same path (a tab, a filter) is not a new page.
 *
 *   useCameFromTracker()              in App, once
 *   cameFrom('/indexes/164')          → { path, title } or null; read it in an
 *                                       effect, not during the first render
 */
import { useEffect, useLayoutEffect, useRef } from 'react';
import { useLocation } from 'react-router-dom';

const KEY = 'ca_came_from';
let lastClick = null; // { path, title } of the page the last click happened on

function heading() {
  const h = document.querySelector('h1') || document.querySelector('.ca-h1');
  return h ? h.textContent.replace(/\s+/g, ' ').trim().slice(0, 80) : '';
}

export function useCameFromTracker() {
  const location = useLocation();
  const prev = useRef(null);

  useEffect(() => {
    const onClick = () => {
      lastClick = { path: window.location.pathname + window.location.search, title: heading() };
    };
    document.addEventListener('click', onClick, true);
    return () => document.removeEventListener('click', onClick, true);
  }, []);

  // A layout effect, so the record is written before the new page's own
  // effects read it (they run after every layout effect).
  useLayoutEffect(() => {
    const full = location.pathname + location.search;
    const before = prev.current;
    prev.current = { pathname: location.pathname, full };
    if (!before || before.pathname === location.pathname) return;
    // A click on the page before names it; back/forward buttons leave no click.
    const from = lastClick && lastClick.path === before.full ? lastClick : { path: before.full, title: '' };
    try {
      sessionStorage.setItem(KEY, JSON.stringify({ ...from, to: location.pathname }));
    } catch { /* private mode: the page falls back to its own back link */ }
  }, [location.pathname, location.search]);
}

/* The page the person came from to `pathname`, or null (opened directly, or
 * from another tab). */
export function cameFrom(pathname) {
  try {
    const v = JSON.parse(sessionStorage.getItem(KEY) || 'null');
    if (v && v.to === pathname && v.path && v.path.split('?')[0] !== pathname) return v;
  } catch { /* unreadable: treat as none */ }
  return null;
}
