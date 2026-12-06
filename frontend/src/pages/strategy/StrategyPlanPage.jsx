/* /strategy/:slug/plan — the one-page category plan ("Export plan" on
 * Actions Management).
 *
 * What a category manager prints or sends: the money (spend, savings
 * potential, who holds the spend), the objectives, the approved levers, the
 * actions with owners, dates and what they concern, and where the savings
 * potential sits.
 *
 * Built from the category's own endpoints (detail, spend, levers, actions);
 * nothing new is computed here. Prints on one A4 page per category with a
 * light background (styles/j-category.css, @media print). */
import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useAuth } from '../../AuthContext';
import { useJourney } from '../../journeys/JourneyContext';
import { useApi, ErrorState, LoadingPage, EmptyState, fmt } from '../../components/intel';
import { HBars } from '../../components/charts';
import {
  moneyShort, pctSigned, dayLabel, dueWords, gapTone, strategyPath,
} from '../../components/category/jcat';
import { curSym } from '../../utils/currency';
import '../../styles/j-category.css';
import './strategy-r1.css';

const enc = encodeURIComponent;

function Fact({ label, value, sub, tone }) {
  return (
    <div className="jplan-fact">
      <div className="jplan-fact-label">{label}</div>
      <div className={`jplan-fact-value ${tone || ''}`}>{value}</div>
      {sub && <div className="jplan-fact-sub">{sub}</div>}
    </div>
  );
}

export default function StrategyPlanPage() {
  const { slug } = useParams();
  const { activeTeamId, user } = useAuth();
  const p = { team_id: activeTeamId };
  const on = activeTeamId && slug;
  const det = useApi(on ? `/api/strategy/categories/${enc(slug)}` : null, p);
  const sp = useApi(on ? `/api/strategy/categories/${enc(slug)}/spend` : null, p);
  const lv = useApi(on ? `/api/strategy/categories/${enc(slug)}/levers` : null, p);
  const ac = useApi(on ? `/api/strategy/categories/${enc(slug)}/actions` : null, p);
  const [copied, setCopied] = useState(false);

  // The page prints without the app's chrome (nav, design dock, footer).
  useEffect(() => {
    document.body.classList.add('jplan-printing');
    return () => document.body.classList.remove('jplan-printing');
  }, []);

  // The first-week checklist's "Share the one-page plan" ticks from a real
  // visit, once, and only on the category journey.
  const { journeyKey, onboarding, markOnboarding } = useJourney();
  const loaded = !!det.data;
  useEffect(() => {
    if (!loaded || journeyKey !== 'strategic_view') return;
    if (!(onboarding?.done || []).includes('share')) markOnboarding({ doneStep: 'share' });
    // Keyed on the visit, not on the prefs this write changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slug, loaded, journeyKey]);

  if (det.error) {
    return (
      <div className="ca-page">
        {det.status === 404
          ? <EmptyState title="Category not found" body={`There is no playbook called "${slug}".`}
              action={<Link className="ca-btn ca-btn-ghost ca-btn-sm" to="/strategy">Back to Strategy</Link>} />
          : <ErrorState error={det.error} onRetry={det.reload} />}
      </div>
    );
  }
  if (!det.data || !sp.data || !lv.data || !ac.data) return <LoadingPage panels={3} />;

  const d = det.data;
  const cur = sp.data.currency || 'EUR';
  const gap = sp.data.gap || {};
  const conc = sp.data.concentration;
  const objectives = (d.objectives || []).filter((o) => o.selected);
  const levers = lv.data.levers || [];
  // The status the Opportunities tab shows (team value, else the playbook's).
  const chosen = levers.filter((l) => l.applies !== false && ['Approved', 'Actioned'].includes(l.status));
  const later = levers.filter((l) => l.applies !== false && l.status === 'Under evaluation');
  const today = ac.data.today;
  const actions = [...(ac.data.actions || [])].sort((a, b) => (a.status === 'Done') - (b.status === 'Done')
    || String(a.due_date || '9999').localeCompare(String(b.due_date || '9999')));
  const aboveLines = (sp.data.lines || []).filter((l) => l.above_per_year > 0)
    .sort((a, b) => b.above_per_year - a.above_per_year);
  const lines = aboveLines.slice(0, 5);
  const shownAbove = lines.reduce((s, l) => s + l.above_per_year, 0);
  const perYearLabel = `Savings potential (${curSym(cur).trim()}/yr)`;
  const actionsByLever = new Map();
  actions.forEach((a) => {
    const k = a.lever_id != null ? `a${a.lever_id}` : a.custom_lever_id ? `c${a.custom_lever_id}` : null;
    if (k) actionsByLever.set(k, (actionsByLever.get(k) || 0) + 1);
  });
  const leverK = (l) => (l.lever_id != null ? `a${l.lever_id}` : `c${l.custom_lever_id}`);
  const owner = d.record?.owner?.name;

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch { /* clipboard blocked: the address bar still has it */ }
  };

  return (
    <div className="ca-page jcat jplan-page ca-fade-in">
      <div className="jplan-screen-only">
        <div className="jplan-toolbar">
          <Link className="ca-btn-link jcat-small-link" to={strategyPath(slug, 'actions')}>← {d.name} · Actions Management</Link>
          <span className="ix-spacer" />
          <button type="button" className="ca-btn ca-btn-ghost ca-btn-sm" onClick={copyLink}>{copied ? 'Link copied' : 'Copy link'}</button>
          <button type="button" className="ca-btn ca-btn-primary ca-btn-sm" onClick={() => window.print()}>Print or save as PDF</button>
        </div>
      </div>

      <article className="jplan" aria-label={`Category plan: ${d.name}`}>
        <header className="jplan-head">
          <div>
            <div className="jplan-eyebrow">Category plan · {d.family}</div>
            <h1 className="jplan-title">{d.name}</h1>
            <div className="jplan-meta">
              <span>Owner: <b>{owner || 'not set'}</b></span>
              <span>Status: <b>{d.record?.status || 'Not started'}</b></span>
              {d.kraljic?.label && <span>Position: <b>{d.kraljic.label}</b></span>}
              <span>As of {dayLabel(today)} {String(today).slice(0, 4)}</span>
            </div>
          </div>
        </header>

        <section className="jplan-facts" aria-label="Where we stand">
          <Fact label="Spend (last 4 quarters)" value={moneyShort(sp.data.total, cur)}
            sub={`${fmt.plural((sp.data.lines || []).length, 'line')} bought`} />
          <Fact label={perYearLabel} value={moneyShort(gap.above_per_year, cur)}
            tone={gapTone(gap.gap_pct)} sub={`${pctSigned(gap.gap_pct)} of spend vs should-cost (${gap.as_of ? gap.as_of.replace(/(\d{4})Q(\d)/, 'Q$2 $1') : 'today'})`} />
          <Fact label={gap.top_supplier ? `Held by ${gap.top_supplier.name}` : 'Biggest supplier'}
            value={gap.top_supplier ? `${Math.round(gap.top_supplier.share_pct)}% of spend` : '—'}
            sub={conc ? `${conc.suppliers} suppliers · HHI ${fmt.num(conc.hhi)}, ${conc.level}` : null} />
          <Fact label="Actions" value={`${actions.filter((a) => a.status !== 'Done').length} open`}
            tone={ac.data.counts?.overdue ? 'tone-bad' : ''}
            sub={`${ac.data.counts?.overdue || 0} overdue · ${ac.data.counts?.done || 0} done`} />
        </section>

        <div className="jplan-cols">
          <section className="jplan-block">
            <h2>Objectives</h2>
            {objectives.length ? (
              <ul className="jplan-list">
                {objectives.map((o) => (
                  <li key={o.code}>
                    <b>{o.type}</b>{o.priority ? <span className="jplan-pri">{o.priority}</span> : null}
                    {o.note && <div className="jplan-note">{o.note}</div>}
                  </li>
                ))}
              </ul>
            ) : <p className="jplan-empty">No objective selected.</p>}
          </section>

          <section className="jplan-block">
            <h2>
              Savings potential by line
              {lines.length > 0 && (
                <span className="jplan-count">
                  {lines.length < aboveLines.length
                    ? `Top ${lines.length} of ${fmt.plural(aboveLines.length, 'line')} · ${moneyShort(shownAbove, cur)} of ${moneyShort(gap.above_per_year, cur)}`
                    : `${fmt.plural(aboveLines.length, 'line')} above should-cost · ${moneyShort(gap.above_per_year, cur)}`}
                </span>
              )}
            </h2>
            {lines.length ? (
              <HBars
                items={lines.map((l) => ({
                  key: l.cost_model_id,
                  label: l.product,
                  sub: [l.supplier, l.site].filter(Boolean).join(' · '),
                  value: l.above_per_year,
                  display: `${moneyShort(l.above_per_year, cur)} · ${pctSigned(l.gap_pct)}`,
                }))}
                labelWidth={190} color="var(--accent2)" ariaLabel={perYearLabel} />
            ) : <p className="jplan-empty">No line is priced above its should-cost.</p>}
          </section>
        </div>

        <section className="jplan-block">
          <h2>Approved levers <span className="jplan-count">{chosen.length} of {levers.length}</span></h2>
          {chosen.length ? (
            <ol className="jplan-levers">
              {chosen.map((l) => (
                <li key={leverK(l)}>
                  <span className="jplan-lnum">{l.number}</span>
                  <div>
                    <div className="jplan-ltitle">{l.title}</div>
                    <div className="jplan-sub">
                      {l.gemstone_name} · impact {l.savings_score ?? '—'}, ease {l.ease ?? '—'}
                      {' · '}{actionsByLever.get(leverK(l)) ? fmt.plural(actionsByLever.get(leverK(l)), 'action') : 'no action yet'}
                    </div>
                  </div>
                </li>
              ))}
            </ol>
          ) : <p className="jplan-empty">No lever approved yet.</p>}
          {later.length > 0 && (
            <p className="jplan-later">Under evaluation: {later.map((l) => `#${l.number}`).join(', ')}.</p>
          )}
        </section>

        <section className="jplan-block">
          <h2>Actions</h2>
          {actions.length ? (
            <div className="jplan-scroll">
              <table className="jplan-table jplan-actions">
                <thead>
                  <tr><th>Action</th><th>Concerns</th><th>Owner</th><th>Due</th><th>Status</th></tr>
                </thead>
                <tbody>
                  {actions.map((a) => (
                    <tr key={a.id} className={a.status === 'Done' ? 'is-done' : ''}>
                      <td>{a.title}{a.lever && <div className="jplan-sub jplan-lever-ref">Lever #{a.lever.number}</div>}</td>
                      <td>{a.about ? [a.about.product, a.about.supplier].filter(Boolean).join(' · ') : <span className="jplan-sub">—</span>}</td>
                      <td>{a.assignee?.name || 'Unassigned'}</td>
                      <td className={a.overdue ? 'tone-bad' : ''}>
                        {a.due_date ? dayLabel(a.due_date, today) : '—'}
                        {a.status !== 'Done' && a.due_date && <div className="jplan-sub">{dueWords(a.due_date, today)}</div>}
                      </td>
                      <td>{a.status}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : <p className="jplan-empty">No actions yet.</p>}
        </section>

        <footer className="jplan-foot">
          Spend (last 4 quarters): what was paid over the last four quarters with a volume.
          {' '}{perYearLabel}: (last price paid − should-cost today) × the volume of those quarters; only lines
          priced above should-cost add to it. Per line, in {cur}. Prepared by {user?.display_name || 'the team'} in CostAdvisor.
        </footer>
      </article>
    </div>
  );
}
