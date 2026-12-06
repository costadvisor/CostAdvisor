/* Customise my menu: reorder, remove and add tabs on top of the journey's
 * default, or go back to it. Saved to the person (PUT /auth/me/prefs).
 *
 * The list shows the tabs this person can open today. Saving goes through
 * saveMenu, which keeps any default tab they cannot see yet (My products
 * before they have a team) in its place, so it shows once they can. */
import { useState } from 'react';
import Modal from '../Modal';
import { useJourney } from '../../journeys/JourneyContext';
import { TOOL_BY_KEY, GROUPS } from '../../journeys/tools';

const same = (a, b) => a.length === b.length && a.every((k, i) => k === b[i]);

export default function CustomizeMenu({ onClose }) {
  const { menuKeys, customMenu, saveMenu, resetMenu, visibleTools, journey } = useJourney();
  const [keys, setKeys] = useState(() => menuKeys.filter((k) => TOOL_BY_KEY[k]));
  const available = visibleTools.filter((t) => !keys.includes(t.key) && !t.noPin);
  const changed = !same(keys, menuKeys);

  const move = (i, d) => {
    const j = i + d;
    if (j < 0 || j >= keys.length) return;
    const next = keys.slice();
    [next[i], next[j]] = [next[j], next[i]];
    setKeys(next);
  };
  const save = () => { saveMenu(keys); onClose(); };
  const reset = () => { resetMenu(); onClose(); };

  return (
    <Modal isOpen onClose={onClose} title="Customise my menu" width={640}>
      <div className="ca-modal-body">
        <p className="jc-note">
          Your menu starts from the {journey?.name || 'default'} layout. Change it as you like. Nothing is ever hidden for good: every page stays in All tools.
        </p>
        <div className="jc-cols">
          <div>
            <div className="jc-head">In my menu</div>
            <ol className="jc-list">
              <li className="jc-row jc-fixed">
                <span className="jc-label">Home</span>
                <span className="jc-fixed-note">always first</span>
              </li>
              {keys.map((k, i) => (
                <li key={k} className="jc-row">
                  <span className="jc-label">{TOOL_BY_KEY[k]?.label}</span>
                  <span className="jc-actions">
                    <button type="button" className="ca-btn ca-btn-ghost ca-btn-sm" onClick={() => move(i, -1)} disabled={i === 0} aria-label={`Move ${TOOL_BY_KEY[k]?.label} up`}>↑</button>
                    <button type="button" className="ca-btn ca-btn-ghost ca-btn-sm" onClick={() => move(i, 1)} disabled={i === keys.length - 1} aria-label={`Move ${TOOL_BY_KEY[k]?.label} down`}>↓</button>
                    <button type="button" className="ca-btn ca-btn-ghost ca-btn-sm" onClick={() => setKeys(keys.filter((x) => x !== k))} aria-label={`Remove ${TOOL_BY_KEY[k]?.label}`}>✕</button>
                  </span>
                </li>
              ))}
              {!keys.length && <li className="jc-empty">Nothing else: only Home will show. Every page stays in All tools.</li>}
            </ol>
          </div>
          <div>
            <div className="jc-head">Add a tool</div>
            <div className="jc-avail">
              {GROUPS.map((g) => {
                const ts = available.filter((t) => t.group === g.key);
                if (!ts.length) return null;
                return (
                  <div key={g.key} className="jc-avail-group">
                    <div className="jc-avail-title">{g.label}</div>
                    {ts.map((t) => (
                      <button key={t.key} type="button" className="jc-add" onClick={() => setKeys([...keys, t.key])}>+ {t.label}</button>
                    ))}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </div>
      <div className="ca-modal-footer jc-foot">
        <button type="button" className="ca-btn ca-btn-ghost" onClick={reset} disabled={!customMenu && !changed}>Back to the profile default</button>
        <span style={{ flex: 1 }} />
        <button type="button" className="ca-btn ca-btn-ghost" onClick={onClose}>Cancel</button>
        <button type="button" className="ca-btn ca-btn-primary" onClick={save} disabled={!changed}>Save my menu</button>
      </div>
    </Modal>
  );
}
