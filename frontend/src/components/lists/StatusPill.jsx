import { NEGOTIATION, STATUS } from './listMeta';
import '../../styles/j-lists.css';

/* A line's status, plus the negotiation flag when one is set. An Agreed line's
 * status already says "Agreed", so the flag is not repeated. */
export default function StatusPill({ status, negotiation, title }) {
  const s = STATUS[status] || STATUS.no_model;
  const neg = status === 'agreed' ? null : NEGOTIATION[negotiation];
  return (
    <span className="jl-pills">
      <span className={`jl-pill jl-tone-${s.tone}`} title={title}>{s.label}</span>
      {neg && <span className="jl-pill jl-tone-neg">{neg}</span>}
    </span>
  );
}
