/* The person's journey and layout (local journeys build, Nov 2026).
 *
 * One provider answers, for every screen: which journey is this person on,
 * which menu do they see (the journey's default, or their own order), what
 * can they see at all (team, rights, staff), and how far are they through
 * their journey's onboarding. The menu, All tools, the homes and the
 * customise dialog all read it.
 *
 * Storage: users.journey and users.workspace_prefs on the server
 * (PUT /auth/me/journey, PUT /auth/me/prefs), so a layout follows the person
 * across browsers. Writes are optimistic: the screen changes first.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import api from '../api';
import { useAuth } from '../AuthContext';
import { JOURNEYS, DEFAULT_MENU, normalizeJourney } from './registry';
import { TOOLS, TOOL_BY_KEY, canSee, lockedReason } from './tools';

const JourneyCtx = createContext(null);

/* Put back the menu entries this person cannot see right now (a workspace page
 * while they have no team, Contracts without the right) next to the entry they
 * followed, so a menu saved while they are out of sight keeps them: they show
 * again as soon as the person gets the team or the right. */
function keepUnseen(nextVisible, base, isSeen) {
  const lead = [];
  const after = new Map(); // seen key -> unseen keys that followed it
  let anchor = null;
  base.forEach((k) => {
    if (isSeen(k)) { anchor = k; return; }
    if (anchor === null) lead.push(k);
    else after.set(anchor, [...(after.get(anchor) || []), k]);
  });
  const out = [...lead];
  nextVisible.forEach((k) => {
    out.push(k);
    if (after.has(k)) { out.push(...after.get(k)); after.delete(k); }
  });
  after.forEach((ks) => out.push(...ks)); // their anchor was removed: keep them at the end
  return Array.from(new Set(out));
}

export function JourneyProvider({ children }) {
  const { user, activeTeamId } = useAuth();
  const [canContracts, setCanContracts] = useState(false);
  const [isSupportStaff, setIsSupportStaff] = useState(false);
  // Local edits sit on top of the server copy (undefined = no local edit), so
  // the first render after sign-in already knows the journey: no flash of the
  // picker for someone who has chosen one.
  const [journeyEdit, setJourneyEdit] = useState(undefined);
  const [prefsEdit, setPrefsEdit] = useState(undefined);
  useEffect(() => { setJourneyEdit(undefined); setPrefsEdit(undefined); }, [user?.id]);
  const journeyKey = normalizeJourney(journeyEdit !== undefined ? journeyEdit : (user?.journey || null));
  const prefs = useMemo(() => (prefsEdit !== undefined ? prefsEdit : (user?.workspace_prefs || {})), [prefsEdit, user?.workspace_prefs]);
  const setJourneyKey = setJourneyEdit;
  // The latest prefs, ahead of React's render: every write builds on this, so
  // two writes in a row (a checklist tick, then a recent lookup) never undo
  // each other. PUTs go out in order on one queue.
  const prefsRef = useRef(prefs);
  useEffect(() => { prefsRef.current = prefs; }, [prefs]);
  const saveQueue = useRef(Promise.resolve());
  const setPrefs = (fnOrVal) => setPrefsEdit((cur) => {
    const base = cur !== undefined ? cur : (user?.workspace_prefs || {});
    return typeof fnOrVal === 'function' ? fnOrVal(base) : fnOrVal;
  });

  // Same per-feature probes the old Navbar ran.
  useEffect(() => {
    if (!activeTeamId) { setCanContracts(false); return undefined; }
    let cancelled = false;
    api.get('/api/contracts/can-access', { params: { team_id: activeTeamId } })
      .then(({ data }) => { if (!cancelled) setCanContracts(!!data.can_view); })
      .catch(() => { if (!cancelled) setCanContracts(false); });
    return () => { cancelled = true; };
  }, [activeTeamId]);
  useEffect(() => {
    if (!user) return undefined;
    let cancelled = false;
    api.get('/api/support/is-staff')
      .then(({ data }) => { if (!cancelled) setIsSupportStaff(!!data.is_staff); })
      .catch(() => { if (!cancelled) setIsSupportStaff(false); });
    return () => { cancelled = true; };
  }, [user?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const access = useMemo(() => ({
    hasTeam: !!activeTeamId,
    canContracts,
    isSuperAdmin: !!user?.is_super_admin,
    isSupportStaff,
  }), [activeTeamId, canContracts, user?.is_super_admin, isSupportStaff]);

  const journey = journeyKey ? JOURNEYS[journeyKey] || null : null;
  const visibleTools = useMemo(() => TOOLS.filter((t) => canSee(t, access)), [access]);
  // Staff tools that wait only for a team: All tools lists them greyed.
  const lockedTools = useMemo(() => TOOLS
    .map((t) => ({ ...t, locked: lockedReason(t, access) }))
    .filter((t) => t.locked), [access]);

  const defaultMenu = journey?.menu || DEFAULT_MENU;
  // A saved menu is the person's own, even an empty one (then only Home shows).
  const customMenu = Array.isArray(prefs.menu) || !!prefs.hidden?.length;
  // The menu before the access filter: what gets saved, so an entry the person
  // cannot see today is never dropped from their menu by a save.
  const menuBase = useMemo(() => {
    const keys = Array.isArray(prefs.menu) ? prefs.menu : defaultMenu;
    const hidden = new Set(prefs.hidden || []);
    return keys.filter((k) => TOOL_BY_KEY[k] && !hidden.has(k));
  }, [prefs.menu, prefs.hidden, defaultMenu]);
  // What the bar shows: the same list, filtered to what this person may open.
  const menuKeys = useMemo(
    () => menuBase.filter((k) => canSee(TOOL_BY_KEY[k], access)),
    [menuBase, access],
  );
  // The journey's extra tools for the bar's More ▾ (J2: Negotiations).
  const moreKeys = useMemo(
    () => (journey?.more || []).filter((k) => TOOL_BY_KEY[k] && canSee(TOOL_BY_KEY[k], access) && !menuKeys.includes(k)),
    [journey, access, menuKeys],
  );

  const chooseJourney = useCallback(async (key) => {
    setJourneyKey(key);
    // A new journey brings its own default menu; a custom order from the old
    // journey would hide that, so switching resets the menu (not onboarding).
    setPrefs((p) => { const { menu: _m, hidden: _h, ...rest } = p; return rest; });
    try {
      await api.put('/auth/me/journey', { journey: key });
      const { menu: _m, hidden: _h, ...rest } = prefsRef.current || {};
      prefsRef.current = rest;
      await api.put('/auth/me/prefs', { prefs: rest });
    } catch (e) { console.error('Failed to save journey', e); }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  /* `patch` is an object of top-level keys, or a function of the latest prefs
   * returning one (use the function when a value is built from current prefs,
   * e.g. a list or a nested object). Undefined values delete their key. */
  const savePrefs = useCallback(async (patch) => {
    const latest = prefsRef.current || {};
    const p = typeof patch === 'function' ? patch(latest) : patch;
    const next = { ...latest, ...p };
    Object.keys(next).forEach((k) => next[k] === undefined && delete next[k]);
    prefsRef.current = next;
    setPrefs(next);
    saveQueue.current = saveQueue.current
      .then(() => api.put('/auth/me/prefs', { prefs: next }))
      .catch((e) => console.error('Failed to save layout', e));
    return saveQueue.current;
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Save the menu the person arranged from what they can see; entries out of
  // their sight today keep their place (keepUnseen above).
  const saveMenu = useCallback((visibleKeys) => savePrefs({
    menu: keepUnseen(visibleKeys, menuBase, (k) => !!TOOL_BY_KEY[k] && canSee(TOOL_BY_KEY[k], access)),
    hidden: undefined,
  }), [savePrefs, menuBase, access]);
  const resetMenu = useCallback(() => savePrefs({ menu: undefined, hidden: undefined }), [savePrefs]);

  // Onboarding progress per journey: { [journeyKey]: { done: [stepKey], dismissed } }
  const onboarding = (journeyKey && prefs.onboarding?.[journeyKey]) || { done: [], dismissed: false };
  const markOnboarding = useCallback((patch) => {
    if (!journeyKey) return undefined;
    return savePrefs((latest) => {
      const cur = latest.onboarding?.[journeyKey] || { done: [], dismissed: false };
      const nextCur = { ...cur, ...patch };
      if (patch.doneStep) {
        nextCur.done = Array.from(new Set([...(cur.done || []), patch.doneStep]));
        delete nextCur.doneStep;
      }
      return { onboarding: { ...(latest.onboarding || {}), [journeyKey]: nextCur } };
    });
  }, [journeyKey, savePrefs]);

  const value = useMemo(() => ({
    journeyKey, journey, chooseJourney,
    menuKeys, moreKeys, defaultMenu, customMenu, saveMenu, resetMenu, prefs, savePrefs,
    visibleTools, lockedTools, access,
    onboarding, markOnboarding,
    homePath: journey ? '/home' : '/welcome',
  }), [journeyKey, journey, chooseJourney, menuKeys, moreKeys, defaultMenu, customMenu, saveMenu, resetMenu, prefs, savePrefs, visibleTools, lockedTools, access, onboarding, markOnboarding]);

  return <JourneyCtx.Provider value={value}>{children}</JourneyCtx.Provider>;
}

export function useJourney() {
  const ctx = useContext(JourneyCtx);
  if (!ctx) throw new Error('useJourney must be used within JourneyProvider');
  return ctx;
}
