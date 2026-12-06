/* /welcome — the starting-point choice: one card per profile (profiles round,
 * 2 Dec 2026), in the profile's own words. Choosing is not a lock: the profile
 * switch in the top bar changes it, and every page stays in the menu.
 *
 * After the pick:
 *   - no team, Category management or Portfolio strategy → a team choice on
 *     this page: a sample company, or a new team (never a blank Teams table);
 *   - no team, New sourcing → the guided start (the Library needs no team);
 *   - a team → the guided start, or the home once it is done. */
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../../AuthContext';
import { useJourney } from '../../journeys/JourneyContext';
import { JOURNEYS, WELCOME_LINES } from '../../journeys/registry';
import NoTeamChoice from '../../components/journeys/NoTeamChoice';
import './welcome.css';

/* What each profile opens on, in labels (registry.js keeps the names). */
const OPENS = {
  manage_products: 'Savings potential by product, lines above threshold, price paid against should-cost, index moves and negotiations.',
  buy_new: 'Any product in the Library: what drives its cost, who makes it, and which producers are not yet suppliers.',
  strategic_view: 'Spend and savings potential by category across the team, category owners, open actions and market moves.',
};

const NEEDS_TEAM = {
  manage_products: 'Category management works on a team’s products, suppliers and prices.',
  strategic_view: 'Portfolio strategy works on a team’s spend, categories and actions.',
};

export default function Welcome() {
  const { activeTeamId } = useAuth();
  const { journeyKey, chooseJourney, savePrefs, prefs } = useJourney();
  const navigate = useNavigate();
  const [picked, setPicked] = useState(null);
  const [busy, setBusy] = useState(false);

  const pick = async (w) => {
    setBusy(true);
    const home = (latest) => ({ ...(latest.home || {}), focus: w.focus || null });
    if (w.journey === journeyKey) {
      // Same profile: keep the person's own menu.
      await savePrefs((latest) => ({ home: home(latest) }));
    } else {
      await chooseJourney(w.journey);
      await savePrefs((latest) => ({ menu: undefined, hidden: undefined, home: home(latest) }));
    }
    setBusy(false);
    const startDone = !!prefs.onboarding?.[w.journey]?.done?.includes('start');
    if (!activeTeamId && w.journey !== 'buy_new') { setPicked(w); window.scrollTo(0, 0); return; }
    navigate(startDone || w.journey === 'strategic_view' ? '/home' : '/start');
  };

  if (picked) {
    const j = JOURNEYS[picked.journey];
    return (
      <div className="ca-page jw-page jo-welcome2 ca-fade-in">
        <button type="button" className="jo-back" onClick={() => setPicked(null)}>← Starting points</button>
        <div className="jo-picked" style={{ '--jc': j.color }}><span className="jn-dot" aria-hidden /> {j.name}</div>
        <h1 className="jw-title wl-title">Team setup</h1>
        <p className="jw-sub">{NEEDS_TEAM[picked.journey]} Open the sample company, or create a team.</p>
        <NoTeamChoice journeyKey={picked.journey} focus={picked.focus || null} />
      </div>
    );
  }

  return (
    <div className="ca-page jw-page ca-fade-in">
      <div className="jw-eyebrow">{journeyKey ? 'Change starting point' : 'Starting point'}</div>
      <h1 className="jw-title wl-title">Choose a starting point</h1>
      <p className="jw-sub">Sets the home page and the guided start. Every tool stays in the menu. Change it at any time from the profile menu in the top bar.</p>
      <div className="jw-cards">
        {WELCOME_LINES.map((w) => {
          const j = JOURNEYS[w.journey];
          const current = w.journey === journeyKey;
          return (
            <button key={w.line} type="button" className={`jw-card ${current ? 'on' : ''}`} style={{ '--jc': j.color }}
              onClick={() => pick(w)} disabled={busy}>
              <span className="jw-quote">“{w.line}”</span>
              <span className="jw-name"><span className="jn-dot" aria-hidden /> {j.name}</span>
              <span className="jw-promise">{OPENS[w.journey]}</span>
              <span className="jw-cta">{current ? 'Current' : 'Select'}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
