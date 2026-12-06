import { useState } from 'react';
import api, { formatApiError } from '../../api';
import { fmtPct } from '../../components/lists/listMeta';

const GRADE_TONE = { A: 'green', B: 'green', C: 'amber', D: 'red', F: 'red' };
// What the score weighs (services/supplier_trust._score_from_history).
const GRADE_BASIS = 'It weighs how far their price sits from should-cost (50%), how steady that is (30%) '
  + 'and whether the gap is widening (20%), over every quarter with a price.';

/* The supplier grade (A to F, services/supplier_trust.py): how far and how
 * steadily this supplier prices over should-cost. Owners and admins only,
 * the same gate the trust endpoints keep. */
export default function GradeCard({ supplier: s, grade, rights, teamId, lines, onComputed }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const recent = s.gap_pct_4q;

  const recentLine = recent != null ? (
    <div className="sp-grade-text">
      Last four quarters: <b>{fmtPct(recent)}</b> paid over should-cost (weighted by money).
    </div>
  ) : (
    <div className="sp-grade-text">No quarter with both a price and a volume yet, so there is nothing to grade.</div>
  );
  const nothingToGrade = !(lines || []).length;

  if (!rights?.benchmark) {
    return (
      <div className="sp-card sp-card-pad">
        {recentLine}
        <p className="sp-grade-text" style={{ margin: '8px 0 0' }}>Grades A to F are for owners and admins.</p>
      </div>
    );
  }

  const compute = () => {
    setBusy(true);
    setError(null);
    api.post(`/api/suppliers/${s.id}/trust-score/compute`, null, { params: { team_id: teamId } })
      .then(() => onComputed?.())
      .catch((err) => setError(formatApiError(err)))
      .finally(() => setBusy(false));
  };

  const scored = grade && grade.scores?.length > 0;
  const productName = Object.fromEntries((lines || []).map((ln) => [ln.product_id, ln.product_name]));
  if (nothingToGrade && !scored) {
    return <div className="sp-card sp-card-pad"><div className="sp-grade-text">Nothing bought from {s.name} yet, so there is no grade.</div></div>;
  }
  return (
    <div className="sp-card sp-card-pad">
      {scored && !grade.insufficient_data ? (
        <div className="sp-grade-top">
          <span className={`jl-grade sp-grade-big jl-tone-${GRADE_TONE[grade.overall_grade] || 'grey'}`}
            aria-label={`Grade ${grade.overall_grade}`}>{grade.overall_grade}</span>
          <div className="sp-grade-text">
            <b>Grade {grade.overall_grade}</b>, a score of {grade.overall_score} out of 100. {GRADE_BASIS}
          </div>
        </div>
      ) : (
        <div className="sp-grade-text">
          {scored
            ? <><b>Not enough history to grade yet.</b> A grade needs at least four priced quarters.</>
            : <><b>Not graded yet.</b> Computing the grade scores how far and how steadily {s.name} prices over should-cost, and saves it for the team.</>}
        </div>
      )}
      <div style={{ marginTop: 10 }}>{recentLine}</div>
      {scored && (
        <div className="sp-grade-rows">
          {grade.scores.filter((r) => !r.insufficient_data).map((r) => (
            <div key={r.id} className="sp-grade-row">
              <span>{productName[r.product_id] || r.product_line_name || 'Pooled product line'}</span>
              <span>{r.grade ? `${r.grade} · ${r.score}` : '—'}</span>
            </div>
          ))}
        </div>
      )}
      <div style={{ marginTop: 12, display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <button type="button" className="ca-btn ca-btn-ghost ca-btn-sm" onClick={compute} disabled={busy}>
          {busy ? 'Computing…' : scored ? 'Recompute the grade' : 'Compute the grade'}
        </button>
        {error && <span role="alert" className="sp-late" style={{ fontSize: 11 }}>{error}</span>}
      </div>
    </div>
  );
}
