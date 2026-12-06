import Stat from '../ui/Stat';

/* A small stat tile (market snapshot, spend totals). A thin wrapper over the
 * shared Stat (components/ui), keeping the ix-kpi class names. Lay several
 * out in <div className="ix-kpis"> (auto-fit) or <div className="ix-kpis two">.
 *
 *   <KpiTile label="Should-cost index, latest month" value="101.5" sub="EU · base 100 Jan 2023" />
 *   <KpiTile label="Actions overdue" value={1} tone="bad" />
 *
 * tone: good | bad | warn | info colours the value; size="lg" for a hero number. */
const SLOTS = { root: 'ix-kpi', label: 'ix-kpi-label', value: 'ix-kpi-value', note: 'ix-kpi-sub' };

export default function KpiTile({ sub, ...props }) {
  return <Stat {...props} note={sub} slots={SLOTS} />;
}
