/* "All tools": every page the person may use, grouped by the seven steps,
 * searchable, with a pin to put a page in their own menu. It replaces the
 * account menu's hidden "Go to" list (capability audit, cause 7).
 *
 * Staff tools are not listed one by one: staff get one "Staff" entry (under
 * Team & account) that opens the Staff area, and buyers see nothing of it.
 * The search also reads a tool's `keywords`, so "curation" finds Staff. */
import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useJourney } from '../../journeys/JourneyContext';
import { GROUPS, TOOLS } from '../../journeys/tools';

const ORDER = Object.fromEntries(TOOLS.map((t, i) => [t.key, i]));

export default function AllToolsPanel({ onClose, compact = false }) {
  const { visibleTools, menuKeys, saveMenu, journey } = useJourney();
  const [q, setQ] = useState('');
  const query = q.trim().toLowerCase();
  const pinned = new Set(menuKeys);

  const groups = useMemo(() => GROUPS.map((g) => ({
    ...g,
    tools: visibleTools.filter((t) => t.group === g.key
      && (!query || `${t.label} ${t.desc} ${t.keywords || ''}`.toLowerCase().includes(query)))
      .sort((a, b) => ORDER[a.key] - ORDER[b.key]),
  })).filter((g) => g.tools.length), [visibleTools, query]);

  // saveMenu keeps the default tabs this person cannot see yet in place.
  const togglePin = (key) => {
    saveMenu(pinned.has(key) ? menuKeys.filter((k) => k !== key) : [...menuKeys, key]);
  };

  return (
    <div className={`jt-panel ${compact ? 'compact' : ''}`} role="dialog" aria-label="All tools">
      <div className="jt-head">
        <input className="ca-input jt-search" placeholder="Find a tool…" aria-label="Find a tool" value={q} onChange={(e) => setQ(e.target.value)} autoFocus={!compact} />
        {!compact && <span className="jt-hint">{journey ? '☆ pins a tool to your menu' : 'Every page in one place'}</span>}
      </div>
      <div className="jt-grid">
        {groups.map((g) => (
          <section key={g.key} className={`jt-group jt-${g.key}`}>
            <div className="jt-group-title">{g.label}</div>
            <div className="jt-group-hint">{g.hint}</div>
            {g.tools.map((t) => (
              <div key={t.key} className="jt-item">
                <Link to={t.path} onClick={onClose} className="jt-link">
                  <span className="jt-label">{t.label}</span>
                  <span className="jt-desc">{t.desc}</span>
                </Link>
                {journey && !t.noPin && (
                  <button type="button" className={`jt-pin ${pinned.has(t.key) ? 'on' : ''}`}
                    aria-pressed={pinned.has(t.key)} aria-label={`${pinned.has(t.key) ? 'Remove' : 'Add'} ${t.label} ${pinned.has(t.key) ? 'from' : 'to'} my menu`}
                    title={pinned.has(t.key) ? 'Remove from my menu' : 'Add to my menu'}
                    onClick={() => togglePin(t.key)}>
                    {pinned.has(t.key) ? '★' : '☆'}
                  </button>
                )}
              </div>
            ))}
          </section>
        ))}
        {!groups.length && <p className="jt-none">No tool matches “{q}”.</p>}
      </div>
    </div>
  );
}
