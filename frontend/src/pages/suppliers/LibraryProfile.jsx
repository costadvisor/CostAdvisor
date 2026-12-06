import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import api, { formatApiError } from '../../api';
import { RegionChips } from '../../components/intel';
import { libraryProducerHref, libraryProductHref } from '../../components/lists/listMeta';

const TOP = 8;

function plants(products) {
  const seen = new Map();
  (products || []).forEach((p) => (p.sites || []).forEach((site) => {
    const label = [site.plant, site.town, site.country].filter(Boolean).join(', ');
    if (label && !seen.has(label)) seen.set(label, { label, status: site.status });
  }));
  return [...seen.values()];
}

/* The linked producer's Library profile, in brief: what else they make (the
 * Library's products for this producer that we don't buy from them), where
 * they make them, and the families they cover. Reads the Library's own
 * endpoint (GET /api/intel/suppliers/{id}); the full profile stays on the
 * Library page. */
export default function LibraryProfile({ producerId, ourPids }) {
  const [p, setP] = useState(null);
  const [error, setError] = useState(null);

  useEffect(() => {
    let alive = true;
    setP(null);
    setError(null);
    api.get(`/api/intel/suppliers/${producerId}`)
      .then(({ data }) => { if (alive) setP(data); })
      .catch((err) => { if (alive) setError(formatApiError(err)); });
    return () => { alive = false; };
  }, [producerId]);

  const other = useMemo(() => {
    if (!p) return [];
    const mine = new Set(ourPids || []);
    return (p.products || []).filter((x) => x.counts && !mine.has(x.pid));
  }, [p, ourPids]);
  const sites = useMemo(() => plants(p?.products), [p]);

  if (error) return <div className="sp-card sp-empty" role="alert">Couldn't load the Library profile: {error}</div>;
  if (!p) return <div className="sp-card sp-empty" role="status">Loading the Library profile…</div>;

  const href = libraryProducerHref(producerId);
  return (
    <div className="sp-card sp-card-pad">
      <div className="sp-lib">
        <div className="sp-lib-block">
          <h3>What else they make</h3>
          {other.length ? (
            <ul className="sp-lib-list">
              {other.slice(0, TOP).map((x) => (
                <li key={x.pid}>
                  <Link to={libraryProductHref(x.pid)}>{x.name}</Link>
                  {x.family?.name && <span className="sp-lib-muted"> · {x.family.name}</span>}
                </li>
              ))}
              {/* "More", not "all": the header line counts everything they
                  make; this list is the others, so its link says how many
                  more there are past the ones shown. */}
              {other.length > TOP && (
                <li><Link to={`${href}?tab=products`}>and {other.length - TOP} more in the Library</Link></li>
              )}
            </ul>
          ) : (
            <p className="sp-lib-muted">
              {p.in_directory === false
                ? 'The Library does not count them as a maker of any product.'
                : 'Nothing beyond what we already buy from them.'}
            </p>
          )}
        </div>
        <div className="sp-lib-block">
          <h3>Where they make it</h3>
          {(p.regions || []).length > 0 ? <RegionChips regions={p.regions} size="sm" /> : <p className="sp-lib-muted">Regions not stated.</p>}
          {sites.length > 0 && (
            <ul className="sp-lib-list" style={{ marginTop: 8 }}>
              {sites.slice(0, 6).map((s) => <li key={s.label}>{s.label}</li>)}
              {sites.length > 6 && <li className="sp-lib-muted">and {sites.length - 6} more plants</li>}
            </ul>
          )}
          {p.hq && <p className="sp-lib-muted" style={{ marginTop: 8 }}>Headquarters: {p.hq}</p>}
        </div>
        <div className="sp-lib-block">
          <h3>Families they cover</h3>
          {(p.families || []).length ? (
            <div className="sp-chips">
              {p.families.slice(0, 6).map((f) => <span key={f.name} className="sp-chip">{f.name} · {f.count}</span>)}
            </div>
          ) : <p className="sp-lib-muted">No family on record.</p>}
          {p.competitor_count > 0 && (
            <p className="sp-lib-muted" style={{ marginTop: 10 }}>
              {p.competitor_count} other makers share products with them.{' '}
              <Link to={href}>See who</Link>
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
