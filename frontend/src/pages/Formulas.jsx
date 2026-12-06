import { useState, useEffect, useMemo } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useAuth } from '../AuthContext';
import { useToast } from '../components/Toast';
import { useConfirm } from '../components/ConfirmDialog';
import api, { formatApiError } from '../api';
import exportCsv from '../utils/exportCsv';
import FormulaDetailModal from '../components/FormulaDetailModal';
import FileUpload from '../components/FileUpload';
import SheetRoundTripPanel from '../components/SheetRoundTripPanel';
import FormulaModal from './formulas/FormulaModal';
import './formulas/formulas.css';

// SCRUM-78 trust grade → badge treatment. This replaced `catalog_meta.
// data_confidence`, which the July catalog drop stopped shipping — it is null
// on everything loaded since, so the old badge and its filter chips matched
// nothing. The grade is derived from the resolution layer instead (does every
// cost line resolve to a real series, is it reached through a proxy, do the
// weights close), and it is graded rather than boolean on purpose: "any proxy
// means review" would queue most of the library in one pass.
const GRADE_BADGE = {
  high: {
    bg: 'var(--success-bg)', color: 'var(--accent)', label: 'HIGH',
    title: 'Every cost line resolves to a real price series, none through a stand-in, and the weights close',
  },
  medium: {
    bg: 'var(--info-bg)', color: 'var(--accent4)', label: 'MED',
    title: 'Priced, but at least one line goes through a stand-in index — directional, not the exact traded price',
  },
  low: {
    bg: 'var(--warn-bg)', color: 'var(--accent3)', label: 'LOW · REVIEW',
    title: 'Heavy stand-in density, or the weight set does not close — queued for expert review',
  },
  blocked: {
    bg: 'var(--danger-bg)', color: 'var(--accent2)', label: 'BLOCKED',
    title: 'A cost line has no price series behind it at all — this formula cannot be priced in that region from data alone',
  },
  unrated: {
    bg: 'var(--neutral-bg)', color: 'var(--muted)', label: 'UNRATED',
    title: 'No priced cost lines yet, so there is nothing to grade',
  },
};

const GRADE_ORDER = ['high', 'medium', 'low', 'blocked', 'unrated'];
// A filter chip beside the grades: formulas with a combo queued for expert review.
const REVIEW_FILTER = 'review';

// The supply taxonomy as the catalogue rows carry it: family › sub-family ›
// product line. A card on no published line says so, never shows a key.
const SUBFAMILY_LABEL = 'Sub-family';
const UNPUBLISHED_LINE = 'Product line not yet published';
const NO_FAMILY = 'No family';

// Reason code → what a reviewer would actually go and do about it.
const REASON_LABEL = {
  type_code_resolves_to_no_series: 'No price series behind',
  type_code_is_ambiguous: 'Ambiguous type code',
  line_has_no_type_code_link: 'Cost lines with no type-code link',
  priced_through_a_proxy: 'Priced through a stand-in',
  line_and_type_code_disagree_on_proxy_status: 'Line and registry disagree on stand-in status',
  weight_set_does_not_close: 'Weights do not sum to 100',
  combo_has_no_cost_lines: 'No cost lines',
  source_flags_a_pricing_gap: 'Source flags a pricing gap',
  source_flags_the_margin_for_re_estimation: 'Source flags the margin for re-estimation',
};

const TIER_LABEL = {
  free: 'free', good_proxy: 'good proxy', weak_proxy: 'weak proxy', blocked: 'blocked',
};

// Coverage tier = the worst retrieval tier among the recipe's index inputs —
// a formula is only as strong as its weakest feed.
const TIER_TITLE = {
  free: 'Every index input has a direct, free public feed (World Bank, EIA, Eurostat…)',
  good_proxy: 'At least one input is derived via a reliable stand-in relationship (e.g. Brent + a stable spread) — directionally trustworthy, not the exact traded price',
  weak_proxy: 'At least one input leans on a loose stand-in — treat movements as indicative only',
  blocked: 'An input has no viable free source (subscription-only) — this formula cannot be priced without licensed data',
};

/* /formulas: the formula library (as on staging, 4b5f765). Default formulas
 * from the catalogue, by family and product line, and the team's own.
 * Team owners and admins create a team formula (expression or weighted
 * lines), edit it, copy a default formula into the team, and set prices and
 * margins per region (the detail view); owners remove. Platform editors
 * (super admins, a Chemist role) also manage the default formulas, their
 * price imports and the sheet round-trip. Staff reach the same page at
 * /staff/recipes. */
export default function Formulas() {
  const { activeTeamId, user } = useAuth();
  const { addToast } = useToast();
  const confirm = useConfirm();

  const [templates, setTemplates] = useState([]);
  const [loading, setLoading] = useState(true);
  const [canEditPlatform, setCanEditPlatform] = useState(false);
  const [showModal, setShowModal] = useState(false);
  const [editingTemplate, setEditingTemplate] = useState(null);
  const [detailTemplate, setDetailTemplate] = useState(null);
  const [commodities, setCommodities] = useState([]);
  const [loadError, setLoadError] = useState(null);

  // Team rights from the membership role: owners and admins edit, owners
  // remove (the role fallback denies `formulas.delete` to admins).
  const role = user?.memberships?.find(m => m.team_id === activeTeamId)?.role;
  const canEditTeam = !!user?.is_super_admin || role === 'owner' || role === 'admin';
  const canDeleteTeam = !!user?.is_super_admin || role === 'owner';

  const platformTemplates = templates.filter(t => !t.team_id);
  const teamTemplates = templates.filter(t => t.team_id);
  // Default formulas this team has already copied (so a second copy is not offered).
  const copiedOriginIds = new Set(teamTemplates.map(t => t.origin_id).filter(Boolean));

  const fetchData = async () => {
    if (!activeTeamId) return;
    setLoading(true);
    setLoadError(null);
    try {
      const [tmplRes, permRes, cmRes] = await Promise.all([
        api.get('/api/formulas/', { params: { team_id: activeTeamId } }),
        api.get('/api/formulas/can-edit-platform'),
        // Full index list (not just has_data): weighted lines may target
        // catalogue indexes that do not carry values yet.
        api.get('/api/indexes'),
      ]);
      setTemplates(tmplRes.data);
      setCanEditPlatform(permRes.data.can_edit);
      setCommodities(cmRes.data);
    } catch (e) {
      // Said, not swallowed: an empty library and a failed load look the same.
      setLoadError(formatApiError(e) || 'Could not load the formulas.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { fetchData(); }, [activeTeamId]);

  const handleDelete = async (t) => {
    const ok = await confirm({
      title: `Delete ${t.name}?`,
      message: 'This cannot be undone. Cost models made from it keep their lines, but stop following it.',
      confirmLabel: 'Delete',
      danger: true,
    });
    if (!ok) return;
    try {
      await api.delete(`/api/formulas/${t.id}`);
      setTemplates(prev => prev.filter(x => x.id !== t.id));
      addToast('Formula deleted', 'success');
    } catch (e) {
      addToast(formatApiError(e) || 'Delete failed', 'error');
    }
  };

  const handleCopy = async (id) => {
    try {
      await api.post(`/api/formulas/${id}/fork`, { team_id: activeTeamId });
      addToast('Copied to team formulas', 'success');
      fetchData();
    } catch (e) {
      addToast(formatApiError(e) || 'Copy failed', 'error');
    }
  };

  const openCreate = () => {
    setEditingTemplate({ _new: true });
    setShowModal(true);
  };

  const openEdit = (t) => {
    setEditingTemplate(t);
    setShowModal(true);
  };

  const handleSaved = (saved) => {
    setTemplates(prev => {
      const idx = prev.findIndex(t => t.id === saved.id);
      if (idx >= 0) {
        const next = [...prev];
        next[idx] = { ...prev[idx], ...saved };
        return next;
      }
      return [...prev, saved];
    });
    setShowModal(false);
    setEditingTemplate(null);
  };

  if (!activeTeamId) {
    return (
      <div className="ca-page">
        <div style={{ padding: 48, textAlign: 'center', color: 'var(--muted)', fontSize: 13 }}>
          Select a team to view formulas.
        </div>
      </div>
    );
  }

  return (
    <div className="ca-page">
      <div className="fml-head">
        <div>
          <h1 className="ca-h1">Formulas</h1>
          <p className="ca-subtitle">Default formulas for every team, and team formulas visible only to this team.</p>
        </div>
        {(canEditTeam || canEditPlatform) && (
          <button type="button" className="ca-btn ca-btn-primary ca-btn-sm" onClick={openCreate}>
            {canEditTeam ? 'New team formula' : 'New formula'}
          </button>
        )}
      </div>

      {loading ? (
        <div style={{ padding: 48, textAlign: 'center', color: 'var(--muted)', fontSize: 13 }}>Loading…</div>
      ) : loadError ? (
        <div className="ca-card" style={{ color: 'var(--accent2)' }}>
          {loadError}{' '}
          <button type="button" className="ca-btn ca-btn-ghost ca-btn-sm" onClick={fetchData}>Retry</button>
        </div>
      ) : (
        <>
          {/* The team's own first: the default library below is long. */}
          <FormulaSection
            title="Team formulas"
            subtitle="Visible only to this team"
            empty="No team formulas yet."
            rows={teamTemplates}
            canEdit={canEditTeam}
            canDelete={canDeleteTeam}
            onEdit={openEdit}
            onDelete={handleDelete}
            onOpen={setDetailTemplate}
          />

          <CatalogSection
            rows={platformTemplates}
            canEdit={canEditPlatform}
            canDelete={canEditPlatform}
            canCopy={canEditTeam}
            copiedOriginIds={copiedOriginIds}
            onCopy={handleCopy}
            onEdit={openEdit}
            onDelete={handleDelete}
            onOpen={setDetailTemplate}
          />
        </>
      )}

      {showModal && (
        <FormulaModal
          template={editingTemplate}
          activeTeamId={activeTeamId}
          canEditPlatform={canEditPlatform}
          canEditTeam={canEditTeam}
          commodities={commodities}
          templates={templates}
          onSaved={handleSaved}
          onClose={() => { setShowModal(false); setEditingTemplate(null); }}
          addToast={addToast}
        />
      )}

      {detailTemplate && (
        <FormulaDetailModal
          template={detailTemplate}
          activeTeamId={activeTeamId}
          canEdit={detailTemplate.team_id ? canEditTeam : canEditPlatform}
          onClose={() => setDetailTemplate(null)}
          addToast={addToast}
        />
      )}
    </div>
  );
}

function TrustBadge({ summary }) {
  const style = GRADE_BADGE[summary?.worst_grade];
  if (!style) return <span style={{ color: 'var(--muted)', fontSize: 10 }}>—</span>;

  // The hover names the type-codes behind the grade. An ungraded "low" tells a
  // reviewer nothing about what to go and look at, which is the whole reason
  // the derivation stores its reasons rather than just its verdict.
  const lines = [style.title];
  if (summary.combo_count > 1) {
    const spread = GRADE_ORDER
      .filter(g => summary.grades?.[g])
      .map(g => `${summary.grades[g]} ${g}`)
      .join(', ');
    lines.push(`Worst of ${summary.combo_count} regions (${spread})`);
  }
  for (const r of summary.reasons || []) {
    // An unmapped code still reads as words, not as a snake_case key.
    const label = REASON_LABEL[r.reason] || String(r.reason || '').replace(/_/g, ' ');
    const named = (r.subjects || []).join(', ');
    const more = r.subject_count > (r.subjects || []).length
      ? ` +${r.subject_count - r.subjects.length} more` : '';
    lines.push(named ? `${label}: ${named}${more}` : label);
  }

  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
      <span className="ca-badge" title={lines.join('\n')}
        style={{ background: style.bg, color: style.color, fontWeight: 600 }}>
        {style.label}
      </span>
      {summary.needs_review_count > 0 && (
        <span
          title={`${summary.needs_review_count} of ${summary.combo_count} regions queued for expert review`}
          style={{ fontSize: 10, color: 'var(--accent3)', fontFamily: "'JetBrains Mono', monospace" }}>
          {summary.needs_review_count}●
        </span>
      )}
    </span>
  );
}

function NameButton({ template, onOpen }) {
  return (
    <button
      onClick={() => onOpen(template)}
      title="Lines, prices and margins by region"
      style={{
        background: 'none', border: 'none', padding: 0, cursor: 'pointer',
        color: 'var(--text)', fontWeight: 600, fontSize: 12, textAlign: 'left',
        fontFamily: 'inherit',
        // Persistent muted underline: the name is the door to the formula —
        // it has to read as a link, not as plain text.
        textDecoration: 'underline',
        textDecorationColor: 'var(--border-light)',
        textUnderlineOffset: 3,
      }}
      onMouseEnter={e => { e.currentTarget.style.textDecorationColor = 'var(--accent)'; }}
      onMouseLeave={e => { e.currentTarget.style.textDecorationColor = 'var(--border-light)'; }}
    >
      {template.name}
    </button>
  );
}

function CatalogSection({ rows, canEdit, canDelete, onEdit, onDelete, onOpen, canCopy = false, copiedOriginIds, onCopy }) {
  // Search and grade live in the URL, so Back from a formula (or a reload)
  // returns to the same filtered list.
  const [params, setParams] = useSearchParams();
  const setParam = (key, value, fallback) => setParams(prev => {
    const next = new URLSearchParams(prev);
    if (!value || value === fallback) next.delete(key); else next.set(key, value);
    return next;
  }, { replace: true });
  const query = params.get('q') || '';
  const setQuery = (v) => setParam('q', v, '');
  const gradeFilter = params.get('grade') || 'all';
  const setGradeFilter = (v) => setParam('grade', v, 'all');
  const [expanded, setExpanded] = useState(() => new Set());
  const [showPriceImport, setShowPriceImport] = useState(false);
  const [showRoundTrip, setShowRoundTrip] = useState(false);

  const catalogRows = rows.filter(t => t.code);
  const otherRows = rows.filter(t => !t.code);

  // family id → { key, name, lines: [{ key, label, sub, rows[] }] }, by name.
  // Grouped by ids, not codes: the catalogue's families carry no code.
  // Search starts at two characters: one letter matched nearly every formula
  // and opened every family at once.
  const q = query.trim().length >= 2 ? query.trim().toLowerCase() : '';
  const families = useMemo(() => {
    const map = new Map();
    for (const t of catalogRows) {
      if (gradeFilter === REVIEW_FILTER) {
        if (!(t.trust_summary?.needs_review_count > 0)) continue;
      } else if (gradeFilter !== 'all' && (t.trust_summary?.worst_grade || 'unrated') !== gradeFilter) continue;
      if (q) {
        const hay = `${t.name} ${t.code} ${t.family?.name || ''} ${t.subfamily?.name || ''} ${t.product_line?.name || ''}`.toLowerCase();
        if (!hay.includes(q)) continue;
      }
      const fkey = String(t.family?.id ?? 'none');
      if (!map.has(fkey)) {
        map.set(fkey, { key: fkey, name: t.family?.name || NO_FAMILY, lines: new Map(), count: 0, review: 0 });
      }
      const fam = map.get(fkey);
      const lkey = String(t.product_line?.id ?? 'none');
      if (!fam.lines.has(lkey)) {
        fam.lines.set(lkey, {
          key: lkey,
          label: t.product_line?.name || UNPUBLISHED_LINE,
          sub: t.product_line ? (t.subfamily?.name || null) : null,
          unpublished: !t.product_line,
          rows: [],
        });
      }
      fam.lines.get(lkey).rows.push(t);
      fam.count += 1;
      fam.review += t.trust_summary?.needs_review_count || 0;
    }
    const list = [...map.values()].sort((a, b) => {
      if (a.name === NO_FAMILY) return 1;
      if (b.name === NO_FAMILY) return -1;
      return a.name.localeCompare(b.name);
    });
    for (const fam of list) {
      // Sub-family, then line; the "not yet published" bucket last.
      fam.lines = [...fam.lines.values()].sort((a, b) => (a.unpublished - b.unpublished)
        || (a.sub || '').localeCompare(b.sub || '') || a.label.localeCompare(b.label));
      for (const ln of fam.lines) ln.rows.sort((a, b) => a.name.localeCompare(b.name));
      // The "not yet published" bucket is not a line.
      fam.lineCount = fam.lines.filter(ln => !ln.unpublished).length;
    }
    return list;
  }, [catalogRows, q, gradeFilter]);

  const filtering = q !== '' || gradeFilter !== 'all';
  const shown = families.reduce((n, f) => n + f.count, 0);
  const reviewTotal = catalogRows.reduce((n, t) => n + (t.trust_summary?.needs_review_count || 0), 0);
  // Formulas per grade, so a chip says what it holds and an empty grade is not offered.
  const gradeCounts = useMemo(() => catalogRows.reduce((acc, t) => {
    const g = t.trust_summary?.worst_grade || 'unrated';
    acc[g] = (acc[g] || 0) + 1;
    if (t.trust_summary?.needs_review_count > 0) acc[REVIEW_FILTER] = (acc[REVIEW_FILTER] || 0) + 1;
    return acc;
  }, {}), [catalogRows]);
  // A filter opens every matching family; each can still be closed while it is on.
  const [shut, setShut] = useState(() => new Set());
  useEffect(() => { setShut(new Set()); }, [q, gradeFilter]);
  const isOpen = (fam) => (filtering ? !shut.has(fam.key) : expanded.has(fam.key));
  const allOpen = families.length > 0 && families.every(isOpen);

  const toggle = (code) => (filtering ? setShut : setExpanded)(prev => {
    const next = new Set(prev);
    if (next.has(code)) next.delete(code); else next.add(code);
    return next;
  });

  const handleExport = () => {
    exportCsv(
      'formulas_default_catalog.csv',
      ['Family', SUBFAMILY_LABEL, 'Product line', 'Formula', 'Code', 'Trust grade', 'Regions needing review', 'Coverage', 'Regions'],
      families.flatMap(fam => fam.lines.flatMap(ln =>
        ln.rows.map(t => [
          fam.name, ln.sub || '', ln.label, t.name, t.code,
          t.trust_summary?.worst_grade || '', t.trust_summary?.needs_review_count ?? 0,
          t.catalog_meta?.coverage_tier || '',
          t.catalog_meta?.region_count ?? '',
        ])
      ))
    );
  };

  if (catalogRows.length === 0 && otherRows.length === 0 && !canEdit) return null;

  return (
    <div className="fml-section">
      <div className="fml-section-head">
        <div>
          <div className="fml-section-title">Default formulas</div>
          <div className="fml-section-sub">Maintained by CostAdvisor. Visible to every team.</div>
          {catalogRows.length > 0 && (
            <div className="fml-counts">
              {families.length} families · {shown} formulas
              {reviewTotal > 0 && (
                <span className="is-review"> · {reviewTotal} region{reviewTotal === 1 ? '' : 's'} pending expert review</span>
              )}
            </div>
          )}
        </div>
        {catalogRows.length > 0 && (
          <div className="fml-tools">
            {canEdit && (
              <button type="button" className="ca-btn ca-btn-ghost ca-btn-sm" style={{ fontSize: 11 }}
                onClick={() => setShowPriceImport(v => !v)}>
                Import prices
              </button>
            )}
            {canEdit && (
              <button type="button" className="ca-btn ca-btn-ghost ca-btn-sm" style={{ fontSize: 11 }}
                onClick={() => setShowRoundTrip(v => !v)}>
                Review price changes
              </button>
            )}
            <button type="button" className="ca-btn ca-btn-ghost ca-btn-sm" style={{ fontSize: 11 }} onClick={handleExport}>
              Export CSV
            </button>
          </div>
        )}
      </div>

      {showPriceImport && canEdit && (
        <div style={{
          border: '1px solid var(--border)', borderRadius: 8, padding: '12px 14px',
          marginBottom: 12, background: 'var(--surface)',
        }}>
          <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 4 }}>
            Import base-price anchors
          </div>
          <div style={{ fontSize: 11, color: 'var(--muted)', marginBottom: 8 }}>
            Columns: formula, region, base_price; optional currency, base_period (Q1-2025), margin_pct.
            Rows attach to existing regions only. Lines and review state are not changed.
          </div>
          <div style={{ display: 'flex', gap: 8, alignItems: 'flex-start' }}>
            <FileUpload endpoint="/api/formulas/coverage/upload" />
            <button className="ca-btn ca-btn-ghost ca-btn-sm" style={{ fontSize: 10 }}
              onClick={() => exportCsv(
                'coverage_price_template.csv',
                ['formula', 'region', 'base_price', 'currency', 'base_period', 'margin_pct'],
                [['OLE-FAC-SAT', 'Europe', '1250', 'EUR', 'Q1-2025', '9'],
                 ['SUR-AES-3EO', 'NA', '1480', 'USD', 'Q1-2025', '']],
              )}>
              Download template
            </button>
          </div>
        </div>
      )}

      {showRoundTrip && canEdit && <SheetRoundTripPanel catalogRows={catalogRows} />}

      {catalogRows.length > 0 && (
        <div style={{ display: 'flex', gap: 8, marginBottom: 10, alignItems: 'center', flexWrap: 'wrap' }}>
          <input
            className="ca-input"
            style={{ maxWidth: 300, padding: '7px 10px', fontSize: 12 }}
            placeholder="Search name, code, family, line…"
            value={query}
            onChange={e => setQuery(e.target.value)}
            aria-label="Search default formulas"
          />
          {['all', ...GRADE_ORDER, REVIEW_FILTER]
            .filter(c => c === 'all' || c === gradeFilter || gradeCounts[c])
            .map(c => (
            <button
              key={c}
              onClick={() => setGradeFilter(c)}
              style={{
                padding: '5px 12px', borderRadius: 20, fontSize: 10, cursor: 'pointer',
                fontFamily: "'JetBrains Mono', monospace", letterSpacing: 0.5,
                border: `1px solid ${gradeFilter === c ? 'var(--border-light)' : 'var(--border)'}`,
                background: gradeFilter === c ? 'var(--surface3)' : 'transparent',
                color: gradeFilter === c ? 'var(--text)' : 'var(--text-secondary)',
                fontWeight: gradeFilter === c ? 600 : 400,
              }}
            >
              {c === 'all' ? 'ALL'
                : c === REVIEW_FILTER ? 'NEEDS REVIEW'
                  : (GRADE_BADGE[c]?.label || c).split(' · ')[0]}
              {c !== 'all' && ` ${gradeCounts[c] || 0}`}
            </button>
          ))}
          <button
            className="ca-btn ca-btn-ghost ca-btn-sm"
            style={{ fontSize: 10, marginLeft: 'auto' }}
            onClick={() => (filtering
              ? setShut(allOpen ? new Set(families.map(f => f.key)) : new Set())
              : setExpanded(allOpen ? new Set() : new Set(families.map(f => f.key))))}
          >
            {allOpen ? 'Collapse all' : 'Expand all'}
          </button>
        </div>
      )}

      {catalogRows.length === 0 ? (
        <div className="fml-empty">No default formulas yet.</div>
      ) : families.length === 0 ? (
        <div className="fml-empty">
          No formulas match {q ? <>“{query.trim()}”</> : 'this filter'}.
        </div>
      ) : (
        <div className="ca-card fml-table-wrap" style={{ padding: 0 }}>
          {families.map((fam, fi) => (
            <div key={fam.key} style={{ borderTop: fi > 0 ? '1px solid var(--border)' : 'none' }}>
              <button
                onClick={() => toggle(fam.key)}
                aria-expanded={isOpen(fam)}
                type="button"
                className="fml-fam"
              >
                <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"
                  style={{
                    transform: isOpen(fam) ? 'rotate(90deg)' : 'none',
                    transition: 'transform 0.15s ease-out', flexShrink: 0,
                  }}>
                  <path d="M3 1l4 4-4 4" fill="none" stroke="var(--text-secondary)" strokeWidth="1.5" />
                </svg>
                <span style={{ fontSize: 13, fontWeight: 600 }}>{fam.name}</span>
                <span className="fml-fam-count">
                  {fam.lineCount} product line{fam.lineCount === 1 ? '' : 's'} · {fam.count} formulas
                  {fam.review > 0 && <span style={{ color: 'var(--accent3)' }}> · {fam.review} review</span>}
                </span>
              </button>

              {isOpen(fam) && (
                <table className="ca-table" style={{ margin: 0 }}>
                  <tbody>
                    {fam.lines.map(ln => (
                      <LineRows key={ln.key} line={ln}
                        canEdit={canEdit} canDelete={canDelete} onEdit={onEdit} onDelete={onDelete} onOpen={onOpen}
                        canCopy={canCopy} copiedOriginIds={copiedOriginIds} onCopy={onCopy} />
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          ))}
        </div>
      )}

      {otherRows.length > 0 && (
        <div style={{ marginTop: 16 }}>
          <FormulaSection
            title="Other default formulas"
            subtitle="Outside the product families"
            rows={otherRows}
            canEdit={canEdit}
            canDelete={canDelete}
            onEdit={onEdit}
            onDelete={onDelete}
            onOpen={onOpen}
            canCopy={canCopy}
            copiedOriginIds={copiedOriginIds}
            onCopy={onCopy}
          />
        </div>
      )}
    </div>
  );
}

function LineRows({ line, canEdit, canDelete, onEdit, onDelete, onOpen, canCopy = false, copiedOriginIds, onCopy }) {
  const showActions = canEdit || canCopy;
  return (
    <>
      <tr>
        <td colSpan={showActions ? 5 : 4} style={{
          padding: '8px 16px 4px 44px', fontSize: 11, fontWeight: 600,
          color: line.unpublished ? 'var(--muted)' : 'var(--text-secondary)',
          fontStyle: line.unpublished ? 'italic' : 'normal',
          borderBottom: 'none', background: 'var(--neutral-bg-soft)',
        }}>
          {line.sub && (
            <span style={{ fontWeight: 400, color: 'var(--muted)' }} title={SUBFAMILY_LABEL}>{line.sub} › </span>
          )}
          {line.label}
        </td>
      </tr>
      {line.rows.map(t => (
        <tr key={t.id}>
          <td style={{ paddingLeft: 44 }}>
            <NameButton template={t} onOpen={onOpen} />
          </td>
          <td style={{ width: 130 }}>
            {/* The code opens the product's page on its Formula tab. */}
            <ProductCode code={t.code} />
          </td>
          <td style={{ width: 110 }}>
            <TrustBadge summary={t.trust_summary} />
          </td>
          <td style={{ width: 150, fontFamily: "'JetBrains Mono', monospace", fontSize: 11, whiteSpace: 'nowrap' }}>
            {/* The tier only when the card carries one: the live drop leaves it
                null on every card, and a column of "—" said nothing. */}
            {TIER_LABEL[t.catalog_meta?.coverage_tier] && (
              <span
                title={TIER_TITLE[t.catalog_meta.coverage_tier]}
                style={{ color: t.catalog_meta.coverage_tier === 'blocked' ? 'var(--accent2)' : 'var(--text-secondary)' }}
              >
                {TIER_LABEL[t.catalog_meta.coverage_tier]} ·{' '}
              </span>
            )}
            <span style={{ color: 'var(--muted)' }}>
              {t.catalog_meta?.region_count ?? 0} {t.catalog_meta?.region_count === 1 ? 'region' : 'regions'}
            </span>
          </td>
          {showActions && (
            <td style={{ width: 160, textAlign: 'center' }}>
              <RowActions t={t} canEdit={canEdit} canDelete={canDelete} onEdit={onEdit} onDelete={onDelete}
                canCopy={canCopy} copiedOriginIds={copiedOriginIds} onCopy={onCopy} />
            </td>
          )}
        </tr>
      ))}
    </>
  );
}

/* Edit and Delete for editors (Delete only where the role may delete);
 * "Copy to team" on a default formula the team has not copied yet. */
function RowActions({ t, canEdit, canDelete, onEdit, onDelete, canCopy, copiedOriginIds, onCopy }) {
  return (
    <div className="fml-acts">
      {canEdit && (
        <button type="button" className="ca-btn ca-btn-ghost ca-btn-sm" onClick={() => onEdit(t)}>Edit</button>
      )}
      {canDelete && (
        <button type="button" className="ca-btn ca-btn-ghost ca-btn-sm fml-del" onClick={() => onDelete(t)}>Delete</button>
      )}
      {canCopy && (
        copiedOriginIds?.has(t.id)
          ? <span className="ca-badge fml-badge-done" title="Already in team formulas">Copied</span>
          : <button type="button" className="ca-btn ca-btn-ghost ca-btn-sm" onClick={() => onCopy(t.id)}
            title="Copy into team formulas, with its own prices and margins per region">Copy to team</button>
      )}
    </div>
  );
}

function ProductCode({ code }) {
  if (!code) return null;
  return (
    <Link className="fml-code" to={`/intelligence/products/${encodeURIComponent(code)}?tab=formula`}
      title="Open the product page, Formula tab">
      {code}
    </Link>
  );
}

function FormulaSection({ title, subtitle, empty = 'No formulas yet.', rows, canEdit, canDelete, onEdit, onDelete, onOpen, canCopy = false, copiedOriginIds, onCopy }) {
  const showActions = canEdit || canCopy;
  if (rows.length === 0 && !showActions) return null;

  const handleExport = () => {
    exportCsv(
      `formulas_${title.toLowerCase().replace(/\s+/g, '_')}.csv`,
      ['Name', 'Description', 'Expression', 'Variables', 'Created By'],
      rows.map(t => [
        t.name,
        t.description || '',
        t.expression || '',
        t.variables ? Object.keys(t.variables).join(', ') : '',
        t.creator_email || '',
      ])
    );
  };

  return (
    <div className="fml-section">
      <div className="fml-section-head">
        <div>
          <div className="fml-section-title">{title}</div>
          <div className="fml-section-sub">{subtitle}</div>
        </div>
        {rows.length > 0 && (
          <button type="button" className="ca-btn ca-btn-ghost ca-btn-sm" style={{ fontSize: 11 }} onClick={handleExport}>
            Export CSV
          </button>
        )}
      </div>
      {rows.length === 0 ? (
        <div className="fml-empty">{empty}</div>
      ) : (
        <div className="ca-card fml-table-wrap" style={{ padding: 0 }}>
          <table className="ca-table" style={{ margin: 0 }}>
            <thead>
              <tr>
                <th>Name</th>
                <th>Description</th>
                <th style={{ textAlign: 'center' }}>Variables</th>
                <th>Created by</th>
                {showActions && <th style={{ textAlign: 'center' }}>Actions</th>}
              </tr>
            </thead>
            <tbody>
              {rows.map(t => (
                <tr key={t.id}>
                  <td>
                    <NameButton template={t} onOpen={onOpen} />
                    {t.origin_id && (
                      <span className="ca-badge fml-badge-copy" title="Copy of a default formula">copy</span>
                    )}
                    {t.code && <> <ProductCode code={t.code} /></>}
                  </td>
                  <td style={{ fontSize: 11, color: 'var(--muted)' }}>{t.description || '—'}</td>
                  <td style={{ textAlign: 'center', fontFamily: 'monospace', fontSize: 11 }}>
                    {t.variables ? Object.keys(t.variables).length : 0}
                  </td>
                  <td style={{ fontSize: 11, color: 'var(--muted)' }}>{t.creator_email || '—'}</td>
                  {showActions && (
                    <td style={{ textAlign: 'center' }}>
                      <RowActions t={t} canEdit={canEdit} canDelete={canDelete} onEdit={onEdit} onDelete={onDelete}
                        canCopy={canCopy} copiedOriginIds={copiedOriginIds} onCopy={onCopy} />
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
