/* /sourcing: the team's sourcing requests (profiles round, Phase B; More ›
 * Sourcing requests). Filter by status (the active ones by default: Draft,
 * Open, Comparing, Decided); the person's own requests first, then the most
 * recently changed. Each request shows its stage strip, its supplier and
 * quote counts and its needed-by date. GET /api/sourcing/requests. */
import { useMemo } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useAuth } from '../../AuthContext';
import { ErrorState, LoadingPanel, REGION_LABELS, StatusBadge, normalizeRegion, useApi } from '../../components/intel';
import { RequestStrip } from '../../components/sourcing/StageStrip';
import { STATUS_TONE, daysTo, labelOf, requestHref, useVocab } from '../../components/sourcing/sourcingUtil';
import { date, plural } from '../../utils/format';
import '../../styles/j-market.css';
import './sourcing-pages.css';

export function RequestCounts({ r }) {
  return (
    <>
      {plural(r.supplier_count, 'supplier')} · {plural(r.quoted_count, 'quote')}
      {r.awarded_count > 0 && ` · ${r.award_total_pct}% awarded`}
    </>
  );
}

export function NeededBy({ iso, today }) {
  if (!iso) return null;
  const d = daysTo(iso, today);
  const late = d != null && d < 0;
  return <span className={late ? 'rq-late' : undefined}>Needed by {date(iso)}{late ? ' · past' : ''}</span>;
}

export default function SourcingList() {
  const { activeTeamId } = useAuth();
  const vocab = useVocab();
  const [params, setParams] = useSearchParams();
  const filter = params.get('status') || 'active';
  const statuses = filter === 'active' ? (vocab?.request_active || ['draft', 'open', 'comparing', 'decided'])
    : filter === 'all' ? [] : [filter];
  const { data, error, loading, reload } = useApi('/api/sourcing/requests', { team_id: activeTeamId, status: statuses },
    { keepPrevious: true });
  const canEdit = !!data?.rights?.edit;

  const requests = useMemo(() => {
    const list = [...(data?.requests || [])];
    // Mine first; the server's order (most recently changed) within each.
    return list.map((r, i) => ({ r, i })).sort((a, b) => (b.r.mine - a.r.mine) || (a.i - b.i)).map(({ r }) => r);
  }, [data]);

  const chips = [
    { key: 'active', label: 'Active' },
    ...(vocab?.request_statuses || []).map((s) => ({ key: s.code, label: s.label })),
    { key: 'all', label: 'All' },
  ];
  const setFilter = (k) => {
    const q = new URLSearchParams(params);
    if (k === 'active') q.delete('status'); else q.set('status', k);
    setParams(q, { replace: true });
  };

  return (
    <div className="ca-page ca-fade-in rq-page">
      <header className="rq-head rq-head-row">
        <div className="rq-head-main">
          <h1 className="ca-h1 rq-h1">Sourcing requests</h1>
          {data && (
            <p className="rq-meta">
              <span>{plural(requests.length, filter === 'active' ? 'active request' : 'request')}</span>
              {requests.some((r) => r.mine) && <span>{requests.filter((r) => r.mine).length} mine</span>}
            </p>
          )}
        </div>
        {canEdit && <Link className="ca-btn ca-btn-primary" to="/sourcing/new">New sourcing request</Link>}
      </header>

      <div className="rq-filter" role="group" aria-label="Status">
        {chips.map((c) => (
          <button key={c.key} type="button" className="jm-pill" aria-pressed={filter === c.key} onClick={() => setFilter(c.key)}>
            {c.label}
          </button>
        ))}
      </div>

      {error && !data && <ErrorState error={error} onRetry={reload} title="Could not load the sourcing requests" />}
      {loading && !data && <LoadingPanel lines={5} />}

      {data && (requests.length === 0 ? (
        <p className="rq-empty rq-empty-box">
          {filter === 'active' || filter === 'all'
            ? 'No sourcing request yet. Start one with “New sourcing request”, or from a supplier’s page.'
            : `No sourcing request is ${labelOf(vocab?.request_statuses, filter).toLowerCase()}.`}
        </p>
      ) : (
        <ul className="rq-list">
          {requests.map((r) => (
            <li key={r.id} className="rq-list-item">
              <div className="rq-list-main">
                <div className="rq-list-title">
                  <Link to={requestHref(r.id)}>{r.title}</Link>
                  <StatusBadge status={labelOf(vocab?.request_statuses, r.status)} tone={STATUS_TONE[r.status]} />
                </div>
                <div className="rq-list-sub">
                  {[r.product_name && r.product_name !== r.title ? r.product_name : null,
                    r.region ? (REGION_LABELS[normalizeRegion(r.region)] || r.region) : null,
                    [r.incoterm, r.destination].filter(Boolean).join(' ') || null,
                  ].filter(Boolean).join(' · ')}
                </div>
              </div>
              <div className="rq-list-strip"><RequestStrip counts={r.stage_counts} stages={vocab?.stages} /></div>
              <div className="rq-list-facts">
                <span><RequestCounts r={r} /></span>
                <NeededBy iso={r.needed_by} />
                <span className="rq-muted">{r.mine ? 'Mine' : r.created_by?.name} · changed {date(r.updated_at?.slice(0, 10))}</span>
              </div>
            </li>
          ))}
        </ul>
      ))}
    </div>
  );
}
