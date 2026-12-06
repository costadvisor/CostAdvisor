import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import api from '../../api';
import { fmt, lineHref, productsHref } from '../intel';

/* The family map: 25 families, then their sub-families, then product lines
 * (GET /api/taxonomy, fetched once when a family is first opened). Families
 * come from the home payload with their counts and how many chemicals are up
 * or down since Jan 2023. `layout`: 'tiles' (the map-first home) or 'list'.
 * The counts are every listed chemical, so the catalogue links open on every
 * status (`status=all`) and show the same number. The list layout shows the
 * first families and a "Show all" button (it used to sit in a fixed-height
 * scroll box that cut a family in half, with no sign that it scrolled). */

const LIST_FIRST = 12;

let taxonomyCache = null;
function useTaxonomy(enabled) {
  const [tree, setTree] = useState(taxonomyCache);
  useEffect(() => {
    if (!enabled || taxonomyCache) return undefined;
    let alive = true;
    api.get('/api/taxonomy').then(({ data }) => {
      taxonomyCache = data;
      if (alive) setTree(data);
    }).catch(() => {});
    return () => { alive = false; };
  }, [enabled]);
  return tree;
}

function Drill({ family, tree }) {
  const node = (tree?.families || []).find((f) => f.id === family.id);
  if (!tree) return <p className="jm-fm-loading">Loading sub-families…</p>;
  if (!node) return null;
  const subs = (node.subfamilies || []).filter((s) => (s.counts?.listed || 0) > 0);
  return (
    <div className="jm-fm-drill">
      <div className="jm-fm-drill-head">
        <span className="jm-fm-drill-title">{family.name}</span>
        <Link className="ca-btn ca-btn-ghost ca-btn-sm" to={productsHref({ family_id: family.id, status: 'all' })}>
          All {fmt.num(family.listed)} products
        </Link>
      </div>
      <div className="jm-fm-subs">
        {subs.map((s) => (
          <div key={s.id} className="jm-fm-sub">
            <Link className="jm-fm-sub-name" to={productsHref({ family_id: family.id, subfamily_id: s.id, status: 'all' })}>
              {s.name || 'Other'} <span className="jm-muted">{s.counts?.listed}</span>
            </Link>
            <ul className="jm-fm-lines">
              {(s.lines || []).filter((l) => (l.counts?.listed || 0) > 0).slice(0, 4).map((l) => (
                <li key={l.id}>
                  <Link to={lineHref(l.id)} className="jm-fm-line">
                    {l.name}{l.has_report && <span className="jm-fm-rep" title="Has a market report">report</span>}
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </div>
  );
}

function Bar({ up, down, listed }) {
  const u = listed ? (up / listed) * 100 : 0;
  const d = listed ? (down / listed) * 100 : 0;
  return (
    <span className="jm-fm-bar" aria-hidden title={`${up} up, ${down} down since Jan 2023`}>
      <span className="jm-fm-bar-up" style={{ width: `${u}%` }} />
      <span className="jm-fm-bar-down" style={{ width: `${d}%` }} />
    </span>
  );
}

export default function FamilyMap({ families = [], layout = 'tiles' }) {
  const [openId, setOpenId] = useState(null);
  const [all, setAll] = useState(false);
  const tree = useTaxonomy(openId != null);
  const open = families.find((f) => f.id === openId) || null;
  const folded = layout === 'list' && !all && families.length > LIST_FIRST + 2;
  // An open family stays in view when the list folds.
  const shown = folded
    ? families.filter((f, i) => i < LIST_FIRST || f.id === openId)
    : families;
  return (
    <div className={`jm-fm jm-fm-${layout}`}>
      <div className="jm-fm-grid" role="list">
        {shown.map((f) => (
          <button
            key={f.id}
            type="button"
            role="listitem"
            className={`jm-fm-tile${openId === f.id ? ' on' : ''}`}
            aria-expanded={openId === f.id}
            onClick={() => setOpenId((cur) => (cur === f.id ? null : f.id))}
          >
            <span className="jm-fm-name">{f.name}</span>
            <span className="jm-fm-meta">
              <span>{fmt.num(f.listed)} products</span>
              <Bar up={f.up} down={f.down} listed={f.listed} />
            </span>
          </button>
        ))}
      </div>
      {layout === 'list' && families.length > LIST_FIRST + 2 && (
        <button type="button" className="jm-fm-more" aria-expanded={all} onClick={() => setAll((v) => !v)}>
          {all ? 'Show fewer families' : `Show all ${families.length} families`}
        </button>
      )}
      {open && <Drill family={open} tree={tree} />}
      <p className="jm-fm-legend">
        <span className="jm-fm-key up" aria-hidden /> share of products above Jan 2023
        <span className="jm-fm-key down" aria-hidden /> below
      </p>
    </div>
  );
}
