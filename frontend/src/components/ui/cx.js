/* Join class names, skipping empty ones: cx('ui-chip', tone && `tone-${tone}`, className). */
export default function cx(...names) {
  return names.filter(Boolean).join(' ');
}
