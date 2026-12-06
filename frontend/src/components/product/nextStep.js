/* One next step per supply line (consolidation fix round, I5), and the
 * line's options (restore round R-FLOW).
 *
 * The server decides WHICH step a line is at, with one rule
 * (backend services/product_home.next_step), and sends its key on the product
 * page (`home.next_step`) and on every working-list line (`line.next_step`,
 * which Portfolio, Suppliers and the supplier page read). This file is
 * the one place that turns that key into words and a button:
 *
 *   build_answer   Prepare negotiation brief   the brief              (above threshold)
 *   prepare        Prepare negotiation         the prep page          (in negotiation / under review)
 *   read_brief     Negotiation brief           the brief              (a role that can't record prices)
 *   add_price      Add prices paid             prices & volumes       (no price paid yet)
 *   check_rise     Analyse price change        the price check        (within threshold)
 *   back_home      Back to Home                                       (agreed)
 *   ask_for_price  Back to Home                                       (no price, a role that can't add it)
 *   fine           Category strategy           the category's Opportunities (at or below should-cost)
 *
 * `onLine` marks the steps that act on the line itself; a list shows those
 * as the line's button. The others lead away from the line (home, a category
 * strategy), so a list row offers "Product page" for them instead.
 *
 * Options (optionsFor): whatever the step, a line with a category and a
 * Library product also offers its category strategy's Opportunities and the
 * Library producers of the product, preset to the line's region. The product
 * page, the brief and the prep show them in one row (./Options.jsx). */
import { briefHref, outcomeHref, priceCheckHref, productHomeHref } from '../lists/listMeta';
import { normalizeRegion } from '../intel/palette';

export const strategyHref = (slug) => `/strategy/${encodeURIComponent(slug)}?tab=opportunities`;

/* The Library producers of a product, on its Producers tab, region preset. */
export function producersHref(pid, region) {
  const r = normalizeRegion(region);
  return `/intelligence/products/${encodeURIComponent(pid)}?tab=makers${r ? `&region=${encodeURIComponent(r)}` : ''}`;
}

export function stepFor(key, id, { categories = [] } = {}) {
  switch (key) {
    case 'build_answer':
      return { key, onLine: true, primary: { label: 'Prepare negotiation brief', to: briefHref(id) } };
    case 'prepare':
      return {
        key, onLine: true,
        primary: { label: 'Prepare negotiation', to: `/negotiate/${id}/prep` },
        secondary: { label: 'Record the outcome', anchor: 'outcome' },
      };
    case 'read_brief':
      return { key, onLine: true, primary: { label: 'Negotiation brief', to: briefHref(id) } };
    case 'add_price':
      return { key, onLine: true, primary: { label: 'Add prices paid', to: `/cost-models/${id}/pricing` } };
    case 'check_rise':
      return { key, onLine: true, primary: { label: 'Analyse price change', to: priceCheckHref(id), anchor: 'price-check' } };
    case 'back_home':
    case 'ask_for_price':
      return { key, onLine: false, primary: { label: 'Back to Home', to: '/home' } };
    default: {
      // At or below should-cost: the category strategy, the one already started first.
      const cat = categories[0];
      if (!cat) return { key: 'fine', onLine: false, primary: { label: 'Back to Home', to: '/home' } };
      return { key: 'fine', onLine: false, primary: { label: 'Category strategy', to: strategyHref(cat.slug) } };
    }
  }
}

/* The product page's step. */
export function nextStepFor(home) {
  return stepFor(home.next_step, home.cost_model_id, { categories: home.strategy?.categories || [] });
}

/* The line's options, for any step. `adopt` names the category to start on
 * click (not started yet, and the reader may edit strategy); a reader who
 * may not start it still opens the category page. A link whose data is
 * missing is left out. */
export function optionsFor(home) {
  if (!home) return [];
  const out = [];
  // The category the team has started; with none started, each candidate
  // (a product can sit on two playbooks' lines; the server sends them by
  // slug, so the first is not necessarily the closest), at most two.
  const cats = home.strategy?.categories || [];
  const started = cats.filter((c) => c.adopted);
  (started.length ? started.slice(0, 1) : cats.slice(0, 2)).forEach((cat) => {
    const start = !cat.adopted && !!home.strategy?.can_edit;
    out.push({
      key: `strategy-${cat.slug}`,
      label: start ? 'Start category strategy' : 'Category strategy',
      detail: cat.name,
      to: strategyHref(cat.slug),
      adopt: start ? cat.slug : null,
    });
  });
  const pid = home.library?.pid;
  if (pid) {
    out.push({
      key: 'producers',
      label: 'Alternative producers',
      detail: normalizeRegion(home.region) || null,
      to: producersHref(pid, home.region),
    });
  }
  return out;
}

/* A home card (J1): the line's step from the one rule when it acts on the
 * line; otherwise the card's own link (an agreed line's outcome), since
 * "back to Home" means nothing on the home itself. */
export function homeNext(item) {
  if (item?.next_step) {
    const step = stepFor(item.next_step, item.cost_model_id);
    if (step.onLine) return step.primary;
  }
  return item?.next;
}

/* A list row (Portfolio, Suppliers, the supplier page): the line's step
 * when it acts on the line, else the line's own page ("Product page"; an Agreed
 * line opens on its recorded outcome). */
export function lineStep(line) {
  const step = stepFor(line.next_step, line.cost_model_id);
  if (step.onLine) return step;
  return {
    ...step,
    primary: { label: 'Product page', to: line.next_step === 'back_home' ? outcomeHref(line.cost_model_id) : productHomeHref(line.cost_model_id) },
  };
}
