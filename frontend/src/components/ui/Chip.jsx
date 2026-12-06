import cx from './cx';

/* A small label: a status, a tag, a filter.
 *
 *   <Chip tone="bad">Needs an answer</Chip>
 *   <Chip tone="good" dot>Verified maker</Chip>
 *   <Chip variant="outline">Q2-26</Chip>
 *   <Chip onClick={() => setView('watch')} selected={view === 'watch'}>Watch</Chip>   // a filter: a real button
 *
 * tone     neutral (default) | good | warn | bad | info | accent
 * variant  soft (tinted, default) | outline | solid
 * size     sm | md (default) | lg
 * dot      a leading dot in the chip's colour
 * upper    small capitals, for codes and eyebrow tags
 * onClick  renders a <button>; selected sets aria-pressed */
export default function Chip({
  tone = 'neutral', variant = 'soft', size = 'md', dot = false, upper = false,
  onClick, selected, title, className, children, ...rest
}) {
  const cls = cx(
    'ui-chip', `tone-${tone}`, variant !== 'soft' && `is-${variant}`, size !== 'md' && `is-${size}`,
    upper && 'is-upper', onClick && 'is-button', selected && 'is-selected', className,
  );
  const inner = (
    <>
      {dot && <span className="ui-chip-dot" aria-hidden />}
      {children}
    </>
  );
  if (onClick) {
    return (
      <button type="button" className={cls} onClick={onClick} title={title}
        aria-pressed={selected === undefined ? undefined : !!selected} {...rest}>
        {inner}
      </button>
    );
  }
  return <span className={cls} title={title} {...rest}>{inner}</span>;
}
