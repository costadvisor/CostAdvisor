import { Tabs as UiTabs, TabPanel as UiTabPanel, useTabParam } from '../ui/Tabs';

/* URL-synced tabs (?tab=…), WAI-ARIA tablist with automatic activation. A
 * thin wrapper over the shared Tabs (components/ui), keeping the ix-tab
 * class names so page styles written against them still apply.
 *
 *   const TABS = [{ id: 'market', label: 'Market & Costs' }, { id: 'intel', label: 'Product Intelligence' }];
 *   const [tab, setTab] = useTabParam(TABS.map(t => t.id));
 *   <DetailHeader … tabs={<Tabs tabs={TABS} value={tab} onChange={setTab} idBase="product" />} />
 *   <TabPanel id="market" active={tab} idBase="product">…</TabPanel>
 *
 * Leave out value/onChange and <Tabs> drives the URL itself; the page can still
 * read the active id with useTabParam — both read the same search param. */
export { useTabParam };

const SLOTS = { list: 'ix-tabs', tab: 'ix-tab', count: 'ix-tab-count', panel: 'ix-tabpanel' };

export function Tabs({ idBase = 'ix', ...props }) {
  return <UiTabs idBase={idBase} {...props} slots={SLOTS} />;
}

/* Renders only when active (unless keepMounted, which hides instead). */
export function TabPanel({ idBase = 'ix', ...props }) {
  return <UiTabPanel idBase={idBase} {...props} slots={SLOTS} />;
}

export default Tabs;
