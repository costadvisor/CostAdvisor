/* Every destination in the app, in one place (local journeys build, Nov 2026).
 *
 * The journey menus, the "All tools" panel, the customise dialog and the home
 * pages all read this list, so a page is named and described once. Groups follow
 * the seven steps the website already uses (Discover → Model → Watch →
 * Anticipate → Negotiate → Plan → Act), plus Team and Staff.
 *
 * Staff tools are not in this list: they live in the Staff area (/staff, its
 * own side menu, STAFF_TOOLS below). Staff see one "Staff" entry here instead,
 * and buyers see nothing of it.
 *
 * `needs`: who may see the entry —
 *   team          the person has an active team (workspace pages)
 *   contracts     the contracts permission probe (Navbar's /contracts/can-access)
 *   superAdmin    platform super admins
 *   supportStaff  the Support Agent platform role (or super admin)
 *   staff         any platform staff: super admin for now
 */

export const GROUPS = [
  { key: 'discover', label: 'Discover', hint: 'The shared library: chemicals, makers, reports, indexes' },
  { key: 'model', label: 'Model', hint: 'What you buy and what it should cost' },
  { key: 'watch', label: 'Watch', hint: 'Where you overpay and what moved' },
  { key: 'anticipate', label: 'Anticipate', hint: 'Where prices are heading' },
  { key: 'negotiate', label: 'Negotiate', hint: 'Prepare and run a price talk' },
  { key: 'plan', label: 'Plan & act', hint: 'Category strategy, levers and actions' },
  { key: 'team', label: 'Team & account', hint: 'People, settings, help' },
];

export const TOOLS = [
  // Discover — the Library
  { key: 'catalogue', label: 'Intelligence', path: '/intelligence/products', group: 'discover', desc: 'Product market intelligence: cost trend by region, end uses, producers' },
  { key: 'lines', label: 'Product lines', path: '/intelligence/lines', group: 'discover', desc: 'Market reports and demand by product line' },
  { key: 'industries', label: 'Industries', path: '/intelligence/categories', group: 'discover', desc: 'End-use industries and their product demand' },
  { key: 'producers', label: 'Producers', path: '/intelligence/suppliers', group: 'discover', desc: 'Producer profiles, capacities and competitive overlap' },
  { key: 'indexes', label: 'Indexes', path: '/index-library', group: 'discover', desc: 'Commodity and cost indexes behind every should-cost', needs: ['team'] },
  { key: 'dimensions', label: 'Dimensions', path: '/dimensions', group: 'discover', desc: 'Products by industry and function', needs: ['team'] },

  // Model — the Workspace
  { key: 'portfolio', label: 'Portfolio', path: '/portfolio', group: 'model', desc: 'Purchased products with live should-cost, spend and savings potential', needs: ['team'] },
  { key: 'suppliers', label: 'Suppliers', path: '/suppliers', group: 'model', desc: 'Supplier spend, prices and performance', needs: ['team'] },
  { key: 'new-model', label: 'New cost model', path: '/cost-models/new', group: 'model', desc: 'Build a should-cost from weighted index lines', needs: ['team'] },
  // /formulas is the buyer's formula page again (restore round, R-FORMULAS); staff upkeep is /staff/recipes.
  { key: 'recipes', label: 'Formulas', path: '/formulas', group: 'model', desc: 'Cost formulas by region, and your team\'s own', needs: ['team'] },
  // One flow reads a supplier PDF, then asks: prices paid, or a quote to check (C4).
  // The old key stays so saved menus keep it; /price-lists and /quotes redirect.
  { key: 'price-lists', label: 'Quotes & price lists', path: '/supplier-documents', group: 'model', desc: 'Import a supplier PDF: record prices paid, or check a quote', needs: ['team'] },
  { key: 'ai-modeler', label: 'AI cost modeler', path: '/ai-cost-modeler', group: 'model', desc: 'Draft a cost structure for a product with no formula', needs: ['team'] },
  { key: 'scenarios', label: 'Scenarios', path: '/scenarios', group: 'model', desc: 'Typical cost splits to start a model from', needs: ['team'] },
  { key: 'products', label: 'Product records', path: '/products', group: 'model', desc: 'Product master data: names, units and catalogue links', needs: ['team'] },

  // Watch
  // Dashboard, Monitor and Forecast are views of My products now (C1); the old
  // keys stay so saved menus keep working, and their old paths redirect.
  { key: 'monitor', label: 'Monitor', path: '/monitor', group: 'watch', desc: 'Price drift, index moves, upcoming triggers and the radar', needs: ['team'] },
  { key: 'alerts', label: 'Alerts', path: '/alerts', group: 'watch', desc: 'Alerts on index moves and price gaps', needs: ['team'] },
  { key: 'contracts', label: 'Contracts', path: '/contracts', group: 'watch', desc: 'Contracts, renewal and notice dates', needs: ['team', 'contracts'] },

  // Anticipate
  { key: 'forecast', label: 'Forecast', path: '/forecast', group: 'anticipate', desc: 'Index outlook, buy windows and price volatility', needs: ['team'] },

  // Negotiate
  { key: 'negotiate', label: 'Negotiate', path: '/negotiate', group: 'negotiate', desc: 'Negotiation briefs and preparation, ranked by savings potential', needs: ['team'] },

  // Plan & act
  { key: 'strategy', label: 'Strategy', path: '/strategy', group: 'plan', desc: 'Category strategy: analysis, spend, opportunities and actions', needs: ['team'] },
  { key: 'sourcing', label: 'Sourcing requests', path: '/sourcing', group: 'plan', desc: 'Requests for information, samples and quotes; quotes side by side and the award', needs: ['team'] },
  { key: 'watchlist', label: 'Watchlist', path: '/watchlist', group: 'plan', desc: 'Competitors, startups and producers the team follows, with their events', needs: ['team'] },

  // Team & account
  { key: 'team', label: 'Team', path: '/team', group: 'team', desc: 'Members, invitations, roles and data sources' },
  { key: 'support', label: 'Support', path: '/support', group: 'team', desc: 'Help articles and support requests' },
  { key: 'profile', label: 'Profile', path: '/profile', group: 'team', desc: 'Account details, display and notifications' },

  // The one way into the Staff area, for staff only (super admins and the
  // Support Agent role). `keywords` keep the old tool names findable in All tools.
  // Not pinnable: the bar already carries a Staff button for staff.
  { key: 'staff', label: 'Staff', path: '/staff', group: 'team', desc: 'Platform upkeep: users, data, library content, support', needs: ['supportStaff'], noPin: true,
    keywords: 'admin users teams requests data refresh data quality validation curation index sourcing support console formula upkeep recipe formulas formula region grid what\'s left' },
];

export const TOOL_BY_KEY = Object.fromEntries(TOOLS.map((t) => [t.key, t]));

/* Can this person see this tool? `ctx` = { hasTeam, canContracts, isSuperAdmin, isSupportStaff } */
export function canSee(tool, ctx) {
  return (tool.needs || []).every((n) => {
    switch (n) {
      case 'team': return ctx.hasTeam;
      case 'contracts': return ctx.canContracts;
      case 'superAdmin': return ctx.isSuperAdmin;
      case 'supportStaff': return ctx.isSupportStaff || ctx.isSuperAdmin;
      case 'staff': return ctx.isSuperAdmin;
      default: return true;
    }
  });
}

/* No tool in this list waits only for a team any more (the staff tools that do
 * moved to the Staff area, which says so itself), so nothing is listed greyed.
 * Kept because the journey context still asks. */
export function lockedReason() {
  return null;
}

/* The Staff area's own menu (/staff). One list drives the side menu, the
 * per-tool access check and the Overview's links; App.jsx has a route for each.
 *
 * `needs` uses the same words as TOOLS. `team` here means the tool reads
 * through a team's permissions, so staff without an active team are told to
 * pick one rather than shown an empty screen. `oldPath` is the address the tool
 * had in the buyer app; it redirects here. */
export const STAFF_SECTIONS = [
  { key: 'people', label: 'People' },
  { key: 'data', label: 'Index data' },
  { key: 'content', label: 'Library content' },
  { key: 'internal', label: 'Internal' },
];

export const STAFF_TOOLS = [
  { key: 'overview', label: 'Overview', path: '/staff', desc: 'What needs staff attention today', needs: ['supportStaff'] },
  { key: 'users', label: 'Users and teams', path: '/staff/users', oldPath: '/admin', section: 'people', desc: 'Users, teams, access and demo requests, plans, roles, regions, audit log', needs: ['superAdmin'] },
  { key: 'support', label: 'Support console', path: '/staff/support', oldPath: '/support-console', section: 'people', desc: 'Customer threads, canned replies and help articles', needs: ['supportStaff'] },
  { key: 'refresh', label: 'Data refresh', path: '/staff/refresh', oldPath: '/refresh-status', section: 'data', desc: 'How every index gets its data, and what broke', needs: ['superAdmin'] },
  { key: 'data-quality', label: 'Data quality', path: '/staff/data-quality', oldPath: '/validation', section: 'data', desc: 'Contradictions and gaps per index', needs: ['superAdmin'] },
  { key: 'index-sourcing', label: 'Index sourcing', path: '/staff/index-sourcing', oldPath: '/index-sourcing', section: 'data', desc: 'Sourcing facts per region', needs: ['superAdmin'] },
  { key: 'curation', label: 'Curation', path: '/staff/curation', oldPath: '/curation', section: 'content', desc: 'Review recipes, approve text, decide raw values, stale text', needs: ['superAdmin'] },
  { key: 'recipes', label: 'Formula upkeep', path: '/staff/recipes', oldPath: '/formulas', section: 'content', desc: 'The formula library: add, edit and cover regions', needs: ['superAdmin', 'team'] },
  { key: 'recipe-grid', label: 'Formula × region grid', path: '/staff/recipe-grid', oldPath: '/intelligence/combos', section: 'content', desc: 'Every formula in every region, with its trust grade', needs: ['superAdmin', 'team'] },
  { key: 'whats-left', label: 'What\'s left', path: '/staff/whats-left', oldPath: '/preview', section: 'internal', desc: 'What still needs an account, a signature or a dataset', needs: ['superAdmin'] },
];

export const STAFF_TOOL_BY_KEY = Object.fromEntries(STAFF_TOOLS.map((t) => [t.key, t]));

/* Can this person open this staff tool? A team is not part of the role check:
 * the Staff area lists a team-bound tool to staff without a team and says why
 * it waits (staffToolNeedsTeam). */
export function canOpenStaffTool(tool, ctx) {
  return canSee({ needs: (tool.needs || []).filter((n) => n !== 'team') }, ctx);
}
export function staffToolNeedsTeam(tool, ctx) {
  return (tool.needs || []).includes('team') && !ctx.hasTeam;
}

/* The tool a path belongs to (longest matching prefix), for highlighting. */
export function toolForPath(pathname) {
  let best = null;
  for (const t of TOOLS) {
    if (pathname === t.path || pathname.startsWith(`${t.path}/`)) {
      if (!best || t.path.length > best.path.length) best = t;
    }
  }
  return best;
}
