import Card from '../ui/Card';

/* Card with a small title and a right-aligned muted caption. A thin wrapper
 * over the shared Card (components/ui); it keeps the ix-panel class names so
 * page styles written against them still apply.
 *
 *   <Panel title="Index components — EU" caption="EU feeds · Eurostat" flush>
 *     <table className="ix-table">…</table>
 *   </Panel>
 *
 * collapsible: the title becomes a disclosure button (defaultOpen, or control
 * it with open + onToggle). flush: no body padding (tables, charts that bleed).
 * footer: a muted strip under the body (source notes). */
const SLOTS = {
  root: 'ix-panel', head: 'ix-panel-head', title: 'ix-panel-title', toggle: 'ix-panel-toggle',
  chev: 'ix-chev', headright: 'ix-panel-headright', caption: 'ix-panel-caption',
  body: 'ix-panel-body', foot: 'ix-panel-foot',
};

export default function Panel(props) {
  return <Card {...props} slots={SLOTS} />;
}
