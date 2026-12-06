import { Link, useLocation, useNavigate } from 'react-router-dom';
import { negState, fmtDate, gapTone, signedPct, perUnit } from './phUtils';
import { nextStepFor } from './nextStep';
import Options from './Options';

/* Product home header: what this line is (product, supplier → site), where it
 * stands, ONE primary next step for its state, and the line's Options row
 * (category strategy, alternative producers). The step is the one rule the
 * lists show too (server: product_home.next_step; words: ./nextStep.js). */
export { nextStepFor };

export default function ProductHeader({ home, onAnchor }) {
  const navigate = useNavigate();
  const location = useLocation();
  // Arrivals: a page that sent the person here names itself (state.from =
  // { to, label }); Track it marks a line that just became the team's
  // (state.trackedFrom = the Library pid).
  const from = location.state?.from && location.state.from.to ? location.state.from : null;
  const tracked = location.state?.trackedFrom;
  const trackedPid = typeof tracked === 'string' ? tracked : home.library?.pid;
  const st = negState(home.negotiation_state);
  const step = nextStepFor(home);
  const a = home.answer || {};
  const tone = gapTone(a, home.above_threshold);
  const site = home.destination_country;
  const thr = home.threshold;
  const flagBy = home.flag_set && home.flag_set.state === home.negotiation_state ? home.flag_set : null;
  const thrLabel = thr ? (thr.is_pct ? `${thr.value}%` : perUnit(thr.value, home.currency, home.unit)) : '';

  return (
    <>
      <nav className="ph-crumbs" aria-label="Breadcrumb">
        {from && (
          <>
            <Link to={from.to} className="ph-crumb-back">← Back to {from.label || 'the last page'}</Link>
            <span aria-hidden className="ph-crumb-sep">|</span>
          </>
        )}
        <Link to="/portfolio">Portfolio</Link>
        <span aria-hidden>›</span>
        <span>{home.product_name}</span>
      </nav>
      <header className="ph-head">
        <div className="ph-head-main">
          <h1 className="ph-title">{home.product_name}</h1>
          <div className="ph-sub">
            <span>from {home.supplier_id && home.supplier_name
              ? <Link to={`/suppliers/${home.supplier_id}`}><b>{home.supplier_name}</b></Link>
              : <b>{home.supplier_name || 'No supplier yet'}</b>}</span>
            {site ? <><span className="ph-dot">→</span><span>delivered to <b>{site}</b></span></> : null}
            <span className="ph-dot">·</span><span>{home.region}</span>
            {home.unit ? <><span className="ph-dot">·</span><span>priced per {home.unit}</span></> : null}
            {home.product_reference ? <><span className="ph-dot">·</span><span>{home.product_reference}</span></> : null}
          </div>
          <div className="ph-chips">
            <span className={`ph-chip ${st.key === 'none' ? 'muted' : st.key === 'agreed' ? 'good' : st.key === 'in_negotiation' ? 'warn' : 'info'}`}
              title="Negotiation status. Change it in the thread below.">
              <i aria-hidden /> {st.short}
              {flagBy?.by ? <span style={{ fontWeight: 400, opacity: 0.85 }}>· set by {flagBy.by}{flagBy.at ? `, ${fmtDate(flagBy.at)}` : ''}</span> : null}
            </span>
            {home.outcome && (
              <span className="ph-chip good">
                Agreed {perUnit(home.outcome.agreed_price, home.currency, home.unit)} from {home.outcome.from_label}
                {home.outcome.reduction_vs_last_paid != null
                  ? ` · ${perUnit(Math.abs(home.outcome.reduction_vs_last_paid), home.currency, home.unit, { scale: home.outcome.agreed_price })} ${home.outcome.reduction_vs_last_paid < 0 ? 'above' : 'below'} last price paid`
                  : ''}
              </span>
            )}
            {a.gap != null && !home.outcome && (
              <span className={`ph-chip ${tone}`}>
                {a.gap > 0
                  ? (home.above_threshold ? `Above threshold (${thrLabel})` : `Within threshold (${thrLabel})`)
                  : 'At or below should-cost'}
                {a.gap_pct != null ? ` · ${signedPct(a.gap_pct)}` : ''}
              </span>
            )}
          </div>
          {tracked && (
            <div className="ph-tracked">
              <span className="ph-chip good" title={trackedPid ? `Library product ${trackedPid}` : undefined}><i aria-hidden /> Added from the Library</span>
            </div>
          )}
        </div>
        {/* A step that acts on the line gets the header's button. The others
            lead away (Home, a category strategy): the Options row below
            carries the category, and Home is in the menu. */}
        {step.onLine && (
          <div className="ph-cta">
            <div className="ph-cta-row">
              {step.secondary && (
                <button type="button" className="ca-btn ca-btn-ghost" onClick={() => onAnchor?.(step.secondary.anchor)}>
                  {step.secondary.label}
                </button>
              )}
              <button type="button" className="ca-btn ca-btn-primary"
                onClick={() => (step.primary.anchor ? onAnchor?.(step.primary.anchor) : navigate(step.primary.to))}>
                {step.primary.label}
              </button>
            </div>
          </div>
        )}
      </header>
      <Options home={home} />
    </>
  );
}
