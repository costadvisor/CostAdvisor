import { Link } from 'react-router-dom';
import '../../styles/j-lists.css';

/* The one big number a list page opens on, with a few counts beside it.
 *   chips: [{ label, value, tone, onClick?, active? }] */
export function SummaryBand({ value, label, sub, chips = [] }) {
  return (
    <section className="jl-band" aria-label="Summary">
      <div className="jl-band-main">
        <div className="jl-band-val">{value}</div>
        <div className="jl-band-lbl">{label}</div>
        {sub && <div className="jl-band-sub">{sub}</div>}
      </div>
      {chips.length > 0 && (
        <div className="jl-band-chips">
          {chips.map((c) => {
            const body = (
              <>
                <span className="jl-chip-val">{c.value}</span>
                <span className="jl-chip-lbl">{c.label}</span>
              </>
            );
            return c.onClick ? (
              <button key={c.label} type="button" className={`jl-chip jl-tone-${c.tone || 'grey'}${c.active ? ' on' : ''}`}
                aria-pressed={!!c.active} onClick={c.onClick}>{body}</button>
            ) : (
              <span key={c.label} className={`jl-chip jl-tone-${c.tone || 'grey'}`}>{body}</span>
            );
          })}
        </div>
      )}
    </section>
  );
}

/* "What to do first" on a list: one sentence and one button. */
export function NextStep({ eyebrow, children, to, cta, tone = 'red', secondary }) {
  return (
    <section className={`jl-next jl-next-${tone}`} aria-label="Next step">
      <div className="jl-next-body">
        {eyebrow && <div className="jl-next-eyebrow">{eyebrow}</div>}
        <div className="jl-next-text">{children}</div>
      </div>
      <div className="jl-next-cta">
        {secondary}
        {to && <Link className="ca-btn ca-btn-primary" to={to}>{cta}</Link>}
      </div>
    </section>
  );
}
