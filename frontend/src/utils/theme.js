// Light first (consolidation M2): Paper is the default, StaminaChem the other
// light theme, Mint and Amber the two dark ones.
export const THEMES = [
  { id: 'light', label: 'Paper', description: 'Black on white, clean and high-contrast. The default.' },
  { id: 'staminachem', label: 'StaminaChem', description: 'Brand palette: teal and steel blue on soft white.' },
  { id: 'default', label: 'Mint', description: 'The original dark theme: green on charcoal.' },
  { id: 'amber', label: 'Amber', description: 'Warm sepia dark, easier on the eyes at night.' },
];

const VALID = new Set(THEMES.map(t => t.id));
const STORAGE_KEY = 'ca_theme';
export const DEFAULT_THEME = 'light';

export function applyTheme(theme) {
  // Light is the default (consolidation M2): an unknown or missing theme is light.
  const name = VALID.has(theme) ? theme : DEFAULT_THEME;
  if (name === 'default') {
    delete document.documentElement.dataset.theme;
  } else {
    document.documentElement.dataset.theme = name;
  }
  // The type-and-colour version rides along, so the first paint is already
  // in the right version (DesignSystemRoot keeps it in step afterwards).
  applyDesign(getDesign());
}

export function cacheTheme(theme) {
  if (VALID.has(theme)) localStorage.setItem(STORAGE_KEY, theme);
}

export function getCachedTheme() {
  const t = localStorage.getItem(STORAGE_KEY);
  return VALID.has(t) ? t : DEFAULT_THEME;
}

/* Type-and-colour version (A or B), picked in the design-version dock.
 * B is the default. The dock stores the pick under the same key that
 * useVariant('design', …) reads, and ?v.design=a forces it for one page
 * (screenshots). Only the light themes change with it: styles.css keys
 * every version rule on data-theme as well as data-design. */
export const DESIGNS = ['b', 'a'];
export const DESIGN_KEY = 'ca_variant_design';

export function getDesign() {
  try {
    const forced = new URLSearchParams(window.location.search).get('v.design');
    if (DESIGNS.includes(forced)) return forced;
    const stored = localStorage.getItem(DESIGN_KEY);
    if (DESIGNS.includes(stored)) return stored;
  } catch { /* private mode: fall through */ }
  return DESIGNS[0];
}

export function applyDesign(design) {
  document.documentElement.dataset.design = DESIGNS.includes(design) ? design : DESIGNS[0];
}
