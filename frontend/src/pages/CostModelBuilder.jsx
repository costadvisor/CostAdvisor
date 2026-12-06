import { useState, useEffect, useMemo, useRef } from 'react';
import { Link, useParams, useNavigate, useLocation } from 'react-router-dom';
import { OVC_ITEMS, RM_ITEMS, PIE_COLORS, INCOTERMS } from '../utils/constants';
import DonutChart from '../components/DonutChart';
import IncotermAdjustments from '../components/IncotermAdjustments';
import RegionSelect from '../components/RegionSelect';
import api, { formatApiError } from '../api';
import { useConfirm, useAlert } from '../components/ConfirmDialog';
import { useToast } from '../components/Toast';
import { useAuth } from '../AuthContext';
import { stripReservedFns } from '../utils/formulaFns';
import NumberInput from '../components/NumberInput';
import { normalizeVarMap } from '../components/VariableMapEditor';
import IndexCombo from '../components/IndexCombo';
import { SearchList } from '../components/ProductFormModal';
import { curSym, fmtMoney, fmtPerUnit } from '../utils/currency';
import { qLabel, currentQuarter } from '../utils/quarters';
import ProductToolsHeader from './costtools/ProductToolsHeader';
import './costtools/builder.css';

// Catalog recipes list their regions as drop codes (`catalog_meta.regions`);
// the builder's region select uses the app codes they were loaded under
// (backend/app/services/drop/catalog_loader.py REGION_MAP).
const CATALOG_TO_APP_REGION = { EU: 'Europe', NA: 'NA', CN: 'China', IN: 'India', APAC: 'APAC', MEA: 'MEA', LA: 'Latam', GL: 'GLOBAL' };

// A stored weight (4 decimals) as parts in percent, at full precision. Rounding
// to a whole percent rewrote every line by up to half a point on the next save.
const weightToParts = (w) => Math.round((Number(w) || 0) * 10000) / 100;

export default function CostModelBuilder() {
  const { costModelId } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const { activeTeamId, user } = useAuth();
  const confirm = useConfirm();
  const showAlert = useAlert();
  const { addToast } = useToast();
  const [saving, setSaving] = useState(false);
  const [loaded, setLoaded] = useState(!costModelId);
  const [editing, setEditing] = useState(!costModelId);
  const [loadError, setLoadError] = useState(null);
  const [modelLoadError, setModelLoadError] = useState(null);
  // Set by the create below: the new id mounts a fresh builder (App keys it).
  const [justCreated, setJustCreated] = useState(() => Boolean(location.state?.justCreated));
  // Arrived from Track it (J3) with no price yet: the starting price is the
  // person's own (a price they consider fair, and the quarter they paid it),
  // never a placeholder or the recipe's anchor, and the new line opens on its
  // product home. Contract with TrackItDialog: state { productId, region,
  // fromTrackIt: true, supplierId }.
  const trackIt = !costModelId && Boolean(location.state?.fromTrackIt);
  // Whether the reader may change this model (GET /cost-models/:id can_edit).
  // A new model is created by someone who reached the builder to create one.
  const [canEditModel, setCanEditModel] = useState(true);

  const [products, setProducts] = useState([]);
  const [suppliers, setSuppliers] = useState([]);
  const [commodities, setCommodities] = useState([]);

  // Product fields
  const [productId, setProductId] = useState('');
  const [productName, setProductName] = useState('');
  const [formula, setFormula] = useState('');
  // The builder has no active-content field: keep the product's own value, or
  // none (the engine reads that as 100%). A 0.65 default used to be written
  // onto every product saved from here, which moved its "per active" price.
  const [activeContent, setActiveContent] = useState(null);
  // New models default to the default region's money and the tonne, as the AI
  // cost modeler does: USD per kg for a Europe model had to be fixed every time.
  const [unit, setUnit] = useState('t');

  // Cost model fields
  const [supplierId, setSupplierId] = useState(() => (trackIt && location.state?.supplierId != null ? String(location.state.supplierId) : ''));
  const [newSupplierName, setNewSupplierName] = useState('');
  const [destinationCountry, setDestinationCountry] = useState('');
  const [destinationRegion, setDestinationRegion] = useState('');
  const [region, setRegion] = useState('Europe');
  const [currency, setCurrency] = useState('EUR');
  const [asOf, setAsOf] = useState(null);   // the model's latest quarter with data
  const [incoterm, setIncoterm] = useState('');

  // Formula version fields
  const [basePrice, setBasePrice] = useState(trackIt ? null : 3.0);
  const [baseYear, setBaseYear] = useState(2024);
  const [baseQuarter, setBaseQuarter] = useState(1);
  const [marginType, setMarginType] = useState('pct');
  const [marginValue, setMarginValue] = useState(20);
  const [versionIncoterm, setVersionIncoterm] = useState('');
  const [versionNamedPlace, setVersionNamedPlace] = useState('');
  const [landedCostAdjustments, setLandedCostAdjustments] = useState(null);
  const [components, setComponents] = useState([]);

  // Catalog link (Scrum 28b) — which combo this version was priced from, and
  // whether it's frozen ("pinned") or recomputed live from the catalog recipe
  // on every evaluation ("tracking"). Both null = not catalog-linked.
  const [sourceCoverageId, setSourceCoverageId] = useState(null);
  const [linkMode, setLinkMode] = useState(null);
  const [linkedTemplateName, setLinkedTemplateName] = useState(null);

  // Advanced formula mode
  const [formulaMode, setFormulaMode] = useState('simple'); // 'simple' | 'advanced'
  const [advancedExpression, setAdvancedExpression] = useState('');
  const [advancedVars, setAdvancedVars] = useState({});
  const [showLandedCost, setShowLandedCost] = useState(true);

  // Formula template picker / saver
  const [formulaTemplates, setFormulaTemplates] = useState([]);
  // The reference data (products, suppliers, indexes) has answered, so an
  // arrival with a product or a recipe to load can look it up.
  const [refLoaded, setRefLoaded] = useState(false);
  const [showTemplateDropdown, setShowTemplateDropdown] = useState(false);
  // Last catalog template loaded into this model — persisted onto the product
  // at save so future models for it auto-load the same recipe.
  const loadedTemplateIdRef = useRef(null);
  const autoLoadedTemplateRef = useRef(false);
  const [showSaveTemplate, setShowSaveTemplate] = useState(false);
  const [canEditPlatform, setCanEditPlatform] = useState(false);
  const templateDropdownRef = useRef(null);

  const membership = user?.memberships?.find(m => m.team_id === activeTeamId);
  const canEditTeam = membership?.role === 'owner' || membership?.role === 'admin';

  // Snapshot for cancel
  const [snapshot, setSnapshot] = useState(null);

  // Resolved supplier name for view mode
  const supplierName = useMemo(() => {
    if (!supplierId) return newSupplierName || null;
    const s = suppliers.find(s => String(s.id) === String(supplierId));
    return s ? s.name : null;
  }, [supplierId, newSupplierName, suppliers]);

  // Load reference data
  useEffect(() => {
    if (!activeTeamId) return;
    Promise.all([
      api.get('/api/products', { params: { team_id: activeTeamId } }),
      api.get('/api/suppliers', { params: { team_id: activeTeamId } }),
      // Full index list — catalog formulas reference commodities that don't
      // carry values yet; filtering to has_data would blank their rows.
      api.get('/api/indexes'),
      api.get('/api/formulas/can-edit-platform').catch(() => ({ data: { can_edit: false } })),
    ]).then(([pRes, sRes, iRes, permRes]) => {
      setProducts(pRes.data);
      setSuppliers(sRes.data);
      setCommodities(iRes.data);
      setCanEditPlatform(permRes.data.can_edit);
      setRefLoaded(true);
    }).catch(() => setLoadError('Could not load reference data. Try reloading the page.'));
    // The recipe list (every catalogue recipe, ~2 MB) feeds the picker only.
    // Nothing else waits for it: a recipe to load on arrival is read by id
    // when the list has not answered yet.
    let alive = true;
    api.get('/api/formulas/', { params: { team_id: activeTeamId } })
      .then(({ data }) => { if (alive) setFormulaTemplates(data); })
      .catch(() => { if (alive) setFormulaTemplates([]); });
    return () => { alive = false; };
  }, [activeTeamId]);

  // A recipe by id: from the picker's list, or read by id when the list does
  // not carry it. The list holds listed recipes only, and a group card is
  // priced by its members, which are never listed on their own, so a product
  // tracked from a group card links a recipe that only a by-id read opens.
  const findTemplate = async (id) => {
    const listed = formulaTemplates.find(ft => ft.id === id);
    if (listed) return listed;
    try {
      const { data } = await api.get(`/api/formulas/${id}`, { params: { team_id: activeTeamId } });
      return data;
    } catch {
      return null;
    }
  };

  // Arrivals with something to start from (route state):
  //  - Portfolio's draft "Complete formula" or Track it: `productId`, so the
  //    model attaches to the existing product instead of a near-duplicate;
  //  - a chemical's Recipe tab ("Use this recipe"): `templateId`, `region`
  //    and `variant` of the recipe to load, `productName` for a new product,
  //    and the team's product on that recipe as `productId` when it has one.
  // A catalog-linked product auto-loads its recipe at this model's region
  // (Scrum 58: "creating a product auto-loads the template by formula × region").
  // Runs once, when the reference data has answered: a later change to the
  // lists (a template saved here) must not overwrite what was typed since.
  useEffect(() => {
    if (costModelId || !refLoaded || autoLoadedTemplateRef.current) return;
    autoLoadedTemplateRef.current = true;
    const st = location.state || {};
    const p = st.productId ? products.find(pp => pp.id === st.productId) : null;
    if (p) {
      setProductId(p.id);
      setProductName(p.name);
      setFormula(p.formula || '');
      setUnit(p.unit || 'kg');
      setActiveContent(p.active_content ?? null);
    } else if (st.templateId && st.productName) {
      setProductName(st.productName);
      setUnit('t');
    }
    const templateId = st.templateId || p?.formula_template_id;
    if (!templateId) return;
    findTemplate(templateId).then(t => {
      if (!t) return;
      // A recipe priced only outside the builder's default region (e.g. an
      // NA-only card) resolves to no lines there: open on a region it covers
      // (the caller's `state.region` when it is one of them).
      const covered = (t.catalog_meta?.regions || []).map(c => CATALOG_TO_APP_REGION[c] || c);
      const wanted = st.region;
      const r = covered.includes(wanted) ? wanted
        : !covered.length ? (wanted || region)
          : covered.includes(region) ? region : covered[0];
      if (r !== region) setRegion(r);
      loadTemplateIntoModel(t, r, r === wanted ? st.variant : null);
    });
  }, [refLoaded, products, formulaTemplates, location.state, costModelId]);

  // Close template dropdown on outside click
  useEffect(() => {
    if (!showTemplateDropdown) return;
    const handler = (e) => {
      if (templateDropdownRef.current && !templateDropdownRef.current.contains(e.target)) {
        setShowTemplateDropdown(false);
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [showTemplateDropdown]);

  // Load existing cost model
  useEffect(() => {
    if (!costModelId) return;
    setModelLoadError(null);
    api.get(`/api/cost-models/${costModelId}`)
      .then(({ data }) => {
        setProductId(data.product_id);
        setProductName(data.product_name || '');
        setFormula(data.product_reference || '');
        setUnit(data.product_unit || 'kg');
        setActiveContent(data.product_active_content ?? null);
        setSupplierId(data.supplier_id || '');
        setDestinationCountry(data.destination_country || '');
        setDestinationRegion(data.destination_region || '');
        setRegion(data.region);
        setCurrency(data.currency);
        setAsOf(data.as_of_year ? { year: data.as_of_year, quarter: data.as_of_quarter } : null);
        setIncoterm(data.incoterm || '');
        setCanEditModel(data.can_edit !== false);

        const currentFv = data.formula_versions?.[0];
        if (currentFv) {
          setBasePrice(currentFv.base_price);
          setBaseYear(currentFv.base_year);
          setBaseQuarter(currentFv.base_quarter);
          setMarginType(currentFv.margin_type === 'pct' || currentFv.margin_type === 'fixed' ? currentFv.margin_type : 'pct');
          setMarginValue(currentFv.margin_value ?? 20);
          setVersionIncoterm(currentFv.incoterm || '');
          setVersionNamedPlace(currentFv.named_place || '');
          setLandedCostAdjustments(currentFv.landed_cost_adjustments || null);

          setComponents(currentFv.components.map(c => ({
            label: c.label,
            commodity_name: c.commodity_name || '',
            commodity_id: c.commodity_id,
            parts: weightToParts(c.weight),
            component_type: c.component_type,
            depth: c.depth,
            via_template_id: c.via_template_id,
            line_region: c.line_region,
            is_proxy: c.is_proxy,
            child_cost_model_id: c.child_cost_model_id || null,
            child_cost_model_name: c.child_cost_model_name || null,
          })));
          const ftype = currentFv.formula_type || 'simple';
          setFormulaMode(ftype);
          setAdvancedExpression(currentFv.expression || '');
          setAdvancedVars(currentFv.variables || {});
          setShowLandedCost(ftype === 'simple');
          setSourceCoverageId(currentFv.source_coverage_id || null);
          setLinkMode(currentFv.link_mode || null);
          // The name isn't carried on FormulaVersionOut — a generic
          // "Catalog-linked" label is shown until the recipe is reloaded.
          setLinkedTemplateName(null);
        }
        setLoaded(true);
      })
      // An unknown id used to fall through to the new-model defaults and look
      // like a real cost model.
      .catch(err => setModelLoadError([404, 422].includes(err?.response?.status)
        ? 'This cost model was not found. It may have been deleted, or the link is wrong.'
        : `Couldn't load this cost model: ${formatApiError(err)}`));
  }, [costModelId]);

  // Computed
  const totalParts = components.reduce((s, c) => s + (c.parts || 0), 0);
  const marginCost = marginType === 'pct'
    ? basePrice * (marginValue || 0) / 100
    : (marginValue || 0);
  const componentPool = basePrice - marginCost;
  const marginWeight = basePrice > 0 ? marginCost / basePrice : 0;
  const isValid = formulaMode === 'advanced'
    ? (advancedExpression.trim().length > 0 && basePrice > 0)
    : (totalParts > 0 && componentPool >= 0 && basePrice > 0);

  const compWeight = (c) => (totalParts > 0 && basePrice > 0 ? (c.parts / totalParts) * (componentPool / basePrice) : 0);
  const compCost = (c) => totalParts > 0 ? (c.parts / totalParts) * componentPool : 0;

  // The live should-cost of a saved model, as Portfolio and the product page
  // show it. This page's big figure is the base price, never an estimate.
  // Priced at the model's latest quarter with data (as_of), as every list is.
  const [liveSc, setLiveSc] = useState(null);
  useEffect(() => {
    if (!costModelId || editing || !loaded) return;
    const cq = asOf || currentQuarter();
    api.post('/api/costing/should-cost', { cost_model_id: costModelId, target_year: cq.year, target_quarter: cq.quarter })
      .then(({ data }) => setLiveSc({ ...data, label: qLabel(cq.year, cq.quarter) }))
      .catch(() => setLiveSc(null));
  }, [costModelId, editing, loaded, asOf]);

  const donutSegs = useMemo(() => {
    const segs = components
      .filter(c => c.parts > 0)
      .map((c, i) => ({
        label: c.label,
        pct: totalParts > 0 ? (c.parts / totalParts) * (1 - marginWeight) : 0,
        color: PIE_COLORS[i % PIE_COLORS.length],
      }));
    if (marginWeight > 0) {
      segs.push({ label: 'Margin', pct: marginWeight, color: 'var(--accent2)' });
    }
    return segs;
  }, [components, totalParts, marginWeight]);

  const startEditing = () => {
    setSnapshot({
      productName, formula, activeContent, unit,
      supplierId, newSupplierName, destinationCountry, destinationRegion, region, currency, incoterm,
      basePrice, baseYear, baseQuarter, marginType, marginValue,
      versionIncoterm, versionNamedPlace, landedCostAdjustments,
      formulaMode, advancedExpression, advancedVars: { ...advancedVars }, showLandedCost,
      components: components.map(c => ({ ...c })),
      sourceCoverageId, linkMode, linkedTemplateName,
    });
    setEditing(true);
  };

  const cancelEditing = () => {
    if (snapshot) {
      setProductName(snapshot.productName);
      setFormula(snapshot.formula);
      setActiveContent(snapshot.activeContent);
      setUnit(snapshot.unit);
      setSupplierId(snapshot.supplierId);
      setNewSupplierName(snapshot.newSupplierName);
      setDestinationCountry(snapshot.destinationCountry);
      setDestinationRegion(snapshot.destinationRegion);
      setRegion(snapshot.region);
      setCurrency(snapshot.currency);
      setIncoterm(snapshot.incoterm);
      setBasePrice(snapshot.basePrice);
      setBaseYear(snapshot.baseYear);
      setBaseQuarter(snapshot.baseQuarter);
      setMarginType(snapshot.marginType);
      setMarginValue(snapshot.marginValue);
      setVersionIncoterm(snapshot.versionIncoterm);
      setVersionNamedPlace(snapshot.versionNamedPlace);
      setLandedCostAdjustments(snapshot.landedCostAdjustments);
      setFormulaMode(snapshot.formulaMode);
      setAdvancedExpression(snapshot.advancedExpression);
      setAdvancedVars(snapshot.advancedVars);
      setShowLandedCost(snapshot.showLandedCost);
      setComponents(snapshot.components);
      setSourceCoverageId(snapshot.sourceCoverageId ?? null);
      setLinkMode(snapshot.linkMode ?? null);
      setLinkedTemplateName(snapshot.linkedTemplateName ?? null);
    }
    setEditing(false);
    setSnapshot(null);
  };

  const save = async () => {
    setSaving(true);
    try {
      let pid = productId;
      if (!pid) {
        const { data } = await api.post(`/api/products?team_id=${activeTeamId}`, {
          name: productName,
          formula,
          active_content: activeContent,
          unit,
          // Remember which catalog recipe priced this product, so its next
          // cost model auto-loads the template at that model's region.
          formula_template_id: loadedTemplateIdRef.current || null,
        });
        pid = data.id;
      } else if (loadedTemplateIdRef.current) {
        await api.put(`/api/products/${pid}`, {
          formula_template_id: loadedTemplateIdRef.current,
        });
      }

      let sid = supplierId || null;
      if (!sid && newSupplierName) {
        const { data } = await api.post(`/api/suppliers?team_id=${activeTeamId}`, {
          name: newSupplierName,
        });
        sid = data.id;
        setSuppliers(prev => [...prev, data]);
        setSupplierId(String(data.id));
        setNewSupplierName('');
      }

      const formulaPayload = {
        formula_type: formulaMode,
        base_price: basePrice,
        base_year: baseYear,
        base_quarter: baseQuarter,
        incoterm: versionIncoterm || null,
        named_place: versionNamedPlace || null,
        landed_cost_adjustments: landedCostAdjustments,
        // Scrum 28b — advanced (expression) formulas are never catalog-linked;
        // sourceCoverageId/linkMode are only ever set by loadTemplateIntoModel
        // on a weighted-recipe template, so this is naturally null for them.
        source_coverage_id: sourceCoverageId || null,
        link_mode: sourceCoverageId ? (linkMode || 'pinned') : null,
        ...(formulaMode === 'advanced' ? {
          expression: advancedExpression,
          variables: normalizeVarMap(advancedVars),
        } : {
          margin_type: marginType,
          margin_value: marginValue,
          components: components.map(c => ({
            label: c.label,
            commodity_name: c.commodity_name || null,
            // An explicit id (already resolved via /resolve or a prior load)
            // wins over a fragile exact-name re-match on the backend.
            commodity_id: c.commodity_id ?? null,
            weight: totalParts > 0 ? c.parts / totalParts : 0,
            component_type: c.component_type ?? null,
            depth: c.depth ?? null,
            via_template_id: c.via_template_id ?? null,
            line_region: c.line_region ?? null,
            is_proxy: c.is_proxy ?? null,
            // Scrum 27 — this line IS another cost model. The backend rejects
            // a cycle at save, which is where it has to fail: a loop is
            // unbounded recursion inside the engine, not a wrong number.
            child_cost_model_id: c.child_cost_model_id ?? null,
          })),
        }),
      };

      const payload = {
        product_id: pid,
        supplier_id: sid ? Number(sid) : null,
        destination_country: destinationCountry || null,
        destination_region: destinationRegion || null,
        region,
        currency,
        incoterm: incoterm || null,
        formula: formulaPayload,
      };

      if (costModelId) {
        if (pid) {
          await api.put(`/api/products/${pid}`, {
            name: productName,
            formula: formula || null,
            active_content: activeContent,
            unit,
          });
        }
        await api.put(`/api/cost-models/${costModelId}`, {
          supplier_id: sid ? Number(sid) : null,
          destination_country: destinationCountry || null,
          destination_region: destinationRegion || null,
          region,
          currency,
          incoterm: incoterm || null,
        });
        await api.post(`/api/cost-models/${costModelId}/renegotiate`, formulaPayload);
        setEditing(false);
        setSnapshot(null);
      } else {
        const { data } = await api.post(`/api/cost-models?team_id=${activeTeamId}`, payload);
        setEditing(false);
        setSnapshot(null);
        if (trackIt) {
          // The line is the team's now: its product home says so.
          navigate(`/portfolio/${data.id}`, { replace: true, state: { trackedFrom: location.state?.trackedFrom || location.state?.pid || true } });
        } else {
          navigate(`/cost-models/${data.id}`, { replace: true, state: { justCreated: true } });
        }
      }
    } catch (err) {
      // A refusal (403) already explains itself in the api.js toast and keeps
      // the person on the page; a second dialog would say it twice.
      if (err?.response?.status !== 403) showAlert({ title: 'Error saving', message: formatApiError(err) });
    } finally {
      setSaving(false);
    }
  };

  const detectVars = () => {
    const expr = advancedExpression.replace(/[[\]]/g, '').replace(/\s/g, '');
    const tokens = expr.match(/[a-zA-Z_][a-zA-Z0-9_]*/g) || [];
    const unique = stripReservedFns([...new Set(tokens)]);
    setAdvancedVars(prev => {
      const next = {};
      unique.forEach(name => { next[name] = prev[name] || { type: 'fixed', value: 0 }; });
      return next;
    });
  };

  const updateAdvancedVar = (name, key, val) => {
    setAdvancedVars(prev => ({ ...prev, [name]: { ...prev[name], [key]: val } }));
  };

  const removeAdvancedVar = (name) => {
    setAdvancedVars(prev => { const n = { ...prev }; delete n[name]; return n; });
  };

  const updateComp = (i, key, val) => {
    const next = [...components];
    next[i] = { ...next[i], [key]: val };
    setComponents(next);
  };
  // Cost models this one may nest. The endpoint excludes the ones that would
  // cycle and says why for the rest, so the picker never offers something the
  // save would then reject.
  const [nestable, setNestable] = useState([]);
  useEffect(() => {
    if (!costModelId) { setNestable([]); return; }
    let cancelled = false;
    api.get(`/api/cost-models/${costModelId}/nestable`)
      .then(({ data }) => { if (!cancelled) setNestable(data.candidates || []); })
      .catch(() => { if (!cancelled) setNestable([]); });
    return () => { cancelled = true; };
  }, [costModelId]);

  // Other cost models on this product: its name, reference and unit are
  // shared, so an edit here changes them there too. Family is the taxonomy's.
  const productSiblings = nestable.filter(n => productId && n.product_id === productId);
  const productFamily = products.find(p => p.id === productId)?.family?.name || null;

  const addComp = () => setComponents([...components, { label: '', commodity_name: '', parts: 0 }]);
  const removeComp = (i) => setComponents(components.filter((_, j) => j !== i));

  // Instantiate a library template into this model. Weighted templates load
  // as simple-mode components (the resolver flattens chained formulas and
  // picks the recipe for this model's region); expression templates keep the
  // existing advanced-mode prefill.
  const loadTemplateIntoModel = async (t, atRegion = region, variant = null) => {
    setShowTemplateDropdown(false);
    try {
      // `variant`: one recipe of a region priced twice (the Recipe tab's
      // choice); without it the resolver answers the catalogue's first.
      const res = await api.get(`/api/formulas/${t.id}/resolve`, {
        params: { team_id: activeTeamId, region: atRegion, variant: variant || undefined },
      });
      const { lines, coverage: cov, region_resolved } = res.data;
      // The product's recipe link names the chemical (the Library page, its
      // makers, Strategy all read it), so a team's own copy links the product
      // to the catalogue recipe it was copied from; the lines loaded here are
      // the copy's. Linking the copy itself unlinked the product from its
      // chemical, and removing the copy then left it with no link at all.
      loadedTemplateIdRef.current = (t.team_id && t.origin_id) ? t.origin_id : t.id;
      if (lines.length > 0) {
        setFormulaMode('simple');
        setShowLandedCost(true);
        setComponents(lines.map(l => ({
          label: l.name,
          commodity_name: l.commodity_name || '',
          commodity_id: l.commodity_id,
          // Full precision — a prior 1-decimal rounding here fought the
          // parts/totalParts renormalization at save for no reason.
          parts: l.effective_weight_pct,
          component_type: l.component_type,
          depth: l.depth,
          via_template_id: l.via_template_id,
          line_region: l.line_region,
          is_proxy: l.is_proxy,
        })));
        // Catalog recipes carry margin as a fixed line inside the weights —
        // a separate margin on top would double-count it.
        setMarginType('pct');
        setMarginValue(0);
        // Default to pinned — a should-cost estimate can opt into tracking,
        // but a saved formula must not drift out from under you by default.
        setSourceCoverageId(cov?.id ?? null);
        setLinkMode(cov?.id ? 'pinned' : null);
        setLinkedTemplateName(t.name);
        if (cov) {
          // From Track it the price is the person's own: the recipe's anchor
          // would read as if they had entered it.
          if (cov.base_price != null && !trackIt) setBasePrice(cov.base_price);
          if (cov.base_year) { setBaseYear(cov.base_year); setBaseQuarter(cov.base_quarter); }
          if (cov.currency) setCurrency(cov.currency);
        }
        const fallback = region_resolved && region_resolved !== atRegion
          ? ` — pricing from ${region_resolved}` : '';
        addToast(`Loaded ${t.name}${fallback}`, 'success');
        if (cov?.needs_review) {
          addToast('This formula is a placeholder pending expert review. Treat the number as directional.', 'info');
        }
        if ((!cov || cov.base_price == null) && !trackIt) {
          addToast('No base price anchor on this formula — set the starting price manually', 'info');
        }
      } else {
        setFormulaMode('advanced');
        setAdvancedExpression(t.expression || '');
        setAdvancedVars(t.variables || {});
        // Pinned/tracking only applies to weighted-recipe templates.
        setSourceCoverageId(null);
        setLinkMode(null);
        setLinkedTemplateName(null);
      }
    } catch (e) {
      addToast(formatApiError(e), 'error');
    }
  };

  if (modelLoadError) return (
    <div className="ca-page ca-fade-in">
      <button className="ca-btn ca-btn-ghost ca-btn-sm" onClick={() => navigate('/portfolio')}>← Portfolio</button>
      <div className="ca-card" style={{ color: 'var(--accent2)', marginTop: 12 }}>{modelLoadError}</div>
    </div>
  );
  if (!loaded) return <div className="ca-page" style={{ color: 'var(--muted)' }}>Loading…</div>;

  const sym = curSym(currency);
  // Every part at the base price's scale, so the split reads like the total
  // ("€300", not "€300.000").
  const money = (v) => fmtMoney(v, currency, { scale: basePrice });

  return (
    <>
    <div className="ca-page ca-fade-in">
      {loadError && (
        <div style={{ background: 'var(--accent2-dim)', border: '1px solid var(--accent2)', borderRadius: 8, padding: '10px 14px', marginBottom: 12, fontSize: 13, color: 'var(--accent2)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <span>{loadError}</span>
          <button className="ca-btn-icon" onClick={() => setLoadError(null)} style={{ marginLeft: 12, fontWeight: 700 }}>✕</button>
        </div>
      )}
      {justCreated && (
        <div style={{ background: 'var(--accent-dim)', border: '1px solid var(--accent)', borderRadius: 8, padding: '10px 14px', marginBottom: 12, fontSize: 13, color: 'var(--accent)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <span>
            Cost model created. <button className="ca-btn-link" onClick={() => navigate(`/cost-models/${costModelId}/pricing`)}>Add prices paid</button> to
            show the gap to should-cost.
          </span>
          <button className="ca-btn-icon" onClick={() => setJustCreated(false)} style={{ marginLeft: 12, fontWeight: 700 }}>✕</button>
        </div>
      )}
      {trackIt && editing && !(basePrice > 0) && (
        <div className="ca-card" role="note" style={{ borderColor: 'var(--accent4)', padding: '10px 14px', marginBottom: 12, fontSize: 13 }}>
          Fair price and its quarter: <b>Total price</b>, <b>Base year</b> and <b>Base quarter</b> below.
        </div>
      )}
      {costModelId && !canEditModel && (
        <div className="ca-card" role="note" style={{ borderColor: 'var(--accent3)', color: 'var(--accent3)', padding: '10px 14px', marginBottom: 12, fontSize: 12 }}>
          Read only: this role cannot edit cost models.
        </div>
      )}
      {/* The builder is the formula editor behind the product page: the
          crumb leads back there, the tool row to the product's other tools. */}
      <ProductToolsHeader
        costModelId={costModelId}
        productName={productName}
        current="model"
        title={!costModelId ? 'New cost model' : editing ? 'Edit cost model' : 'Cost model'}
        actions={editing ? (
          <>
            {costModelId && (
              <button className="ca-btn ca-btn-ghost" onClick={cancelEditing}>Cancel</button>
            )}
            <button className="ca-btn ca-btn-primary" onClick={save} disabled={saving || !isValid}
              title={!(basePrice > 0) ? 'Enter the total price first' : undefined}>
              {saving ? 'Saving…' : (costModelId ? 'Save' : 'Create')}
            </button>
          </>
        ) : canEditModel ? (
          <button className="ca-btn ca-btn-primary" onClick={startEditing}>Edit</button>
        ) : null}
      />

      <div className="cmb-grid">
        {/* LEFT COLUMN */}
        <div className="cmb-col">
          {/* Supplier & Destination */}
          <div className="ca-card" style={{ marginBottom: 16 }}>
            <div className="ca-card-title">Supplier and destination</div>
            {editing ? (
              <div className="cmb-2col">
                <div>
                  <label className="ca-label">Supplier</label>
                  <select className="ca-select" value={supplierId} onChange={e => setSupplierId(e.target.value)}>
                    <option value="">— New supplier —</option>
                    {suppliers.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
                  </select>
                </div>
                {!supplierId && (
                  <div>
                    <label className="ca-label">New supplier name</label>
                    <input className="ca-input" value={newSupplierName} onChange={e => setNewSupplierName(e.target.value)} />
                  </div>
                )}
                <div>
                  <label className="ca-label">Destination country</label>
                  <input className="ca-input" value={destinationCountry} onChange={e => setDestinationCountry(e.target.value)} />
                </div>
                <div>
                  <label className="ca-label">Destination region</label>
                  <RegionSelect value={destinationRegion} onChange={setDestinationRegion} includeEmpty />
                </div>
                <div>
                  <label className="ca-label">Producing region</label>
                  <RegionSelect value={region} onChange={setRegion} />
                </div>
                <div>
                  <label className="ca-label">Currency</label>
                  <select className="ca-select" value={currency} onChange={e => setCurrency(e.target.value)}>
                    {/* Currencies the FX layer converts; a loaded model keeps its own. */}
                    {[...new Set(['EUR', 'USD', 'GBP', 'CNY', 'INR', currency])].map(c => <option key={c}>{c}</option>)}
                  </select>
                </div>
                <div>
                  <label className="ca-label">Default Incoterm</label>
                  <select className="ca-select" value={incoterm} onChange={e => setIncoterm(e.target.value)}>
                    <option value="">—</option>
                    {INCOTERMS.map(t => <option key={t} value={t}>{t}</option>)}
                  </select>
                </div>
              </div>
            ) : (
              <div className="cmb-2col">
                <div>
                  <label className="ca-label">Supplier</label>
                  <div style={{ fontSize: 13, padding: '7px 0' }}>{supplierName || '\u2014'}</div>
                </div>
                <div>
                  <label className="ca-label">Destination country</label>
                  <div style={{ fontSize: 13, padding: '7px 0' }}>{destinationCountry || '\u2014'}</div>
                </div>
                <div>
                  <label className="ca-label">Destination region</label>
                  <div style={{ fontSize: 13, padding: '7px 0' }}>{destinationRegion || '\u2014'}</div>
                </div>
                <div>
                  <label className="ca-label">Producing region</label>
                  <div style={{ fontSize: 13, padding: '7px 0' }}>{region}</div>
                </div>
                <div>
                  <label className="ca-label">Currency</label>
                  <div style={{ fontSize: 13, padding: '7px 0' }}>{currency}</div>
                </div>
                <div>
                  <label className="ca-label">Default Incoterm</label>
                  <div style={{ fontSize: 13, padding: '7px 0' }}>{incoterm || '\u2014'}</div>
                </div>
              </div>
            )}
          </div>

          {/* Formula */}
          <div className="ca-card">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
              <div className="ca-card-title" style={{ marginBottom: 0 }}>Formula</div>
              {editing && (
                <div style={{ display: 'flex', gap: 0, border: '1px solid var(--border)', borderRadius: 6, overflow: 'hidden' }}>
                  {['simple', 'advanced'].map(mode => (
                    <button
                      key={mode}
                      onClick={() => { setFormulaMode(mode); setShowLandedCost(mode === 'simple'); }}
                      style={{
                        padding: '4px 14px', fontSize: 11, fontWeight: 600, border: 'none', cursor: 'pointer',
                        // The theme's on-accent text, as .ca-btn-primary uses: white on
                        // the mint accent was hard to read.
                        background: formulaMode === mode ? 'var(--accent-fill, var(--accent))' : 'transparent',
                        color: formulaMode === mode ? 'var(--on-accent)' : 'var(--muted)',
                        textTransform: 'capitalize',
                      }}
                    >{mode}</button>
                  ))}
                </div>
              )}
              {!editing && (
                <span style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  {sourceCoverageId && (
                    <span style={{ fontSize: 10, color: 'var(--accent)', fontWeight: 600 }}>
                      {linkedTemplateName ? `Linked to ${linkedTemplateName}` : 'Catalog-linked'} · {linkMode === 'tracking' ? 'Tracking' : 'Pinned'}
                    </span>
                  )}
                  <span style={{ fontSize: 10, color: 'var(--muted)', textTransform: 'uppercase', fontWeight: 600 }}>
                    {formulaMode}
                  </span>
                </span>
              )}
            </div>
            {editing ? (
              <>
                <div className="cmb-3col">
                  <div>
                    <label className="ca-label">Total price ({sym}/unit)</label>
                    {/* NumberInput: a type=number field showed "052" after clearing and typing 52. */}
                    <NumberInput value={basePrice} allowNegative={false}
                      placeholder={trackIt ? 'fair price' : '0'}
                      aria-invalid={trackIt && !(basePrice > 0) ? true : undefined}
                      onChange={v => setBasePrice(trackIt ? v : (v ?? 0))} />
                  </div>
                  <div>
                    <label className="ca-label">Base year</label>
                    <select className="ca-select" value={baseYear} onChange={e => setBaseYear(+e.target.value)}>
                      {[2022,2023,2024,2025,2026].map(y => <option key={y} value={y}>{y}</option>)}
                    </select>
                  </div>
                  <div>
                    <label className="ca-label">Base quarter</label>
                    <select className="ca-select" value={baseQuarter} onChange={e => setBaseQuarter(+e.target.value)}>
                      {[1,2,3,4].map(q => <option key={q} value={q}>Q{q}</option>)}
                    </select>
                  </div>
                </div>

                <div className="cmb-incoterm">
                  <div>
                    <label className="ca-label">Incoterm (this version)</label>
                    <select className="ca-select" value={versionIncoterm} onChange={e => setVersionIncoterm(e.target.value)}>
                      <option value="">— use default ({incoterm || 'none'}) —</option>
                      {INCOTERMS.map(t => <option key={t} value={t}>{t}</option>)}
                    </select>
                  </div>
                  <div>
                    <label className="ca-label">Named place</label>
                    <input className="ca-input" placeholder="e.g. Rotterdam, Houston" value={versionNamedPlace}
                      onChange={e => setVersionNamedPlace(e.target.value)} />
                  </div>
                </div>

                <div className="ca-card" style={{ marginBottom: 12, padding: 10, background: 'var(--bg)' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: showLandedCost ? 8 : 0 }}>
                    <div className="ca-card-title" style={{ fontSize: 11, marginBottom: 0 }}>Landed-cost adjustments</div>
                    {formulaMode === 'advanced' && (
                      <span
                        onClick={() => setShowLandedCost(v => !v)}
                        style={{ fontSize: 10, color: 'var(--muted)', cursor: 'pointer', userSelect: 'none', letterSpacing: '0.04em' }}
                      >
                        {showLandedCost ? '▲ hide' : '▼ ex-works'}
                      </span>
                    )}
                  </div>
                  {showLandedCost ? (
                    <IncotermAdjustments
                      value={landedCostAdjustments}
                      onChange={setLandedCostAdjustments}
                      editing={true}
                      originRegion={region}
                      destinationRegion={destinationRegion}
                      currencySym={sym}
                    />
                  ) : null}
                </div>

                {formulaMode === 'simple' ? (
                  <>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                      <label className="ca-label" style={{ marginBottom: 0 }}>Cost lines</label>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        {sourceCoverageId && (
                          <div style={{ display: 'flex', gap: 0, border: '1px solid var(--border)', borderRadius: 6, overflow: 'hidden' }}
                            title={`Linked to ${linkedTemplateName || 'a catalog formula'}`}>
                            {['pinned', 'tracking'].map(mode => (
                              <button
                                key={mode}
                                onClick={() => setLinkMode(mode)}
                                style={{
                                  padding: '4px 10px', fontSize: 10, fontWeight: 600, border: 'none', cursor: 'pointer',
                                  background: (linkMode || 'pinned') === mode ? 'var(--accent-fill, var(--accent))' : 'transparent',
                                  color: (linkMode || 'pinned') === mode ? 'var(--on-accent)' : 'var(--muted)',
                                  textTransform: 'capitalize',
                                }}
                              >{mode}</button>
                            ))}
                          </div>
                        )}
                        <div style={{ position: 'relative' }} ref={templateDropdownRef}>
                          <button
                            className="ca-btn ca-btn-ghost ca-btn-sm"
                            style={{ fontSize: 10 }}
                            onClick={() => setShowTemplateDropdown(v => !v)}
                          >
                            Load catalog formula ▾
                          </button>
                          {showTemplateDropdown && (
                            <div style={{
                              position: 'absolute', right: 0, top: 'calc(100% + 4px)',
                              background: 'var(--surface)', border: '1px solid var(--border)',
                              borderRadius: 8, boxShadow: 'var(--shadow-popover)',
                              zIndex: 50, width: 380, maxWidth: '85vw', padding: 8,
                            }}>
                              <TemplatePicker templates={formulaTemplates} onPick={loadTemplateIntoModel} />
                            </div>
                          )}
                        </div>
                      </div>
                    </div>
                    <div className="cmb-comp-edit cmb-comp-head">
                      <span style={{ fontSize: 9, color: 'var(--muted)', textTransform: 'uppercase' }}>Cost line</span>
                      <span style={{ fontSize: 9, color: 'var(--muted)', textTransform: 'uppercase' }}>Index</span>
                      <span style={{ fontSize: 9, color: 'var(--muted)', textTransform: 'uppercase' }}>Parts</span>
                      <span style={{ fontSize: 9, color: 'var(--muted)', textTransform: 'uppercase', textAlign: 'right' }}>Weight</span>
                      <span style={{ fontSize: 9, color: 'var(--muted)', textTransform: 'uppercase', textAlign: 'right' }}>Est. cost</span>
                      <span></span>
                    </div>
                    {components.map((c, i) => (
                      <div key={i} className="cmb-comp-edit">
                        <input className="ca-input" value={c.label} placeholder="Cost line" title={c.label || undefined}
                          aria-label={`Cost line ${i + 1}`}
                          onChange={e => updateComp(i, 'label', e.target.value)} style={{ padding: '7px 8px' }} />
                        <select className="ca-select" aria-label={`Index of cost line ${i + 1}`}
                          value={c.child_cost_model_id ? `model:${c.child_cost_model_id}` : (c.commodity_name || '')}
                          style={{ fontSize: 11, padding: '7px 8px' }}
                          onChange={e => {
                            const name = e.target.value;
                            // Keep commodity_id (which save() now sends and the
                            // backend trusts ahead of a name re-match) in sync —
                            // otherwise switching the dropdown here would
                            // silently keep pointing at whatever was loaded
                            // before. component_type follows the same edit so
                            // a manual "None" reads as deliberately fixed, not
                            // a broken link.
                            const next = [...components];
                            if (name.startsWith('model:')) {
                              // A line is either index-linked or a sub-model,
                              // never both — the backend rejects the pair, so
                              // switching here clears the other side rather
                              // than leaving a contradiction to be discovered
                              // at save.
                              const id = name.slice('model:'.length);
                              const cand = nestable.find(n => n.cost_model_id === id);
                              next[i] = {
                                ...next[i], commodity_name: '', commodity_id: null,
                                component_type: 'model',
                                child_cost_model_id: id,
                                child_cost_model_name: cand ? cand.product_name : null,
                              };
                            } else {
                              const match = commodities.find(ci => ci.name === name);
                              next[i] = {
                                ...next[i], commodity_name: name,
                                commodity_id: match ? match.id : null,
                                component_type: name ? 'index' : 'fixed',
                                child_cost_model_id: null,
                                child_cost_model_name: null,
                              };
                            }
                            setComponents(next);
                          }}>
                          <option value="">None</option>
                          {commodities.map(ci => <option key={ci.id} value={ci.name}>{ci.name}</option>)}
                          {/* Scrum 27 — a component that IS another cost model.
                              Same control as the index picker, because from the
                              recipe's point of view it occupies the same slot:
                              the thing this line's weight is applied to. */}
                          {nestable.some(n => n.eligible) && (
                            <optgroup label="Nested cost model">
                              {nestable.filter(n => n.eligible).map(n => (
                                <option key={n.cost_model_id} value={`model:${n.cost_model_id}`}>
                                  {n.product_name}{n.supplier_name ? ` \u00b7 ${n.supplier_name}` : ''}{n.destination_country ? ` \u2192 ${n.destination_country}` : ''}
                                </option>
                              ))}
                            </optgroup>
                          )}
                        </select>
                        <NumberInput value={c.parts} allowNegative={false}
                          style={{ textAlign: 'right', padding: '7px 6px' }}
                          onChange={v => updateComp(i, 'parts', v ?? 0)} />
                        <span style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 11, textAlign: 'right', color: 'var(--muted)' }}>
                          {(compWeight(c) * 100).toFixed(1)}%
                        </span>
                        <span style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 11, textAlign: 'right' }}>
                          {money(compCost(c))}
                        </span>
                        <button className="ca-btn-danger" onClick={() => removeComp(i)} aria-label={`Remove cost line ${i + 1}`}>×</button>
                      </div>
                    ))}
                    <button className="ca-btn ca-btn-ghost ca-btn-sm" style={{ marginTop: 6, marginBottom: 12 }} onClick={addComp}>
                      + Add cost line
                    </button>
                    {components.length === 0 && (
                      <div style={{ fontSize: 12, color: 'var(--muted)', marginBottom: 8 }}>
                        Add at least one cost line to compute the should-cost.
                      </div>
                    )}
                  </>
                ) : (
                  <div style={{ marginBottom: 12 }}>
                    {/* Expression label row with Load Template dropdown */}
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                      <label className="ca-label" style={{ marginBottom: 0 }}>Expression</label>
                      <div style={{ position: 'relative' }} ref={templateDropdownRef}>
                        <button
                          className="ca-btn ca-btn-ghost ca-btn-sm"
                          style={{ fontSize: 10 }}
                          onClick={() => setShowTemplateDropdown(v => !v)}
                        >
                          Load catalog formula ▾
                        </button>
                        {showTemplateDropdown && (
                          <div style={{
                            position: 'absolute', right: 0, top: 'calc(100% + 4px)',
                            background: 'var(--surface)', border: '1px solid var(--border)',
                            borderRadius: 8, boxShadow: 'var(--shadow-popover)',
                            zIndex: 50, width: 380, maxWidth: '85vw', padding: 8,
                          }}>
                            <TemplatePicker templates={formulaTemplates} onPick={loadTemplateIntoModel} />
                          </div>
                        )}
                      </div>
                    </div>
                    <div style={{ fontSize: 11, color: 'var(--muted)', marginBottom: 6 }}>
                      The result is the should-cost, margin included. Square or round brackets.
                    </div>
                    <textarea
                      className="ca-input"
                      rows={3}
                      style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 12, width: '100%', resize: 'vertical', boxSizing: 'border-box' }}
                      placeholder="e.g. 0.92*[(0.75*ACN+1500)*(1-h)+h*AA/0.8]+FC"
                      value={advancedExpression}
                      onChange={e => setAdvancedExpression(e.target.value)}
                    />
                    <div style={{ display: 'flex', gap: 8, marginTop: 8, marginBottom: 14, alignItems: 'center' }}>
                      <button className="ca-btn ca-btn-ghost ca-btn-sm" onClick={detectVars}>
                        Detect variables
                      </button>
                      {advancedExpression.trim() && (
                        <button
                          className="ca-btn ca-btn-ghost ca-btn-sm"
                          style={{ fontSize: 10, color: 'var(--accent)' }}
                          onClick={() => setShowSaveTemplate(true)}
                        >
                          Save as formula
                        </button>
                      )}
                    </div>
                    {Object.keys(advancedVars).length > 0 && (
                      <div>
                        <div style={{ display: 'grid', gridTemplateColumns: '90px 90px 1fr 28px', gap: 8, marginBottom: 6 }}>
                          <span style={{ fontSize: 9, color: 'var(--muted)', textTransform: 'uppercase' }}>Variable</span>
                          <span style={{ fontSize: 9, color: 'var(--muted)', textTransform: 'uppercase' }}>Type</span>
                          <span style={{ fontSize: 9, color: 'var(--muted)', textTransform: 'uppercase' }}>Index / value</span>
                          <span></span>
                        </div>
                        {Object.entries(advancedVars).map(([name, def]) => (
                          <div key={name} style={{ display: 'grid', gridTemplateColumns: '90px 90px 1fr 28px', gap: 8, marginBottom: 6, alignItems: 'center' }}>
                            <span style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 12, fontWeight: 600 }}>{name}</span>
                            <select className="ca-select" value={def.type || 'fixed'} style={{ fontSize: 11, padding: '6px 8px' }}
                              onChange={e => updateAdvancedVar(name, 'type', e.target.value)}>
                              <option value="fixed">Fixed</option>
                              <option value="index">Index</option>
                            </select>
                            {def.type === 'index' ? (
                              <IndexCombo
                                value={def.commodity_id ?? null}
                                commodities={commodities}
                                onChange={id => updateAdvancedVar(name, 'commodity_id', id)}
                              />
                            ) : (
                              <NumberInput
                                style={{ padding: '6px 8px', fontFamily: "'JetBrains Mono', monospace", fontSize: 12 }}
                                value={def.value}
                                onChange={v => updateAdvancedVar(name, 'value', v)} />
                            )}
                            <button className="ca-btn-danger" onClick={() => removeAdvancedVar(name)}>x</button>
                          </div>
                        ))}
                      </div>
                    )}
                    {Object.keys(advancedVars).length === 0 && advancedExpression.trim() && (
                      <div style={{ fontSize: 11, color: 'var(--muted)' }}>
                        Detect variables reads the names in the expression.
                      </div>
                    )}
                  </div>
                )}
              </>
            ) : (
              <>
                <div className="cmb-3col">
                  <div>
                    <label className="ca-label">Total price ({sym}/unit)</label>
                    <div style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 13, padding: '7px 0' }}>{money(basePrice)}</div>
                  </div>
                  <div>
                    <label className="ca-label">Base period</label>
                    <div style={{ fontSize: 13, padding: '7px 0' }}>Q{baseQuarter}-{baseYear}</div>
                  </div>
                  <div>
                    <label className="ca-label">Pricing basis</label>
                    <div style={{ fontSize: 13, padding: '7px 0' }}>
                      {(versionIncoterm || incoterm) ? `${versionIncoterm || incoterm}${versionNamedPlace ? ' ' + versionNamedPlace : ''}` : '—'}
                    </div>
                  </div>
                </div>

                {formulaMode === 'advanced' ? (
                  <div>
                    <label className="ca-label">Expression</label>
                    <div style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 12, background: 'var(--bg)', borderRadius: 6, padding: '8px 10px', marginBottom: 12, whiteSpace: 'pre-wrap', wordBreak: 'break-all' }}>
                      {advancedExpression || '\u2014'}
                    </div>
                    {Object.keys(advancedVars).length > 0 && (
                      <>
                        <div style={{ display: 'grid', gridTemplateColumns: '90px 90px 1fr', gap: 8, marginBottom: 4 }}>
                          <span style={{ fontSize: 9, color: 'var(--muted)', textTransform: 'uppercase' }}>Variable</span>
                          <span style={{ fontSize: 9, color: 'var(--muted)', textTransform: 'uppercase' }}>Type</span>
                          <span style={{ fontSize: 9, color: 'var(--muted)', textTransform: 'uppercase' }}>Index / value</span>
                        </div>
                        {Object.entries(advancedVars).map(([name, def]) => {
                          const idxName = def.type === 'index'
                            ? (commodities.find(c => c.id === def.commodity_id)?.name || `ID ${def.commodity_id}`)
                            : null;
                          return (
                            <div key={name} style={{ display: 'grid', gridTemplateColumns: '90px 90px 1fr', gap: 8, marginBottom: 5, alignItems: 'center' }}>
                              <span style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 12, fontWeight: 600 }}>{name}</span>
                              <span style={{ fontSize: 11, color: 'var(--muted)' }}>{def.type === 'index' ? 'Index' : 'Fixed'}</span>
                              <span style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 11 }}>
                                {def.type === 'index' ? idxName : String(def.value)}
                              </span>
                            </div>
                          );
                        })}
                      </>
                    )}
                  </div>
                ) : (
                  <>
                    <div className="cmb-comp-view cmb-comp-head">
                      <span style={{ fontSize: 9, color: 'var(--muted)', textTransform: 'uppercase' }}>Cost line</span>
                      <span style={{ fontSize: 9, color: 'var(--muted)', textTransform: 'uppercase' }}>Index</span>
                      <span style={{ fontSize: 9, color: 'var(--muted)', textTransform: 'uppercase', textAlign: 'right' }}>Weight</span>
                      <span style={{ fontSize: 9, color: 'var(--muted)', textTransform: 'uppercase', textAlign: 'right' }}>Est. cost</span>
                    </div>
                    {components.map((c, i) => (
                      <div key={i} className="cmb-comp-view">
                        <span style={{ fontSize: 13 }}>{c.label}</span>
                        <span style={{ fontSize: 11, color: 'var(--muted)' }}>
                          {c.child_cost_model_id
                            ? `\u21b3 ${c.child_cost_model_name || 'nested cost model'}`
                            : (c.commodity_name || '\u2014')}
                        </span>
                        <span style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 11, textAlign: 'right', color: 'var(--muted)' }}>
                          {(compWeight(c) * 100).toFixed(1)}%
                        </span>
                        <span style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 11, textAlign: 'right' }}>
                          {money(compCost(c))}
                        </span>
                      </div>
                    ))}
                  </>
                )}
              </>
            )}

            {formulaMode === 'simple' && (
              <>
                <hr className="ca-sep" />
                <div className="ca-card-title" style={{ marginTop: 8 }}>Margin</div>
                {editing ? (
                  <div className="cmb-margin">
                    <div>
                      <label className="ca-label">Type</label>
                      <select className="ca-select" value={marginType} onChange={e => setMarginType(e.target.value)}>
                        <option value="pct">Percentage</option>
                        <option value="fixed">Fixed amount</option>
                      </select>
                    </div>
                    <div>
                      <label className="ca-label">{marginType === 'pct' ? 'Margin %' : `Fixed amount (${sym})`}</label>
                      <NumberInput value={marginValue} allowNegative={false}
                        onChange={v => setMarginValue(v ?? 0)} />
                    </div>
                    <div>
                      <label className="ca-label" style={{ fontSize: 9 }}>Weight</label>
                      <div style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 12, textAlign: 'right', padding: '7px 0', color: 'var(--muted)' }}>
                        {(marginWeight * 100).toFixed(1)}%
                      </div>
                    </div>
                    <div>
                      <label className="ca-label" style={{ fontSize: 9 }}>Est. cost</label>
                      <div style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 12, textAlign: 'right', padding: '7px 0' }}>
                        {money(marginCost)}
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="cmb-margin">
                    <div>
                      <label className="ca-label">Type</label>
                      <div style={{ fontSize: 13, padding: '7px 0' }}>{marginType === 'pct' ? 'Percentage' : 'Fixed amount'}</div>
                    </div>
                    <div>
                      <label className="ca-label">Value</label>
                      <div style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 13, padding: '7px 0' }}>
                        {marginType === 'pct' ? `${marginValue}%` : `${sym}${marginValue}`}
                      </div>
                    </div>
                    <div>
                      <label className="ca-label" style={{ fontSize: 9 }}>Weight</label>
                      <div style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 12, textAlign: 'right', padding: '7px 0', color: 'var(--muted)' }}>
                        {(marginWeight * 100).toFixed(1)}%
                      </div>
                    </div>
                    <div>
                      <label className="ca-label" style={{ fontSize: 9 }}>Est. cost</label>
                      <div style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 12, textAlign: 'right', padding: '7px 0' }}>
                        {money(marginCost)}
                      </div>
                    </div>
                  </div>
                )}
                {editing && componentPool < 0 && (
                  <div style={{ fontSize: 11, color: 'var(--accent2)', marginBottom: 8 }}>
                    Margin exceeds total price.
                  </div>
                )}
              </>
            )}

            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '10px 12px', background: 'var(--bg)', borderRadius: 8, marginTop: 8 }}>
              <span style={{ fontSize: 11, color: 'var(--muted)' }}>
                {formulaMode === 'advanced'
                  ? `Base price: ${money(basePrice)} · should-cost from the expression`
                  : `Cost lines: ${componentPool >= 0 ? money(componentPool) : '—'} + Margin: ${money(marginCost)}`}
              </span>
              <span style={{
                fontFamily: 'var(--font-display)', fontSize: 16, fontWeight: 700,
                color: isValid ? 'var(--accent)' : 'var(--accent2)'
              }}>
                {money(basePrice)}
              </span>
            </div>
          </div>
        </div>

        {/* RIGHT COLUMN: the price and its composition. On a phone it comes
            first (the chart before the tables). */}
        <div className="cmb-col cmb-right">
          {/* Product. "Family" means the taxonomy family everywhere else, so it
              is shown read-only here and the name is called a name. */}
          <div className="ca-card" style={{ marginBottom: 16 }}>
            <div className="ca-card-title">Product</div>
            {editing ? (
              <div className="cmb-2col">
                <div style={{ gridColumn: '1 / -1' }}>
                  <label className="ca-label">Product name</label>
                  <input className="ca-input" placeholder="e.g. Activated carbon, coal-based" value={productName}
                    onChange={e => setProductName(e.target.value)} />
                </div>
                <div>
                  <label className="ca-label">Product reference</label>
                  <input className="ca-input" placeholder="e.g. Mineral or Recycled" value={formula} onChange={e => setFormula(e.target.value)} />
                </div>
                <div>
                  <label className="ca-label">Unit</label>
                  <select className="ca-select" value={unit} onChange={e => setUnit(e.target.value)}>
                    {['kg', 't', 'lb'].map(u => <option key={u} value={u}>{u}</option>)}
                  </select>
                </div>
                {productSiblings.length > 0 && (
                  <div style={{ gridColumn: '1 / -1', fontSize: 11, color: 'var(--accent3)' }}>
                    Also used by {productSiblings.map(n => [n.supplier_name || 'no supplier', n.destination_country].filter(Boolean).join(' → ')).join(', ')}.
                    A new name, reference or unit applies there too.
                  </div>
                )}
              </div>
            ) : (
              <div className="cmb-2col">
                <div style={{ gridColumn: '1 / -1' }}>
                  <label className="ca-label">Product name</label>
                  <div style={{ fontSize: 13, padding: '7px 0', fontWeight: 600 }}>{productName || '\u2014'}</div>
                </div>
                {productFamily && (
                  <div style={{ gridColumn: '1 / -1' }}>
                    <label className="ca-label">Family</label>
                    <div style={{ fontSize: 13, padding: '7px 0' }}>{productFamily}</div>
                  </div>
                )}
                <div>
                  <label className="ca-label">Product reference</label>
                  <div style={{ fontSize: 13, padding: '7px 0' }}>{formula || '\u2014'}</div>
                </div>
                <div>
                  <label className="ca-label">Unit</label>
                  <div style={{ fontSize: 13, padding: '7px 0' }}>{unit}</div>
                </div>
              </div>
            )}
          </div>

          {/* Should-Cost result */}
          <div className="ca-result" style={{ marginBottom: 16 }}>
            <div className="ca-result-label">{costModelId ? `Base price · ${qLabel(baseYear, baseQuarter)}` : 'Starting price'}</div>
            <div className="ca-result-big">{money(basePrice)}</div>
            <div style={{ marginTop: 4, fontSize: 11, color: 'var(--muted)' }}>
              per {unit} · {region}
            </div>
            {liveSc?.should_cost != null && (
              <div style={{ marginTop: 6, fontSize: 12, color: 'var(--text-secondary)' }}>
                Live should-cost {liveSc.label}: <strong>{fmtPerUnit(liveSc.should_cost, currency, unit)}</strong>
              </div>
            )}
            {formulaMode === 'simple' ? (
              <>
                <hr className="ca-sep" />
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                  <div style={{ textAlign: 'center' }}>
                    <div style={{ fontFamily: 'var(--font-display)', fontSize: 20, fontWeight: 700, color: 'var(--accent3)' }}>
                      {componentPool >= 0 ? money(componentPool) : '\u2014'}
                    </div>
                    <div style={{ fontSize: 9, color: 'var(--muted)', textTransform: 'uppercase' }}>Indexed cost</div>
                  </div>
                  <div style={{ textAlign: 'center' }}>
                    <div style={{ fontFamily: 'var(--font-display)', fontSize: 20, fontWeight: 700, color: 'var(--accent2)' }}>
                      {money(marginCost)}
                    </div>
                    <div style={{ fontSize: 9, color: 'var(--muted)', textTransform: 'uppercase' }}>Margin</div>
                  </div>
                </div>
              </>
            ) : (
              <div style={{ marginTop: 10, fontSize: 11, color: 'var(--muted)', fontStyle: 'italic' }}>
                Should-cost computed from the expression.
              </div>
            )}
          </div>

          {/* Donut chart — simple mode only; advanced formulas have no component breakdown */}
          {formulaMode === 'simple' ? (
          <div className="ca-card">
            <div className="ca-card-title">Cost composition</div>
            <div className="cmb-donut">
              <div style={{ position: 'relative' }}>
                <DonutChart segments={donutSegs} size={150} />
                <div style={{
                  position: 'absolute', top: '50%', left: '50%',
                  transform: 'translate(-50%, -50%)', textAlign: 'center', pointerEvents: 'none'
                }}>
                  <div style={{ fontFamily: 'var(--font-display)', fontSize: 16, fontWeight: 700 }}>100%</div>
                  <div style={{ fontSize: 8, color: 'var(--muted)' }}>TOTAL</div>
                </div>
              </div>
              <div style={{ flex: '1 1 160px', minWidth: 0 }}>
                {donutSegs.map((s, i) => (
                  <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 5, fontSize: 11 }}>
                    <div style={{ width: 9, height: 9, borderRadius: 2, flexShrink: 0, background: s.color }} />
                    <span style={{ color: 'var(--muted)', flex: 1 }}>{s.label}</span>
                    <span style={{ color: 'var(--text)' }}>{(s.pct * 100).toFixed(1)}%</span>
                  </div>
                ))}
              </div>
            </div>
          </div>
          ) : (
          <div className="ca-card">
            <div className="ca-card-title">Cost composition</div>
            <div style={{ fontSize: 12, color: 'var(--muted)', padding: '4px 0' }}>
              No breakdown: the expression gives the should-cost directly.
            </div>
          </div>
          )}

          {costModelId && (
            <VersionHistory costModelId={costModelId} editing={editing} currency={currency} onLoadVersion={(v) => {
              setBasePrice(v.base_price);
              setBaseYear(v.base_year);
              setBaseQuarter(v.base_quarter);
              setMarginType(v.margin_type === 'pct' || v.margin_type === 'fixed' ? v.margin_type : 'pct');
              setMarginValue(v.margin_value ?? 20);
              setVersionIncoterm(v.incoterm || '');
              setVersionNamedPlace(v.named_place || '');
              setLandedCostAdjustments(v.landed_cost_adjustments || null);
              setComponents(v.components.map(c => ({
                label: c.label,
                commodity_name: c.commodity_name || '',
                commodity_id: c.commodity_id,
                parts: weightToParts(c.weight),
                component_type: c.component_type,
                depth: c.depth,
                via_template_id: c.via_template_id,
                line_region: c.line_region,
                is_proxy: c.is_proxy,
                child_cost_model_id: c.child_cost_model_id || null,
                child_cost_model_name: c.child_cost_model_name || null,
              })));
              const vtype = v.formula_type || 'simple';
              setFormulaMode(vtype);
              setAdvancedExpression(v.expression || '');
              setAdvancedVars(v.variables || {});
              setShowLandedCost(vtype === 'simple');
              setSourceCoverageId(v.source_coverage_id || null);
              setLinkMode(v.link_mode || null);
              setLinkedTemplateName(null);
            }} />
          )}
        </div>
      </div>
    </div>

    {showSaveTemplate && (
      <SaveTemplateModal
        expression={advancedExpression}
        variables={advancedVars}
        activeTeamId={activeTeamId}
        canEditPlatform={canEditPlatform}
        canEditTeam={canEditTeam}
        addToast={addToast}
        onClose={() => setShowSaveTemplate(false)}
        onSaved={(t) => {
          setFormulaTemplates(prev => [...prev, t]);
          setShowSaveTemplate(false);
        }}
      />
    )}
    </>
  );
}

// The catalogue is ~1,750 recipes: a scrolling list of all of them in a 300px
// popover could not be searched. Type a name, code, family or line; with no
// query the team's own recipes come first. Ranking as ProductFormModal's.
// Same list as a chemical's Recipe tab in the Library (GET /api/formulas/,
// which the tab reads narrowed to that chemical), so what the tab shows is
// what loads here; the footer leads there to browse by chemical.
const TEMPLATE_PICKER_MAX = 50;
function TemplatePicker({ templates, onPick }) {
  const [query, setQuery] = useState('');
  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    const hits = !q ? templates : templates.filter(t =>
      `${t.name} ${t.code || ''} ${t.family?.name || t.family_name || ''} ${t.product_line?.name || ''}`.toLowerCase().includes(q));
    const rank = (t) => (q && (t.code || '').toLowerCase() === q ? 0 : q && t.name.toLowerCase().startsWith(q) ? 1 : 2);
    return [...hits].sort((a, b) => (!!b.team_id - !!a.team_id) || rank(a) - rank(b) || a.name.localeCompare(b.name));
  }, [templates, query]);
  const shown = matches.slice(0, TEMPLATE_PICKER_MAX);
  const footer = templates.length === 0 ? 'No formulas available.'
    : matches.length === 0 ? 'No formula matches.'
      : matches.length > TEMPLATE_PICKER_MAX
        ? `First ${TEMPLATE_PICKER_MAX} of ${matches.length.toLocaleString('en-US')}. Type to narrow.`
        : null;
  return (
    <>
    <SearchList
      id="builder-template" label="Formulas" autoFocus
      placeholder="Search name, code, family or line…"
      query={query} onQuery={setQuery} items={shown} onPick={onPick} footer={footer}
      renderItem={(t) => (
        <>
          <span style={{ fontSize: 12, fontWeight: 600 }}>{t.name}</span>
          {t.code && (
            <span style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 9, color: 'var(--muted)', marginLeft: 6 }}>{t.code}</span>
          )}
          {t.team_id && <span className="ca-badge" style={{ marginLeft: 6, fontSize: 9 }}>Our team</span>}
          <span style={{ fontSize: 10, color: 'var(--muted)', display: 'block' }}>
            {[t.family?.name || t.family_name, t.product_line?.name].filter(Boolean).join(' › ') || t.description || ''}
          </span>
        </>
      )}
    />
    <div style={{ fontSize: 11, padding: '6px 4px 0', borderTop: '1px solid var(--border)', marginTop: 6 }}>
      <Link to="/intelligence/products" style={{ color: 'var(--accent)' }}>Browse formulas by product →</Link>
    </div>
    </>
  );
}

function SaveTemplateModal({ expression, variables, activeTeamId, canEditPlatform, canEditTeam, addToast, onClose, onSaved }) {
  const showScopeToggle = canEditPlatform && canEditTeam;
  const defaultScope = !canEditTeam && canEditPlatform ? 'platform' : 'team';
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [scope, setScope] = useState(defaultScope);
  const [saving, setSaving] = useState(false);

  const handleSave = async () => {
    if (!name.trim()) { addToast('Name is required', 'error'); return; }
    setSaving(true);
    try {
      const res = await api.post('/api/formulas/', {
        team_id: scope === 'platform' ? null : activeTeamId,
        name: name.trim(),
        description: description.trim() || null,
        expression,
        variables: Object.keys(variables).length > 0 ? normalizeVarMap(variables) : null,
      });
      addToast(scope === 'platform' ? 'Saved to the default formulas' : 'Saved as a team formula. It is listed first in Load catalog formula.', 'success');
      onSaved(res.data);
    } catch (e) {
      addToast(e?.response?.data?.detail || 'Save failed', 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div style={{
      position: 'fixed', inset: 0, background: 'var(--backdrop)',
      display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 200,
    }}>
      <div role="dialog" aria-modal="true" aria-label="Save as formula" style={{
        background: 'var(--surface)', borderRadius: 12, padding: 28,
        width: '100%', maxWidth: 440, boxShadow: 'var(--shadow-popover)',
        margin: '0 16px',
      }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 18 }}>
          <div style={{ fontSize: 13, fontWeight: 700 }}>Save as formula</div>
          <button onClick={onClose} aria-label="Close" style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: 16, color: 'var(--muted)' }}>✕</button>
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div>
            <label className="ca-label">Name *</label>
            <input className="ca-input" value={name} onChange={e => setName(e.target.value)} placeholder="Formula name" autoFocus />
          </div>
          <div>
            <label className="ca-label">Description</label>
            <input className="ca-input" value={description} onChange={e => setDescription(e.target.value)} placeholder="Optional" />
          </div>
          {showScopeToggle && (
            <div>
              <label className="ca-label">Scope</label>
              <div style={{ display: 'flex', gap: 8 }}>
                {['team', 'platform'].map(s => (
                  <button key={s} onClick={() => setScope(s)} style={{
                    padding: '5px 12px', borderRadius: 6, fontSize: 12, cursor: 'pointer',
                    border: `1px solid ${scope === s ? 'var(--accent)' : 'var(--border)'}`,
                    background: scope === s ? 'var(--accent-fill, var(--accent))' : 'transparent',
                    color: scope === s ? 'var(--on-accent)' : 'var(--text)',
                    fontWeight: scope === s ? 600 : 400,
                  }}>
                    {s === 'platform' ? 'Default (all teams)' : 'Team only'}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 20 }}>
          <button className="ca-btn ca-btn-ghost ca-btn-sm" onClick={onClose} disabled={saving}>Cancel</button>
          <button className="ca-btn ca-btn-primary ca-btn-sm" onClick={handleSave} disabled={saving}>
            {saving ? 'Saving…' : 'Save'}
          </button>
        </div>
      </div>
    </div>
  );
}

function VersionHistory({ costModelId, editing, currency, onLoadVersion }) {
  const sym = curSym(currency);
  const [versions, setVersions] = useState([]);
  const [open, setOpen] = useState(false);
  const confirm = useConfirm();
  const showAlert = useAlert();

  const fetchVersions = () => {
    api.get(`/api/cost-models/${costModelId}/versions`)
      .then(({ data }) => setVersions(data))
      .catch(console.error);
  };

  useEffect(fetchVersions, [costModelId]);

  const deleteVersion = async (v) => {
    const ok = await confirm({
      title: `Delete formula for Q${v.base_quarter}-${v.base_year}?`,
      confirmLabel: 'Delete',
      danger: true,
    });
    if (!ok) return;
    api.delete(`/api/cost-models/${costModelId}/versions/${v.id}`)
      .then(fetchVersions)
      .catch(err => showAlert({ title: 'Error', message: formatApiError(err) }));
  };

  if (versions.length === 0) return null;

  return (
    <div style={{ marginTop: 16 }}>
      <button
        className="ca-btn ca-btn-ghost"
        style={{ width: '100%', display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '8px 12px' }}
        onClick={() => setOpen(!open)}
      >
        <span style={{ fontSize: 12, fontWeight: 600 }}>Version history ({versions.length})</span>
        <span style={{ fontSize: 10, transition: 'transform .15s', transform: open ? 'rotate(180deg)' : 'rotate(0)' }}>{'\u25BC'}</span>
      </button>
      {open && (
        <div style={{ border: '1px solid var(--border)', borderTop: 'none', borderRadius: '0 0 8px 8px', maxHeight: 220, overflowY: 'auto' }}>
          <table className="ca-table" style={{ margin: 0 }}>
            <thead>
              <tr>
                <th>Quarter</th>
                <th>Base price</th>
                <th>Margin</th>
                <th>Last updated</th>
                {editing && <th className="center" style={{ width: 90 }}>Actions</th>}
              </tr>
            </thead>
            <tbody>
              {versions.map(v => (
                <tr key={v.id}>
                  <td>Q{v.base_quarter}-{v.base_year}</td>
                  <td>{fmtMoney(v.base_price, currency)}</td>
                  <td>{v.margin_type === 'pct' ? `${v.margin_value}%` : v.margin_type === 'fixed' ? `${sym}${v.margin_value}` : 'Unknown'}</td>
                  <td style={{ fontSize: 11, color: 'var(--muted)' }}>{new Date(v.updated_at || v.created_at).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })}</td>
                  {editing && (
                    <td className="center">
                      <div style={{ display: 'flex', gap: 4, justifyContent: 'center' }}>
                        <button
                          className="ca-btn ca-btn-ghost ca-btn-sm"
                          onClick={() => onLoadVersion(v)}
                          title="Load into editor"
                        >Load</button>
                        <button
                          className="ca-btn ca-btn-ghost ca-btn-sm"
                          style={{ color: 'var(--accent2)' }}
                          onClick={() => deleteVersion(v)}
                          disabled={versions.length <= 1}
                          title={versions.length <= 1 ? 'The only version cannot be deleted' : 'Delete version'}
                        >Delete</button>
                      </div>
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
