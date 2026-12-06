import { Link } from 'react-router-dom';
import { fmt } from '../intel';
import AddMakersToAction from './AddMakersToAction';
import { ourLinesTarget, perUnit, portfolioHref, whoCanTrack } from './marketUtil';

/* The team strip on a product's Library page. If the team buys it: "In
 * Portfolio", each supplier line with its last price against the should-cost
 * (money, from Portfolio — never a second index change), and the link to
 * Portfolio. If not, the page shows it only to a role that may not add
 * products (the header carries "Add to Portfolio" otherwise): who can add it,
 * and the producers offered to one of the team's open actions. */

function Line({ l }) {
  const tone = l.gap_pct == null ? 'flat' : l.gap_pct > 5 ? 'up' : l.gap_pct < -2 ? 'down' : 'flat';
  return (
    <Link className="jm-ws-line jm-ws-line-link" to={portfolioHref(l.cost_model_id)} title={`Open ${l.product} from ${l.supplier || 'this supplier'} in Portfolio`}>
      <span className="jm-ws-sup">{l.supplier || 'Supplier not set'}{l.region && l.region !== 'Europe' ? ` · ${l.region}` : ''}</span>
      <span className="jm-ws-price">
        {l.last_price != null ? perUnit(l.last_price, l.currency, l.unit) : 'No price yet'}
        {l.last_price_period && <small>{l.last_price_period}</small>}
      </span>
      {l.gap_pct != null && (
        <span className={`jm-ws-vs jm-${tone}`}>
          {fmt.pct(l.gap_pct)} vs should-cost {perUnit(l.should_cost, l.currency, l.unit)}
        </span>
      )}
      {l.gap_pct == null && l.should_cost != null && (
        <span className="jm-ws-vs jm-muted">Should-cost {perUnit(l.should_cost, l.currency, l.unit)}</span>
      )}
    </Link>
  );
}

export default function WorkspaceStrip({ product, ws, hasTeam, loading, onTrack, region = null }) {
  const trackable = !!product.add_to_portfolio;
  if (hasTeam && loading && !ws) {
    return <div className="jm-ws" aria-busy="true"><div className="jm-ws-tag"><span className="jm-ws-label">Team</span><span className="jm-ws-verdict">Loading…</span></div></div>;
  }

  if (ws?.tracked) {
    const lines = ws.lines || [];
    const worst = lines.filter((l) => l.gap_pct != null).sort((a, b) => b.gap_pct - a.gap_pct)[0] || lines[0];
    const draft = ws.products.find((p) => !p.has_cost_model);
    return (
      <section className="jm-ws is-ours" aria-label="This product in Portfolio">
        <div className="jm-ws-tag">
          <span className="jm-ws-label">{ws.team?.name}</span>
          <span className="jm-ws-verdict">In Portfolio</span>
        </div>
        <div className="jm-ws-body">
          <div className="jm-ws-lines">
            {lines.map((l) => <Line key={l.cost_model_id} l={l} />)}
            {!lines.length && <span className="jm-ws-text">In Portfolio without a cost model. A base price sets its should-cost in money.</span>}
          </div>
          <div className="jm-ws-act">
            {worst ? (
              <Link className="ca-btn ca-btn-primary ca-btn-sm" to={ourLinesTarget(ws).to}>{ourLinesTarget(ws).label}</Link>
            ) : draft ? (
              <>
                <Link className="ca-btn ca-btn-ghost ca-btn-sm" to="/cost-models/new" state={{ productId: draft.product_id }}>Open cost model builder</Link>
                {ws.team?.can_track && (
                  <button type="button" className="ca-btn ca-btn-primary ca-btn-sm" onClick={onTrack}>Add prices paid</button>
                )}
              </>
            ) : null}
          </div>
        </div>
      </section>
    );
  }

  let action;
  let note = null;
  if (!trackable) {
    action = <button type="button" className="ca-btn ca-btn-primary ca-btn-sm" disabled>Add to Portfolio</button>;
    note = 'No formula for this product yet, so it has no should-cost.';
  } else if (hasTeam && ws && !ws.team) {
    action = null;
  } else if (hasTeam && ws && !ws.team?.can_track) {
    // Not a dead end: name who can add it, and offer what this role can do —
    // put the producers into one of the team's open actions.
    action = <AddMakersToAction product={product} ws={ws} region={region} />;
    note = `Portfolio is read-only for the ${ws.team.role} role. Products are added by ${whoCanTrack(ws)}.`;
  } else {
    action = <button type="button" className="ca-btn ca-btn-primary ca-btn-sm" onClick={onTrack}>Add to Portfolio</button>;
  }
  return (
    <section className="jm-ws not-ours" aria-label="This product and Portfolio">
      <div className="jm-ws-tag">
        <span className="jm-ws-label">{ws?.team?.name || (hasTeam ? 'Team' : 'No team yet')}</span>
        <span className="jm-ws-verdict">Not in Portfolio</span>
      </div>
      <div className="jm-ws-body">
        {note && <p className="jm-ws-text" id="jm-ws-note">{note}</p>}
        <div className="jm-ws-act">
          {action}
        </div>
      </div>
    </section>
  );
}
