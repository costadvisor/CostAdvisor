/* "Or show me on a sample company" — the quiet way out of every guided start.
 * Opens (or re-opens: one per person) the Aquaverde sample team, makes it the
 * active team and lands where this journey's story starts on it. */
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../../../AuthContext';
import { useTeamStart, sampleLanding } from '../../../components/journeys/teamStart';
import { useStartProgress } from '../../../components/journeys/startProgress';

export default function SampleLine({ journeyKey, pid, region, text }) {
  const navigate = useNavigate();
  const { teams, user, activeTeamId } = useAuth();
  const { openSample, busy, error } = useTeamStart();
  const { finish } = useStartProgress();
  const hasSample = (teams || []).some((t) => (t.name || '').startsWith('Sample: Aquaverde'));
  // Already looking at Aquaverde (a sample or the demo team): nothing to offer.
  const current = (teams || []).find((t) => t.id === activeTeamId);
  if ((current?.name || '').includes('Aquaverde')) return null;

  const go = async () => {
    const id = await openSample();
    if (!id) return;
    const to = await sampleLanding(journeyKey, id, user?.id, { pid, region });
    await finish(journeyKey, { steps: ['start', 'sample'] });
    navigate(to);
  };

  return (
    <div className="jo-sample-line">
      <span>{text || 'Sample company'}</span>
      <button type="button" className="jo-link-btn" onClick={go} disabled={!!busy}>
        {busy ? 'Opening…' : 'Open sample company'}
      </button>
      {error && <span style={{ color: 'var(--accent2)' }}>{error}</span>}
    </div>
  );
}
