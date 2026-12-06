/* The stage strip: Invited → Info → Sample → Quote (the owner's spec), shape
 * plus word.
 *
 *   <SupplierStrip stage="sample_requested" stages={vocab.stages} />
 *     one invited supplier: the steps reached are filled, the current one
 *     half-filled while its item is only requested; Declined and No response
 *     grey the strip and say so.
 *   <RequestStrip counts={request.stage_counts} />
 *     one request: how many suppliers stand at each step, the steps behind
 *     the furthest one shaded, and the suppliers who ended their part. */
import { ENDED, STEPS, labelOf, stagePos } from './sourcingUtil';
import './sourcing.css';

export function SupplierStrip({ stage, stages, compact = false }) {
  const pos = stagePos(stage);
  const ended = ENDED.includes(stage);
  const word = labelOf(stages, stage);
  return (
    <div className={`srq-strip${ended ? ' is-ended' : ''}${compact ? ' is-compact' : ''}`}>
      <ol className="srq-steps" aria-label={`Stage: ${word}`}>
        {STEPS.map((s, i) => {
          let cls = '';
          if (pos) {
            if (i < pos.step || (i === pos.step && pos.done)) cls = ' is-done';
            else if (i === pos.step) cls = ' is-half';
            if (i === pos.step) cls += ' is-now';
          }
          return (
            <li key={s.key} className={`srq-step${cls}`} aria-current={pos && i === pos.step ? 'step' : undefined}>
              <span className="srq-step-bar" aria-hidden />
              {!compact && <span className="srq-step-label">{s.label}</span>}
            </li>
          );
        })}
      </ol>
      <span className={`srq-stage-word${ended ? ' is-ended' : ''}`}>{word}</span>
    </div>
  );
}

export function RequestStrip({ counts = {}, stages }) {
  const per = STEPS.map((s) => ({
    ...s,
    n: s.stages.reduce((sum, k) => sum + (counts[k] || 0), 0),
    detail: s.stages.map((k) => `${counts[k] || 0} ${labelOf(stages, k).toLowerCase()}`).join(', '),
  }));
  let furthest = -1;
  per.forEach((s, i) => { if (s.n > 0) furthest = i; });
  const ended = ENDED.map((k) => ({ k, n: counts[k] || 0 })).filter((e) => e.n > 0);
  const total = per.reduce((a, s) => a + s.n, 0) + ended.reduce((a, e) => a + e.n, 0);
  return (
    <div className="srq-rstrip">
      <ol className="srq-rsteps" aria-label="Suppliers by stage">
        {per.map((s, i) => (
          <li key={s.key}
            className={`srq-rstep${s.n > 0 ? ' has' : ''}${i < furthest && s.n === 0 ? ' passed' : ''}`}
            title={`${s.label}: ${s.detail}`}>
            <span className="srq-rstep-label">{s.label}</span>
            <span className="srq-rstep-n">{s.n}</span>
          </li>
        ))}
      </ol>
      {ended.length > 0 && (
        <span className="srq-rstrip-ended">
          {ended.map((e) => `${e.n} ${labelOf(stages, e.k).toLowerCase()}`).join(' · ')}
        </span>
      )}
      {total === 0 && <span className="srq-rstrip-ended">No supplier invited yet</span>}
    </div>
  );
}
