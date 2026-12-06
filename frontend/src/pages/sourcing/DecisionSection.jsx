/* The request page's Decision: shortlist, award, and the award share of a
 * split award. The shares on one request add up to at most 100%: each input
 * is capped at what the other suppliers leave, and the server refuses more.
 * To move volume between two awarded suppliers, lower one first. */
import { useEffect, useState } from 'react';
import api, { formatApiError } from '../../api';
import { useToast } from '../../components/Toast';
import { Panel, StatusBadge } from '../../components/intel';
import { DECISION_TONE, ENDED, labelOf } from '../../components/sourcing/sourcingUtil';
import { DASH, percent, perUnit } from '../../utils/format';

const fmtPct = (v) => `${Math.round(Number(v) * 100) / 100}%`;

function ShareInput({ row, others, onSave, disabled }) {
  const [v, setV] = useState(row.award_share_pct != null ? String(row.award_share_pct) : '');
  const [problem, setProblem] = useState(null);
  useEffect(() => { setV(row.award_share_pct != null ? String(row.award_share_pct) : ''); }, [row.award_share_pct]);
  const left = Math.max(0, Math.round((100 - others) * 100) / 100);
  const commit = async () => {
    const t = v.trim();
    const n = t ? Number(t.replace(',', '.')) : null;
    if (n === (row.award_share_pct ?? null)) { setProblem(null); return; }
    if (n !== null && (!Number.isFinite(n) || n <= 0 || n > 100)) { setProblem('A share is above 0 and at most 100%.'); return; }
    if (n !== null && n > left) { setProblem(`At most ${fmtPct(left)}: the other awards take ${fmtPct(others)}.`); return; }
    setProblem(null);
    const ok = await onSave(n);
    if (!ok) setV(row.award_share_pct != null ? String(row.award_share_pct) : '');
  };
  return (
    <div className="rq-share">
      <div className="rq-share-in">
        <input className="ca-input" inputMode="decimal" value={v} disabled={disabled}
          aria-label={`Award share for ${row.name}, percent`} placeholder={left ? String(left) : '0'}
          onChange={(e) => setV(e.target.value)} onBlur={commit}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); commit(); } }} />
        <span aria-hidden>%</span>
      </div>
      <span className="rq-share-cap">up to {fmtPct(left)}</span>
      {problem && <span className="rq-problem" role="alert">{problem}</span>}
    </div>
  );
}

export default function DecisionSection({ request, vocab, teamId, canEdit, refresh }) {
  const { addToast } = useToast();
  const [saving, setSaving] = useState(null);
  const rows = request.suppliers.filter((r) => r.decision || r.comparison.has_quote || !ENDED.includes(r.stage));
  const total = request.award_total_pct || 0;

  const patch = async (row, body) => {
    setSaving(row.id);
    try {
      await api.patch(`/api/sourcing/requests/${request.id}/suppliers/${row.id}`, body, { params: { team_id: teamId } });
      await refresh();
      return true;
    } catch (err) {
      addToast(formatApiError(err) || 'The decision could not be saved.', 'error');
      return false;
    } finally {
      setSaving(null);
    }
  };

  const othersOf = (row) => request.suppliers
    .filter((r) => r.id !== row.id && r.award_share_pct != null)
    .reduce((s, r) => s + r.award_share_pct, 0);

  return (
    <Panel title="Decision" id="decision"
      caption={request.awarded_count ? `${fmtPct(total)} of the volume awarded` : null}>
      {!rows.length ? (
        <p className="rq-empty">No supplier to decide on yet.</p>
      ) : (
        <>
          {request.awarded_count > 0 && (
            <div className="rq-award-total" aria-label={`Awarded ${fmtPct(total)} of 100%`}>
              <div className="rq-award-bar">
                {request.suppliers.filter((r) => r.award_share_pct).map((r) => (
                  <span key={r.id} className="rq-award-seg" style={{ width: `${Math.min(100, r.award_share_pct)}%` }}
                    title={`${r.name}: ${fmtPct(r.award_share_pct)}`}>
                    <span className="rq-award-seg-label">{r.name} {fmtPct(r.award_share_pct)}</span>
                  </span>
                ))}
              </div>
              <div className="rq-award-text">
                <b>{fmtPct(Math.min(100, total))}</b> awarded
                {total < 100 && <span className="rq-muted"> · {fmtPct(100 - total)} open</span>}
              </div>
            </div>
          )}
          <ul className="rq-decisions">
            {rows.map((row) => {
              const c = row.comparison;
              const q = row.quote;
              return (
                <li key={row.id} className="rq-decision">
                  <div className="rq-decision-who">
                    <span className="rq-row-name">{row.name}</span>
                    <span className="rq-decision-price">
                      {c.delivered_price != null ? perUnit(c.delivered_price, q.currency, q.unit) : (c.has_quote ? 'No delivered price' : 'No quote')}
                      {c.vs_target_pct != null && ` · ${percent(c.vs_target_pct)} vs target`}
                    </span>
                  </div>
                  {canEdit ? (
                    <div className="rq-decision-tools">
                      <select className="ca-select" value={row.decision || ''} disabled={saving === row.id}
                        aria-label={`Decision for ${row.name}`}
                        onChange={(e) => patch(row, { decision: e.target.value || null })}>
                        <option value="">No decision</option>
                        {(vocab?.decisions || []).map((d) => <option key={d.code} value={d.code}>{d.label}</option>)}
                      </select>
                      {row.decision === 'awarded' && (
                        <ShareInput row={row} others={othersOf(row)} disabled={saving === row.id}
                          onSave={(n) => patch(row, { decision: 'awarded', award_share_pct: n })} />
                      )}
                    </div>
                  ) : (
                    <div className="rq-decision-tools">
                      {row.decision
                        ? <StatusBadge status={labelOf(vocab?.decisions, row.decision)} tone={DECISION_TONE[row.decision]} />
                        : <span className="rq-muted">{DASH}</span>}
                      {row.award_share_pct != null && <span className="rq-share-ro">{fmtPct(row.award_share_pct)}</span>}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </>
      )}
    </Panel>
  );
}
