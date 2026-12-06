/* History: the sourcing requests this supplier is on (its stage, the
 * decision, the award share), each opening the request. */
import { Link } from 'react-router-dom';
import { share } from '../../utils/format';
import { Empty, Mark, blank, labelsOf } from './recordUi';

const DECISION_LOOK = { shortlisted: ['ring', 'blue'], awarded: ['dot', 'green'], not_awarded: ['dash', 'grey'] };

export default function SupplierRequests({ record, vocab }) {
  const statusLabel = labelsOf(vocab.request_statuses);
  const stageLabel = labelsOf(vocab.stages);
  const decisionLabel = labelsOf(vocab.decisions);
  const list = record.requests || [];

  if (!list.length) {
    return <div className="sp-card"><Empty>Not on a sourcing request yet.</Empty></div>;
  }
  return (
    <div className="sp-card">
      <div className="sr-scroll">
        <table className="sr-table">
          <caption className="ca-sr-only">Sourcing requests with this supplier</caption>
          <thead>
            <tr>
              <th scope="col">Sourcing request</th>
              <th scope="col">Status</th>
              <th scope="col">Stage</th>
              <th scope="col">Decision</th>
              <th scope="col" className="r">Award share</th>
            </tr>
          </thead>
          <tbody>
            {list.map((r) => {
              const look = DECISION_LOOK[r.decision];
              return (
                <tr key={r.row_id}>
                  <td data-label="Sourcing request" className="sr-main">
                    <Link to={`/sourcing/${r.request_id}`}>{r.title}</Link>
                  </td>
                  <td data-label="Status">{statusLabel[r.status] || r.status}</td>
                  <td data-label="Stage">{stageLabel[r.stage] || r.stage}</td>
                  <td data-label="Decision" className={blank('', look)}>
                    {look ? <Mark shape={look[0]} tone={look[1]}>{decisionLabel[r.decision] || r.decision}</Mark>
                      : <span className="jl-muted">—</span>}
                  </td>
                  <td data-label="Award share" className={blank('r jl-num', r.award_share_pct != null)}>
                    {r.award_share_pct != null ? share(r.award_share_pct, { dp: r.award_share_pct % 1 ? 1 : 0 }) : <span className="jl-muted">—</span>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
