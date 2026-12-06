import { Link } from 'react-router-dom';
import cx from './cx';

/* The one clear next step at the foot of a page.
 *
 *   <NextStep step="Next step" title="Prepare the call"
 *     sub="Log what Kemira claims, then set your opening, target and walk-away."
 *     action={{ label: 'Prepare the call', to: `/negotiate/${id}/prep` }} />
 *
 *   <NextStep title="Watch this chemical" sub="Get a note when its index moves.">
 *     <button className="ca-btn ca-btn-primary" onClick={track}>Track it</button>
 *   </NextStep>
 *
 * action / secondary  { label, to } (an app link), { label, href }, or { label, onClick }:
 *                     the main button and an optional quieter one
 * children            your own buttons instead (or as well)
 * The colour follows the page's journey colour (--jc) when it sets one.
 * slots: extra class names (root, text, step, title, sub, acts) for the older NextStep. */
function ActionButton({ action, primary }) {
  if (!action) return null;
  const cls = cx('ca-btn', primary ? 'ca-btn-primary' : 'ca-btn-ghost', action.className);
  if (action.to) return <Link className={cls} to={action.to} state={action.state}>{action.label}</Link>;
  if (action.href) return <a className={cls} href={action.href}>{action.label}</a>;
  return (
    <button type="button" className={cls} onClick={action.onClick} disabled={action.disabled}>{action.label}</button>
  );
}

export default function NextStep({
  step = 'Next step', title, sub, action, secondary, children, className, slots = {},
}) {
  return (
    <nav className={cx('ui-next', slots.root, className)} aria-label="Next step">
      <div className={cx('ui-next-text', slots.text)}>
        {step && <span className={cx('ui-next-step', slots.step)}>{step}</span>}
        {title && <span className={cx('ui-next-title', slots.title)}>{title}</span>}
        {sub && <span className={cx('ui-next-sub', slots.sub)}>{sub}</span>}
      </div>
      {(action || secondary || children) && (
        <div className={cx('ui-next-acts', slots.acts)}>
          <ActionButton action={secondary} />
          {children}
          <ActionButton action={action} primary />
        </div>
      )}
    </nav>
  );
}
