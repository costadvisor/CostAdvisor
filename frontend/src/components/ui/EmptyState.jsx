import cx from './cx';

/* What a section shows when it has nothing: what is missing, why, and what
 * to do about it. The action is the point: an empty state that only says
 * "nothing here" leaves the buyer stuck.
 *
 *   <EmptyState title="No prices yet for this line"
 *     body="Add what you paid last quarter and the gap to should-cost appears here."
 *     action={<Link className="ca-btn ca-btn-primary ca-btn-sm" to={`/cost-models/${id}/pricing`}>Add what you pay</Link>} />
 *   <EmptyState variant="compact" title="Not in the source data" />
 *
 * variant: 'default' (dashed box) · 'compact' (inside a card) · 'bare' (no box).
 * slots: extra class names (root, icon, title, body, action) for the older EmptyState. */
export default function EmptyState({
  title = 'Nothing here yet', body, icon, action, variant = 'default', className, slots = {}, children,
}) {
  const v = variant === 'compact' ? 'compact' : variant === 'bare' ? 'bare' : '';
  return (
    <div className={cx('ui-empty', slots.root, v, className)} role="status">
      {icon && <div className={cx('ui-empty-icon', slots.icon)} aria-hidden>{icon}</div>}
      <div className={cx('ui-empty-title', slots.title)}>{title}</div>
      {(body || children) && <div className={cx('ui-empty-body', slots.body)}>{body}{children}</div>}
      {action && <div className={cx('ui-empty-action', slots.action)}>{action}</div>}
    </div>
  );
}

/* A failed request, in the same shape, with a way to try again. */
export function ErrorState({ error, onRetry, title = 'Could not load this', slots, errorClassName }) {
  return (
    <EmptyState
      variant="compact"
      title={title}
      slots={slots}
      body={<span className={cx('ui-error', errorClassName)}>{String(error || 'Unknown error')}</span>}
      action={onRetry && <button type="button" className="ca-btn ca-btn-ghost ca-btn-sm" onClick={onRetry}>Try again</button>}
    />
  );
}
