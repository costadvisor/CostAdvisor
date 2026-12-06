/* Guided-start progress in the person's prefs (journeys build).
 *
 * prefs.onboarding[journey] = { done: [stepKey], dismissed }   (JourneyContext)
 * prefs.home.region / prefs.home.lastChemical                  (J3 picks)
 *
 * `finish` folds the onboarding tick and any home fields into one save, built
 * on the latest prefs (savePrefs' function form), so it never undoes a write
 * made just before it. */
import { useCallback } from 'react';
import { useJourney } from '../../journeys/JourneyContext';

export const START_STEP = 'start';

export function useStartProgress() {
  const { prefs, savePrefs, journeyKey } = useJourney();

  const isDone = useCallback((key, step = START_STEP) => {
    const ob = prefs.onboarding?.[key || journeyKey];
    return !!ob?.done?.includes(step);
  }, [prefs.onboarding, journeyKey]);

  /* Tick `steps` for `key` (default: the guided start) and merge `home`. */
  const finish = useCallback((key, { steps = [START_STEP], home = null, dismissed } = {}) => {
    const k = key || journeyKey;
    if (!k) return Promise.resolve();
    return savePrefs((latest) => {
      const cur = latest.onboarding?.[k] || { done: [], dismissed: false };
      const next = { ...cur, done: Array.from(new Set([...(cur.done || []), ...steps])) };
      if (dismissed !== undefined) next.dismissed = dismissed;
      const patch = { onboarding: { ...(latest.onboarding || {}), [k]: next } };
      if (home) patch.home = { ...(latest.home || {}), ...home };
      return patch;
    });
  }, [savePrefs, journeyKey]);

  return { isDone, finish, prefs };
}
