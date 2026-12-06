import { Link } from 'react-router-dom';

const SOON_DAYS = 90;

function noticeText(c) {
  if (!c.notice_deadline) return { text: 'No notice date recorded', tone: '' };
  const d = c.days_to_notice;
  if (d == null) return { text: `Notice by ${c.notice_deadline}`, tone: '' };
  if (d < 0) return { text: `Notice was due ${c.notice_deadline} (${-d} days ago)`, tone: 'sp-late' };
  if (d === 0) return { text: `Notice is due today (${c.notice_deadline})`, tone: 'sp-late' };
  return { text: `Notice by ${c.notice_deadline} (in ${d} day${d === 1 ? '' : 's'})`, tone: d <= SOON_DAYS ? 'sp-soon' : '' };
}

/* Contracts with this supplier and their notice dates: the date by which
 * we must say we are leaving or renegotiating. Contracts sit behind
 * contracts.view, so a role without it is told, not shown an empty list. */
export default function ContractsCard({ supplier: s, rights }) {
  if (!rights?.contracts) {
    return <div className="sp-card sp-empty">Contracts are for owners and admins. Ask one of them for the notice dates.</div>;
  }
  const list = s.contracts || [];
  if (!list.length) {
    return (
      <div className="sp-card sp-empty">
        No contract recorded with {s.name}.{' '}
        {rights.contracts_edit
          ? <Link to={`/contracts?new=1&supplier=${s.id}`}>Add contract and notice date</Link>
          : 'An owner or admin can add it.'}
      </div>
    );
  }
  return (
    <div className="sp-card">
      <ul className="sp-list">
        {list.map((c) => {
          const n = noticeText(c);
          return (
            <li key={c.id}>
              <div>
                <Link className="sp-li-main" to={`/contracts?contract=${c.id}`}>{c.reference || 'Untitled contract'}</Link>
                <div className="sp-li-sub">
                  {c.term_start || c.term_end ? `Runs ${c.term_start || '…'} to ${c.term_end || '…'}` : 'Term not recorded'}
                  {c.auto_renew ? ' · renews by itself' : ''}
                  {c.cost_model_ids?.length ? ` · covers ${c.cost_model_ids.length} line${c.cost_model_ids.length === 1 ? '' : 's'}` : ''}
                </div>
              </div>
              <div className="sp-li-right"><span className={n.tone}>{n.text}</span></div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export { SOON_DAYS };
