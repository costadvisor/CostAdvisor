import { useState, useId } from 'react';
import cx from './cx';

/* A card: a titled box of related content.
 *
 *   <Card title="Is this rise fair?" caption="Q2-25 → Q2-26">…</Card>
 *   <Card title="Cost lines" flush footer="Source: the Library's recipe">
 *     <Table … />
 *   </Card>
 *   <Card tone="bad">Past your 10% line …</Card>      // no title: just the box
 *
 * caption      small muted text on the right of the title
 * actions      buttons on the right of the title
 * collapsible  the title opens and closes the body (defaultOpen, or control
 *              it with open + onToggle)
 * flush        no body padding (tables and charts that run to the edge)
 * footer       a muted strip under the body (sources, notes)
 * tone         good | warn | bad | info | accent: a coloured left edge
 * slots        extra class names per part (root, head, title, toggle, chev,
 *              headright, caption, body, foot); the older Panel passes its
 *              own so page styles written against it keep working. */
export default function Card({
  title, caption, actions, collapsible = false, defaultOpen = true, open: openProp, onToggle,
  flush = false, footer, tone, className = '', bodyClassName = '', id,
  as: Tag = 'section', titleAs: TitleTag = 'h2', slots = {}, children,
}) {
  const [openState, setOpenState] = useState(defaultOpen);
  const open = openProp ?? openState;
  const bodyId = useId();
  const toggle = () => {
    const next = !open;
    if (openProp === undefined) setOpenState(next);
    onToggle?.(next);
  };
  const hasHead = title || caption || actions;

  return (
    <Tag id={id} className={cx('ui-card', slots.root, open ? '' : `is-collapsed`, tone && `tone-${tone}`, className)}>
      {hasHead && (
        <div className={cx('ui-card-head', slots.head)}>
          {title && (
            <TitleTag className={cx('ui-card-title', slots.title)}>
              {collapsible ? (
                <button type="button" className={cx('ui-card-toggle', slots.toggle)} aria-expanded={open}
                  aria-controls={bodyId} onClick={toggle}>
                  <span className={cx('ui-chev', slots.chev)} aria-hidden>▾</span>
                  <span>{title}</span>
                </button>
              ) : title}
            </TitleTag>
          )}
          {(caption || actions) && (
            <div className={cx('ui-card-headright', slots.headright)}>
              {caption && <span className={cx('ui-card-caption', slots.caption)}>{caption}</span>}
              {actions}
            </div>
          )}
        </div>
      )}
      {open && (
        <div id={bodyId} className={cx('ui-card-body', slots.body, flush && 'flush', bodyClassName)}>
          {children}
        </div>
      )}
      {open && footer && <div className={cx('ui-card-foot', slots.foot)}>{footer}</div>}
    </Tag>
  );
}
