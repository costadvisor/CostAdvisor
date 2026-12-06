/* /home — one home behind the logo for everyone. The journey decides what
 * comes first; anyone without a team lands on the market home (the Library
 * works without a team), except New sourcing, whose own home has a no-team
 * view (search, recent lookups, the Library). No journey yet → the picker. */
import { Navigate } from 'react-router-dom';
import { useAuth } from '../../AuthContext';
import { useJourney } from '../../journeys/JourneyContext';
import PriceRiseHome from './homes/PriceRiseHome';
import CategoryHome from './homes/CategoryHome';
import MarketHome from './homes/MarketHome';
import SourcingHome from './homes/SourcingHome';

const HOMES = {
  // Profiles round (2 Dec 2026): each profile starts on the nearest existing
  // home until its own is built (docs/journeys_2026-11/profiles/PLAN.md).
  manage_products: PriceRiseHome,
  buy_new: SourcingHome,
  strategic_view: CategoryHome,
};
// Homes that also serve a person without a team.
const NO_TEAM_HOMES = { buy_new: SourcingHome };

export default function JourneyHome() {
  const { activeTeamId } = useAuth();
  const { journeyKey } = useJourney();
  if (!journeyKey) return <Navigate to="/welcome" replace />;
  const Home = activeTeamId ? (HOMES[journeyKey] || MarketHome) : (NO_TEAM_HOMES[journeyKey] || MarketHome);
  return <Home />;
}
