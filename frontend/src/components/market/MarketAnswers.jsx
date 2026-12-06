import { fmt } from '../intel';
import { ARROW, CYCLE_WORDS, moveTone, pts } from './marketUtil';

/* The top of the Cost drivers tab: four summary tiles from the
 * market payload the tab already fetched (GET /api/intel/products/{pid}/market)
 * — trend, cycle position, 6-month direction and top cost driver. Every
 * number is the Library's cost index, base 100 = Jan 2023. */

function sixMonth(data) {
  const pts6 = data.series_by_region?.[data.region] || [];
  const lastActual = [...pts6].reverse().find((p) => p.kind === 'actual');
  const fc = pts6.filter((p) => p.kind === 'forecast');
  if (!lastActual || !fc.length || data.forecast?.kind === 'none') return null;
  const target = fc[Math.min(5, fc.length - 1)];
  const move = Math.round((target.level - lastActual.level) * 10) / 10;
  return { move, to: fmt.month(target.period), flat: data.forecast?.kind === 'flat_carry_forward' };
}

function Tile({ label, big, tone, sub }) {
  return (
    <div className="jm-ans">
      <span className="jm-ans-label">{label}</span>
      <span className={`jm-ans-big${tone ? ` jm-${tone}` : ''}`}>{big}</span>
      {sub && <span className="jm-ans-sub">{sub}</span>}
    </div>
  );
}

export default function MarketAnswers({ data }) {
  if (!data || data.evaluable === false) return null;
  const d = data.dynamics || {};
  const c = data.cycle;
  const six = sixMonth(data);
  const drv = d.top_driver;
  const t3 = moveTone(d.short_points);
  const sixTone = six ? (six.flat ? 'flat' : moveTone(six.move)) : null;
  return (
    <section className="jm-answers" aria-label={`Market summary, ${data.region}`}>
      <Tile
        label="Trend"
        big={<>{ARROW[t3]} {pts(d.short_points)}</>}
        tone={t3}
        sub={<>last 3 months · {pts(d.long_points)} over {d.long_window_months || 24} months</>}
      />
      <Tile
        label="Cycle position"
        big={c ? CYCLE_WORDS[c.position] : '—'}
        sub={c ? `${fmt.ordinal(c.percentile)} percentile of its ${c.window_months}-month range` : null}
      />
      <Tile
        label="6-month forecast"
        big={six ? (six.flat ? 'Flat' : <>{ARROW[sixTone]} {pts(six.move)}</>) : 'No forecast'}
        tone={sixTone}
        sub={six
          ? `to ${six.to}${data.forecast?.vintage_label ? ` · ${data.forecast.vintage_label} forecast` : ''}${six.flat ? ' (last value carried)' : ''}`
          : 'No forecast in the source data'}
      />
      <Tile
        label="Top cost driver"
        big={drv ? drv.label : '—'}
        sub={drv ? `${fmt.share(drv.weight_pct)} of cost · ${fmt.pct(drv.vs_base_pct)} since Jan 2023` : null}
      />
    </section>
  );
}
