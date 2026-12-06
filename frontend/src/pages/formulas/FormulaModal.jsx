import { useEffect, useState } from 'react';
import api, { formatApiError } from '../../api';
import { stripReservedFns } from '../../utils/formulaFns';
import NumberInput from '../../components/NumberInput';
import { normalizeVarMap } from '../../components/VariableMapEditor';
import IndexCombo from '../../components/IndexCombo';
import './formulas.css';

/* The formula editor: name, description, and either an expression or
 * weighted lines. Opened from the Formulas page (new, edit) and from a
 * product's Formula tab ("Edit team formula").
 *
 * Two kinds of lines:
 *  - A formula built by hand has one set of lines for every region (the
 *    template-level set, region NULL): PUT /api/formulas/{id}/components.
 *  - A formula priced per region (a default formula from the catalogue, or a
 *    team copy of one) keeps one set per region, and per variant where a
 *    region is priced twice. A team copy's sets are edited here one region at
 *    a time: PUT /api/formulas/{id}/components?region=&variant=, the set
 *    /resolve and the cost model builder read first there. Each line keeps its
 *    row id, so what the editor does not show (type code, proxy reading)
 *    stays with it. A default formula's sets come from the catalogue: the
 *    editor changes its name and description only.
 *
 * `region` / `variant` (optional): the region and variant the caller shows
 * (the Formula tab's); without them the editor opens on Europe or the copy's
 * first priced region. `commodities` and `templates` are optional: when not
 * passed, the index list loads on open and the formula list only when a line
 * chains a formula. */

const CATEGORIES = [
  ['', 'No category'],
  ['fixed', 'Fixed cost'],
  ['margin', 'Margin'],
  ['packaging', 'Packaging'],
  ['utility', 'Utility'],
  ['feedstock', 'Feedstock'],
];

const toLine = (l) => ({
  id: l.id ?? null,
  name: l.name,
  component_type: l.component_type,
  commodity_id: l.commodity_id,
  input_template_id: l.input_template_id,
  weight_pct: l.weight_pct,
  is_proxy: l.is_proxy,
  cost_category: l.cost_category ?? null,
});

export default function FormulaModal({
  template, activeTeamId, canEditPlatform, canEditTeam,
  commodities: givenCommodities, templates: givenTemplates,
  region: givenRegion, variant: givenVariant,
  onSaved, onClose, addToast,
}) {
  const isNew = !!template?._new;
  // Default scope: platform-only editors → platform; everyone else → team.
  const defaultScope = !canEditTeam && canEditPlatform ? 'platform' : 'team';
  const [name, setName] = useState(isNew ? '' : (template?.name || ''));
  const [description, setDescription] = useState(isNew ? '' : (template?.description || ''));
  const [scope, setScope] = useState(
    isNew ? defaultScope : (template?.team_id ? 'team' : 'platform'),
  );
  const showScopeToggle = isNew && canEditPlatform && canEditTeam;
  const [expression, setExpression] = useState(isNew ? '' : (template?.expression || ''));
  const [vars, setVars] = useState(isNew ? {} : (template?.variables || {}));
  const [mode, setMode] = useState('expression'); // 'expression' | 'weighted'
  const [lines, setLines] = useState([]);
  const [linesLoaded, setLinesLoaded] = useState(isNew);
  const [perRegion, setPerRegion] = useState(false);
  const [saving, setSaving] = useState(false);
  const [commodities, setCommodities] = useState(givenCommodities || []);
  const [templates, setTemplates] = useState(givenTemplates || null);

  // A team copy priced per region: its lines are edited one region at a time.
  const regional = perRegion && !!template?.team_id;
  const [regionList, setRegionList] = useState(null); // region codes the copy is priced in
  const [lineRegion, setLineRegion] = useState(null);
  const [regionRows, setRegionRows] = useState(null); // that region's rows, every variant
  const [lineVariant, setLineVariant] = useState('');
  const [regionError, setRegionError] = useState(null);

  // Template-level lines when editing. A formula with a catalogue code (or a
  // copy of one), no template-level lines and no expression is priced per
  // region; otherwise lines and no expression → weighted mode.
  useEffect(() => {
    if (isNew) return undefined;
    let alive = true;
    api.get(`/api/formulas/${template.id}/components`, { params: { team_id: activeTeamId } })
      .then((res) => {
        if (!alive) return;
        const own = res.data.map(toLine);
        const pr = !!(template.code || template.origin_id) && own.length === 0
          && !(template.expression || '').trim();
        setPerRegion(pr);
        if (pr) return;
        setLines(own);
        if (own.length > 0 && !template.expression) setMode('weighted');
      })
      .catch(() => { /* lines stay empty; the expression editor still works */ })
      .finally(() => { if (alive) setLinesLoaded(true); });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [template?.id]);

  // A team copy: the regions it is priced in (its coverage), opening on the
  // caller's region when it is one of them.
  useEffect(() => {
    if (!regional) return undefined;
    let alive = true;
    api.get(`/api/formulas/${template.id}/coverage`, { params: { team_id: activeTeamId } })
      .then(({ data }) => {
        if (!alive) return;
        const regions = [...new Set(data.map((c) => c.region))];
        if (givenRegion && !regions.includes(givenRegion)) regions.push(givenRegion);
        if (!regions.length) regions.push('Europe');
        setRegionList(regions);
        setLineRegion(givenRegion && regions.includes(givenRegion) ? givenRegion
          : regions.includes('Europe') ? 'Europe' : regions[0]);
      })
      .catch((e) => { if (alive) setRegionError(formatApiError(e)); });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [regional, template?.id]);

  // That region's own lines (exact region). A region priced twice holds one
  // set per variant: the variants come from the lines themselves (a copy's
  // coverage can list the region once), and the editor shows one set.
  useEffect(() => {
    if (!regional || !lineRegion) return undefined;
    let alive = true;
    setRegionRows(null);
    setRegionError(null);
    api.get(`/api/formulas/${template.id}/components`, { params: { team_id: activeTeamId, region: lineRegion } })
      .then(({ data }) => {
        if (!alive) return;
        const vs = [...new Set(data.map((r) => r.variant).filter(Boolean))];
        setLineVariant((prev) => (vs.includes(prev) ? prev
          : vs.includes(givenVariant) ? givenVariant : (vs[0] || '')));
        setRegionRows(data);
        setMode('weighted');
      })
      .catch((e) => { if (alive) { setRegionRows([]); setRegionError(formatApiError(e)); } });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [regional, lineRegion, template?.id]);

  // The lines of the chosen variant (or the region's single set).
  useEffect(() => {
    if (!regional || !regionRows) return;
    setLines(regionRows.filter((r) => (r.variant || '') === lineVariant).map(toLine));
  }, [regional, regionRows, lineVariant]);

  const regionVariants = regionRows ? [...new Set(regionRows.map((r) => r.variant).filter(Boolean))] : [];
  const regionLoaded = regionRows !== null;

  // The index list, when the caller did not pass it (the Formula tab).
  const readOnlyLines = perRegion && !regional;
  useEffect(() => {
    if (givenCommodities || readOnlyLines || !linesLoaded) return undefined;
    let alive = true;
    api.get('/api/indexes')
      .then(({ data }) => { if (alive) setCommodities(data); })
      .catch(() => {});
    return () => { alive = false; };
  }, [givenCommodities, readOnlyLines, linesLoaded]);

  // The formula list (large) only once a line chains another formula.
  const needsTemplates = mode === 'weighted' && lines.some((l) => l.component_type === 'formula');
  useEffect(() => {
    if (templates || !needsTemplates || !activeTeamId) return undefined;
    let alive = true;
    api.get('/api/formulas/', { params: { team_id: activeTeamId } })
      .then(({ data }) => { if (alive) setTemplates(data); })
      .catch(() => { if (alive) setTemplates([]); });
    return () => { alive = false; };
  }, [templates, needsTemplates, activeTeamId]);

  const linesSum = lines.reduce((s, l) => s + (parseFloat(l.weight_pct) || 0), 0);
  const sumOk = Math.abs(linesSum - 100) <= 0.01;

  const updateLine = (i, patch) => {
    setLines((prev) => prev.map((l, idx) => (idx === i ? { ...l, ...patch } : l)));
  };

  const chainableTemplates = (templates || []).filter((t) => t.id !== template?.id
    // A platform formula may only chain platform inputs (the API enforces it too).
    && (scope === 'platform' ? !t.team_id : true));


  const detectVars = () => {
    const expr = expression.replace(/[[\]]/g, '').replace(/\s/g, '');
    const tokens = expr.match(/[a-zA-Z_][a-zA-Z0-9_]*/g) || [];
    const unique = stripReservedFns([...new Set(tokens)]);
    setVars((prev) => {
      const next = { ...prev };
      unique.forEach((n) => { if (!next[n]) next[n] = { type: 'fixed', value: 0 }; });
      return next;
    });
  };

  const updateVar = (varName, key, val) => {
    setVars((prev) => ({ ...prev, [varName]: { ...prev[varName], [key]: val } }));
  };

  const removeVar = (varName) => {
    setVars((prev) => { const n = { ...prev }; delete n[varName]; return n; });
  };

  const linesError = () => {
    if (lines.length === 0) return 'Add at least one weighted line';
    if (lines.some((l) => !l.name.trim())) return 'Every line needs a name';
    if (lines.some((l) => l.component_type === 'index' && !l.commodity_id)) return 'Index lines need an index';
    if (lines.some((l) => l.component_type === 'formula' && !l.input_template_id)) return 'Formula lines need an input formula';
    if (!sumOk) return `Weights must sum to 100 (currently ${linesSum.toFixed(2)})`;
    return null;
  };

  const linePayload = (l, i, withRegionFields) => ({
    ...(withRegionFields ? { id: l.id || null, cost_category: l.cost_category || null } : {}),
    name: l.name.trim(),
    component_type: l.component_type,
    commodity_id: l.component_type === 'index' ? l.commodity_id : null,
    input_template_id: l.component_type === 'formula' ? l.input_template_id : null,
    weight_pct: parseFloat(l.weight_pct) || 0,
    is_proxy: !!l.is_proxy,
    sort_order: i,
  });

  const handleSave = async () => {
    if (!name.trim()) { addToast('Name is required', 'error'); return; }
    if (perRegion) {
      if (regional) {
        const bad = linesError();
        if (bad) { addToast(bad, 'error'); return; }
      }
      setSaving(true);
      try {
        const res = await api.put(`/api/formulas/${template.id}`, {
          name: name.trim(), description: description.trim(),
        });
        if (regional) {
          const params = { region: lineRegion };
          if (lineVariant) params.variant = lineVariant;
          await api.put(`/api/formulas/${template.id}/components`, {
            components: lines.map((l, i) => linePayload(l, i, true)),
          }, { params });
        }
        addToast(regional ? `Formula updated: lines for ${lineRegion}${lineVariant ? ` · ${lineVariant}` : ''}` : 'Formula updated', 'success');
        onSaved(res.data);
      } catch (e) {
        addToast(formatApiError(e) || 'Save failed', 'error');
      } finally {
        setSaving(false);
      }
      return;
    }
    if (mode === 'expression' && !expression.trim() && lines.length === 0) {
      addToast('Expression is required', 'error'); return;
    }
    if (mode === 'weighted') {
      const bad = linesError();
      if (bad) { addToast(bad, 'error'); return; }
    }
    setSaving(true);
    try {
      const payload = {
        team_id: scope === 'platform' ? null : activeTeamId,
        name: name.trim(),
        description: description.trim() || null,
        expression: expression.trim() || null,
        variables: Object.keys(vars).length > 0 ? normalizeVarMap(vars) : null,
      };
      const res = isNew
        ? await api.post('/api/formulas/', payload)
        : await api.put(`/api/formulas/${template.id}`, payload);
      if (mode === 'weighted') {
        await api.put(`/api/formulas/${res.data.id}/components`, {
          components: lines.map((l, i) => linePayload(l, i, false)),
        });
      }
      addToast(isNew ? 'Formula created' : 'Formula updated', 'success');
      onSaved(res.data);
    } catch (e) {
      addToast(formatApiError(e) || 'Save failed', 'error');
    } finally {
      setSaving(false);
    }
  };

  const title = isNew
    ? (scope === 'platform' ? 'New default formula' : 'New team formula')
    : (template?.team_id ? 'Edit team formula' : 'Edit default formula');

  const ready = linesLoaded && (!regional || (regionLoaded && !!lineRegion));

  const linesEditor = (
    <div>
      <div className="fml-lines-head">
        <span className="ca-label" style={{ marginBottom: 0 }}>Weighted lines *</span>
        <span className={`fml-sum${lines.length === 0 ? '' : sumOk ? ' is-ok' : ' is-off'}`}>
          Σ {linesSum.toFixed(2)}%
        </span>
      </div>
      <div className="fml-muted fml-hint">
        Weights sum to 100. Tick the box when a line uses a stand-in index.
      </div>
      {lines.map((l, i) => (
        <div key={l.id || `new-${i}`} className="fml-line">
          <input className="ca-input" placeholder="Line name" value={l.name} title={l.name || undefined}
            aria-label={`Line ${i + 1} name`}
            onChange={(e) => updateLine(i, { name: e.target.value })} />
          <select className="ca-select" value={l.component_type} aria-label={`Line ${i + 1} type`}
            onChange={(e) => updateLine(i, {
              component_type: e.target.value, commodity_id: null, input_template_id: null,
            })}>
            <option value="index">Index</option>
            <option value="fixed">Fixed</option>
            <option value="formula">Formula</option>
          </select>
          {l.component_type === 'index' ? (
            <select className="ca-select" value={l.commodity_id ?? ''} aria-label={`Line ${i + 1} index`}
              onChange={(e) => updateLine(i, { commodity_id: parseInt(e.target.value, 10) || null })}>
              <option value="">Select index…</option>
              {l.commodity_id && !commodities.some((c) => c.id === l.commodity_id) && (
                <option value={l.commodity_id}>Index {l.commodity_id}</option>
              )}
              {commodities.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          ) : l.component_type === 'formula' ? (
            <select className="ca-select" value={l.input_template_id ?? ''} aria-label={`Line ${i + 1} formula`}
              onChange={(e) => updateLine(i, { input_template_id: e.target.value || null })}>
              <option value="">{templates ? 'Select formula…' : 'Loading formulas…'}</option>
              {chainableTemplates.map((t) => (
                <option key={t.id} value={t.id}>{t.name}{t.code ? ` (${t.code})` : ''}</option>
              ))}
            </select>
          ) : regional ? (
            <select className="ca-select" value={l.cost_category || ''} aria-label={`Line ${i + 1} part of the cost`}
              onChange={(e) => updateLine(i, { cost_category: e.target.value || null })}>
              {CATEGORIES.map(([v, label]) => <option key={v || 'none'} value={v}>{label}</option>)}
            </select>
          ) : (
            <span className="fml-muted">Fixed share (margin, conversion)</span>
          )}
          <input className="ca-input" type="number" step="0.1" placeholder="%" value={l.weight_pct}
            aria-label={`Line ${i + 1} weight %`}
            onChange={(e) => updateLine(i, { weight_pct: e.target.value })} />
          <input type="checkbox" checked={!!l.is_proxy} title="Stand-in index"
            aria-label={`Line ${i + 1} uses a stand-in index`}
            onChange={(e) => updateLine(i, { is_proxy: e.target.checked })} />
          <button type="button" className="fml-x"
            onClick={() => setLines((prev) => prev.filter((_, idx) => idx !== i))}
            aria-label={`Remove line ${l.name || i + 1}`}>×</button>
        </div>
      ))}
      <button type="button" className="ca-btn ca-btn-ghost ca-btn-sm"
        onClick={() => setLines((prev) => [...prev, {
          id: null, name: '', component_type: regional ? 'fixed' : 'index', commodity_id: null,
          input_template_id: null, weight_pct: '', is_proxy: false, cost_category: null,
        }])}>
        + Add line
      </button>
    </div>
  );

  return (
    <div className="fml-backdrop" role="presentation">
      <div className={`fml-modal${regional ? ' is-wide' : ''}`} role="dialog" aria-modal="true" aria-labelledby="fml-modal-title">
        <div className="fml-modal-head">
          <h2 id="fml-modal-title" className="fml-modal-title">{title}</h2>
          <button type="button" className="fml-close" onClick={onClose} aria-label="Close">✕</button>
        </div>

        <div className="fml-form">
          <div>
            <label className="ca-label" htmlFor="fml-name">Name *</label>
            <input id="fml-name" className="ca-input" value={name} onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Resin cost model" />
          </div>

          <div>
            <label className="ca-label" htmlFor="fml-desc">Description</label>
            <input id="fml-desc" className="ca-input" value={description}
              onChange={(e) => setDescription(e.target.value)} placeholder="Optional" />
          </div>

          {showScopeToggle && (
            <div>
              <span className="ca-label">Scope</span>
              <div className="fml-seg" role="group" aria-label="Scope">
                {[['team', 'Team only'], ['platform', 'Default (all teams)']].map(([s, label]) => (
                  <button key={s} type="button" className={`fml-seg-btn${scope === s ? ' is-on' : ''}`}
                    aria-pressed={scope === s} onClick={() => setScope(s)}>
                    {label}
                  </button>
                ))}
              </div>
            </div>
          )}

          {!linesLoaded ? (
            <div className="fml-muted">Loading…</div>
          ) : readOnlyLines ? (
            <div className="fml-note" role="note">
              Default formulas take their lines from the catalogue, per region. Base price and margin per
              region: Prices and margins.
            </div>
          ) : regional ? (
            <>
              <div className="fml-region">
                <div>
                  <label className="ca-label" htmlFor="fml-region">Region</label>
                  <select id="fml-region" className="ca-select" value={lineRegion || ''}
                    disabled={!regionList || saving} onChange={(e) => setLineRegion(e.target.value)}>
                    {(regionList || []).map((r) => <option key={r} value={r}>{r}</option>)}
                  </select>
                </div>
                {regionVariants.length > 0 && (
                  <div>
                    <label className="ca-label" htmlFor="fml-variant">Variant</label>
                    <select id="fml-variant" className="ca-select" value={lineVariant}
                      disabled={saving} onChange={(e) => setLineVariant(e.target.value)}>
                      {regionVariants.map((v) => <option key={v} value={v}>{v}</option>)}
                    </select>
                  </div>
                )}
              </div>
              <div className="fml-muted">
                Lines of this team copy in {lineRegion || '…'}{lineVariant ? ` (${lineVariant})` : ''}. Other regions
                and the default formula are unchanged. Base price and margin: Prices and margins.
              </div>
              {regionError && <div className="fml-error" role="alert">{regionError}</div>}
              {!regionLoaded ? <div className="fml-muted">Loading…</div> : linesEditor}
            </>
          ) : (
            <>
              <div>
                <span className="ca-label">Defined by</span>
                <div className="fml-seg" role="group" aria-label="Defined by">
                  {[['expression', 'Expression'], ['weighted', 'Weighted lines']].map(([m, label]) => (
                    <button key={m} type="button" className={`fml-seg-btn${mode === m ? ' is-on' : ''}`}
                      aria-pressed={mode === m} onClick={() => setMode(m)}>
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              {mode === 'weighted' && linesEditor}

              {mode === 'expression' && (
                <div>
                  <div className="fml-lines-head">
                    <label className="ca-label" htmlFor="fml-expr" style={{ marginBottom: 0 }}>Expression *</label>
                    <button type="button" className="ca-btn ca-btn-ghost ca-btn-sm" onClick={detectVars}>
                      Detect variables
                    </button>
                  </div>
                  <div className="fml-muted fml-hint">
                    The result is the should-cost, margin included. Square or round brackets.
                  </div>
                  <textarea id="fml-expr" className="ca-input fml-expr" rows={3}
                    placeholder="e.g. 0.92*[(0.75*ACN+1500)*(1-h)+h*AA/0.8]+FC"
                    value={expression} onChange={(e) => setExpression(e.target.value)} />
                </div>
              )}

              {mode === 'expression' && Object.keys(vars).length > 0 && (
                <div>
                  <span className="ca-label">Variables</span>
                  <div className="fml-var fml-var-head">
                    <span>Variable</span><span>Type</span><span>Index / value</span><span />
                  </div>
                  {Object.entries(vars).map(([varName, def]) => (
                    <div key={varName} className="fml-var">
                      <span className="fml-var-name">{varName}</span>
                      <select className="ca-select" value={def.type} aria-label={`${varName} type`}
                        onChange={(e) => updateVar(varName, 'type', e.target.value)}>
                        <option value="fixed">Fixed</option>
                        <option value="index">Index</option>
                      </select>
                      {def.type === 'fixed' ? (
                        <NumberInput value={def.value} onChange={(v) => updateVar(varName, 'value', v)} />
                      ) : (
                        <IndexCombo value={def.commodity_id ?? null} commodities={commodities}
                          onChange={(id) => updateVar(varName, 'commodity_id', id)} />
                      )}
                      <button type="button" className="fml-x" onClick={() => removeVar(varName)}
                        aria-label={`Remove ${varName}`}>×</button>
                    </div>
                  ))}
                </div>
              )}
            </>
          )}
        </div>

        <div className="fml-modal-foot">
          <button type="button" className="ca-btn ca-btn-ghost ca-btn-sm" onClick={onClose} disabled={saving}>
            Cancel
          </button>
          <button type="button" className="ca-btn ca-btn-primary ca-btn-sm" onClick={handleSave}
            disabled={saving || !ready}>
            {saving ? 'Saving…' : (isNew ? 'Create' : 'Save')}
          </button>
        </div>
      </div>
    </div>
  );
}
