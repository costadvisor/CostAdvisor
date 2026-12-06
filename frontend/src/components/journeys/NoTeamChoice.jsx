/* The no-team choice (journeys build): what anyone without a team sees in
 * place of an empty Teams table. Two ways in, side by side, plus a pending
 * invitation first when there is one:
 *
 *   Sample company   → seeds Aquaverde, the person is owner
 *   New team         → name it, the person is owner
 *
 *   <NoTeamChoice />                       after: sample → the journey's story, own team → /start
 *   <NoTeamChoice stay />                  after a sample: stay on this page (RequireTeam re-renders it)
 *   <NoTeamChoice onReady={(id, kind) => …} />
 *   <NoTeamChoice focus="overpay" />       a director: either way lands on the home's team view
 *                                          (default: the person's prefs.home.focus)
 *
 * Used by Welcome (after the journey pick), /start, the Team page, the
 * RequireTeam notice and the homes' getting-started card. */
import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../../AuthContext';
import { useJourney } from '../../journeys/JourneyContext';
import { useTeamStart, sampleLanding, ownTeamLanding, suggestTeamName } from './teamStart';
import { useStartProgress } from './startProgress';
import '../../styles/j-onboarding.css';

const SAMPLE_STORY = {
  manage_products: 'Opens on a ferric chloride line priced 16% above should-cost, in negotiation.',
  buy_new: 'Includes suppliers matched to Library producers, and other producers of each product.',
  strategic_view: 'Opens on every category ranked by savings potential, with owners and actions.',
};
const DIRECTOR_STORY = 'Opens on the team view: every category ranked by savings potential, with owners and actions.';

export default function NoTeamChoice({ journeyKey: jk, focus: focusProp, stay = false, onReady, compact = false, showLibrary }) {
  const { user, pendingInviteCount } = useAuth();
  const { journeyKey: ctxKey, prefs } = useJourney();
  const journeyKey = jk || ctxKey;
  const focus = focusProp !== undefined ? focusProp : (prefs.home?.focus || null);
  const director = journeyKey === 'strategic_view';
  const navigate = useNavigate();
  const { openSample, createTeam, busy, error } = useTeamStart();
  const { finish } = useStartProgress();
  const [name, setName] = useState(() => suggestTeamName(user));

  const done = async (teamId, kind) => {
    if (!teamId) return;
    if (onReady) { onReady(teamId, kind); return; }
    // `stay`: the page the person asked for re-renders, now with sample data.
    // A new own team is empty, so it always goes on to the guided start.
    if (stay && kind === 'sample') return;
    if (kind === 'sample') {
      const to = await sampleLanding(journeyKey, teamId, user?.id, { focus });
      if (journeyKey) await finish(journeyKey, { steps: ['start', 'sample'] });
      navigate(to);
    } else {
      navigate(ownTeamLanding(journeyKey, focus));
    }
  };

  const library = showLibrary ?? (!journeyKey || journeyKey === 'buy_new');

  return (
    <div className={`jo-choice ${compact ? 'compact' : ''}`}>
      {pendingInviteCount > 0 && (
        <div className="jo-invite" role="status">
          <div>
            <div className="jo-invite-title">{pendingInviteCount === 1 ? '1 pending invitation' : `${pendingInviteCount} pending invitations`}</div>
            <div className="jo-invite-sub">Accepting an invitation adds you to that team.</div>
          </div>
          <Link to="/team?tab=requests" className="ca-btn ca-btn-primary ca-btn-sm">View invitation</Link>
        </div>
      )}

      <div className="jo-choice-grid">
        <section className="jo-choice-card jo-sample" aria-labelledby="jo-sample-h">
          <div className="jo-tag">Sample data · separate team</div>
          <h3 id="jo-sample-h" className="jo-choice-title">Sample company</h3>
          <p className="jo-choice-text">
            Aquaverde, a water utility: 10 products, 12 suppliers, three years of prices, with you as owner.
            {' '}{(director ? DIRECTOR_STORY : SAMPLE_STORY[journeyKey]) || ''}
          </p>
          <button type="button" className="ca-btn ca-btn-primary" disabled={!!busy}
            onClick={async () => done(await openSample(), 'sample')}>
            {busy === 'sample' ? 'Opening…' : 'Open sample company'}
          </button>
        </section>

        <section className="jo-choice-card" aria-labelledby="jo-own-h">
          <div className="jo-tag">Own products and prices</div>
          <h3 id="jo-own-h" className="jo-choice-title">New team</h3>
          <p className="jo-choice-text">
            The creator is the team owner; colleagues join from Team. {director
              ? 'Opens on the team view.'
              : 'Continues to the guided start.'}
          </p>
          <form className="jo-inline-form" onSubmit={async (e) => { e.preventDefault(); done(await createTeam(name), 'create'); }}>
            <label className="jo-label" htmlFor="jo-team-name">Team name</label>
            <div className="jo-row">
              <input id="jo-team-name" className="ca-input" value={name} placeholder="e.g. Acme procurement"
                onChange={(e) => setName(e.target.value)} maxLength={128} />
              <button type="submit" className="ca-btn ca-btn-ghost" disabled={!!busy || !name.trim()}>
                {busy === 'create' ? 'Creating…' : 'Create team'}
              </button>
            </div>
          </form>
        </section>
      </div>

      {error && <div className="jo-error" role="alert">{error}</div>}

      {library && (
        <p className="jo-choice-foot">
          The Library works without a team: <Link to="/intelligence/products">Products</Link>
        </p>
      )}
    </div>
  );
}
