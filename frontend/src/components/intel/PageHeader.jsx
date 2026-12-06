import UiPageHeader from '../ui/PageHeader';

/* Page title + muted subtitle with counts, actions on the right. A thin
 * wrapper over the shared PageHeader (components/ui); it keeps the ix-
 * class names so page styles written against them still apply.
 *
 *   <PageHeader title="Product Intelligence"
 *     meta={['483 formulas', '24 families', 'base 100 = Jan 2023']}
 *     actions={<button className="ix-pill">Trending up</button>} />
 *
 * `meta` items are joined with a middle dot; `subtitle` (a node) goes first. */
const SLOTS = {
  root: 'ix-page-header', eyebrow: 'ix-page-eyebrow', title: 'ix-page-title',
  sub: 'ix-page-sub', sep: 'ix-dot-sep', actions: 'ix-page-actions',
};

export default function PageHeader(props) {
  return <UiPageHeader {...props} slots={SLOTS} />;
}
