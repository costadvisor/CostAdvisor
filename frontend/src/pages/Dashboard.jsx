import { Navigate } from 'react-router-dom';
import { dashboardTarget } from '../components/lists/oldAddresses';

/* The staging Portfolio Dashboard is Portfolio's Overview tab now: its
 * headline figures as charts, then the list (restore round, Nov 2026); its
 * Matrix and Buy Windows views are on Forecast. Old links land on Portfolio. */
export default function Dashboard() {
  return <Navigate to={dashboardTarget()} replace />;
}
