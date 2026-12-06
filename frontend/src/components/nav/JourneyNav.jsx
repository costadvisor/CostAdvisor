/* The top bar, rebuilt around journeys (local journeys build, Nov 2026).
 *
 *   [logo → your home] [● your journey ▾] [your menu, 5–7 tabs] [More ▾] … [All tools] [team] [◐ versions] [theme] [you ▾]
 *
 * - The logo goes to your home inside the app (it used to leave for the website).
 * - The journey switch says which journey you are on and lets you change it,
 *   customise the menu or restart its onboarding.
 * - The tabs are your journey's default menu, or your own order. Tabs that do
 *   not fit the bar's width move under "More ▾" (measured, not clipped), next
 *   to the journey's extra tools (J2: Negotiations).
 * - "All tools" replaces the hidden "Go to" list: every page, grouped by the
 *   seven steps, searchable, each with a pin to add it to your menu.
 * - Staff (super admins, support agents) get one "Staff" link to the Staff
 *   area (/staff), which has its own side menu; buyers see nothing of it.
 * - Below 960px the bar folds into one menu button (the old bar overflowed);
 *   that panel also carries the account: team switch, Profile, Team, Sign out.
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../../AuthContext';
import { useJourney } from '../../journeys/JourneyContext';
import { JOURNEYS, JOURNEY_ORDER } from '../../journeys/registry';
import { TOOL_BY_KEY, canSee, toolForPath } from '../../journeys/tools';
import { VariantDock } from '../../journeys/variants';
import TeamSelector, { teamTags } from '../TeamSelector';
import ThemeSelector from '../ThemeSelector';
import Logo from '../Logo';
import AllToolsPanel from './AllToolsPanel';
import CustomizeMenu from './CustomizeMenu';

function useOutside(ref, onOutside, active) {
  useEffect(() => {
    if (!active) return undefined;
    const down = (e) => { if (ref.current && !ref.current.contains(e.target)) onOutside(); };
    const key = (e) => { if (e.key === 'Escape') onOutside(); };
    document.addEventListener('mousedown', down);
    document.addEventListener('keydown', key);
    return () => { document.removeEventListener('mousedown', down); document.removeEventListener('keydown', key); };
  }, [ref, onOutside, active]);
}

/* How many menu tabs fit beside Home (and More ▾ when needed). Widths come
 * from a hidden copy of the full row, so a tab is never cut mid-word; the
 * count follows the bar's width (ResizeObserver) and the web fonts loading. */
function useTabsThatFit(wrapRef, measureRef, deps, alwaysMore) {
  const [fit, setFit] = useState(Infinity);
  useLayoutEffect(() => {
    const wrap = wrapRef.current;
    const meas = measureRef.current;
    if (!wrap || !meas) return undefined;
    const compute = () => {
      const avail = wrap.clientWidth;
      if (!avail) return; // folded away (phone): keep the last answer
      const width = (el) => (el ? el.getBoundingClientRect().width : 0);
      const home = width(meas.querySelector('[data-m="home"]'));
      const more = width(meas.querySelector('[data-m="more"]'));
      const tabs = Array.from(meas.querySelectorAll('[data-m="tab"]')).map(width);
      const all = home + tabs.reduce((a, b) => a + b, 0);
      if (!alwaysMore && all <= avail + 0.5) { setFit(tabs.length); return; }
      let used = home + more;
      let n = 0;
      while (n < tabs.length && used + tabs[n] <= avail + 0.5) { used += tabs[n]; n += 1; }
      setFit(n);
    };
    compute();
    let ro = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(compute);
      ro.observe(wrap);
    }
    let live = true;
    document.fonts?.ready?.then(() => { if (live) compute(); });
    return () => { live = false; ro?.disconnect(); };
  }, deps); // eslint-disable-line react-hooks/exhaustive-deps
  return fit;
}

export default function JourneyNav() {
  const { user, logout, pendingInviteCount, teams, activeTeamId, switchTeam } = useAuth();
  const { journey, journeyKey, chooseJourney, menuKeys, moreKeys, customMenu, homePath, markOnboarding, access } = useJourney();
  const location = useLocation();
  const navigate = useNavigate();
  const [panel, setPanel] = useState(null); // 'journey' | 'more' | 'tools' | 'account' | 'mobile' | null
  const [customizing, setCustomizing] = useState(false);
  const barRef = useRef(null);
  const wrapRef = useRef(null);
  const measureRef = useRef(null);
  useOutside(barRef, () => setPanel(null), !!panel);
  useEffect(() => { setPanel(null); }, [location.pathname]);

  const current = toolForPath(location.pathname);
  const onHome = location.pathname === '/home';
  const isStaff = canSee(TOOL_BY_KEY.staff, access);
  const inStaff = location.pathname === '/staff' || location.pathname.startsWith('/staff/');
  const toggle = (p) => setPanel((cur) => (cur === p ? null : p));
  const initial = (user?.display_name || user?.email || '?').trim()[0]?.toUpperCase();

  const switchTo = async (key) => {
    setPanel(null);
    if (key === journeyKey) { navigate('/home'); return; }
    await chooseJourney(key);
    navigate('/home');
  };
  const openCustomize = () => { setPanel(null); setCustomizing(true); };

  const tabs = menuKeys.map((k) => TOOL_BY_KEY[k]).filter(Boolean);
  const extras = moreKeys.map((k) => TOOL_BY_KEY[k]).filter(Boolean);
  const fit = useTabsThatFit(wrapRef, measureRef, [menuKeys.join(','), moreKeys.join(','), !!journey], extras.length > 0);
  const shown = tabs.slice(0, fit);
  const overflow = tabs.slice(fit);
  const showMore = overflow.length > 0 || extras.length > 0;
  const moreActive = [...overflow, ...extras].some((t) => t.key === current?.key);

  const tags = teamTags(teams);
  const activeTeam = teams.find((t) => t.id === activeTeamId);

  const tabLink = (t) => {
    const active = current?.key === t.key;
    return (
      <Link key={t.key} to={t.path} className={`jn-tab ${active ? 'active' : ''}`} aria-current={active ? 'page' : undefined}>
        {t.label}
      </Link>
    );
  };
  const popLink = (t) => {
    const active = current?.key === t.key;
    return (
      <Link key={t.key} className={`jn-pop-item ${active ? 'on' : ''}`} to={t.path} aria-current={active ? 'page' : undefined}>
        {t.label}
      </Link>
    );
  };

  return (
    <header className="jn-bar" ref={barRef}>
      <nav className="jn-row" aria-label="Main">
        <Link to={homePath} className="jn-logo" title="Your home">
          <Logo size={30} style={{ borderRadius: 8 }} />
          <span className="jn-logo-word">Cost<span>Advisor</span></span>
        </Link>

        {journey && (
          <div className="jn-journey">
            <button type="button" className="jn-journey-btn" aria-expanded={panel === 'journey'}
              aria-label={`Your profile: ${journey.name}. Change profile or customise the menu`}
              onClick={() => toggle('journey')} style={{ '--jc': journey.color }}>
              <span className="jn-dot" aria-hidden />
              <span className="jn-journey-name">{journey.short}</span>
              <span className="jn-caret" aria-hidden>▾</span>
            </button>
            {panel === 'journey' && (
              <div className="jn-pop jn-journey-pop" role="menu">
                <div className="jn-pop-label">Your profile</div>
                {JOURNEY_ORDER.map((k) => {
                  const j = JOURNEYS[k];
                  return (
                    <button key={k} type="button" role="menuitemradio" aria-checked={k === journeyKey}
                      className={`jn-journey-opt ${k === journeyKey ? 'on' : ''}`} style={{ '--jc': j.color }}
                      onClick={() => switchTo(k)}>
                      <span className="jn-dot" aria-hidden />
                      <span>
                        <span className="jn-opt-title">{j.name}</span>
                        <span className="jn-opt-sub">“{j.inTheirWords}”</span>
                      </span>
                    </button>
                  );
                })}
                {customMenu && (
                  <p className="jn-pop-note">Switching journey resets your custom menu to that journey&apos;s default.</p>
                )}
                <div className="jn-pop-sep" />
                <button type="button" className="jn-pop-item" onClick={openCustomize}>Customise my menu…</button>
                <button type="button" className="jn-pop-item" onClick={() => { setPanel(null); markOnboarding({ dismissed: false, done: [] }); navigate('/start'); }}>Restart the guided start</button>
              </div>
            )}
          </div>
        )}

        <div className="jn-tabs-wrap" ref={wrapRef}>
          <div className="jn-tabs">
            {journey && (
              <Link to="/home" className={`jn-tab ${onHome ? 'active' : ''}`} aria-current={onHome ? 'page' : undefined}>Home</Link>
            )}
            {shown.map(tabLink)}
          </div>
          {showMore && (
            <div className="jn-more">
              <button type="button" className={`jn-tab jn-more-btn ${moreActive ? 'active' : ''}`}
                aria-expanded={panel === 'more'} onClick={() => toggle('more')}>
                More <span className="jn-caret" aria-hidden>▾</span>
              </button>
              {panel === 'more' && (
                <div className="jn-pop jn-more-pop">
                  {overflow.length > 0 && <div className="jn-pop-label">Your menu</div>}
                  {overflow.map(popLink)}
                  {extras.length > 0 && <div className="jn-pop-label">Also in this profile</div>}
                  {extras.map(popLink)}
                  <div className="jn-pop-sep" />
                  <button type="button" className="jn-pop-item" onClick={() => setPanel('tools')}>All tools…</button>
                </div>
              )}
            </div>
          )}
          {/* Hidden copy of the full row, measured by useTabsThatFit. */}
          <div className="jn-measure" ref={measureRef} aria-hidden>
            <div className="jn-measure-row">
              {journey && <span className="jn-tab" data-m="home">Home</span>}
              {tabs.map((t) => <span key={t.key} className="jn-tab" data-m="tab">{t.label}</span>)}
              <span className="jn-tab jn-more-btn" data-m="more">More <span className="jn-caret">▾</span></span>
            </div>
          </div>
        </div>

        <div className="jn-right">
          {isStaff && (
            <div className="jn-tools">
              <Link to="/staff" className={`jn-tools-btn ${inStaff ? 'on' : ''}`} style={{ textDecoration: 'none' }}
                aria-current={inStaff ? 'page' : undefined} title="The Staff area: platform upkeep and support">
                Staff
              </Link>
            </div>
          )}
          <div className="jn-tools">
            <button type="button" className={`jn-tools-btn ${panel === 'tools' ? 'on' : ''}`} aria-expanded={panel === 'tools'} onClick={() => toggle('tools')}
              aria-label="All tools" title="All tools">
              <span aria-hidden className="jn-grid">▦</span> <span className="jn-tools-label">All tools</span>
            </button>
          </div>
          <div className="jn-team"><TeamSelector /></div>
          {/* The design-version switch (review builds): in the bar, so it never covers the page. */}
          <VariantDock />
          <ThemeSelector />
          <div className="jn-account">
            <button type="button" className="jn-avatar" aria-expanded={panel === 'account'} aria-label="Account menu" onClick={() => toggle('account')}>
              {user?.avatar_url ? <img src={user.avatar_url} alt="" referrerPolicy="no-referrer" /> : <span>{initial}</span>}
              {pendingInviteCount > 0 && <span className="jn-badge" aria-label={`${pendingInviteCount} pending invites`}>{pendingInviteCount > 9 ? '9+' : pendingInviteCount}</span>}
            </button>
            {panel === 'account' && (
              <div className="jn-pop jn-account-pop" role="menu">
                <div className="jn-who">
                  <div className="jn-who-name">{user?.display_name || user?.email}</div>
                  <div className="jn-who-mail">{user?.email}</div>
                </div>
                <Link className="jn-pop-item" to="/profile">Profile</Link>
                <Link className="jn-pop-item" to="/team">Team{pendingInviteCount > 0 ? ` · ${pendingInviteCount} pending` : ''}</Link>
                <Link className="jn-pop-item" to="/support">Help &amp; support</Link>
                {journey && <button type="button" className="jn-pop-item" onClick={openCustomize}>Customise my menu…</button>}
                {isStaff && <Link className="jn-pop-item" to="/staff">Staff</Link>}
                <div className="jn-pop-sep" />
                <button type="button" className="jn-pop-item" onClick={logout}>Sign out</button>
              </div>
            )}
          </div>
          <button type="button" className="jn-burger" aria-label="Menu" aria-expanded={panel === 'mobile'} onClick={() => toggle('mobile')}>☰</button>
        </div>
      </nav>

      {panel === 'tools' && <AllToolsPanel onClose={() => setPanel(null)} />}

      {panel === 'mobile' && (
        <div className="jn-mobile">
          {journey && (
            <div className="jn-mobile-sec">
              <div className="jn-pop-label">Your profile · {journey.short}</div>
              <Link className={`jn-pop-item ${onHome ? 'on' : ''}`} to="/home">Home</Link>
              {tabs.map(popLink)}
              {extras.map(popLink)}
            </div>
          )}
          <div className="jn-mobile-sec jn-mobile-account">
            <div className="jn-pop-label">You</div>
            <div className="jn-mobile-who">
              <span className="jn-who-name">{user?.display_name || user?.email}</span>
              {user?.display_name && <span className="jn-who-mail">{user?.email}</span>}
            </div>
            {teams.length > 1 ? (
              <div role="group" aria-label="Switch team" className="jn-mobile-teams">
                <div className="jn-pop-label">Team</div>
                {teams.map((t) => {
                  const on = t.id === activeTeamId;
                  return (
                    <button key={t.id} type="button" className={`jn-pop-item jn-team-opt ${on ? 'on' : ''}`} aria-pressed={on}
                      onClick={() => { switchTeam(t.id); setPanel(null); }}>
                      <span className="jn-team-dot" aria-hidden />
                      <span className="jn-team-txt">
                        <span>{t.name}</span>
                        {tags[t.id] && <span className="jn-team-tag">created {tags[t.id]}</span>}
                      </span>
                    </button>
                  );
                })}
              </div>
            ) : activeTeam && (
              <div className="jn-mobile-team"><span className="jn-pop-label">Team</span> {activeTeam.name}</div>
            )}
            <div className="jn-mobile-links">
              <Link className="jn-pop-item" to="/profile">Profile</Link>
              <Link className="jn-pop-item" to="/team">Team{pendingInviteCount > 0 ? ` · ${pendingInviteCount} pending` : ''}</Link>
              {isStaff && <Link className={`jn-pop-item ${inStaff ? 'on' : ''}`} to="/staff">Staff</Link>}
              <button type="button" className="jn-pop-item" onClick={logout}>Sign out</button>
            </div>
          </div>
          <AllToolsPanel onClose={() => setPanel(null)} compact />
        </div>
      )}

      {customizing && <CustomizeMenu onClose={() => setCustomizing(false)} />}
    </header>
  );
}
