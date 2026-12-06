import { Navigate, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../../AuthContext';
import WatchView from '../../components/lists/WatchView';
import useWorkingList from '../../components/lists/useWorkingList';
import { monitorTarget } from '../../components/lists/oldAddresses';
import { thresholdText } from '../../components/lists/listMeta';
import '../../styles/j-lists.css';
import '../../components/lists/views.css';

/* Monitor (restore round, Nov 2026): its own page again, on the shared view
 * (components/lists/WatchView), which Portfolio's Monitor tab also renders.
 * Index moves, dates, lines within threshold, prices awaited and the radar,
 * with staging's family filter. Old filtered drift links (?status=, ?q=) open
 * the list on Portfolio; ?view=radar opens #radar (oldAddresses). */
export default function MonitorArea() {
  const { activeTeamId } = useAuth();
  const navigate = useNavigate();
  const { search } = useLocation();
  const { data, loading, error, reload } = useWorkingList(activeTeamId);
  const target = monitorTarget(search);
  if (target) return <Navigate to={target} replace />;

  const buildModel = (p) => navigate('/cost-models/new', { state: { productId: p.product_id } });

  return (
    <div className="ca-page ca-fade-in">
      <div className="jl-head">
        <h1 className="ca-h1" style={{ margin: 0 }}>Monitor</h1>
      </div>
      <p className="jl-lede">
        Index moves under the team&apos;s lines, upcoming dates, the radar, and price drift on every supply line.
        {data?.latest_priced_quarter && <> Prices paid as of <b>{data.latest_priced_quarter}</b>.</>}
      </p>
      {loading && !data ? (
        <div className="ca-card jl-empty" role="status"><div className="jl-empty-text">Loading…</div></div>
      ) : error ? (
        <div className="ca-card jl-empty">
          <div className="jl-empty-title">Monitor could not be loaded</div>
          <div className="jl-empty-text">{error}</div>
          <button type="button" className="ca-btn ca-btn-ghost ca-btn-sm" onClick={reload}>Try again</button>
        </div>
      ) : (
        <WatchView teamId={activeTeamId} products={data?.products || []} threshold={thresholdText(data?.threshold)}
          onBuild={buildModel} currency={data?.totals?.mixed_currencies ? null : data?.currency} />
      )}
    </div>
  );
}
