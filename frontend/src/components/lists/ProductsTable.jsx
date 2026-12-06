import { Fragment } from 'react';
import { Link } from 'react-router-dom';
import { Meter } from '../charts';
import { PER_YEAR_LABEL, PER_YEAR_NOTE, fmtMoney } from '../../utils/currency';
import LineActions from './LineActions';
import StatusPill from './StatusPill';
import './views.css';
import {
  TONE_COLOR, briefHref, fmtCompact, fmtGap, fmtPct, fmtPrice, libraryProductHref, outcomeText, productHomeHref,
} from './listMeta';
import { lineStep } from '../product/nextStep';

/* Portfolio, design A: one table, grouped by product, its supplier lines
 * beneath. A product bought from two suppliers shows both lines. On a phone
 * each line stacks into a small card (jl-table-stack, styles/j-lists.css):
 * the money is on screen, each figure under its own label (data-label). */

export function ProductHead({ p, onBuild }) {
  const nLines = p.lines.length;
  return (
    <div className="jl-prod-head">
      <div className="jl-prod-id">
        <span className="jl-prod-name">{p.name}</span>
        {p.reference && <span className="jl-prod-ref">{p.reference}</span>}
        {p.family?.name && <span className="jl-prod-fam">{p.family.name}</span>}
        {p.library_pid ? (
          <Link className="jl-lib-link" to={libraryProductHref(p.library_pid)}
            title={p.library_name ? `Library page: ${p.library_name}` : 'Library page'}>
            Library page ↗
          </Link>
        ) : (
          <span className="jl-lib-none" title="This product is not linked to a catalogue formula">Not in the Library</span>
        )}
      </div>
      <div className="jl-prod-sum">
        {nLines === 0 ? (
          <button type="button" className="ca-btn ca-btn-primary ca-btn-sm" onClick={onBuild}>Build cost model</button>
        ) : (
          <>
            {p.money_per_year > 0 && (
              <span className="jl-prod-money" title={`${PER_YEAR_LABEL}: ${fmtMoney(p.money_per_year, p.currency)}, on this product's lines above should-cost`}>
                {fmtCompact(p.money_per_year, p.currency)}<span> savings potential</span>
              </span>
            )}
            <span className="jl-prod-count">{nLines} supplier line{nLines === 1 ? '' : 's'}</span>
          </>
        )}
      </div>
    </div>
  );
}

export function PerYear({ ln }) {
  // The definition is the shared one (utils/currency PER_YEAR_NOTE), so the
  // tooltip counts the same quarters as the figure: the last four with a volume.
  if (ln.money_per_year == null) {
    return <span className="jl-muted" title={`No volume on record, so no yearly figure. ${PER_YEAR_NOTE}`}>—</span>;
  }
  const exact = fmtMoney(ln.money_per_year, ln.currency, { decimals: 0 });
  const vol = ln.volume_4q != null ? ` (${Number(ln.volume_4q).toLocaleString('en-US')} ${ln.unit || ''} bought)` : '';
  const title = `${PER_YEAR_LABEL}: ${exact}${vol}. ${PER_YEAR_NOTE}`;
  if (ln.money_per_year <= 0) {
    return <span className="jl-money jl-money-under" title={title}>{fmtCompact(-ln.money_per_year, ln.currency)} under</span>;
  }
  return <span className={`jl-money${ln.status === 'above' ? ' jl-money-above' : ''}`} title={title}>{fmtCompact(ln.money_per_year, ln.currency)}</span>;
}

/* An Agreed line says what was agreed, or that the price is still to record. */
export function OutcomeLine({ ln }) {
  if (ln.status !== 'agreed') return null;
  const text = outcomeText(ln.outcome, ln.currency, ln.unit);
  return (
    <span className="jl-outcome">
      {text || 'Agreed price not recorded yet (product page).'}
    </span>
  );
}

/* `max`: the largest |gap %| on the list. Given it, the cell also draws the
 * gap-size bar staging's Dashboard and Monitor rows had, on one shared scale. */
export function GapCell({ ln, max }) {
  if (ln.gap == null) return <span className="jl-muted">—</span>;
  const tone = ln.status === 'above' ? 'red' : ln.gap > 0 ? 'amber' : 'green';
  return (
    <span className={`jl-gap jl-gap-${tone}`}>
      <span className="jl-gap-abs">{fmtGap(ln.gap, ln.currency, ln.unit, ln.should_cost)}</span>
      <span className="jl-gap-pct">{fmtPct(ln.gap_pct)}</span>
      {max != null && ln.gap_pct != null && (
        <Meter value={ln.gap_pct} max={max} width={72} height={5} color={TONE_COLOR[tone]}
          label={`${fmtPct(ln.gap_pct)} against should-cost`} />
      )}
    </span>
  );
}

/* The two tools staging put on every row, as compact links beside the next
 * step: the cost evolution and the negotiation brief (left out when the next
 * step already opens the brief). */
export function RowLinks({ ln }) {
  // A line with no should-cost yet has no evolution or brief to show.
  if (ln.should_cost == null) return null;
  const toBrief = lineStep(ln).primary.to === briefHref(ln.cost_model_id);
  return (
    <span className="jl-rowlinks">
      <Link to={`/cost-models/${ln.cost_model_id}/evolution`}>Evolution</Link>
      {!toBrief && <Link to={briefHref(ln.cost_model_id)}>Brief</Link>}
    </span>
  );
}

// The shared scale for the gap bars: at least 25%, so a list of small gaps
// does not draw every bar near full (staging's rule).
export const gapScale = (products) => Math.max(25, ...products.flatMap((p) => p.lines.map((ln) => Math.abs(ln.gap_pct || 0))));

/* `lineNote(line)` adds one short sentence under a line (Monitor's reason
 * for a line within threshold). */
export default function ProductsTable({ products, threshold, onBuild, lineNote }) {
  const max = gapScale(products);
  return (
    <div className="ca-card jl-table-card">
      {/* jlv-contain: the screen-reader-only header text is placed absolutely;
          without a positioned box here it escaped the scroll box and widened
          the page at phone width. */}
      <div className="jl-table-scroll jlv-contain">
        <table className="jl-table jl-table-stack">
          <caption className="ca-sr-only">
            Products, each with its supplier lines: should-cost now, last price paid, gap, savings potential and status.
          </caption>
          <thead>
            <tr>
              <th scope="col">Supplier line</th>
              <th scope="col" className="r">Should-cost now</th>
              <th scope="col" className="r">Last price paid</th>
              <th scope="col" className="r">Gap</th>
              <th scope="col" className="r" title={PER_YEAR_NOTE}>{PER_YEAR_LABEL}</th>
              <th scope="col">Status</th>
              <th scope="col"><span className="ca-sr-only">Next step</span></th>
            </tr>
          </thead>
          <tbody>
            {products.map((p) => (
              <Fragment key={p.product_id}>
                <tr className="jl-prod-row">
                  <td colSpan={7}><ProductHead p={p} onBuild={() => onBuild(p)} /></td>
                </tr>
                {p.lines.map((ln) => (
                  <tr key={ln.cost_model_id} className={`jl-line-row${ln.status === 'above' ? ' is-above' : ''}`}>
                    <td className="jl-line-who">
                      <Link to={productHomeHref(ln.cost_model_id)} className="jl-line-sup">{ln.supplier_name || 'No supplier'}</Link>
                      {ln.destination && <span className="jl-line-dest">→ {ln.destination}</span>}
                      {lineNote?.(ln) && <span className="jl-sub jl-line-note">{lineNote(ln)}</span>}
                    </td>
                    <td className="r jl-num" data-label="Should-cost now">
                      {ln.should_cost == null ? <span className="jl-muted">—</span> : (
                        <span className="jl-sc" title={`Should-cost at ${ln.should_cost_period}, from the linked indexes`}>
                          {fmtPrice(ln.should_cost, ln.currency, ln.unit)}
                        </span>
                      )}
                    </td>
                    <td className="r jl-num" data-label="Last price paid">
                      {ln.last_price == null ? <span className="jl-muted">none yet</span> : (
                        <>
                          {fmtPrice(ln.last_price, ln.currency, ln.unit)}
                          <span className="jl-sub">{ln.last_price_period}</span>
                        </>
                      )}
                    </td>
                    <td className="r jl-num" data-label="Gap"><GapCell ln={ln} max={max} /></td>
                    <td className="r jl-num" data-label={PER_YEAR_LABEL}><PerYear ln={ln} /></td>
                    <td className="jl-line-status" data-label="Status">
                      <StatusPill status={ln.status} negotiation={ln.negotiation_state}
                        title={ln.status === 'above' ? `More than ${threshold} over should-cost` : undefined} />
                      <OutcomeLine ln={ln} />
                    </td>
                    <td className="r jl-line-act"><LineActions line={ln} /><RowLinks ln={ln} /></td>
                  </tr>
                ))}
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
