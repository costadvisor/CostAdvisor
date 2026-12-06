import { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import api, { formatApiError } from '../../../api';
import { useToast } from '../../../components/Toast';
import { REGION_LABELS, fmt, sortRegions } from '../../../components/intel';
import AddMakersToAction from '../../../components/market/AddMakersToAction';
import IntelSuppliers from './IntelSuppliers';
import IntelWhereBought from './IntelWhereBought';
import { Applications } from './ProductIntelTab';
import '../../../styles/intel-product-intel.css';
import '../../../styles/j-market.css';
import './makers-tab.css';

/* Product page, Producers tab ("Who makes it, who buys it").
 *
 * Restore round (R-FLOW): the end of "this price is too high → find a new
 * supplier". The tab opens on the region of the line it came from
 * (?tab=makers&region=EU, preset by the product page, brief and prep). Its
 * first panel is the Library's producers table (evidence, integration,
 * sites) for that region. With a team, each row's last column says what the
 * producer is to the team: "Our supplier" (opens its supplier page), or
 * "Add as supplier" for a role that may edit suppliers (POST
 * /api/suppliers/from-producer: one team supplier made from the producer,
 * already linked to it; then its supplier page opens), or "could supply".
 * (R-LIB: this column replaced a separate sourcing list that repeated the
 * table's producers.)
 *
 * Then the industries that buy it, its end uses, and the market reading for
 * its product line. */

function RegionFilter({ regions, value, onChange }) {
  return (
    <div className="jm-mk-filter" role="group" aria-label="Where it is made">
      <span className="jm-mk-filter-label">Makes it in</span>
      <button type="button" className="jm-pill" aria-pressed={!value} onClick={() => onChange(null)}>All regions</button>
      {regions.map((r) => (
        <button key={r} type="button" className="jm-pill" aria-pressed={value === r} onClick={() => onChange(r)}
          title={REGION_LABELS[r] || r}>
          {r}
        </button>
      ))}
    </div>
  );
}

function AddAsSupplier({ row, teamId, label = 'Add as supplier' }) {
  const navigate = useNavigate();
  const { addToast } = useToast();
  const [busy, setBusy] = useState(false);
  const add = async () => {
    setBusy(true);
    try {
      const { data } = await api.post('/api/suppliers/from-producer', { producer_id: row.producerId },
        { params: { team_id: teamId } });
      navigate(`/suppliers/${data.supplier.id}`);
    } catch (err) {
      addToast(formatApiError(err) || `Could not add ${row.name}.`, 'error');
      setBusy(false);
    }
  };
  return (
    <button type="button" className="ca-btn ca-btn-ghost ca-btn-sm" onClick={add} disabled={busy}
      aria-label={`Add ${row.name} as supplier`}>
      {busy ? 'Adding…' : label}
    </button>
  );
}

/* The table's last column for one maker row: per named producer (never a
 * bucket), "Our supplier" when a team supplier is linked to it, else "Add as
 * supplier" for a role that may edit suppliers, else the "could supply" tag
 * (a lead, not a qualification). A row naming several producers gets one
 * line each, named. */
function useRowAction(ws) {
  const ourSupplierByProducer = useMemo(() => {
    const m = new Map();
    (ws?.team_suppliers || []).forEach((t) => { if (t.producer_id && !m.has(t.producer_id)) m.set(t.producer_id, t); });
    return m;
  }, [ws]);
  if (!ws?.team) return null;
  const canAdd = !!ws.can?.['suppliers.edit'];
  return (s) => {
    if (s.is_bucket) return null;
    const producers = (s.producers || []).filter((p) => p.producer_id && !p.is_bucket);
    if (!producers.length) return null;
    const many = producers.length > 1;
    return (
      <div className="mk-act">
        {producers.map((p) => {
          const name = p.name || s.name;
          const ours = ourSupplierByProducer.get(p.producer_id);
          if (ours) {
            return (
              <Link key={p.producer_id} className="mk-src-ours" to={`/suppliers/${ours.id}`} title={`Supplier page: ${ours.name}`}>
                Our supplier{many || (ours.name && ours.name !== name) ? ` (${many ? name : ours.name})` : ''}
              </Link>
            );
          }
          if (canAdd) {
            return (
              <AddAsSupplier key={p.producer_id} row={{ producerId: p.producer_id, name }} teamId={ws.team.id}
                label={many ? `Add ${name}` : 'Add as supplier'} />
            );
          }
          if (s.evidence?.code === 'distributor') return null;
          return (
            <span key={p.producer_id} className="jm-tag could" title="Makes it; not one of our suppliers. Check the evidence level first.">
              could supply{many ? ` (${name})` : ''}
            </span>
          );
        })}
      </div>
    );
  };
}

export default function MakersTab({ product, ws, hasTeam, region, onReport }) {
  const madeIn = useMemo(() => {
    const set = new Set();
    (product.suppliers || []).forEach((s) => (s.regions || []).forEach((r) => set.add(r)));
    return sortRegions([...set]);
  }, [product.suppliers]);
  const [filter, setFilter] = useState(() => (region && madeIn.includes(region) ? region : null));
  const ourProducers = hasTeam && ws?.team ? (ws.our_producers || {}) : null;
  const report = product.report;
  const reports = product.reports || [];
  const playbook = product.playbook;
  // A member who may not track it can still put these makers into one of
  // the team's open actions (tracking it is the header's button).
  const blocked = !!(hasTeam && ws?.team && !ws.team.can_track);
  const rowAction = useRowAction(hasTeam ? ws : null);
  const where = filter ? (REGION_LABELS[filter] || filter) : 'all regions';

  return (
    <div className="ixi-root ix-stack">
      {madeIn.length > 1 && <RegionFilter regions={madeIn} value={filter} onChange={setFilter} />}
      <IntelSuppliers
        product={product}
        ourProducers={ourProducers}
        region={filter}
        title={`Producers · ${where}`}
        caption={rowAction ? 'Our suppliers first' : null}
        rowAction={rowAction}
        footerExtra={(
          <span className="ixi-note-text">
            {ourProducers ? '“Could supply” is a lead, not a qualified source. ' : ''}
            Evidence levels come from the Library’s maker audit.{' '}
          </span>
        )}
      />
      {blocked && (
        <div className="mk-src-action">
          <AddMakersToAction product={product} ws={ws} region={filter} primary={false} />
        </div>
      )}
      <IntelWhereBought product={product} buyerView />
      <Applications product={product} />
      {(reports.length > 0 || playbook) && (
        <section className="jm-panel" aria-label="Reading for this product's product line">
          <header className="jm-panel-head">
            <h2 className="jm-panel-title">Market reading</h2>
            <span className="jm-panel-cap">{product.line?.name ? `Product line: ${product.line.name}` : null}</span>
          </header>
          <ul className="jm-rp-list">
            {report && (
              <li>
                <button type="button" className="jm-rp jm-rp-btn" onClick={onReport}>
                  <span className="jm-rp-name">Market report: {report.name}</span>
                  <span className="jm-rp-sub">
                    {reports[0]?.as_of ? `Written ${fmt.month(reports[0].as_of)}` : ''}{reports.length > 1 ? ` · ${reports.length} reports cover this line` : ''}
                  </span>
                  <span className="jm-rp-open" aria-hidden>Read</span>
                </button>
              </li>
            )}
            {playbook && hasTeam && (
              <li>
                <Link className="jm-rp" to={`/strategy/${encodeURIComponent(playbook.slug)}?tab=opportunities`}>
                  <span className="jm-rp-name">Category strategy: {playbook.name}</span>
                  <span className="jm-rp-sub">Opportunities, spend and actions</span>
                  <span className="jm-rp-open" aria-hidden>Open</span>
                </Link>
              </li>
            )}
          </ul>
        </section>
      )}
    </div>
  );
}
