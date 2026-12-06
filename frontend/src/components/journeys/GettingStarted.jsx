/* Setup progress on each home: one slim line, "Setup: 3 of 6 done · Next:
 * … · Continue", until every step is done or the person hides it (restore
 * round R1; it used to be a large first-week checklist card).
 *
 *   <GettingStarted />            // reads the person's journey from JourneyContext
 *
 * Progress comes from the team's own data where there is a trace
 * (GET /api/teams/{id}/onboarding-status → journeys.*); steps that leave no
 * trace (opening a page) tick when Continue opens them. Hidden per person and
 * journey (prefs.onboarding[journey].dismissed); "Restart the guided start"
 * in the journey menu brings it back.
 *
 * Without a team, the price and category journeys need one first: the line
 * becomes the team choice (sample company or a new team). */
import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import api from '../../api';
import { useAuth } from '../../AuthContext';
import { useJourney } from '../../journeys/JourneyContext';
import { useStartProgress } from './startProgress';
import NoTeamChoice from './NoTeamChoice';
import './setup.css';

const chemHref = (c, tab) => (c?.pid
  ? `/intelligence/products/${encodeURIComponent(c.pid)}?${new URLSearchParams({ ...(tab ? { tab } : {}), ...(c.region ? { region: c.region } : {}) })}`
  : '/intelligence/products');
const catHref = (t, tab) => (t.category
  ? `/strategy/${encodeURIComponent(t.category.slug)}${tab ? `?tab=${tab}` : ''}`
  : '/strategy');

/* Each step: key, label, done(ctx), to(ctx); tick = no data trace (ticks when
 * opened); needs = waits for a record (the line, the category); team = needs
 * a team; right = a right from onboarding-status `rights` the step needs. A
 * step whose right the person lacks is left out, so every checklist can be
 * finished by the person it is shown to. */
const PLANS = {
  // Category management: a line priced and checked, negotiated, then the
  // monthly look at drift, the index outlook and an alert.
  manage_products: [
    { key: 'start', label: 'Add a product, its supplier and two prices', right: 'add_lines',
      done: ({ s, ob }) => s.has_two_prices || ob.has('start'), to: () => '/start' },
    { key: 'check', needs: 'line', label: 'Analyse price change', tick: true,
      // A later step on the line (brief, claims, outcome) means it was checked.
      done: ({ s, ob }) => ob.has('check') || s.has_brief || s.has_claims || s.has_outcome,
      to: ({ t }) => (t.line ? `/portfolio/${t.line.id}#price-check` : '/portfolio') },
    { key: 'drift', label: 'Review price drift', tick: true, team: true,
      done: ({ ob }) => ob.has('drift'), to: () => '/monitor' },
    { key: 'outlook', label: 'Review the index outlook', tick: true, team: true,
      done: ({ ob }) => ob.has('outlook'), to: () => '/forecast' },
    { key: 'alert', label: 'Set an index alert',
      done: ({ s }) => s.has_alert, to: () => '/alerts' },
    { key: 'brief', needs: 'line', label: 'Prepare negotiation brief',
      done: ({ s }) => s.has_brief, to: ({ t }) => (t.line ? `/negotiate/${t.line.id}` : '/negotiate') },
    { key: 'outcome', needs: 'line', label: 'Record outcome', right: 'add_lines',
      done: ({ s }) => s.has_outcome, to: ({ t }) => (t.line ? `/portfolio/${t.line.id}#outcome` : '/portfolio') },
  ],
  // New sourcing: a product looked up (no team needed), its producers, one
  // added as a supplier, then a quote recorded.
  buy_new: [
    { key: 'start', label: 'Look up a product',
      done: ({ ob, looked }) => ob.has('start') || looked, to: () => '/start' },
    { key: 'drivers', label: 'Review its cost drivers', tick: true,
      done: ({ ob }) => ob.has('drivers'), to: ({ chem }) => chemHref(chem, 'market') },
    { key: 'makers', label: 'Review its producers', tick: true,
      done: ({ ob }) => ob.has('makers'), to: ({ chem }) => chemHref(chem, 'makers') },
    { key: 'supplier', label: 'Add a producer as a supplier', team: true, right: 'add_suppliers',
      done: ({ s }) => s.has_library_supplier, to: ({ chem }) => chemHref(chem, 'makers') },
    { key: 'quote', label: 'Record a quote', team: true, right: 'add_suppliers',
      done: ({ s }) => s.has_quote, to: () => '/supplier-documents' },
  ],
  // Portfolio strategy: the team view first (the home), then one category
  // worked through to an exported plan.
  strategic_view: [
    { key: 'start', label: 'Take ownership of a category', right: 'own_categories',
      done: ({ s, ob }) => s.owns_category || ob.has('start'), to: () => '/start' },
    { key: 'stand', needs: 'category', label: 'Review Spend Analysis', tick: true,
      done: ({ ob }) => ob.has('stand'), to: ({ t }) => catHref(t, 'spend') },
    { key: 'market', needs: 'category', label: 'Review Strategic Analysis', tick: true,
      done: ({ ob }) => ob.has('market'), to: ({ t }) => catHref(t, 'analysis') },
    { key: 'levers', needs: 'category', label: 'Select opportunities', right: 'own_categories',
      done: ({ s }) => s.has_lever_choice, to: ({ t }) => catHref(t, 'opportunities') },
    { key: 'actions', needs: 'category', label: 'Create actions', right: 'own_categories',
      done: ({ s }) => s.has_action, to: ({ t }) => catHref(t, 'actions') },
    { key: 'share', needs: 'category', label: 'Export plan', tick: true,
      done: ({ ob }) => ob.has('share'),
      to: ({ t }) => (t.category ? `/strategy/${encodeURIComponent(t.category.slug)}/plan` : '/strategy') },
  ],
};

const NEEDS_TEAM_TEXT = {
  manage_products: 'Category management works on a team’s products, suppliers and prices.',
  strategic_view: 'Portfolio strategy works on a team’s spend, categories and actions.',
};

export default function GettingStarted() {
  const { activeTeamId } = useAuth();
  const { journey, journeyKey, onboarding, prefs } = useJourney();
  const { finish } = useStartProgress();
  const navigate = useNavigate();
  const [status, setStatus] = useState(null);

  useEffect(() => {
    if (!activeTeamId) { setStatus(null); return undefined; }
    let alive = true;
    api.get(`/api/teams/${activeTeamId}/onboarding-status`)
      .then(({ data }) => { if (alive) setStatus(data); })
      .catch(() => { if (alive) setStatus({}); });
    return () => { alive = false; };
  }, [activeTeamId]);

  const plan = journeyKey ? PLANS[journeyKey] : null;
  const ctx = useMemo(() => {
    // The product the person last looked up, else one the team follows.
    const lc = prefs.home?.lastChemical || status?.targets?.chemical;
    return {
      s: status?.journeys?.[journeyKey] || {},
      t: status?.targets || {},
      ob: new Set(onboarding.done || []),
      chem: lc ? { ...lc, region: prefs.home?.region } : null,
      // A product looked up in the guided start or on any Library page.
      looked: !!prefs.home?.lastChemical || (Array.isArray(prefs.home?.recent) && prefs.home.recent.length > 0),
    };
  }, [status, journeyKey, onboarding.done, prefs.home]);

  if (!plan || onboarding.dismissed) return null;
  if (activeTeamId && !status) return null; // no flash of a wrong count
  const style = { '--jc': journey.color };
  const dismiss = () => finish(journeyKey, { steps: [], dismissed: true });

  // No team: Category management and Portfolio strategy need one first.
  if (!activeTeamId && journeyKey !== 'buy_new') {
    return (
      <section className="hs-team" style={style} aria-labelledby="hs-team-h">
        <div className="hs-team-head">
          <div>
            <h2 id="hs-team-h" className="hs-team-title">Team required</h2>
            <p className="hs-team-sub">{NEEDS_TEAM_TEXT[journeyKey]}</p>
          </div>
          <button type="button" className="hs-x" onClick={dismiss} aria-label="Hide">×</button>
        </div>
        <NoTeamChoice journeyKey={journeyKey} compact />
      </section>
    );
  }

  const rights = status?.rights || {};
  const items = plan.filter((it) => !it.right || !activeTeamId || rights[it.right] !== false).map((it) => {
    const blocked = it.team && !activeTeamId;
    // A step that opens a record (the line, the category) waits for one.
    const waiting = !!it.needs && !ctx.t[it.needs];
    return { ...it, blocked, waiting, isDone: !blocked && !waiting && !!it.done(ctx) };
  });
  const doneCount = items.filter((i) => i.isDone).length;
  if (doneCount === items.length) return null;
  const next = items.find((i) => !i.isDone && !i.blocked && !i.waiting);
  const pct = Math.round((doneCount / items.length) * 100);

  const go = () => {
    if (!next) return;
    if (next.tick) finish(journeyKey, { steps: [next.key] });
    navigate(next.to(ctx));
  };

  return (
    <div className="hs-setup" style={style} role="status" aria-label="Setup progress">
      <span className="hs-setup-label">Setup</span>
      <span className="hs-setup-count">{doneCount} of {items.length} done</span>
      <span className="hs-setup-bar" aria-hidden><span style={{ width: `${pct}%` }} /></span>
      {next && <span className="hs-setup-next">Next: {next.label}</span>}
      <span className="hs-setup-spacer" />
      {next && <button type="button" className="ca-btn ca-btn-ghost ca-btn-sm" onClick={go}>Continue</button>}
      <button type="button" className="hs-x" onClick={dismiss} aria-label="Hide setup"
        title="Hide. The profile menu's “Restart the guided start” brings it back.">×</button>
    </div>
  );
}
