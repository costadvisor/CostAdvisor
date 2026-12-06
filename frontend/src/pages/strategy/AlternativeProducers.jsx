import { Link } from 'react-router-dom';
import {
  Panel, EmptyState, LoadingPanel, useApi, normalizeRegion, sortRegions, REGION_LABELS,
} from '../../components/intel';

/* Spend Analysis › Alternative producers: for each product the team buys in
 * this category, the Library producers that make it and are not yet one of
 * the team's suppliers. Each name opens that product's Producers tab
 * (/intelligence/products/<pid>?tab=makers&region=…), where the evidence and
 * the sites are.
 *
 * Built from the Library's own endpoints, nothing new on the server:
 *   GET /api/intel/products/{pid}                    the authored maker rows
 *   GET /api/intel/products/{pid}/workspace?team_id= `our_producers`, the
 *       team's suppliers by Library producer (team-wide, so one call serves
 *       every product).
 * The exclusions are the Producers tab's own (IntelSuppliers TeamTag): no
 * unnamed buckets, no distributors, no producer that is already ours. The
 * Library's house rule holds here too: no count of makers anywhere. */

const enc = encodeURIComponent;

const EVIDENCE_TONE = { verified: 'good', weak: 'warn' };

export function makersHref(pid, region) {
  return `/intelligence/products/${enc(pid)}?tab=makers${region ? `&region=${enc(region)}` : ''}`;
}

/* The maker rows that are leads for this team, best evidence first. */
function alternatives(product, ours) {
  return (product.suppliers || [])
    .filter((s) => !s.is_bucket && s.evidence?.code !== 'distributor')
    .filter((s) => {
      const ids = (s.producers || []).filter((p) => !p.is_bucket).map((p) => p.producer_id);
      return ids.length > 0 && !ids.some((id) => ours[id]);
    })
    .sort((a, b) => (a.display_rank - b.display_rank) || (a.row_order - b.row_order));
}

/* The Producers tab's own region rule (MakersTab): a maker whose region the
   source is unsure of counts for every region, labelled "Region not stated",
   so this list and the tab it opens agree. */
function makesIn(s, region) {
  return !region || s.region_uncertain || (s.regions || []).includes(region);
}

function ProducerChip({ s, href }) {
  const where = s.region_uncertain || !(s.regions || []).length
    ? 'Region not stated' : sortRegions(s.regions).join(' · ');
  return (
    <Link className={`st-alt-chip ev-${EVIDENCE_TONE[s.evidence?.code] || 'neutral'}`} to={href}
      title={`${s.name} · ${where} · ${s.evidence?.label || ''}`}>
      <span className="st-alt-name">{s.name}</span>
      <span className="st-alt-meta">{where}</span>
      <span className="st-alt-ev">{s.evidence?.label}</span>
    </Link>
  );
}

function ProductRow({ item, ours }) {
  const { data, error, loading } = useApi(`/api/intel/products/${enc(item.pid)}`);
  const region = item.region;
  const regionName = region ? (REGION_LABELS[region] || region) : null;
  const href = makersHref(item.pid, region);

  let body;
  if (loading && !data) {
    body = <span className="ix-muted ix-small">Loading producers…</span>;
  } else if (error || !data) {
    body = <span className="ix-muted ix-small">Producers could not be loaded.</span>;
  } else {
    const all = alternatives(data, ours);
    const here = all.filter((s) => makesIn(s, region));
    const elsewhere = region && all.length > here.length;
    if (!all.length) {
      body = <span className="ix-muted ix-small">No other producer listed in the Library.</span>;
    } else {
      body = (
        <>
          {here.length ? (
            <div className="st-alt-chips">
              {here.map((s) => <ProducerChip key={`${s.row_order}-${s.name}`} s={s} href={href} />)}
            </div>
          ) : (
            <span className="ix-muted ix-small">No other producer listed in {regionName}. </span>
          )}
          {elsewhere && (
            <Link className="st-alt-other" to={makersHref(item.pid)}>Producers in other regions</Link>
          )}
        </>
      );
    }
  }

  return (
    <li className="st-alt-row">
      <div className="st-alt-product">
        <Link className="st-alt-product-name" to={href}>{item.name}</Link>
        <div className="st-alt-product-sub">
          {regionName ? `Bought in ${regionName}` : 'Region not set'}
          {item.suppliers.length > 0 && ` · from ${item.suppliers.join(', ')}`}
        </div>
      </div>
      <div className="st-alt-list">{body}</div>
    </li>
  );
}

/* products: the category's team products (with `pid`); lines: the Spend
   payload's lines (region and supplier per product). */
export default function AlternativeProducers({ products = [], lines = [], teamId }) {
  const items = products.filter((p) => p.pid).map((p) => {
    const own = lines.filter((l) => l.product_id === p.product_id);
    const regions = sortRegions([...new Set(own.map((l) => normalizeRegion(l.region)).filter(Boolean))]);
    return {
      key: p.product_id,
      pid: p.pid,
      name: p.name,
      // One region bought in: the list and the link follow it; several: all regions.
      region: regions.length === 1 ? regions[0] : null,
      suppliers: [...new Set(own.map((l) => l.supplier).filter(Boolean))],
      spend: own.reduce((sum, l) => sum + (Number(l.spend) || 0), 0),
    };
  }).sort((a, b) => b.spend - a.spend);

  const firstPid = items[0]?.pid;
  const ws = useApi(firstPid && teamId ? `/api/intel/products/${enc(firstPid)}/workspace` : null, { team_id: teamId });
  // Without the team's supplier list (a role without suppliers.view, or the
  // call failed) the makers cannot be checked against it: say so.
  const canSeeSuppliers = ws.error ? false : ws.data?.can ? !!ws.data.can['suppliers.view'] : true;

  return (
    <Panel title="Alternative producers"
      caption="Library producers of each product that are not our suppliers · opens the product's Producers tab">
      {!items.length ? (
        <EmptyState variant="bare" title="No product in this category is linked to a Library product" />
      ) : ws.loading && !ws.data ? (
        <LoadingPanel lines={3} />
      ) : (
        <>
          {!canSeeSuppliers && (
            <div className="ix-note">The team&apos;s supplier list could not be read: producers are not checked against it.</div>
          )}
          <ul className="st-alt">
            {items.map((it) => <ProductRow key={it.key} item={it} ours={ws.data?.our_producers || {}} />)}
          </ul>
        </>
      )}
    </Panel>
  );
}
