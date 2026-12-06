/* /start — the profile's guided first run (journeys build; profiles round,
 * 2 Dec 2026). Short, skippable, and it ends on a real page, not on a "done!"
 * screen. Each profile uses the nearest November start until its own is built:
 *
 *   manage_products  which product and supplier → what you paid and what they
 *                    ask now → the product home ("is this rise fair?")
 *   buy_new          which product and your region → its Library page
 *   strategic_view   which categories are yours → the category's "where we stand"
 *
 * Each offers "or show me on a sample company". The step and the picks live
 * in the URL (?step=2&pid=…), so Back works and a step can be linked to.
 * Layout follows the 'guided-start' design switch (stepper or cards). */
import { useCallback } from 'react';
import { Link, Navigate, useSearchParams } from 'react-router-dom';
import { useJourney } from '../../../journeys/JourneyContext';
import MarketStart from './MarketStart';
import CategoryStart from './CategoryStart';
import PriceRiseStart from './PriceRiseStart';
import { useGuidedStartVariant } from './variant';
import '../../../styles/j-onboarding.css';
import '../welcome.css';

export const FLOWS = {
  manage_products: PriceRiseStart,
  buy_new: MarketStart,
  strategic_view: CategoryStart,
};

export default function GuidedStart() {
  const { journey, journeyKey } = useJourney();
  const [params, setParams] = useSearchParams();
  const v = useGuidedStartVariant();

  const step = Math.max(0, (parseInt(params.get('step'), 10) || 1) - 1);
  const setStep = useCallback((i) => {
    setParams((p) => { const n = new URLSearchParams(p); n.set('step', String(i + 1)); return n; });
    window.scrollTo(0, 0);
  }, [setParams]);
  const syncUrl = useCallback((patch) => {
    setParams((p) => {
      const n = new URLSearchParams(p);
      Object.entries(patch).forEach(([k, val]) => { if (val == null || val === '') n.delete(k); else n.set(k, val); });
      return n;
    }, { replace: true });
  }, [setParams]);

  if (!journeyKey) return <Navigate to="/welcome" replace />;
  const Flow = FLOWS[journeyKey] || MarketStart;

  return (
    <div className="ca-page jo-page ca-fade-in">
      <div className="jo-top">
        <span className="jo-eyebrow" style={{ '--jc': journey.color }}>
          <span className="jn-dot" aria-hidden /> Guided start · {journey.name}
        </span>
        <Link to="/home" className="jo-skip">Skip to home</Link>
      </div>
      <Flow layout={v === 'b' ? 'cards' : 'stepper'} step={step} setStep={setStep} params={params} syncUrl={syncUrl} />
    </div>
  );
}
