import { Link } from 'react-router-dom';
import { lineStep } from '../product/nextStep';

/* The next step for one supply line: the same step its product page header
 * shows (one rule: server product_home.next_step, words in
 * components/product/nextStep.js). One button per line (restore round): the
 * price check is on the product page, which the supplier name opens. */
export default function LineActions({ line }) {
  const step = lineStep(line);
  const urgent = step.key === 'build_answer' || step.key === 'prepare';
  return (
    <span className="jl-actions">
      <Link className={`ca-btn ${urgent ? 'ca-btn-primary jl-btn-answer' : 'ca-btn-ghost'} ca-btn-sm`} to={step.primary.to}>
        {step.primary.label}
      </Link>
    </span>
  );
}
