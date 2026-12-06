/* The one design question this package leaves open (journeys build): does the
 * guided start take over the page, or happen on the home?
 *
 *   a  Full-page stepper   /start, one question per screen, a rail of steps
 *   b  Cards on the home   the same questions as cards inside "Getting started"
 *
 * Welcome, /start and <GettingStarted /> all read this one switch. */
import { useVariant } from '../../../journeys/variants';

export function useGuidedStartVariant() {
  return useVariant('guided-start', ['a', 'b'], {
    title: 'Guided start',
    a: 'Full-page stepper',
    b: 'Cards on the home',
  });
}
