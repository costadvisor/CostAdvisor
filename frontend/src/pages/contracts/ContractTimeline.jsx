import './ContractTimeline.css';

/* Renewal timeline (Contracts page): one row per contract with a term date —
 * the term as a bar, the notice deadline as a marker, and a line for today.
 * Positions are shares of one shared date range, so the rows line up and the
 * chart needs no measuring. The kit (components/charts) has no time-range
 * chart; this one stays local to Contracts until one is added there.
 *
 *   <ContractTimeline contracts={contracts} onSelect={(c) => …} />
 *
 * A contract with neither term date has nothing to draw and is left out;
 * the table below the chart still lists it. */

const DAY = 86400000;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const parse = (iso) => {
  if (!iso) return null;
  const t = Date.parse(`${iso}T00:00:00Z`);
  return Number.isNaN(t) ? null : t;
};
const monthStart = (t) => { const d = new Date(t); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1); };
const addMonths = (t, n) => { const d = new Date(t); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n, 1); };

/* The notice marker's tone: past, within 30 days, within 90 days, later. */
function noticeTone(days) {
  if (days == null) return 'later';
  if (days < 0) return 'past';
  if (days <= 30) return 'soon';
  if (days <= 90) return 'near';
  return 'later';
}

export default function ContractTimeline({ contracts = [], onSelect, today = Date.now() }) {
  const rows = contracts
    .map((c) => ({ c, start: parse(c.term_start), end: parse(c.term_end), notice: parse(c.notice_deadline) }))
    .filter((r) => r.start != null || r.end != null);
  if (!rows.length) return null;

  // The range: a quarter before the earliest date (or today) to a quarter after
  // the latest one (or a year ahead), whole months.
  const dates = rows.flatMap((r) => [r.start, r.end, r.notice]).filter((t) => t != null);
  const lo = addMonths(monthStart(Math.min(today, ...dates)), -3);
  const hi = addMonths(monthStart(Math.max(today + 365 * DAY, ...dates)), 4);
  const span = hi - lo;
  const at = (t) => Math.max(0, Math.min(100, ((t - lo) / span) * 100));

  // Ticks: every January for a long range, every quarter for a short one.
  const months = Math.round(span / (30.44 * DAY));
  const step = months > 24 ? 12 : months > 12 ? 6 : 3;
  const ticks = [];
  for (let t = monthStart(lo); t <= hi; t = addMonths(t, 1)) {
    const m = new Date(t).getUTCMonth();
    if (m % step === 0) ticks.push({ t, label: step === 12 ? String(new Date(t).getUTCFullYear()) : `${MONTHS[m]} ${String(new Date(t).getUTCFullYear()).slice(2)}` });
  }
  const todayAt = at(today);

  return (
    <div className="ctl" role="group" aria-label="Renewal timeline">
      <div className="ctl-row ctl-axis" aria-hidden>
        <span className="ctl-label" />
        <span className="ctl-track">
          {ticks.map((k) => (
            <span key={k.t} className="ctl-tick" style={{ left: `${at(k.t)}%` }}>{k.label}</span>
          ))}
        </span>
      </div>
      <div className="ctl-body">
        {rows.map(({ c, start, end, notice }) => {
          const from = at(start ?? lo);
          const to = at(end ?? hi);
          const tone = noticeTone(c.days_to_notice);
          const name = c.reference || c.supplier_name || 'Untitled contract';
          const summary = [
            name,
            c.supplier_name && c.reference ? c.supplier_name : null,
            `term ${c.term_start || '?'} to ${c.term_end || '?'}`,
            c.notice_deadline ? `notice deadline ${c.notice_deadline}` : 'no notice deadline',
            c.auto_renew ? 'renews automatically' : null,
          ].filter(Boolean).join(', ');
          return (
            <button key={c.id} type="button" className="ctl-row ctl-item" onClick={() => onSelect?.(c)}
              title={summary} aria-label={summary}>
              <span className="ctl-label">
                <span className="ctl-name">{name}</span>
                {c.reference && c.supplier_name && <span className="ctl-sub">{c.supplier_name}</span>}
              </span>
              <span className="ctl-track">
                {ticks.map((k) => <span key={k.t} className="ctl-grid" style={{ left: `${at(k.t)}%` }} />)}
                <span className={`ctl-bar${start == null ? ' open-start' : ''}${end == null ? ' open-end' : ''}${c.auto_renew ? ' auto' : ''}`}
                  style={{ left: `${from}%`, width: `${Math.max(0.6, to - from)}%` }} />
                {notice != null && (
                  <span className={`ctl-notice is-${tone}`} style={{ left: `${at(notice)}%` }} />
                )}
              </span>
            </button>
          );
        })}
        <span className="ctl-today" style={{ left: `calc(var(--ctl-label) + (100% - var(--ctl-label)) * ${todayAt / 100})` }} aria-hidden>
          <span>Today</span>
        </span>
      </div>
      <div className="ctl-legend" aria-hidden>
        <span><i className="ctl-key-bar" />Term</span>
        <span><i className="ctl-key-bar auto" />Renews automatically</span>
        <span><i className="ctl-key-notice is-soon" />Notice deadline within 30 days</span>
        <span><i className="ctl-key-notice is-near" />Within 90 days</span>
        <span><i className="ctl-key-notice is-later" />Later</span>
        <span><i className="ctl-key-notice is-past" />Passed</span>
      </div>
    </div>
  );
}
