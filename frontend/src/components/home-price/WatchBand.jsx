/* Lines within threshold (above should-cost, under the team threshold, not in
 * negotiation), as a compact table: the first few, then "Show all". Each row
 * opens the line's price check through the one next-step rule. */
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { PER_YEAR_LABEL } from '../../utils/currency';
import { moneyShort, pct } from './format';
import { homeNext } from '../product/nextStep';

export default function WatchBand({ lines, initial = 5 }) {
  const [open, setOpen] = useState(false);
  if (!lines?.length) return null;
  const shown = open ? lines : lines.slice(0, initial);
  const rest = lines.length - shown.length;
  return (
    <>
      <div className="hm-table-wrap">
        <table className="hm-table">
          <thead>
            <tr>
              <th scope="col">Product</th>
              <th scope="col">Supplier</th>
              <th scope="col" className="num">Gap</th>
              <th scope="col" className="num">{PER_YEAR_LABEL}</th>
              <th scope="col" className="hm-col-note">Note</th>
              <th scope="col"><span className="ca-sr-only">Next step</span></th>
            </tr>
          </thead>
          <tbody>
            {shown.map((l) => {
              const next = homeNext(l);
              return (
                <tr key={l.cost_model_id}>
                  <td><Link to={`/portfolio/${l.cost_model_id}`}>{l.product}</Link></td>
                  <td>{l.supplier}</td>
                  <td className="num hm-tone-warn">{pct(l.gap_pct)}</td>
                  <td className="num">{moneyShort(l.per_year_reporting ?? l.per_year, 'EUR')}</td>
                  <td className="hm-col-note">{l.why}</td>
                  <td className="hm-col-act">{next && <Link to={next.to}>{next.label}</Link>}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {lines.length > initial && (
        <button type="button" className="hm-more" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
          {open ? 'Show fewer' : `Show all ${lines.length}`}
        </button>
      )}
      {rest > 0 && !open && <span className="ca-sr-only">{rest} more lines</span>}
    </>
  );
}
