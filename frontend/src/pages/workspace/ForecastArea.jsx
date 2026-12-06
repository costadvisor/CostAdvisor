import { useAuth } from '../../AuthContext';
import AheadView from '../../components/lists/AheadView';
import useWorkingList from '../../components/lists/useWorkingList';
import { thresholdText } from '../../components/lists/listMeta';
import '../../styles/j-lists.css';
import '../../components/lists/views.css';

/* Forecast (restore round, Nov 2026): its own page again, on the shared view
 * (components/lists/AheadView), which Portfolio's Forecast tab also renders.
 * Staging's summary tiles, the index outlook, should-cost vs last price paid
 * (chart and table), buy windows and price volatility vs spend. */
export default function ForecastArea() {
  const { activeTeamId } = useAuth();
  const { data, loading, error, reload } = useWorkingList(activeTeamId);

  return (
    <div className="ca-page ca-fade-in">
      <div className="jl-head">
        <h1 className="ca-h1" style={{ margin: 0 }}>Forecast</h1>
      </div>
      <p className="jl-lede">
        Where the indexes under the portfolio are heading, and where should-cost stands against the price paid.
        A projection is an estimate with a stated method and date, not a guarantee.
      </p>
      {loading && !data ? (
        <div className="ca-card jl-empty" role="status"><div className="jl-empty-text">Loading…</div></div>
      ) : error ? (
        <div className="ca-card jl-empty">
          <div className="jl-empty-title">Forecast could not be loaded</div>
          <div className="jl-empty-text">{error}</div>
          <button type="button" className="ca-btn ca-btn-ghost ca-btn-sm" onClick={reload}>Try again</button>
        </div>
      ) : (
        <AheadView teamId={activeTeamId} data={data} threshold={thresholdText(data?.threshold)} />
      )}
    </div>
  );
}
