import UiEmptyState, { ErrorState as UiErrorState } from '../ui/EmptyState';

/* First-class empty state. Say plainly what is missing and, where there is
 * one, the way forward. A thin wrapper over the shared EmptyState
 * (components/ui), keeping the ix-empty class names.
 *
 *   <EmptyState title="No market report for this line"
 *     body="The August 2026 drop covers 171 lines; this one is not among them." />
 *   <EmptyState variant="compact" title="Not in the source data" />
 *
 * variant: 'default' (dashed box) · 'compact' (inside a panel) · 'bare' (no box). */
const SLOTS = {
  root: 'ix-empty', icon: 'ix-empty-icon', title: 'ix-empty-title', body: 'ix-empty-body', action: 'ix-empty-action',
};

export default function EmptyState(props) {
  return <UiEmptyState {...props} slots={SLOTS} />;
}

/* An error in the same shape, for a failed request. */
export function ErrorState(props) {
  return <UiErrorState {...props} slots={SLOTS} errorClassName="ix-error" />;
}
