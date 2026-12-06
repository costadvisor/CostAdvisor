import { useEffect } from 'react';
import { Routes, Route, Navigate, Outlet, useLocation, useParams } from 'react-router-dom';
import ProtectedRoute, { RequireTeam } from './ProtectedRoute';
import JourneyNav from './components/nav/JourneyNav';
import { useCameFromTracker } from './components/nav/cameFrom';
import DesignSystemRoot from './components/ui/DesignSystemRoot';
import IndexPage from './pages/indexes/IndexPage';
import SupplierDocuments from './pages/supplierdocs/SupplierDocuments';
import SupplierPage from './pages/suppliers/SupplierPage';
import { useJourney } from './journeys/JourneyContext';
import Welcome from './pages/journeys/Welcome';
import JourneyHome from './pages/journeys/JourneyHome';
import GuidedStart from './pages/journeys/onboarding/GuidedStart';
import StrategyPlanPage from './pages/strategy/StrategyPlanPage';
import ErrorBoundary from './components/ErrorBoundary';
import Footer from './components/Footer';
import ImpersonationBar from './components/ImpersonationBar';
import { ToastProvider } from './components/Toast';
import Login from './pages/Login';
import CostModelBuilder from './pages/CostModelBuilder';
import Evolution from './pages/Evolution';
import Squeeze from './pages/Squeeze';

import Pricing from './pages/Pricing';
import Dashboard from './pages/Dashboard';
import Suppliers from './pages/Suppliers';
import SupplierPurchases from './pages/SupplierPurchases';
import Products from './pages/Products';
import Admin from './pages/Admin';
import Formulas from './pages/Formulas';
import Alerts from './pages/Alerts';
import QuoteExtraction from './pages/QuoteExtraction';
import Contracts from './pages/Contracts';
import Curation from './pages/Curation';
import Support from './pages/Support';
import SupportConsole from './pages/SupportConsole';
import Scenarios from './pages/Scenarios';
import Dimensions from './pages/Dimensions';
import Validation from './pages/Validation';
import PriceListImport from './pages/PriceListImport';
import IndexSourcing from './pages/IndexSourcing';
import RefreshStatus from './pages/RefreshStatus';
import AiCostModeler from './pages/AiCostModeler';
import Team from './pages/Team';
import Privacy from './pages/Privacy';
import Profile from './pages/Profile';
import Terms from './pages/Terms';
import NotFound from './pages/NotFound';
import IndexLibraryArea from './pages/workspace/IndexLibraryArea';
import PortfolioArea from './pages/workspace/PortfolioArea';
import ProductDetailArea from './pages/workspace/ProductDetailArea';
import MonitorArea from './pages/workspace/MonitorArea';
import ForecastArea from './pages/workspace/ForecastArea';
import NegotiateArea from './pages/workspace/NegotiateArea';
import NegotiateDetailArea from './pages/workspace/NegotiateDetailArea';
import NegotiationPrepArea from './pages/workspace/NegotiationPrepArea';
import IntelligenceArea from './pages/workspace/IntelligenceArea';
import IntelligenceComboArea from './pages/workspace/IntelligenceComboArea';
import WhatsLeft from './pages/WhatsLeft';
import StaffLayout, { StaffOrPage, StaffRedirect } from './pages/staff/StaffLayout';
import StaffOverview from './pages/staff/StaffOverview';
import ProductsPage from './pages/intel/ProductsPage';
import ProductDetailPage from './pages/intel/ProductDetailPage';
import LinesPage from './pages/intel/LinesPage';
import LineDetailPage from './pages/intel/LineDetailPage';
import CategoriesPage from './pages/intel/CategoriesPage';
import IndustryDetailPage from './pages/intel/IndustryDetailPage';
import SuppliersPage from './pages/intel/SuppliersPage';
import SupplierDetailPage from './pages/intel/SupplierDetailPage';
import StrategyLandingPage from './pages/strategy/StrategyLandingPage';
import StrategyCategoryPage from './pages/strategy/StrategyCategoryPage';
import OptionsPage from './pages/strategy/OptionsPage';
import SourcingList from './pages/sourcing/SourcingList';
import NewRequest from './pages/sourcing/NewRequest';
import RequestPage from './pages/sourcing/RequestPage';
import WatchlistPage from './pages/watchlist/WatchlistPage';
import { useAuth } from './AuthContext';

// The legacy brief page left the Negotiation journey and had no link to prep;
// old links and bookmarks land on the Negotiate brief, query kept.
function LegacyBriefRedirect() {
  const { costModelId } = useParams();
  const { search } = useLocation();
  return <Navigate to={`/negotiate/${costModelId}${search}`} replace />;
}

/* A staff tool at a buyer's old address: staff (super admins) get the nested
 * routes; everyone else is sent to `to(params)`, query and hash kept. */
function StaffOnlyOr({ to }) {
  const { user } = useAuth();
  const params = useParams();
  const { search, hash } = useLocation();
  if (user?.is_super_admin) return <Outlet />;
  return <Navigate to={`${to(params)}${search}${hash}`} replace />;
}

/* One builder per model: unkeyed, moving between /cost-models/new and a model
 * (or two models) kept the last one's state, such as its not-found card or
 * its formula on the New page. */
function CostModelBuilderRoute() {
  const { costModelId } = useParams();
  return <CostModelBuilder key={costModelId || 'new'} />;
}

/* A new page opens at its top: the window kept the last page's scroll, so the
 * catalogue opened from the home already scrolled past its header. Only a new
 * path counts (a filter or tab in the query string keeps its place), and a
 * link to an anchor (#outcome, #price-check) is left to the page that scrolls
 * to it. */
function ScrollToTop() {
  const { pathname, hash } = useLocation();
  useEffect(() => {
    if (hash) return;
    window.scrollTo(0, 0);
  }, [pathname]); // eslint-disable-line react-hooks/exhaustive-deps
  return null;
}

// Sign-in, "/" and the logo land here: the picker until a journey is chosen.
function HomeRedirect() {
  const { journeyKey } = useJourney();
  return <Navigate to={journeyKey ? '/home' : '/welcome'} replace />;
}

export default function App() {
  const { user } = useAuth();
  const location = useLocation();
  useCameFromTracker(); // for "back" links that return where the person came from

  return (
    <ToastProvider>
      <ScrollToTop />
      {user && <JourneyNav />}
      <div style={{ flex: 1, minWidth: 0 }}>
        {/* A page crash replaces only the page: the nav stays, and moving to
            another path clears it. The boundary in main.jsx is the last resort. */}
        <ErrorBoundary resetKey={location.pathname}>
          <Routes>
            <Route path="/login" element={<Login />} />
            <Route path="/privacy" element={<Privacy />} />
            <Route path="/terms" element={<Terms />} />
            <Route element={<ProtectedRoute />}>
              {/* These work without a team: /team is where a team-less user
                  creates or joins one. */}
              {/* "/" is your home: the journey picker until you choose one,
                  then your journey's home (it used to be Team admin). */}
              <Route path="/" element={<HomeRedirect />} />
              <Route path="/welcome" element={<Welcome />} />
              <Route path="/home" element={<JourneyHome />} />
              <Route path="/start" element={<GuidedStart />} />
              <Route path="/team" element={<Team />} />
              <Route path="/profile" element={<Profile />} />
              {/* Old staff address: the Staff area below has it now (query kept). */}
              <Route path="/admin" element={<StaffRedirect to="/staff/users" />} />
              {/* Handles "no team" itself: the FAQ still works, and the form
                  gives way to the support email. */}
              <Route path="/support" element={<Support />} />
              {/* Old staff addresses: each lands on its tool in the Staff area. */}
              <Route path="/support-console" element={<StaffRedirect to="/staff/support" />} />
              <Route path="/validation" element={<StaffRedirect to="/staff/data-quality" />} />
              <Route path="/index-sourcing" element={<StaffRedirect to="/staff/index-sourcing" />} />
              <Route path="/refresh-status" element={<StaffRedirect to="/staff/refresh" />} />
              <Route path="/curation" element={<StaffRedirect to="/staff/curation" />} />
              <Route path="/preview" element={<StaffRedirect to="/staff/whats-left" />} />
              {/* The Staff area (consolidation C7): every staff tool behind one
                  door, with its own side menu. The layout lets in super admins
                  and support agents (the Support console, as before, is the
                  only tool a support agent opens); anyone else gets the plain
                  404, so buyers never see it. Tools that read through a team
                  say so in the layout when staff have no active team. */}
              <Route path="/staff" element={<StaffLayout />}>
                <Route index element={<StaffOverview />} />
                <Route path="users" element={<Admin />} />
                <Route path="support" element={<SupportConsole />} />
                <Route path="refresh" element={<RefreshStatus />} />
                <Route path="data-quality" element={<Validation />} />
                <Route path="index-sourcing" element={<IndexSourcing />} />
                <Route path="curation" element={<Curation />} />
                <Route path="recipes" element={<Formulas />} />
                <Route path="recipe-grid" element={<IntelligenceArea />} />
                <Route path="whats-left" element={<WhatsLeft />} />
                <Route path="*" element={<NotFound />} />
              </Route>
              {/* Recipe upkeep and the recipe grid: super admins land on them in
                  the Staff area, team or not. Anyone else gets them where they
                  were, behind the team check (what a buyer sees at /formulas is
                  the recipes package's call). */}
              <Route path="/formulas" element={<StaffOrPage to="/staff/recipes" />}>
                <Route element={<RequireTeam />}>
                  <Route index element={<Formulas />} />
                </Route>
              </Route>
              <Route path="/intelligence/combos" element={<StaffOrPage to="/staff/recipe-grid" />}>
                <Route element={<RequireTeam />}>
                  <Route index element={<IntelligenceArea />} />
                </Route>
              </Route>
              {/* Intelligence layer (demo build, DEMO_BUILD_SPEC §7). The static
                  segments below outrank the `:costModelId` param route — react-router
                  6 ranks by specificity, not order, across both layout groups — so
                  /intelligence/products never resolves as a cost model id. The
                  catalogue is shared reference data, so it needs no team. */}
              <Route path="/intelligence" element={<Navigate to="/intelligence/products" replace />} />
              <Route path="/intelligence/products" element={<ProductsPage />} />
              {/* One index, its own page (C5). Shared reference, so no team needed to open it. */}
              <Route path="/indexes/:commodityId" element={<IndexPage />} />
              <Route path="/intelligence/products/:pid" element={<ProductDetailPage />} />
              <Route path="/intelligence/lines" element={<LinesPage />} />
              <Route path="/intelligence/lines/:lineRef" element={<LineDetailPage />} />
              <Route path="/intelligence/categories" element={<CategoriesPage />} />
              <Route path="/intelligence/categories/:industrySlug" element={<IndustryDetailPage />} />
              <Route path="/intelligence/suppliers" element={<SuppliersPage />} />
              <Route path="/intelligence/suppliers/:id" element={<SupplierDetailPage />} />

              {/* Old addresses that only redirect. They sit before the team check,
                  so the address bar moves on even for someone with no team (staff);
                  the page they land on then asks for a team if it needs one. */}
              <Route path="/cost-models/:costModelId/brief" element={<LegacyBriefRedirect />} />
              <Route path="/indexes" element={<Navigate to="/index-library" replace />} />
              <Route path="/fx-rates" element={<Navigate to="/index-library" replace />} />
              <Route path="/dashboard" element={<Dashboard />} />
              <Route path="/quotes" element={<QuoteExtraction />} />
              <Route path="/price-lists" element={<PriceListImport />} />
              <Route path="/suppliers/:supplierId/purchases" element={<SupplierPurchases />} />
              {/* The old per-product analysis (combo ID card): a buyer lands on the
                  product page, which carries its cost lines and price check, with the
                  chemical page one click away for the cycle, seasonality and swings.
                  Staff keep the card (it reports how a product resolves to a combo). */}
              <Route path="/intelligence/:costModelId" element={<StaffOnlyOr to={(p) => `/portfolio/${encodeURIComponent(p.costModelId)}`} />}>
                <Route element={<RequireTeam />}>
                  <Route index element={<IntelligenceComboArea />} />
                </Route>
              </Route>

              {/* Everything below reads team data and waits for a team. */}
              <Route element={<RequireTeam />}>
                <Route path="/cost-models/new" element={<CostModelBuilderRoute />} />
                <Route path="/cost-models/:costModelId" element={<CostModelBuilderRoute />} />
                <Route path="/cost-models/:costModelId/evolution" element={<Evolution />} />

                <Route path="/cost-models/:costModelId/pricing" element={<Pricing />} />
                <Route path="/cost-models/:costModelId/squeeze" element={<Squeeze />} />
                <Route path="/products" element={<Products />} />
                <Route path="/suppliers" element={<Suppliers />} />
                <Route path="/suppliers/:supplierId" element={<SupplierPage />} />
                <Route path="/supplier-documents" element={<SupplierDocuments />} />
                <Route path="/alerts" element={<Alerts />} />
                <Route path="/contracts" element={<Contracts />} />
                <Route path="/scenarios" element={<Scenarios />} />
                <Route path="/dimensions" element={<Dimensions />} />
                <Route path="/ai-cost-modeler" element={<AiCostModeler />} />
                <Route path="/index-library" element={<IndexLibraryArea />} />
                <Route path="/portfolio" element={<PortfolioArea />} />
                {/* Monitor and Forecast are pages again (restore round); Portfolio's
                    tabs render the same views. */}
                <Route path="/monitor" element={<MonitorArea />} />
                <Route path="/forecast" element={<ForecastArea />} />
                <Route path="/portfolio/:costModelId" element={<ProductDetailArea />} />
                <Route path="/negotiate" element={<NegotiateArea />} />
                <Route path="/negotiate/:costModelId/prep" element={<NegotiationPrepArea />} />
                <Route path="/negotiate/:costModelId" element={<NegotiateDetailArea />} />
                {/* The Wave 3 combo grid used to own /intelligence; it keeps a home
                    at /intelligence/combos (above, next to /formulas). */}
                {/* Combo grain is the library's own; the cost-model route resolves a
                    product to the same combo and reports how it got there. */}
                <Route path="/intelligence/combo/:templateId/:region" element={<IntelligenceComboArea />} />
                <Route path="/strategy" element={<StrategyLandingPage />} />
                {/* Profiles round (C2): options across categories. */}
                <Route path="/strategy/options" element={<OptionsPage />} />
                <Route path="/strategy/:slug" element={<StrategyCategoryPage />} />
                <Route path="/strategy/:slug/plan" element={<StrategyPlanPage />} />
                {/* New sourcing (profiles round, Phase B): the team's sourcing requests. */}
                <Route path="/sourcing" element={<SourcingList />} />
                <Route path="/sourcing/new" element={<NewRequest />} />
                <Route path="/sourcing/:id" element={<RequestPage />} />
                {/* Company watchlist (profiles round, Phase C1): companies the team follows. */}
                <Route path="/watchlist" element={<WatchlistPage />} />
              </Route>
            </Route>
            <Route path="*" element={<NotFound />} />
          </Routes>
        </ErrorBoundary>
        {user && <ImpersonationBar />}
        <DesignSystemRoot />
      </div>
      <Footer />
    </ToastProvider>
  );
}
