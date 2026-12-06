import { Fragment } from 'react';
import cx from './cx';

/* The top of a page: the question it answers, then the answer in one line.
 *
 *   <PageHeader eyebrow="Price negotiation"
 *     title="What needs an answer"
 *     answer={<>1 line needs an answer: <b>€110k a year</b> at today's gap.</>}
 *     meta={['Latest quarter with prices: Q2-26', 'Your line: 10% above should-cost']}
 *     actions={<Link className="ca-btn ca-btn-primary" to="/negotiate">Prepare the call</Link>} />
 *
 * title    the question (or the page's name), the one <h1> of the page
 * answer   the answer, first: a sentence, not a label
 * subtitle a node shown before the meta items
 * meta     small facts, joined with a middle dot
 * slots    extra class names per part (root, eyebrow, title, answer, sub, sep,
 *          actions); the older components pass their own class names here so
 *          page styles written against them keep working. */
export default function PageHeader({
  eyebrow, title, answer, subtitle, meta = [], actions, children,
  as: Tag = 'div', titleAs: TitleTag = 'h1', className, slots = {},
}) {
  const items = (meta || []).filter((m) => m !== null && m !== undefined && m !== false && m !== '');
  return (
    <Tag className={cx('ui-page-header', slots.root, className)}>
      <div className="ui-page-header-main">
        {eyebrow && <div className={cx('ui-eyebrow', slots.eyebrow)}>{eyebrow}</div>}
        <TitleTag className={cx('ui-page-title', slots.title)}>{title}</TitleTag>
        {answer && <p className={cx('ui-page-answer', slots.answer)}>{answer}</p>}
        {(subtitle || items.length > 0) && (
          <div className={cx('ui-page-meta', slots.sub)}>
            {subtitle}
            {items.map((m, i) => (
              <Fragment key={i}>
                {(i > 0 || subtitle) && <span className={cx('ui-dot-sep', slots.sep)} aria-hidden>·</span>}
                {m}
              </Fragment>
            ))}
          </div>
        )}
        {children}
      </div>
      {actions && <div className={cx('ui-page-actions', slots.actions)}>{actions}</div>}
    </Tag>
  );
}
