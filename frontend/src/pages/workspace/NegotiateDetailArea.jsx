import { useState, useEffect } from 'react';
import { Link, useParams, useNavigate, useSearchParams } from 'react-router-dom';
import EvoChart from '../../components/EvoChart';
import api, { formatApiError } from '../../api';
import { curSym, PER_YEAR_LABEL, SPEND_LABEL } from '../../utils/currency';
import { useVariant } from '../../journeys/variants';
import {
  NegStateChip, PriceLadder, CounterSteps, CostDecomposition, CostLines, Leverage, MoneyPair,
  SummarySource, perUnit, signedPerUnit, pct, roughMoney, talkingPointStats,
  priceWords, counterText, moneyFigures,
} from '../../components/negotiate/answerKit';
import AnswerPack from '../../components/negotiate/AnswerPack';
import Options from '../../components/product/Options';

/* ──────────────────────────────────────────────────────────────────────
 * The answer (J1 step 3, "Build the answer"): what a buyer takes into the
 * call. The last price paid against the should-cost and the floor (it is
 * "their ask" only when one was logged: priceWords), what each cost
 * line's index really did, the Library's talking points for those indexes,
 * what the team already pays other suppliers, and a counter range whose
 * bounds are all named numbers.
 *
 * Same endpoint as before (POST /api/costing/brief), now carrying the index
 * ids, the year of the rise, talking points and leverage. The two money
 * figures (savings potential and spend) and the Options row (category
 * strategy, alternative producers) come from the product page's payload
 * (GET /api/portfolio/product-home/:id), so the brief, the product page and
 * the lists show one figure (consolidation C6). Two layouts to compare
 * (variant "brief-layout"): A, the long page; B, a one-screen pack.
 * ?print=1 renders the printable brief (AnswerPack).
 * ──────────────────────────────────────────────────────────────────── */

const PRODUCT_FALLBACK = 'Unnamed product';

export default function NegotiateDetailArea() {
  const { costModelId } = useParams();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const printMode = params.get('print') === '1';
  const layout = useVariant('brief-layout', ['a', 'b'], { title: 'The answer (brief)', a: 'Long page', b: 'Two-column pack' });
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [money, setMoney] = useState(null);   // { answer, currency } from the product page
  const [home, setHome] = useState(null);     // the product page's payload, for the Options row

  useEffect(() => {
    if (!costModelId) return;
    setMoney(null);
    setHome(null);
    // Best effort: without it the brief's own fields stand in for savings
    // potential; Spend then points to the product page (answerKit.moneyFigures),
    // and the Options row is left out.
    api.get(`/api/portfolio/product-home/${costModelId}`)
      .then(({ data: h }) => { setMoney({ answer: h.answer, currency: h.currency }); setHome(h); })
      .catch(() => setMoney({ failed: true }));
  }, [costModelId]);

  useEffect(() => {
    if (!costModelId) return;
    setLoading(true);
    setError(null);
    api.post('/api/costing/brief', { cost_model_id: costModelId })
      .then(({ data }) => setData(data))
      // A bad or unknown id is "not found", not the validator's raw text.
      .catch(err => setError([404, 422].includes(err?.response?.status)
        ? 'This product was not found. It may have been deleted, or the link is wrong.'
        : `Error: ${formatApiError(err)}`))
      .finally(() => setLoading(false));
  }, [costModelId]);

  if (loading) return <div className="ca-page ca-fade-in"><div style={{ padding: 20, color: 'var(--muted)' }}>Loading…</div></div>;
  if (error) return (
    <div className="ca-page ca-fade-in">
      <Link to="/negotiate" className="ca-btn ca-btn-ghost ca-btn-sm" style={{ textDecoration: 'none' }}>← Negotiate</Link>
      <div className="ca-card" style={{ color: 'var(--accent2)', marginTop: 12 }}>{error}</div>
    </div>
  );
  if (!data) return null;

  const b = data;
  const displayName = b.product_name || PRODUCT_FALLBACK;

  // calculate_brief returns an empty evolution only when the cost model has
  // no formula version yet: there is nothing to negotiate from until then.
  if (!b.evolution || b.evolution.length === 0) {
    return (
      <div className="ca-page ca-fade-in jb-page">
        <Link to="/negotiate" className="ca-btn ca-btn-ghost ca-btn-sm" style={{ textDecoration: 'none' }}>← Negotiate</Link>
        <div className="ca-card" style={{ textAlign: 'center', padding: 48, marginTop: 12 }}>
          <div style={{ fontFamily: 'var(--font-display)', fontWeight: 700, fontSize: 16, marginBottom: 6 }}>{displayName}</div>
          <div style={{ color: 'var(--text-secondary)', marginBottom: 16 }}>No formula yet: the brief needs a should-cost.</div>
          <button className="ca-btn ca-btn-primary" onClick={() => navigate(`/cost-models/${costModelId}`)}>Build formula</button>
        </div>
      </div>
    );
  }

  if (printMode) return <AnswerPack b={b} costModelId={costModelId} money={money} />;

  const cur = b.currency, unit = b.unit, sc = b.current_should_cost;
  const hasAsk = b.current_actual_price != null;
  const above = hasAsk && b.gap > 0;
  const m = moneyFigures(b, money);
  const routeLabel = [b.supplier_name || 'No supplier', b.destination_country, b.incoterm].filter(Boolean).join(' · ');
  const tp = talkingPointStats(b.drivers);
  const supplier = b.supplier_name || 'the supplier';
  const words = priceWords(b);
  // "Last price paid €339/t (Q2-26)", or "Kemira asks €339/t" once an ask is logged.
  const paid = b.price_is_ask
    ? <>{supplier} asks <span className="bad">{perUnit(b.current_actual_price, cur, unit, sc)}</span></>
    : <>Last price paid <span className="bad">{perUnit(b.current_actual_price, cur, unit, sc)}</span> ({b.as_of_label})</>;

  /* ── One verdict, in words, from engine numbers only ── */
  const verdict = !hasAsk ? (
    <>No {supplier} price recorded for {b.as_of_label}.</>
  ) : above ? (
    b.counter
      ? <>Counter at <span className="ok">{counterText(b.counter, cur, unit, sc)}</span>. {paid}.</>
      : <>{paid}: {signedPerUnit(b.gap, cur, unit, sc)} above should-cost.</>
  ) : (
    <>Last price paid <span className="ok">{perUnit(b.current_actual_price, cur, unit, sc)}</span>: at or below should-cost ({perUnit(sc, cur, unit, sc)}).</>
  );

  const lede = hasAsk && b.price_change_pct != null && b.should_cost_change_pct != null ? (
    <>
      {b.rise_from_label} → {b.as_of_label}: {supplier}&apos;s price <strong>{pct(b.price_change_pct)}</strong>,
      should-cost <strong>{pct(b.should_cost_change_pct)}</strong>.
      {b.fair_price_now != null && <> The {b.rise_from_label} price of {perUnit(b.price_then, cur, unit, sc)} carried forward by its costs: <strong>{perUnit(b.fair_price_now, cur, unit, sc)}</strong>.</>}
      {tp.points > 0 && <> Library talking points: {tp.points}, on {tp.indexes} indexes (under the cost lines).</>}
    </>
  ) : hasAsk ? (
    <>Gap {signedPerUnit(b.gap, cur, unit, sc)} ({pct(b.gap_pct)}) against a should-cost of {b.drivers.length} cost lines.</>
  ) : (
    <>Should-cost complete; no supplier price recorded.</>
  );

  const kpis = (
    <div className="jb-kpis">
      <div className="jb-kpi">
        <div className="jb-kpi-lbl">{words.label}</div>
        <div className="jb-kpi-val" style={{ color: above ? 'var(--accent2)' : undefined }}>{hasAsk ? perUnit(b.current_actual_price, cur, unit, sc) : 'Not recorded'}</div>
        <div className="jb-kpi-sub">
          {!hasAsk ? `no price for ${b.as_of_label}` : b.as_of_label}
          {hasAsk && b.price_change_pct != null && ` · ${pct(b.price_change_pct)} since ${b.rise_from_label}`}
        </div>
      </div>
      <div className="jb-kpi">
        <div className="jb-kpi-lbl">Should-cost</div>
        <div className="jb-kpi-val" style={{ color: 'var(--accent)' }}>{perUnit(sc, cur, unit, sc)}</div>
        <div className="jb-kpi-sub">{b.should_cost_change_pct != null ? `${pct(b.should_cost_change_pct)} since ${b.rise_from_label}` : `as of ${b.as_of_label}`}</div>
      </div>
      <div className="jb-kpi">
        <div className="jb-kpi-lbl">Gap today</div>
        <div className="jb-kpi-val" style={{ color: above ? 'var(--accent2)' : 'var(--accent)' }}>{hasAsk ? signedPerUnit(b.gap, cur, unit, sc) : '—'}</div>
        <div className="jb-kpi-sub">{b.gap_pct != null ? `${pct(b.gap_pct)} of the should-cost` : 'needs their price'}</div>
      </div>
      <div className="jb-kpi">
        <div className="jb-kpi-lbl">{PER_YEAR_LABEL}</div>
        <div className="jb-kpi-val" style={{ color: above ? 'var(--accent2)' : undefined }}>{above && m.perYear != null ? `about ${roughMoney(m.perYear, cur)}` : '—'}</div>
        <div className="jb-kpi-sub">
          {above && m.perYear != null ? 'gap × last four quarters’ volume' : above ? 'needs volumes' : 'price at or below should-cost'}
          {m.spend != null && <> · {SPEND_LABEL} about {roughMoney(m.spend, cur)}</>}
        </div>
      </div>
    </div>
  );

  const hero = (
    <section className="jb-hero" aria-label="The answer">
      <div className="jb-verdict">{verdict}</div>
      <div className="jb-lede">{lede}</div>
      {above && <PriceLadder floor={b.current_floor} target={sc} ask={b.current_actual_price} counter={b.counter} cur={cur} unit={unit} askLabel={words.label} />}
      {kpis}
    </section>
  );

  // Variant B: the same answer in two columns, cut to the essentials (about
  // one and a half screens at 1440x900; the long page is variant A).
  const heroCompact = (
    <section className="jb-hero" aria-label="The answer">
      <div className="jb-verdict">{verdict}</div>
      {hasAsk && b.price_change_pct != null && b.should_cost_change_pct != null && (
        <div className="jb-lede">
          Since {b.rise_from_label}: price <strong>{pct(b.price_change_pct)}</strong>, should-cost <strong>{pct(b.should_cost_change_pct)}</strong>.
          {above && m.perYear != null && <> {PER_YEAR_LABEL}: about <strong>{roughMoney(m.perYear, cur)}</strong>.</>}
        </div>
      )}
      {above && <PriceLadder floor={b.current_floor} target={sc} ask={b.current_actual_price} counter={b.counter} cur={cur} unit={unit} askLabel={words.label} />}
      {b.counter && <CounterSteps b={b} compact />}
    </section>
  );

  const missingPrice = !hasAsk && (
    <div className="jb-card" style={{ borderColor: 'var(--accent3)', background: 'var(--warn-bg)' }}>
      <div className="jb-card-title">No supplier price recorded for {b.as_of_label}</div>
      <div className="jb-card-sub" style={{ marginBottom: 10 }}>No gap without {supplier}&apos;s price.</div>
      <Link className="ca-btn ca-btn-primary ca-btn-sm" style={{ textDecoration: 'none' }} to={`/cost-models/${costModelId}/pricing`}>Add prices paid</Link>
    </div>
  );

  const counterCard = b.counter && (
    <section className="jb-card">
      <h2 className="jb-card-title">Counter</h2>
      <div className="jb-card-sub">Opening, target and ceiling, each from recorded prices and indexes.</div>
      <CounterSteps b={b} />
    </section>
  );

  const linesCard = (compact) => (
    <section className="jb-card">
      <h2 className="jb-card-title">Cost decomposition</h2>
      <div className="jb-card-sub">Each cost line&apos;s share of the should-cost ({perUnit(sc, cur, unit, sc)}, {b.as_of_label}).</div>
      <CostDecomposition b={b} />
      <h3 className="jb-card-title" style={{ marginTop: 18 }}>Index moves by cost line</h3>
      <div className="jb-card-sub">
        {compact
          ? <>Over the year of the rise and since the formula base.</>
          : <>Each line follows a published index.
            {b.rise_from_label && <> Year of the rise: {b.rise_from_label}→{b.as_of_label}. Formula base: {b.base_period_label}.</>}</>}
      </div>
      <CostLines b={b} compact={compact} />
      {b.data_gaps?.length > 0 && (
        <div className="jb-note" style={{ color: 'var(--accent3)' }}>
          {b.data_gaps.length} cost line{b.data_gaps.length === 1 ? ' has' : 's have'} no index data and ride{b.data_gaps.length === 1 ? 's' : ''} flat: {b.data_gaps.map(g => g.component_label).join(', ')}. Not to be quoted.
        </div>
      )}
    </section>
  );

  const leverageCard = (compact) => (
    <section className="jb-card">
      <h2 className="jb-card-title">Leverage</h2>
      <div className="jb-card-sub">Other suppliers&apos; prices, other producers, strategy actions.</div>
      <Leverage b={b} compact={compact} />
    </section>
  );

  // Variant B only: the long page carries both figures in its KPI row.
  const moneyCard = above && (
    <section className="jb-card">
      <h2 className="jb-card-title">{PER_YEAR_LABEL} and {SPEND_LABEL}</h2>
      <div className="jb-card-sub">Both over the volume bought in the last four quarters.</div>
      <MoneyPair b={b} money={money} />
    </section>
  );

  const chartCard = (
    <section className="jb-card">
      <h2 className="jb-card-title">Price paid vs should-cost</h2>
      <div className="jb-card-sub">{b.period_label}. Solid: price paid to {supplier}. Dashed: should-cost.</div>
      <div style={{ overflowX: 'auto' }}>
        <EvoChart periods={b.evolution.map(p => p.period)} theoretical={b.evolution.map(p => p.theoretical)}
          actual={b.evolution.map(p => p.actual)} refCost={sc} currencySymbol={curSym(cur)} height={hasAsk ? 210 : 140} />
      </div>
    </section>
  );

  const summaryCard = (
    <section className="jb-card">
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', alignItems: 'center', marginBottom: 10 }}>
        <h2 className="jb-card-title" style={{ margin: 0 }}>Summary</h2>
        <SummarySource source={b.narrative_source} />
      </div>
      <div style={{ fontSize: 12.5, lineHeight: 1.85, color: 'var(--text-secondary)', whiteSpace: 'pre-line' }}>
        {b.narrative || <span style={{ color: 'var(--muted)', fontStyle: 'italic' }}>No summary.</span>}
      </div>
    </section>
  );

  return (
    <div className="ca-page ca-fade-in jb-page">
      <nav className="jb-crumb" aria-label="Breadcrumb">
        <Link to="/negotiate">Negotiate</Link><span aria-hidden>›</span>
        <Link to={`/portfolio/${costModelId}`}>{displayName}</Link><span aria-hidden>›</span>
        <span>Negotiation brief</span>
      </nav>

      <header className="jb-head">
        <div className="jb-head-main">
          <div className="jb-eyebrow">
            <span>Negotiation brief · {supplier}</span>
            <NegStateChip state={b.negotiation_state} />
          </div>
          <h1 className="jb-title">{displayName}</h1>
          <div className="jb-sub">{routeLabel} · latest quarter with prices: {b.as_of_label}</div>
        </div>
        <div className="jb-actions">
          <Link to={`/negotiate/${costModelId}?print=1`} className="ca-btn ca-btn-ghost">Print brief</Link>
          <Link to={`/negotiate/${costModelId}/prep`} className="ca-btn ca-btn-primary">Prepare negotiation</Link>
        </div>
      </header>
      {home && <Options home={home} />}

      {layout === 'b' ? (
        <>
          <div className="jb-pack">
            <div>
              {heroCompact}
              {missingPrice}
              {leverageCard(true)}
            </div>
            <div>
              {linesCard(true)}
              {moneyCard}
            </div>
          </div>
        </>
      ) : (
        <>
          {hero}
          {missingPrice}
          {chartCard}
          {counterCard}
          {linesCard(false)}
          {leverageCard(false)}
          {summaryCard}
        </>
      )}
    </div>
  );
}
