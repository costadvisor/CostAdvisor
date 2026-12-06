/* Staff Overview (/staff): what needs staff attention, first who is waiting
 * on us (customers, people asking for access, refreshes that broke), then the
 * backlogs (data quality, curation). Every figure comes from an endpoint a
 * staff tool already uses (useStaffAttention) and links into that tool. */
import { Link, useOutletContext } from 'react-router-dom';
import { STAFF_TOOLS, canOpenStaffTool, staffToolNeedsTeam } from '../../journeys/tools';
import { EDITORIAL_CAP } from './useStaffAttention';

const n0 = (n) => (n ?? 0).toLocaleString();
const plural = (n, one, many) => `${n0(n)} ${n === 1 ? one : many}`;
const day = (ts) => (ts ? new Date(ts).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : null);
const when = (ts) => (ts ? new Date(ts).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : null);

function Card({ title, state, children, to, cta }) {
  const label = { clear: 'All clear', todo: 'Backlog', act: 'Waiting on us', unchecked: 'Not checked yet' }[state];
  return (
    <section className="ca-card st-card" aria-label={title}>
      <div className="st-card-head">
        <div className="st-card-title">{title}</div>
        {label && <span className={`st-state st-${state}`}>{label}</span>}
      </div>
      {children}
      {to && (
        <div className="st-card-foot">
          <Link to={to} className="ca-btn ca-btn-ghost ca-btn-sm">{cta} →</Link>
        </div>
      )}
    </section>
  );
}

function Big({ n, label }) {
  return (
    <div className="st-big">
      <span className="st-big-n">{n0(n)}</span>
      <span className="st-big-l">{label}</span>
    </div>
  );
}

function Row({ label, n, to, note }) {
  return (
    <li>
      {to ? <Link to={to}>{label}</Link> : <span>{label}</span>}
      {note ? <span className="st-wait">{note}</span> : <span className="st-n">{n}</span>}
    </li>
  );
}

function Failed({ r }) {
  return <div className="st-error">{r.error}</div>;
}

export default function StaffOverview() {
  const { attention, ctx } = useOutletContext();
  const { results: r, loading, at, reload } = attention;
  const first = loading && !at;

  // Who is waiting on us, in that order.
  const waiting = [];
  if (r.support?.ok && r.support.data.open) {
    waiting.push({ text: plural(r.support.data.open, 'customer thread waiting for our reply', 'customer threads waiting for our reply'), to: '/staff/support', cta: 'Answer customers' });
  }
  if (r.requests?.ok) {
    const { access, demo } = r.requests.data;
    if (access) waiting.push({ text: plural(access, 'access request', 'access requests'), to: '/staff/users?tab=requests', cta: 'Answer the requests' });
    if (demo) waiting.push({ text: plural(demo, 'demo request', 'demo requests'), to: '/staff/users?tab=requests', cta: 'Answer the requests' });
  }
  if (r.refresh?.ok) {
    const { failing, late } = r.refresh.data.counts;
    if (failing) waiting.push({ text: plural(failing, 'index refresh failing', 'index refreshes failing'), to: '/staff/refresh', cta: 'See what broke' });
    if (late) waiting.push({ text: plural(late, 'index with late data', 'indexes with late data'), to: '/staff/refresh', cta: 'See what is late' });
  }

  // Until the daily index check has run once, "no refresh failing or late"
  // means "not checked", not "all clear".
  const refreshUnchecked = !!(r.refresh?.ok && !r.refresh.data.lastCheck);

  let answer;
  if (first) answer = 'Checking…';
  else if (waiting.length) answer = `Waiting on us: ${waiting.map((w) => w.text).join(', ')}.`;
  else if (ctx.isSuperAdmin && refreshUnchecked) {
    answer = 'No customer thread is open and no request is pending. The index refresh is not checked yet: the daily check has never run.';
  } else if (ctx.isSuperAdmin) answer = 'Nobody is waiting on us: no customer thread is open, no request is pending and no index refresh is failing or late.';
  else answer = 'No customer thread is waiting for our reply.';

  // One next step: the first thing someone waits on, then an index check that
  // has never run, else the biggest backlog.
  let next = waiting[0] ? { to: waiting[0].to, cta: waiting[0].cta } : null;
  if (!next && ctx.isSuperAdmin && refreshUnchecked) next = { to: '/staff/refresh', cta: 'Open data refresh' };
  if (!next && ctx.isSuperAdmin && r.quality?.ok && r.quality.data.contradictions) {
    next = { to: '/staff/data-quality', cta: 'Work through data quality' };
  }
  if (!next && !ctx.isSuperAdmin) next = { to: '/staff/support', cta: 'Open the Support console' };

  const tools = STAFF_TOOLS.filter((t) => t.key !== 'overview' && canOpenStaffTool(t, ctx));
  const noTeam = !ctx.hasTeam;

  return (
    <div className="ca-page ca-fade-in">
      <div className="st-eyebrow">Staff · Overview</div>
      <h1 className="ca-h1">What needs staff attention?</h1>
      <p className="st-answer">{answer}</p>
      <div className="st-answer-row">
        {next && <Link to={next.to} className="ca-btn ca-btn-primary">{next.cta} →</Link>}
        <button type="button" className="ca-btn ca-btn-ghost" onClick={reload} disabled={loading}>
          {loading ? 'Checking…' : 'Check again'}
        </button>
        {at && <span className="st-checked">Checked {when(at)}</span>}
      </div>

      <div className="st-cards">
        {r.support && (
          <Card title="Customer support" to="/staff/support" cta="Open the Support console"
            state={r.support.ok ? (r.support.data.open ? 'act' : 'clear') : null}>
            {r.support.ok ? (
              <>
                <Big n={r.support.data.open} label={r.support.data.open === 1 ? 'thread waiting for our reply' : 'threads waiting for our reply'} />
                <ul className="st-rows">
                  <Row label="Waiting for the customer" n={n0(r.support.data.waitingOnCustomer)} />
                </ul>
                {r.support.data.oldest && (
                  <div className="st-detail">
                    Longest waiting: “{r.support.data.oldest.subject}”
                    {r.support.data.oldest.team_name ? ` from ${r.support.data.oldest.team_name}` : ''}, since {day(r.support.data.oldest.updated_at)}.
                  </div>
                )}
              </>
            ) : <Failed r={r.support} />}
          </Card>
        )}

        {r.requests && (
          <Card title="Access and demo requests" to="/staff/users?tab=requests" cta="Open requests"
            state={r.requests.ok ? (r.requests.data.access + r.requests.data.demo ? 'act' : 'clear') : null}>
            {r.requests.ok ? (
              <>
                <Big n={r.requests.data.access + r.requests.data.demo} label="waiting for an answer" />
                <ul className="st-rows">
                  <Row label="Access requests" n={n0(r.requests.data.access)} />
                  <Row label="Demo requests" n={n0(r.requests.data.demo)} />
                </ul>
              </>
            ) : <Failed r={r.requests} />}
          </Card>
        )}

        {r.refresh && (
          <Card title="Index refresh" to="/staff/refresh" cta="Open data refresh"
            state={r.refresh.ok
              ? (r.refresh.data.counts.failing + r.refresh.data.counts.late ? 'act' : refreshUnchecked ? 'unchecked' : 'clear')
              : null}>
            {r.refresh.ok ? (
              <>
                <Big n={r.refresh.data.counts.failing} label={r.refresh.data.counts.failing === 1 ? 'refresh failing' : 'refreshes failing'} />
                <ul className="st-rows">
                  <Row label="Late data" n={n0(r.refresh.data.counts.late)} />
                  <Row label="No update method" n={n0(r.refresh.data.counts.no_route)} />
                  <Row label="Scrapers never run" n={n0(r.refresh.data.counts.never_attempted)} />
                  <Row label="Indexes in all" n={n0(r.refresh.data.counts.indexes)} />
                </ul>
                {r.refresh.data.alerts.length > 0 && (
                  <ul className="st-detail-list">
                    {r.refresh.data.alerts.slice(0, 3).map((a, i) => <li key={i}>{a.message}</li>)}
                    {r.refresh.data.alerts.length > 3 && <li>and {r.refresh.data.alerts.length - 3} more</li>}
                  </ul>
                )}
                <div className="st-detail">
                  Last daily check: {r.refresh.data.lastCheck ? `${when(r.refresh.data.lastCheck.at)} (${r.refresh.data.lastCheck.summary})` : 'not run yet'}.
                </div>
              </>
            ) : <Failed r={r.refresh} />}
          </Card>
        )}

        {r.quality && (
          <Card title="Index data quality" to="/staff/data-quality" cta="Open data quality"
            state={r.quality.ok ? (r.quality.data.contradictions + r.quality.data.gaps ? 'todo' : 'clear') : null}>
            {r.quality.ok ? (
              <>
                <Big n={r.quality.data.contradictions} label={r.quality.data.contradictions === 1 ? 'open contradiction' : 'open contradictions'} />
                <ul className="st-rows">
                  <Row label="Open gaps" n={n0(r.quality.data.gaps)} />
                </ul>
                <div className="st-detail">
                  {r.quality.data.lastRun ? `Last check ${day(r.quality.data.lastRun.started_at)}.` : 'No check has run yet.'}
                  {' '}A contradiction is two sources saying different things; someone decides which is right.
                </div>
              </>
            ) : <Failed r={r.quality} />}
          </Card>
        )}

        {ctx.isSuperAdmin && (
          <Card title="Library curation" to="/staff/curation" cta="Open curation"
            state={(() => {
              // "All clear" only when every queue was read; without a team three
              // of them are unknown, so the card says nothing rather than clear.
              const q = r.queues?.ok ? r.queues.data : null;
              const s = r.stale?.ok ? r.stale.data.total : null;
              const total = (s || 0) + (q ? q.trust + q.editorial + q.dimensions : 0);
              if (total) return 'todo';
              return q && s !== null ? 'clear' : null;
            })()}>
            <ul className="st-rows">
              {r.queues?.ok ? (
                <>
                  <Row label="Recipes to review" to="/staff/curation?tab=trust" n={n0(r.queues.data.trust)} />
                  <Row label="Texts waiting for approval" to="/staff/curation?tab=editorial"
                    n={r.queues.data.editorialCapped ? `${EDITORIAL_CAP}+` : n0(r.queues.data.editorial)} />
                  <Row label="Raw values to decide" to="/staff/curation?tab=dimensions" n={n0(r.queues.data.dimensions)} />
                </>
              ) : noTeam ? (
                <>
                  <Row label="Recipes to review" note="needs a team" />
                  <Row label="Texts waiting for approval" note="needs a team" />
                  <Row label="Raw values to decide" note="needs a team" />
                </>
              ) : r.queues && <li><Failed r={r.queues} /></li>}
              {r.stale && (r.stale.ok
                ? <Row label="Stale texts" to="/staff/curation?tab=stale" n={n0(r.stale.data.total)} />
                : <li><Failed r={r.stale} /></li>)}
            </ul>
            {noTeam && (
              <div className="st-detail">
                Three of the queues read through a team&apos;s permissions: pick a team with the team switch, or join one on the <Link to="/team">Team page</Link>.
              </div>
            )}
          </Card>
        )}
      </div>

      <h2 className="st-tools-h">Every staff tool</h2>
      <div className="st-tools">
        {tools.map((t) => (
          <Link key={t.key} to={t.path} className="st-tool">
            <div className="st-tool-label">{t.label}</div>
            <div className="st-tool-desc">
              {t.desc}{staffToolNeedsTeam(t, ctx) ? ' (needs an active team)' : ''}
            </div>
          </Link>
        ))}
      </div>
    </div>
  );
}
