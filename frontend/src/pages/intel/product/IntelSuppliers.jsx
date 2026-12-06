import { Fragment, useId, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Panel, RegionChips, StatusBadge } from '../../../components/intel';
import { supplierHref, cap } from './IntelUtil';

/* Makers panel: one row per authored supplier name, from the maker evidence
 * (`producer_formulas`), never from a supplier block.
 *
 * House rules this panel keeps (design §4.1):
 * - no share column and no share value;
 * - no count of makers anywhere: not in the title, the caption or a tooltip.
 *   `counts` is used for the order only;
 * - regions are where it is made; "region not stated" when the source is unsure;
 * - tags and the supplier note are shown as authored.
 *
 * Order: the API keeps the authored order; the screen sorts by `display_rank`
 * (verified and counted, then not yet audited, then the rest, distributors
 * last), keeping the authored order within a rank. */

const EVIDENCE_TONE = {
  verified: 'good',
  not_audited: 'neutral',
  weak: 'warn',
  not_counted: 'neutral',
  unverified: 'neutral',
  family_only: 'neutral',
  distributor: 'info',
};

const INTEGRATION_LABEL = {
  INTEGRATED: 'Integrated',
  FULLY_INTEGRATED: 'Integrated',
  PARTIALLY_INTEGRATED: 'Partly integrated',
  NOT_INTEGRATED: 'Not integrated',
  NOT_EVIDENCED: 'Not evidenced',
};

const SCOPE_LABEL = { product: 'makes this product', range: 'makes the product range', company: 'company site' };

/* J3: 'our supplier' when one of the row's producers is a team supplier
 * (supplier_trust.team_producer_map), else 'could supply' — a lead, never a
 * qualification; the evidence column beside it says how strong it is. Only
 * with a team (`ourProducers` not null); distributors and unnamed buckets
 * get no tag. */
export function TeamTag({ s, ourProducers }) {
  if (!ourProducers) return null;
  const ids = (s.producers || []).filter((p) => !p.is_bucket).map((p) => p.producer_id);
  const ours = ids.filter((id) => ourProducers[id]);
  if (ours.length) {
    const names = ours.flatMap((id) => ourProducers[id]).filter(Boolean);
    return <span className="jm-tag ours" title={names.length ? `Our supplier: ${names.join(', ')}` : 'Our supplier'}>our supplier</span>;
  }
  if (!ids.length || s.is_bucket || s.evidence?.code === 'distributor') return null;
  return <span className="jm-tag could" title="Makes it; not one of our suppliers. Check the evidence level first.">could supply</span>;
}

function SupplierName({ s, ourProducers, showTag = true }) {
  const linkable = (s.producers || []).filter((p) => p.producer_id && !p.is_bucket);
  const generic = s.is_bucket || (s.producers || []).some((p) => p.is_bucket);

  let name;
  if (linkable.length === 1 && (s.producers || []).length === 1) {
    // The supplier page's name, so one maker reads the same one click apart
    // ("BASF", not "BASF SE"); the authored name stays on hover.
    const p = linkable[0];
    name = (
      <Link className="ixi-sup-link" to={supplierHref(p.producer_id)}
        title={p.name && p.name !== s.name ? `Named in the source as ${s.name}` : undefined}>
        {p.name || s.name}
      </Link>
    );
  } else {
    name = <span className="ixi-sup-name">{s.name}</span>;
  }

  const showProfiles = linkable.length > 1 || (linkable.length === 1 && (s.producers || []).length > 1);

  return (
    <>
      <div className="ixi-sup-main">{name}{showTag && <TeamTag s={s} ourProducers={ourProducers} />}</div>
      {showProfiles && (
        <div className="ixi-sup-profiles">
          {linkable.map((p, i) => (
            <Fragment key={p.producer_id}>
              {i > 0 && <span aria-hidden> · </span>}
              <Link className="ixi-sup-link sm" to={supplierHref(p.producer_id)}>{p.name}</Link>
            </Fragment>
          ))}
        </div>
      )}
      {generic && (
        <div className="ixi-sup-generic" title="A placeholder for unnamed producers, not a single company">
          {s.is_bucket ? 'Unnamed producers' : 'Includes unnamed producers'}
        </div>
      )}
      {(s.tags || []).length > 0 && (
        <div className="ixi-sup-tags">
          {s.tags.map((t, j) => <span key={j} className="ix-tag plain">{t}</span>)}
        </div>
      )}
    </>
  );
}

/* Shared with the supplier page's Products tab (same row fields). */
export function Evidence({ s }) {
  const ev = s.evidence;
  return (
    <div className="ixi-sup-evidence">
      {ev?.label
        ? <StatusBadge status={ev.label} tone={EVIDENCE_TONE[ev.code] || 'neutral'} />
        : <span className="ixi-muted">—</span>}
      {s.origin_restriction?.label && (
        <span className="ixi-sup-origin" title={s.origin_restriction.label}>
          <span aria-hidden>⚑ </span>{s.origin_restriction.label}
        </span>
      )}
    </div>
  );
}

export function Integration({ s }) {
  const it = s.integration || {};
  const label = INTEGRATION_LABEL[it.status] || (it.integrated ? 'Integrated' : null);
  const basis = it.basis || null;
  if (!label) return <span className="ixi-muted">—</span>;
  if (it.integrated) {
    return (
      <span className={`ix-badge plain st-good${basis ? ' ixi-has-tip' : ''}`} title={basis || undefined}
        tabIndex={basis ? 0 : undefined}>
        {label}
      </span>
    );
  }
  return (
    <span className={`ixi-muted${basis ? ' ixi-has-tip' : ''}`} title={basis || undefined} tabIndex={basis ? 0 : undefined}>
      {label}
    </span>
  );
}

export function Regions({ s }) {
  if (s.region_uncertain) return <span className="ixi-muted">Region not stated</span>;
  if (!(s.regions || []).length) return <span className="ixi-muted">—</span>;
  return <RegionChips regions={s.regions} size="sm" />;
}

function siteText(site) {
  const where = [site.plant, site.town, site.area, site.country].filter(Boolean).join(', ');
  return where || 'Location not stated';
}

export function Sites({ sites }) {
  return (
    <ul className="ixi-sites">
      {sites.map((site, i) => (
        <li key={i} className="ixi-site">
          <span className="ixi-site-where">{siteText(site)}</span>
          {site.region && <span className="ixi-site-meta">{site.region}</span>}
          {site.scope && <span className="ixi-site-meta">{SCOPE_LABEL[site.scope] || site.scope}</span>}
          {site.status && <span className="ixi-site-meta">{cap(site.status)}</span>}
        </li>
      ))}
    </ul>
  );
}

function MakerRow({ s, ourProducers, rowAction }) {
  const [open, setOpen] = useState(false);
  const sitesId = useId();
  const sites = s.sites || [];
  const cols = rowAction ? 8 : 7;
  return (
    <>
      <tr className={s.evidence?.code === 'distributor' ? 'ixi-sup-dist' : undefined}>
        <td className="ixi-sup-cell">
          {/* With a row action, the action column says "Our supplier" itself. */}
          <SupplierName s={s} ourProducers={ourProducers} showTag={!rowAction} />
          {/* On a phone the Evidence and Region columns fold in here. */}
          <div className="ixi-sup-stack">
            <Evidence s={s} />
            <Regions s={s} />
          </div>
        </td>
        <td className="ixi-nowrap">{s.hq || <span className="ixi-muted">—</span>}</td>
        <td className="ixi-nowrap">{s.role ? cap(s.role) : <span className="ixi-muted">—</span>}</td>
        <td><Evidence s={s} /></td>
        <td><Integration s={s} /></td>
        <td className="ixi-sup-regions"><Regions s={s} /></td>
        <td className="ixi-nowrap">
          {sites.length > 0 ? (
            <button type="button" className="ix-link ixi-sites-btn" aria-expanded={open} aria-controls={sitesId}
              onClick={() => setOpen((o) => !o)}>
              {open ? 'Hide sites' : 'Where it is made'}
            </button>
          ) : <span className="ixi-muted">Not stated</span>}
        </td>
        {rowAction && <td className="ixi-sup-action">{rowAction(s)}</td>}
      </tr>
      {open && sites.length > 0 && (
        <tr className="ixi-sites-row" id={sitesId}>
          <td colSpan={cols}><Sites sites={sites} /></td>
        </tr>
      )}
    </>
  );
}

/* `ourProducers` (J3): producer id → our supplier names, or null with no team.
 * `region`: show the makers that make it there, then, under their own
 * heading, those whose region the source does not state (they may make it
 * there); our suppliers sort first in each group. `title`/`caption` override.
 * `rowAction` (optional): (row) => node, rendered in a last "Suppliers" column
 * (the Producers tab puts "Our supplier" / "Add as supplier" there); the
 * name's team tag is then left out, since the column says the same. */
export default function IntelSuppliers({
  product, ourProducers = null, region = null, title = 'Makers', caption, footerExtra, rowAction = null,
}) {
  const cols = rowAction ? 8 : 7;
  // A stable sort: ours first (J3), then rank, the authored order inside a rank.
  const { rows, unsure } = useMemo(() => {
    const isOurs = (s) => (ourProducers && (s.producers || []).some((p) => ourProducers[p.producer_id]) ? 0 : 1);
    const sorted = (product.suppliers || [])
      .map((s, i) => ({ s, i }))
      .filter(({ s }) => !region || s.region_uncertain || (s.regions || []).includes(region))
      .sort((a, b) => (isOurs(a.s) - isOurs(b.s))
        || ((a.s.display_rank ?? 9) - (b.s.display_rank ?? 9)) || (a.i - b.i))
      .map(({ s }) => s);
    if (!region) return { rows: sorted, unsure: [] };
    return { rows: sorted.filter((s) => !s.region_uncertain), unsure: sorted.filter((s) => s.region_uncertain) };
  }, [product.suppliers, ourProducers, region]);
  const count = rows.length + unsure.length;

  return (
    <Panel
      title={title}
      caption={caption !== undefined ? caption : (count ? 'Verified makers first, distributors last · where each one makes it' : null)}
      flush={count > 0}
      footer={(product.supplier_note || footerExtra) ? (
        <>
          {footerExtra}
          {product.supplier_note && <span className="ixi-note-text">Note: {product.supplier_note}</span>}
        </>
      ) : null}
    >
      {count === 0 ? (
        <p className="ixi-empty-line">{region ? 'No maker is named as making it in this region. Try all regions.' : 'No maker named in the source data yet.'}</p>
      ) : (
        <div className="ix-table-wrap">
          <table className="ix-table ixi-sup-table">
            <thead>
              <tr>
                <th scope="col">Company</th>
                <th scope="col">HQ</th>
                <th scope="col">Role</th>
                <th scope="col">Evidence</th>
                <th scope="col">Integration</th>
                <th scope="col">Makes it in</th>
                <th scope="col">Sites</th>
                {rowAction && <th scope="col" className="ixi-sup-action">Suppliers</th>}
              </tr>
            </thead>
            <tbody>
              {rows.length === 0 && region && (
                <tr className="ixi-sup-group"><td colSpan={cols}>No maker is confirmed as making it in {region}.</td></tr>
              )}
              {rows.map((s, i) => <MakerRow key={`${s.name}-${s.row_order ?? i}`} s={s} ourProducers={ourProducers} rowAction={rowAction} />)}
            </tbody>
            {unsure.length > 0 && (
              <tbody>
                <tr className="ixi-sup-group">
                  <th scope="rowgroup" colSpan={cols}>Region not stated: may make it in {region}</th>
                </tr>
                {unsure.map((s, i) => <MakerRow key={`u-${s.name}-${s.row_order ?? i}`} s={s} ourProducers={ourProducers} rowAction={rowAction} />)}
              </tbody>
            )}
          </table>
        </div>
      )}
    </Panel>
  );
}
