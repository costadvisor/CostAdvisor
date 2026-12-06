import cx from './cx';

/* A table from column definitions. Figures go right-aligned in mono.
 *
 *   <Table
 *     caption="Cost lines of Ferric chloride 40%"
 *     columns={[
 *       { key: 'name', label: 'Cost line' },
 *       { key: 'weight', label: 'Weight', num: true, render: (r) => share(r.weight) },
 *       { key: 'effect', label: 'Effect on should-cost', num: true, render: (r) => perUnit(r.effect, 'EUR', 't', { signed: true }) },
 *     ]}
 *     rows={lines} rowKey={(r) => r.id}
 *     onRowClick={(r) => navigate(`/indexes/${r.index_id}`)}
 *     empty={<EmptyState variant="bare" title="No cost lines yet" body="Add the recipe in the builder." />} />
 *
 * columns   [{ key, label, num?, align?: 'left'|'right'|'center', render?(row, i),
 *             width?, className?, title? }] — num: a figure (right, mono)
 * rows      the data; rowKey(row, i) gives each row a stable key (default: row.id ?? i)
 * onRowClick makes each row a keyboard-reachable control (Enter or Space)
 * empty     shown in place of the table when there are no rows
 * caption   read out by screen readers (visually hidden unless showCaption)
 * dense     tighter rows; sticky: the header sticks while the page scrolls */
export default function Table({
  columns = [], rows = [], rowKey, onRowClick, empty = null, caption, showCaption = false,
  dense = false, sticky = false, className, rowClassName, footer,
}) {
  if (!rows.length && empty) return empty;
  const keyOf = (r, i) => (rowKey ? rowKey(r, i) : (r?.id ?? i));
  const alignOf = (c) => (c.num ? 'right' : c.align || 'left');
  const cellCls = (c) => cx(c.num && 'is-num', alignOf(c) !== 'left' && `is-${alignOf(c)}`, c.className);

  return (
    <div className="ui-table-wrap">
      <table className={cx('ui-table', dense && 'is-dense', sticky && 'is-sticky', className)}>
        {caption && <caption className={showCaption ? 'ui-table-caption' : 'ca-sr-only'}>{caption}</caption>}
        <thead>
          <tr>
            {columns.map((c) => (
              <th key={c.key} scope="col" className={cellCls(c)} style={c.width ? { width: c.width } : undefined}
                title={c.title}>
                {c.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => {
            const clickable = !!onRowClick;
            const onKeyDown = clickable ? (e) => {
              if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onRowClick(r, i); }
            } : undefined;
            return (
              <tr key={keyOf(r, i)}
                className={cx(clickable && 'is-clickable', typeof rowClassName === 'function' ? rowClassName(r, i) : rowClassName)}
                onClick={clickable ? () => onRowClick(r, i) : undefined}
                onKeyDown={onKeyDown}
                role={clickable ? 'button' : undefined}
                tabIndex={clickable ? 0 : undefined}>
                {columns.map((c) => (
                  <td key={c.key} className={cellCls(c)}>
                    {c.render ? c.render(r, i) : r?.[c.key] ?? '—'}
                  </td>
                ))}
              </tr>
            );
          })}
        </tbody>
        {footer && <tfoot>{footer}</tfoot>}
      </table>
    </div>
  );
}
