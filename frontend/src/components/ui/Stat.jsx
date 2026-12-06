import cx from './cx';

/* One figure with its label and a note that says what it means.
 *
 *   <Stats>
 *     <Stat label="Should-cost now" value="€291/t" note="At Q2-26, the latest quarter with prices." />
 *     <Stat label="€ a year at today's gap" value="€110k" note="€48/t × 2,305 t bought Q3-25 to Q2-26." tone="bad" size="lg" />
 *   </Stats>
 *
 * tone   good | bad | warn | info colours the value
 * size   'lg' for the page's headline figure
 * slots  extra class names (root, label, value, note) for the older KpiTile.
 * <Stats> lays tiles out in a row that wraps (columns={2} for a fixed two-up). */
export default function Stat({
  label, value, note, tone, size, title, className, slots = {}, children,
}) {
  return (
    <div className={cx('ui-stat', slots.root, tone && `tone-${tone}`, size === 'lg' && 'is-large', className)} title={title}>
      <div className={cx('ui-stat-label', slots.label)}>{label}</div>
      <div className={cx('ui-stat-value', slots.value)}>{value ?? '—'}</div>
      {note && <div className={cx('ui-stat-note', slots.note)}>{note}</div>}
      {children}
    </div>
  );
}

export function Stats({ columns, className, children }) {
  return (
    <div className={cx('ui-stats', columns && `cols-${columns}`, className)}>{children}</div>
  );
}
