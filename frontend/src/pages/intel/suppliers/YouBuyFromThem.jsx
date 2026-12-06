import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import api from '../../../api';
import { useAuth } from '../../../AuthContext';
import '../../suppliers/supplier-page.css';

/* On a Library producer page: "Our supplier", when the active team has
 * a supplier linked to this producer (suppliers.producer_id, consolidation
 * C2), with a link to that supplier's page. Says nothing otherwise, and
 * nothing to a role that can't see the team's suppliers. */
export default function YouBuyFromThem({ producerId, producerName }) {
  const { activeTeamId } = useAuth();
  const [mine, setMine] = useState([]);

  useEffect(() => {
    if (!activeTeamId || !producerId) { setMine([]); return undefined; }
    let alive = true;
    api.get(`/api/suppliers/by-producer/${producerId}`, { params: { team_id: activeTeamId } })
      .then(({ data }) => { if (alive) setMine(data.suppliers || []); })
      .catch(() => { if (alive) setMine([]); });
    return () => { alive = false; };
  }, [activeTeamId, producerId]);

  if (!mine.length) return null;
  const lines = mine.reduce((n, s) => n + (s.lines || 0), 0);
  return (
    <div className="ix-callout info sp-youbuy" role="note">
      <div>
        <div className="ix-callout-label">Our supplier</div>
        {mine.length === 1 && mine[0].name.trim().toLowerCase() === String(producerName || '').trim().toLowerCase()
          ? <>{producerName} is in Suppliers{lines ? `, on ${lines} line${lines === 1 ? '' : 's'}` : ''}.</>
          : mine.length === 1
          ? <>{producerName} is in Suppliers as <b>{mine[0].name}</b>{lines ? `, on ${lines} line${lines === 1 ? '' : 's'}` : ''}.</>
          : <>{producerName} is {mine.length} entries in Suppliers{lines ? `, on ${lines} lines` : ''}.</>}
      </div>
      <div className="sp-youbuy-links">
        {mine.map((s) => (
          <Link key={s.id} className="ca-btn ca-btn-primary ca-btn-sm" to={`/suppliers/${s.id}`}>
            {mine.length === 1 ? 'Open supplier page' : s.name}
          </Link>
        ))}
      </div>
    </div>
  );
}
