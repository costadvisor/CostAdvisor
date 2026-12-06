/* J2 guided start — "I own a category": which categories are yours, then the
 * first one's "where we stand". The categories offered are the playbooks the
 * team's products fall into (GET /api/strategy/categories: adopted + the
 * suggestions from the portfolio). Picking one adopts it if needed
 * (POST …/adopt) and makes the person its owner (PUT …/categories/{slug}),
 * but never takes a category a colleague already owns.
 *
 * A team with no products yet has nothing to suggest, so the person finds
 * their category from a chemical they buy instead: the catalogue type-ahead,
 * then that chemical's card (GET /api/intel/products/{pid}) names the
 * playbook it falls into, and the same adopt + owner calls make it theirs. */
import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import api, { formatApiError } from '../../../api';
import { useAuth } from '../../../AuthContext';
import { JOURNEYS } from '../../../journeys/registry';
import { useStartProgress } from '../../../components/journeys/startProgress';
import NoTeamChoice from '../../../components/journeys/NoTeamChoice';
import { moneyShort } from '../../../components/category/jcat';
import StartShell from './StartShell';
import SampleLine from './SampleLine';
import TypeAhead from './TypeAhead';
import { searchCatalogue, catalogueItemView } from './MarketStart';

const MAX = 3;

/* The category journey's own short money (€2.35M), so this card reads the
 * same number as the J2 home and the category page. */
export function money(v, currency = 'EUR') {
  return moneyShort(v, currency);
}

export default function CategoryStart({ layout, step, setStep, onFinished }) {
  const j = JOURNEYS.strategic_view;
  const navigate = useNavigate();
  const { user, activeTeamId, teams } = useAuth();
  const { finish } = useStartProgress();
  const team = teams.find((t) => t.id === activeTeamId);
  const [data, setData] = useState(null);
  const [rights, setRights] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [picked, setPicked] = useState([]);
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  // No products yet: the category found from a chemical the person buys.
  const [chem, setChem] = useState(null); // { pid, name, playbooks: [{slug, name}] } | { pid, name, loading }
  const [foundSlug, setFoundSlug] = useState(null);

  useEffect(() => {
    if (!activeTeamId) return undefined;
    let alive = true;
    setData(null); setLoadError(null);
    Promise.all([
      api.get('/api/strategy/categories', { params: { team_id: activeTeamId } }),
      api.get(`/api/teams/${activeTeamId}/onboarding-status`).catch(() => ({ data: {} })),
    ]).then(([cats, st]) => {
      if (!alive) return;
      setData(cats.data);
      setRights(st.data?.rights || null);
      // Categories already mine start ticked.
      setPicked((cats.data?.adopted || []).filter((c) => c.owner?.id === user?.id).map((c) => c.playbook_slug).slice(0, MAX));
    }).catch((e) => { if (alive) setLoadError(formatApiError(e)); });
    return () => { alive = false; };
  }, [activeTeamId, user?.id]);

  const rows = useMemo(() => {
    if (!data) return [];
    const all = [...(data.adopted || []), ...(data.suggested || [])];
    const term = q.trim().toLowerCase();
    return all
      .filter((c) => !term || `${c.name} ${c.family || ''}`.toLowerCase().includes(term))
      .sort((a, b) => (b.annual_spend || 0) - (a.annual_spend || 0));
  }, [data, q]);
  const mine = rows.filter((c) => c.owner?.id === user?.id);
  const free = rows.filter((c) => !c.owner);
  const taken = rows.filter((c) => c.owner && c.owner.id !== user?.id);
  const canOwn = rights ? rights.own_categories : true;

  const pickChem = async (it) => {
    setChem({ pid: it.pid, name: it.name, loading: true }); setFoundSlug(null); setError(null);
    try {
      const { data: d } = await api.get(`/api/intel/products/${encodeURIComponent(it.pid)}`);
      const seen = new Set();
      const playbooks = [d.playbook, ...(d.playbooks || [])]
        .filter((pb) => pb?.slug && !seen.has(pb.slug) && seen.add(pb.slug))
        .map((pb) => ({ slug: pb.slug, name: pb.name }));
      setChem({ pid: d.pid || it.pid, name: d.name || it.name, playbooks });
      setFoundSlug(playbooks[0]?.slug || null);
    } catch (e) {
      setChem(null);
      setError(`Could not open ${it.name}: ${formatApiError(e)}`);
    }
  };
  const found = chem?.playbooks?.find((pb) => pb.slug === foundSlug) || null;

  // Adopt the found category and take it, unless a colleague already owns it.
  const makeFoundMine = async () => {
    if (!found) return;
    setBusy(true); setError(null);
    try {
      const params = { params: { team_id: activeTeamId } };
      const { data: ad } = await api.post(`/api/strategy/categories/${found.slug}/adopt`, null, params);
      const owner = ad?.category?.owner;
      if (!owner) await api.put(`/api/strategy/categories/${found.slug}`, { owner_user_id: user.id }, params);
      await finish('strategic_view');
      const to = `/strategy/${found.slug}?tab=spend`;
      if (onFinished) onFinished(to); else navigate(to);
    } catch (e) {
      setError(`Could not assign ${found.name}: ${formatApiError(e)}`);
    } finally { setBusy(false); }
  };

  const toggle = (slug) => setPicked((cur) => (cur.includes(slug)
    ? cur.filter((s) => s !== slug)
    : cur.length >= MAX ? cur : [...cur, slug]));

  const makeMine = async () => {
    setBusy(true); setError(null);
    try {
      const bySlug = Object.fromEntries([...(data.adopted || []), ...(data.suggested || [])].map((c) => [c.playbook_slug, c]));
      for (const slug of picked) {
        const c = bySlug[slug];
        if (!c?.adopted) await api.post(`/api/strategy/categories/${slug}/adopt`, null, { params: { team_id: activeTeamId } });
        if (!c?.owner) await api.put(`/api/strategy/categories/${slug}`, { owner_user_id: user.id }, { params: { team_id: activeTeamId } });
      }
      await finish('strategic_view');
      const to = `/strategy/${picked[0]}?tab=spend`;
      if (onFinished) onFinished(to); else navigate(to);
    } catch (e) {
      setError(`Could not assign the categories: ${formatApiError(e)}`);
    } finally { setBusy(false); }
  };

  const card = (c, { disabled = false } = {}) => {
    const on = picked.includes(c.playbook_slug);
    const full = !on && picked.length >= MAX;
    return (
      <button key={c.playbook_slug} type="button" role="checkbox" aria-checked={on}
        className={`jo-pick ${on ? 'on' : ''} ${disabled ? 'taken' : ''}`}
        disabled={disabled || (full && !on) || !canOwn} onClick={() => toggle(c.playbook_slug)}
        title={full ? `Pick up to ${MAX}; untick one to swap` : undefined}>
        <span className="jo-pick-tick" aria-hidden>{on ? '✓' : ''}</span>
        <span className="jo-pick-name">{c.name}</span>
        <span className="jo-pick-big">{money(c.annual_spend, c.currency || data.currency)}<small style={{ font: '500 10.5px JetBrains Mono, monospace', color: 'var(--muted)' }}> spend</small></span>
        <span className="jo-pick-meta">
          {c.family || 'Category'} · {c.products?.length || 0} product{c.products?.length === 1 ? '' : 's'}
          {c.owner ? ` · ${c.owner.id === user?.id ? 'owned by you' : `owned by ${c.owner.name}`}` : c.adopted ? ' · started, no owner' : ' · not started'}
        </span>
      </button>
    );
  };

  let body;
  if (!activeTeamId) {
    body = <NoTeamChoice journeyKey="strategic_view" compact />;
  } else if (loadError) {
    body = <div className="jo-error">Could not load the team's categories: {loadError}</div>;
  } else if (!data) {
    body = <div className="jo-hint">Loading categories…</div>;
  } else if (!rows.length && !q) {
    body = (
      <>
        <div className="jo-note">
          <b>No categories yet.</b> Categories come from the team’s products, and {team?.name || 'this team'} has none yet.
          Select a product to find its category.
        </div>
        {!canOwn && (
          <div className="jo-note warn" style={{ marginTop: 12 }}>
            Role in {team?.name}: view only. Owners and admins assign category owners.
          </div>
        )}
        <div className="jo-group-title">Find the category from a product</div>
        {chem ? (
          <>
            <div className="jo-picked-card">
              <span className="jo-ta-main">
                <span className="jo-picked-name">{chem.name}</span>
                <span className="jo-ta-sub">
                  {chem.loading ? 'Finding category…'
                    : found ? `Category: ${found.name}`
                      : 'No category playbook'}
                </span>
              </span>
              <button type="button" className="ca-btn ca-btn-ghost ca-btn-sm" disabled={busy}
                onClick={() => { setChem(null); setFoundSlug(null); setError(null); }}>Change</button>
            </div>
            {!chem.loading && chem.playbooks.length > 1 && (
              <>
                <div className="jo-hint" style={{ margin: '12px 0 6px' }}>{chem.name} is in {chem.playbooks.length} categories. Select one.</div>
                <div className="jo-chips" role="radiogroup" aria-label="Category">
                  {chem.playbooks.map((pb) => (
                    <button key={pb.slug} type="button" role="radio" aria-checked={pb.slug === foundSlug}
                      className={`jo-chip ${pb.slug === foundSlug ? 'on' : ''}`} onClick={() => setFoundSlug(pb.slug)}>{pb.name}</button>
                  ))}
                </div>
              </>
            )}
            {!chem.loading && found && (
              <p className="jo-hint">
                You become owner of {found.name} in {team?.name || 'this team'}. Spend appears as products and prices are added.
              </p>
            )}
            {!chem.loading && !chem.playbooks.length && (
              <p className="jo-hint">{chem.name} has no category playbook. Try another product in the same category.</p>
            )}
          </>
        ) : (
          <TypeAhead id="jo-cat-chem" autoFocus={layout === 'stepper'} placeholder="e.g. ferric chloride, caustic soda, PAM…"
            search={searchCatalogue} itemView={catalogueItemView} onPick={pickChem}
            emptyText="No product found. Try the common name or a shorter term." />
        )}
      </>
    );
  } else {
    body = (
      <>
        {!canOwn && (
          <div className="jo-note warn" style={{ marginBottom: 14 }}>
            Role in {team?.name}: view only. Owners and admins assign category owners.
          </div>
        )}
        {rows.length > 6 && (
          <input className="ca-input" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filter categories…" aria-label="Filter categories" style={{ maxWidth: 320, marginBottom: 6 }} />
        )}
        {mine.length > 0 && <><div className="jo-group-title">Owned by you</div><div className="jo-pick-list">{mine.map((c) => card(c))}</div></>}
        {free.length > 0 && <><div className="jo-group-title">From {team?.name || 'the team'}’s products · largest spend first</div><div className="jo-pick-list">{free.map((c) => card(c))}</div></>}
        {taken.length > 0 && <><div className="jo-group-title">Owned by colleagues</div><div className="jo-pick-list">{taken.map((c) => card(c, { disabled: true }))}</div></>}
        {q && !rows.length && <div className="jo-hint">No category matches “{q}”.</div>}
        <p className="jo-hint">Select up to {MAX}. Categories owned by colleagues stay with them.</p>
      </>
    );
  }

  const first = rows.find((c) => c.playbook_slug === picked[0]);
  const nothingToPick = !!(activeTeamId && data && !data.adopted?.length && !data.suggested?.length);
  const steps = [nothingToPick ? {
    key: 'categories',
    rail: 'Categories',
    railSub: found ? found.name : 'From a product',
    title: 'Category ownership',
    why: 'A category groups products bought the same way, such as coagulants. Each has a playbook of opportunities, sized on the team’s spend.',
    body,
    canNext: !!found && canOwn,
    nextLabel: found ? `Take ownership of ${found.name}` : 'Take ownership',
    onNext: makeFoundMine,
  } : {
    key: 'categories',
    rail: 'Categories',
    railSub: picked.length ? `${picked.length} selected` : 'From the team’s products',
    title: 'Category ownership',
    why: 'A category groups products bought the same way, such as coagulants. Each has a playbook of opportunities, sized on the team’s spend.',
    body,
    canNext: picked.length > 0 && canOwn,
    nextLabel: picked.length && picked.every((s) => mine.some((c) => c.playbook_slug === s))
      ? `Continue to ${first?.name || 'the category'}`
      : picked.length > 1 ? `Take ownership of ${picked.length} categories` : first ? `Take ownership of ${first.name}` : 'Take ownership',
    onNext: activeTeamId && data ? makeMine : null,
    aside: !canOwn && rows[0] ? <Link className="ca-btn ca-btn-ghost" to={`/strategy/${rows[0].playbook_slug}`}>Open {rows[0].name}</Link> : null,
  }];

  return (
    <StartShell journey={j} steps={steps} step={Math.min(step, 0)} setStep={setStep} layout={layout} busy={busy} error={error}
      endLabel="Spend Analysis of the category"
      footer={activeTeamId ? <SampleLine journeyKey="strategic_view" text="Sample company: a category plan in progress" /> : null} />
  );
}
