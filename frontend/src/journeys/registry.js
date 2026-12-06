/* The three starting profiles (profiles round, 2 Dec 2026; brief word for word
 * in docs/journeys_2026-11/profiles/BRIEF.md). They replace the November
 * journeys. A profile sets a person's home (what comes first on /home), guided
 * start and setup checklist; the menu is the same for everyone, so no page is
 * hidden by a choice. Keys match backend/app/constants/journeys.py, where the
 * November keys are read as the profile that took over their job:
 *
 *   manage_products  Category management  a product or a few: prices, indexes, forecasts, news; closest Pinpools
 *   buy_new          New sourcing         a new product or a new supplier: discovery to negotiation; closest ECHEMI, Knowde
 *   strategic_view   Portfolio strategy   the whole portfolio and its markets; closest Intratec, consulting reports
 *
 * The public landing page's four "Start where you are" lines are unchanged and
 * no longer match these three word for word.
 */

/* One main menu for every journey (owner review, 24 Nov 2026): the pipeline
 * Indexes → Portfolio → Monitor → Forecast → Negotiate, then Strategy and
 * Intelligence, with the staging site's names. A journey sets the home page and
 * the guided start, not which tools are on the bar, so nothing a buyer had on
 * staging's top menu is hidden. The rest of staging's menus sit under More. */
export const MAIN_MENU = ['indexes', 'portfolio', 'monitor', 'forecast', 'negotiate', 'strategy', 'catalogue'];
export const MORE_MENU = ['suppliers', 'sourcing', 'watchlist', 'contracts', 'recipes', 'alerts', 'price-lists', 'lines', 'producers', 'industries', 'team'];

export const JOURNEYS = {
  manage_products: {
    key: 'manage_products',
    n: 1,
    name: 'Category management',
    short: 'Category management',
    inTheirWords: 'I manage a product or a few products',
    who: 'Category managers',
    promise: 'Track the prices, indexes and forecasts behind your products, follow what moves your category, and act on it.',
    color: 'var(--accent2)',
    firstSteps: ['Prices and should-cost', 'Index moves and forecasts', 'Market news', 'Negotiation'],
    menu: MAIN_MENU,
    more: MORE_MENU,
  },
  buy_new: {
    key: 'buy_new',
    n: 2,
    name: 'New sourcing',
    short: 'New sourcing',
    inTheirWords: 'I need to buy something new',
    who: 'Buyers sourcing a new product or a new supplier',
    promise: 'Understand the market for a product, find and qualify producers, request and compare quotes, and negotiate.',
    color: 'var(--accent)',
    firstSteps: ['The product and its market', 'Producers', 'Quotes', 'Negotiation'],
    menu: MAIN_MENU,
    more: MORE_MENU,
  },
  strategic_view: {
    key: 'strategic_view',
    n: 3,
    name: 'Portfolio strategy',
    short: 'Portfolio strategy',
    inTheirWords: 'I need the strategic picture of our portfolio',
    who: 'Heads of strategy and procurement directors',
    promise: 'See the whole portfolio, where the team overpays and how its markets are moving, and run the category plans.',
    color: 'var(--accent4)',
    firstSteps: ['Portfolio overview', 'Markets', 'Category strategies', 'The plan'],
    menu: MAIN_MENU,
    more: MORE_MENU,
  },
};

export const JOURNEY_ORDER = ['manage_products', 'buy_new', 'strategic_view'];

/* The November journeys' keys, still stored on some people: each reads as the
 * profile that took over its job (the server does the same on the way out). */
export const LEGACY_JOURNEY_KEYS = {
  price_challenge: 'manage_products',
  market_watch: 'manage_products',
  category_strategy: 'strategic_view',
};
export const normalizeJourney = (key) => (key ? (LEGACY_JOURNEY_KEYS[key] || key) : null);

/* The starting-point page's lines, one per profile, in the profile's words. */
export const WELCOME_LINES = JOURNEY_ORDER.map((k) => ({ line: JOURNEYS[k].inTheirWords, journey: k }));

// Menu for someone who has not chosen a journey yet (they mostly see /welcome).
export const DEFAULT_MENU = MAIN_MENU;
