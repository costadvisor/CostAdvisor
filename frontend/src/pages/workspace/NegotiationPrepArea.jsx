import { useCallback, useEffect, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import api, { formatApiError } from '../../api';
import { useToast } from '../../components/Toast';
import { HBars } from '../../components/charts';
import Options from '../../components/product/Options';
import {
  NegStateChip, PriceLadder, CounterSteps, TalkingPoints, NextStep,
  perUnit, pct, pctClass, indexHref, narrowScreen,
} from '../../components/negotiate/answerKit';

/* Prepare negotiation (J1 step 4, Scrum 29 underneath).
 *
 * The app does not predict the supplier's counter: it holds no supplier-cost
 * data, and a fabricated counter-proposal playbook was deleted once for
 * pretending otherwise. So their position is an INPUT on this page: you record
 * what was actually said, and the output is the evidence answering it.
 *
 * Journeys build: the buyer picks the window the supplier means (audit D-11).
 * The server measures every cost line over it with the price-change analyzer
 * and checks each claim against that move, naming the since-base move too.
 * The window lives in the URL (?from=2025-2); claims keep no window of their
 * own (that needs a column). Each claim shows the Library's talking points
 * for the index it names.
 *
 * The claim is stored; the verdict is not. It is recomputed from the live brief
 * every load, because the driver's real movement changes as index data lands.
 *
 * Restore round (R-FLOW): the Options row (category strategy, alternative
 * producers) from the product page's payload; the cost lines over the window
 * as a chart, then their detail, both shown without a toggle. */

const VERDICT_STYLE = {
  overstated: { color: 'var(--accent2)', bg: 'var(--accent2-dim)' },
  contradicted: { color: 'var(--accent2)', bg: 'var(--accent2-dim)' },
  already_priced: { color: 'var(--accent3)', bg: 'var(--accent3-dim)' },
  no_movement: { color: 'var(--muted)', bg: 'var(--neutral-bg)' },
  out_of_scope: { color: 'var(--muted)', bg: 'var(--neutral-bg)' },
  unmapped: { color: 'var(--accent4)', bg: 'var(--accent4-dim)' },
};

const slug = (s) => (s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

function ClaimCard({ c, prep, onPatch, onRemove }) {
  const [showTp, setShowTp] = useState(false);
  const st = VERDICT_STYLE[c.verdict] || VERDICT_STYLE.unmapped;
  const d = prep.drivers.find(x => x.label === c.driver_label || (x.index_name && x.index_name === c.driver_label));
  const tp = d?.talking_points || [];
  const windowLabel = `${prep.window_from_label}→${prep.window_to_label}`;
  const sameWindow = prep.window_from_label === prep.base_period_label;
  return (
    <div className="jb-claim" style={{ opacity: c.include_in_script ? 1 : 0.6 }}>
      <div className="jb-claim-head">
        <span className="ca-badge" style={{ background: st.bg, color: st.color, fontWeight: 600 }}>{c.verdict_label}</span>
        <span className="jb-claim-said">&ldquo;{c.said}&rdquo;</span>
        <span className="ca-no-print" style={{ marginLeft: 'auto', display: 'flex', gap: 4 }}>
          <button type="button" className="ca-btn ca-btn-ghost ca-btn-sm" aria-pressed={c.include_in_script}
            onClick={() => onPatch(c.claim_id, { include_in_script: !c.include_in_script })}>
            {c.include_in_script ? 'In script' : 'Left out'}
          </button>
          <button type="button" className="ca-btn ca-btn-ghost ca-btn-sm" aria-label={`Delete the claim "${c.said}"`}
            onClick={() => onRemove(c.claim_id)}>×</button>
        </span>
      </div>
      <div className="jb-claim-note">{c.note}</div>
      {c.verdict === 'unmapped' && (
        <select className="ca-select ca-no-print" value="" aria-label={`Attach a cost line to "${c.said}"`}
          onChange={e => e.target.value && onPatch(c.claim_id, { driver_label: e.target.value })}
          style={{ width: '100%', marginTop: 8 }}>
          <option value="">Attach a cost line…</option>
          {prep.drivers.map(dr => (
            <option key={dr.label} value={dr.label}>{dr.label}{dr.index_name ? ` · ${dr.index_name}` : ''}</option>
          ))}
        </select>
      )}
      {c.actual_change_pct != null && (
        <div className="jb-claim-moves">
          <span className="jb-move">{c.driver_label}{c.weight_pct != null ? ` · ${c.weight_pct}% of the formula` : ''}</span>
          {c.claimed_change_pct != null && <span className="jb-move">claimed {pct(c.claimed_change_pct)}</span>}
          <span className="jb-move">{windowLabel}: <span className={`jb-pct ${pctClass(c.actual_change_pct)}`}>{pct(c.actual_change_pct)}</span></span>
          {!sameWindow && c.since_base_pct != null && (
            <span className="jb-move">since {prep.base_period_label}: <span className={`jb-pct ${pctClass(c.since_base_pct)}`}>{pct(c.since_base_pct)}</span></span>
          )}
          {tp.length > 0 && (
            <button type="button" className="jb-tp-btn ca-no-print" aria-expanded={showTp} onClick={() => setShowTp(v => !v)}>
              {tp.length} talking point{tp.length === 1 ? '' : 's'} {showTp ? '▴' : '▾'}
            </button>
          )}
        </div>
      )}
      {showTp && (
        <div style={{ marginTop: 10 }}>
          <TalkingPoints points={tp} indexName={d?.index_name} href={indexHref(d?.commodity_id, d?.region)} />
        </div>
      )}
    </div>
  );
}

/* One cost line over both windows, always shown; its Library talking
 * points fold out on request, as on the claims above. */
function DriverRow({ d, prep }) {
  const [showTp, setShowTp] = useState(false);
  const tp = d.talking_points || [];
  return (
    <div style={{ borderTop: '1px solid var(--border)', padding: '10px 0' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
        <div>
          <span className="jb-line-name">{d.label}</span>
          <span style={{ color: 'var(--muted)', fontSize: 11 }}> · {d.weight_pct}%</span>
          <div className="jb-line-idx">
            {d.index_name ? <>follows {d.commodity_id ? <Link to={indexHref(d.commodity_id, d.region)}>{d.index_name}</Link> : d.index_name}</> : 'fixed, no index'}
          </div>
        </div>
        {d.commodity_id && (
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
            <span className="jb-move">{prep.window_from_label}→{prep.window_to_label}: <span className={`jb-pct ${pctClass(d.change_pct)}`}>{pct(d.change_pct)}</span></span>
            <span className="jb-move">since {prep.base_period_label}: <span className={`jb-pct ${pctClass(d.since_base_pct)}`}>{pct(d.since_base_pct)}</span></span>
            {tp.length > 0 && (
              <button type="button" className="jb-tp-btn" aria-expanded={showTp} onClick={() => setShowTp(v => !v)}>
                {tp.length} talking point{tp.length === 1 ? '' : 's'} {showTp ? '▴' : '▾'}
              </button>
            )}
          </div>
        )}
      </div>
      {showTp && (
        <div style={{ marginTop: 8 }}><TalkingPoints points={tp} indexName={d.index_name} href={indexHref(d.commodity_id, d.region)} /></div>
      )}
    </div>
  );
}

export default function NegotiationPrepArea() {
  const { costModelId } = useParams();
  const { addToast } = useToast();
  const [params, setParams] = useSearchParams();
  const fromParam = params.get('from') || '';
  const [prep, setPrep] = useState(null);
  const [err, setErr] = useState(null);
  const [said, setSaid] = useState('');
  const [driver, setDriver] = useState('');
  const [claimedPct, setClaimedPct] = useState('');
  const [busy, setBusy] = useState(false);
  const [home, setHome] = useState(null);   // the product page's payload, for the Options row

  // Best effort: without it the Options row is left out.
  useEffect(() => {
    setHome(null);
    api.get(`/api/portfolio/product-home/${costModelId}`).then(({ data }) => setHome(data)).catch(() => {});
  }, [costModelId]);

  const load = useCallback(() => {
    setErr(null);
    const [fy, fq] = fromParam.split('-').map(Number);
    const q = fy && fq ? { from_year: fy, from_quarter: fq } : {};
    api.get(`/api/negotiation-prep/${costModelId}/prep`, { params: q })
      .then(({ data }) => setPrep(data))
      .catch(e => setErr([404, 422].includes(e?.response?.status)
        ? 'This product was not found. It may have been deleted, or the link is wrong.'
        : formatApiError(e) || 'Could not load the preparation.'));
  }, [costModelId, fromParam]);

  useEffect(() => { load(); }, [load]);

  const setWindow = (y, q) => setParams(prev => {
    const n = new URLSearchParams(prev);
    n.set('from', `${y}-${q}`);
    return n;
  }, { replace: true });

  const addClaim = async () => {
    if (!said.trim()) return;
    setBusy(true);
    try {
      // Recorded against the quarter the prep's figures are as of.
      await api.post(`/api/negotiation-prep/${costModelId}/claims`, {
        said: said.trim(),
        year: prep.as_of_year ?? new Date().getFullYear(),
        quarter: prep.as_of_quarter ?? Math.floor(new Date().getMonth() / 3) + 1,
        driver_label: driver || null,
        claimed_change_pct: claimedPct === '' ? null : Number(claimedPct),
      });
      setSaid(''); setDriver(''); setClaimedPct('');
      load();
    } catch (e) {
      addToast(formatApiError(e) || 'Could not save that claim.', 'error');
    } finally {
      setBusy(false);
    }
  };

  const patch = async (claimId, body) => {
    try {
      await api.put(`/api/negotiation-prep/claims/${claimId}`, body);
      load();
    } catch (e) {
      addToast(formatApiError(e) || 'Could not update that claim.', 'error');
    }
  };

  const remove = async (claimId) => {
    try {
      await api.delete(`/api/negotiation-prep/claims/${claimId}`);
      load();
    } catch (e) {
      addToast(formatApiError(e) || 'Could not delete that claim.', 'error');
    }
  };

  const print = () => {
    const prev = document.title;
    document.title = `call-prep-${slug(prep.product_name)}-${slug(prep.supplier_name)}-${prep.as_of_label}`;
    window.print();
    setTimeout(() => { document.title = prev; }, 500);
  };

  // A way back, not a dead end.
  if (err) return (
    <div className="ca-page ca-fade-in">
      <Link to="/negotiate" className="ca-btn ca-btn-ghost ca-btn-sm" style={{ textDecoration: 'none' }}>← Negotiate</Link>
      <div className="ca-card" style={{ color: 'var(--accent2)', marginTop: 12 }}>{err}</div>
    </div>
  );
  if (!prep) return <div className="ca-page ca-fade-in"><div style={{ padding: 20, color: 'var(--muted)' }}>Loading…</div></div>;

  const L = prep.ladder;
  const cur = L.currency, unit = L.unit, sc = L.should_cost;
  const supplier = prep.supplier_name || 'the supplier';
  // The year of the rise (four quarters before the as-of quarter): the counter's
  // opening is always measured over it, whatever window is on screen.
  const yearOfRise = prep.window_options[3];
  // The counter's helper reads brief-shaped fields; the prep carries the same.
  // The year of the rise falls back to the brief's own label, so a short
  // picker never prints "undefined price moved by its costs".
  const counterB = {
    counter: prep.counter, currency: cur, unit, current_should_cost: sc, current_floor: L.floor,
    rise_from_label: yearOfRise?.label || prep.rise_from_label,
    other_suppliers: prep.other_suppliers,
  };
  const quick = [
    prep.window_options[0] && { ...prep.window_options[0], name: 'Last quarter' },
    yearOfRise && { ...yearOfRise, name: 'The last year' },
    prep.window_options.length && { ...prep.window_options[prep.window_options.length - 1], name: `Since ${prep.base_period_label} (formula base)` },
  ].filter(Boolean);
  const isOn = (o) => o.year === prep.window_from_year && o.quarter === prep.window_from_quarter;
  const inScript = prep.claims.filter(c => c.include_in_script).length;
  const tpTotal = new Map(prep.drivers.filter(d => d.commodity_id && d.talking_points?.length).map(d => [d.commodity_id, d.talking_points.length]));
  // The chart: each indexed cost line's move over the window on screen.
  const indexed = prep.drivers.filter(d => d.commodity_id && d.change_pct != null);

  return (
    <div className="ca-page ca-fade-in ca-print-page jb-page">
      <nav className="jb-crumb ca-no-print" aria-label="Breadcrumb">
        <Link to="/negotiate">Negotiate</Link><span aria-hidden>›</span>
        <Link to={`/portfolio/${costModelId}`}>{prep.product_name}</Link><span aria-hidden>›</span>
        <Link to={`/negotiate/${costModelId}`}>Negotiation brief</Link><span aria-hidden>›</span>
        <span>Negotiation preparation</span>
      </nav>

      <header className="jb-head">
        <div className="jb-head-main">
          <div className="jb-eyebrow">
            <span>Negotiation preparation · {supplier}</span>
            <NegStateChip state={prep.negotiation_state} />
          </div>
          <h1 className="jb-title">{prep.product_name}</h1>
          <div className="jb-sub">Supplier claims checked against index moves; call script.</div>
        </div>
        <div className="jb-actions ca-no-print">
          <button type="button" className="ca-btn ca-btn-ghost" onClick={print}>Print</button>
        </div>
      </header>
      {home && <Options home={home} />}

      {prep.data_gaps.length > 0 && (
        <div className="jb-card" style={{ borderColor: 'var(--accent3)', background: 'var(--warn-bg)' }}>
          <div className="jb-card-title">Data gaps</div>
          <div style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
            {prep.data_gaps.length} cost line{prep.data_gaps.length === 1 ? '' : 's'} without index data, riding flat:
            the target is conservative. Not to be quoted.
            <ul style={{ margin: '6px 0 0 16px' }}>{prep.data_gaps.slice(0, 5).map((g, i) => <li key={i}>{g}</li>)}</ul>
          </div>
        </div>
      )}

      {/* Which window does the supplier mean? */}
      <section className="jb-card">
        <h2 className="jb-card-title">Period under discussion</h2>
        <div className="jb-card-sub">Every claim below is checked over this window.</div>
        <div className="jb-window ca-no-print">
          {quick.map(o => (
            <button key={o.name} type="button" className="jb-wchip" aria-pressed={isOn(o)} onClick={() => setWindow(o.year, o.quarter)}>
              {o.name} · {o.label}→{prep.window_to_label}
            </button>
          ))}
          <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, color: 'var(--muted)' }}>
            or from
            <select className="ca-select" aria-label="Start of the window" style={{ width: 'auto' }}
              value={prep.window_from_year ? `${prep.window_from_year}-${prep.window_from_quarter}` : ''}
              onChange={e => { const [y, q] = e.target.value.split('-').map(Number); if (y) setWindow(y, q); }}>
              {prep.window_options.map(o => <option key={o.label} value={`${o.year}-${o.quarter}`}>{o.label}</option>)}
            </select>
            to {prep.window_to_label}
          </label>
        </div>
        <div className="jb-lede" style={{ fontSize: 12.5 }}>
          From {prep.window_from_label} to {prep.window_to_label}:{' '}
          {prep.price_change_pct != null
            ? <>{supplier}&apos;s price <strong>{pct(prep.price_change_pct)}</strong></>
            : <>no {supplier} price recorded for {prep.window_from_label}</>}
          {prep.should_cost_change_pct != null && <>; should-cost <strong>{pct(prep.should_cost_change_pct)}</strong></>}.
        </div>
      </section>

      <div className="jb-grid2" style={{ alignItems: 'start' }}>
        <section className="jb-card">
          <h2 className="jb-card-title">Position</h2>
          <div className="jb-card-sub">Same figures as the negotiation brief.</div>
          {L.current_price != null && L.current_price > sc ? (
            <>
              <PriceLadder floor={L.floor} target={sc} ask={L.current_price} counter={prep.counter} cur={cur} unit={unit} />
              <div style={{ marginTop: 14 }}><CounterSteps b={counterB} compact /></div>
              {L.unexplained != null && (
                <div className="jb-note">
                  Gap today: <strong style={{ color: 'var(--accent2)' }}>{perUnit(L.unexplained, cur, unit, sc)}</strong>
                  {L.gap_pct != null && ` (${pct(L.gap_pct)})`} above should-cost, not explained by any cost line: the should-cost already carries every index move.
                </div>
              )}
            </>
          ) : (
            <div className="jb-lev-t">
              {L.current_price == null
                ? `No ${supplier} price recorded yet.`
                : `Last price paid ${perUnit(L.current_price, cur, unit, sc)}: at or below should-cost (${perUnit(sc, cur, unit, sc)}).`}
            </div>
          )}
        </section>

        <section className="jb-card">
          <h2 className="jb-card-title">Supplier claims</h2>
          <div className="jb-card-sub ca-no-print">
            Each claim is checked against its cost line&apos;s index over {prep.window_from_label}→{prep.window_to_label}.
          </div>
          <div className="ca-no-print">
            <input className="ca-input" placeholder='e.g. "Energy costs are up"' value={said}
              aria-label="What the supplier said" onChange={e => setSaid(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter') addClaim(); }}
              style={{ width: '100%', marginBottom: 8 }} />
            <div style={{ display: 'flex', gap: 6, marginBottom: 12, flexWrap: 'wrap' }}>
              <select className="ca-select" value={driver} aria-label="Cost line" onChange={e => setDriver(e.target.value)} style={{ flex: '2 1 200px' }}>
                <option value="">Cost line (optional)</option>
                {prep.drivers.map(d => (
                  <option key={d.label} value={d.label}>
                    {d.label}{d.index_name ? ` · ${d.index_name}` : ''} ({pct(d.change_pct)})
                  </option>
                ))}
              </select>
              <input className="ca-input" type="number" placeholder="claimed %" aria-label="Percentage the supplier claimed"
                value={claimedPct} onChange={e => setClaimedPct(e.target.value)} style={{ flex: '1 1 100px' }} />
              <button type="button" className="ca-btn ca-btn-primary ca-btn-sm" onClick={addClaim} disabled={busy || !said.trim()}>Check</button>
            </div>
          </div>
          {prep.claims.length === 0 ? (
            <div className="jb-lev-t" style={{ color: 'var(--muted)' }}>
              No claim logged. A claim without a number is read as &ldquo;it went up&rdquo;.
            </div>
          ) : prep.claims.map(c => <ClaimCard key={c.claim_id} c={c} prep={prep} onPatch={patch} onRemove={remove} />)}
        </section>
      </div>

      {/* Every line, both windows, so the buyer can pre-empt a claim: the
          window's moves as a chart, then each line with its talking points. */}
      <section className="jb-card ca-no-print">
        <div>
          <h2 className="jb-card-title">Cost lines over this period</h2>
          <div className="jb-card-sub">
            Index change {prep.window_from_label}→{prep.window_to_label} and since {prep.base_period_label}
            {tpTotal.size > 0 && <>; Library talking points: {[...tpTotal.values()].reduce((a, b) => a + b, 0)}, on {tpTotal.size} indexes</>}.
          </div>
        </div>
        {indexed.length > 0 && (
          <div style={{ margin: '12px 0 4px' }}>
            {/* Bar length is the size of the move; red rose, green fell. */}
            <HBars
              items={indexed.map(d => ({
                key: d.label, label: d.label, sub: d.index_name, value: Math.abs(d.change_pct),
                color: d.change_pct > 0 ? 'var(--accent2)' : 'var(--accent)', display: pct(d.change_pct),
              }))}
              labelWidth={narrowScreen() ? 120 : 200}
              ariaLabel={`Index change by cost line, ${prep.window_from_label} to ${prep.window_to_label}`}
            />
          </div>
        )}
        <div style={{ marginTop: 14 }}>
          {prep.drivers.map(d => <DriverRow key={d.label} d={d} prep={prep} />)}
        </div>
      </section>

      <section className="jb-card">
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 12, flexWrap: 'wrap' }}>
          <h2 className="jb-card-title" style={{ margin: 0 }}>Call script</h2>
          <span className="ca-tag">{inScript} of {prep.claims.length} claims included</span>
        </div>
        <ol className="jb-script">{prep.script.map((line, i) => <li key={i}>{line}</li>)}</ol>
        <div className="jb-note">
          Written by rules from the engine&apos;s numbers, not by a language model. Every figure matches the negotiation brief.
        </div>
      </section>

      <NextStep
        title="Record the outcome"
        sub="Agreed price and its first quarter: the new starting point for this line."
        to={`/portfolio/${costModelId}#outcome`} label="Record the outcome" />
    </div>
  );
}
