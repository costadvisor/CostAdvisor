/* J3 guided start — "I need to understand a market": which chemical, which
 * region, then its catalogue page. No team needed and nothing is written
 * except the person's own default region (prefs.home.region) and the
 * chemical they looked up (prefs.home.lastChemical, read by the first-week
 * checklist so its buttons open that chemical). */
import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import api from '../../../api';
import { JOURNEYS } from '../../../journeys/registry';
import { useStartProgress } from '../../../components/journeys/startProgress';
import StartShell from './StartShell';
import TypeAhead from './TypeAhead';
import SampleLine from './SampleLine';

export const REGIONS = [
  { code: 'EU', name: 'Europe' },
  { code: 'NA', name: 'North America' },
  { code: 'CN', name: 'China' },
  { code: 'IN', name: 'India' },
  { code: 'APAC', name: 'Asia Pacific' },
  { code: 'MEA', name: 'Middle East & Africa' },
];

export async function searchCatalogue(q) {
  const { data } = await api.get('/api/intel/products', { params: { q, limit: 8 } });
  return data?.items || [];
}

export function catalogueItemView(it) {
  return {
    key: it.pid,
    name: it.name,
    sub: [it.family?.name, it.subfamily?.name].filter(Boolean).join(' · '),
    side: (
      <span style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
        {it.status?.label && <span className={`jo-pill ${it.status.tone === 'green' ? 'green' : it.status.tone === 'amber' ? 'amber' : ''}`}>{it.status.label}</span>}
        {it.region_count ? <span>{it.region_count} region{it.region_count === 1 ? '' : 's'}</span> : null}
      </span>
    ),
  };
}

export default function MarketStart({ layout, step, setStep, params, syncUrl, onFinished }) {
  const j = JOURNEYS.buy_new;
  const navigate = useNavigate();
  const { finish, prefs } = useStartProgress();
  const [pid, setPid] = useState(params.get('pid') || '');
  const [chem, setChem] = useState(null);
  const [region, setRegion] = useState(params.get('region') || prefs.home?.region || 'EU');
  const [busy, setBusy] = useState(false);

  // A pid from the URL (or a back step) needs its card for name and regions.
  useEffect(() => {
    if (!pid || chem?.pid === pid) return undefined;
    let alive = true;
    api.get(`/api/intel/products/${encodeURIComponent(pid)}`)
      .then(({ data }) => { if (alive && data?.pid) setChem(data); })
      .catch(() => {});
    return () => { alive = false; };
  }, [pid]); // eslint-disable-line react-hooks/exhaustive-deps

  const pick = (it) => { setChem(it); setPid(it.pid); syncUrl({ pid: it.pid }); };
  const priced = new Set(chem?.regions || []);
  const regionName = REGIONS.find((r) => r.code === region)?.name || region;

  const open = async () => {
    setBusy(true);
    // It lands on "what drives its cost": the checklist's 'drivers' step too.
    await finish('buy_new', { steps: ['start', 'drivers'], home: { region, lastChemical: { pid, name: chem?.name || pid } } });
    setBusy(false);
    const to = `/intelligence/products/${encodeURIComponent(pid)}?region=${region}`;
    if (onFinished) onFinished(to); else navigate(to);
  };

  const steps = [
    {
      key: 'chemical',
      rail: 'Product',
      railSub: chem ? chem.name : 'Library search',
      title: 'Product',
      why: 'Search by name, CAS number or formula. Each product page shows its cost drivers, cost index outlook and producers.',
      body: chem ? (
        <div className="jo-picked-card">
          <span className="jo-ta-main">
            <span className="jo-picked-name">{chem.name}</span>
            <span className="jo-ta-sub">{[chem.family?.name, chem.subfamily?.name].filter(Boolean).join(' · ')}</span>
          </span>
          {chem.status?.label && <span className={`jo-pill ${chem.status.tone === 'green' ? 'green' : chem.status.tone === 'amber' ? 'amber' : ''}`}>{chem.status.label}</span>}
          <button type="button" className="ca-btn ca-btn-ghost ca-btn-sm" onClick={() => { setChem(null); setPid(''); syncUrl({ pid: null }); }}>Change</button>
        </div>
      ) : (
        <>
          <TypeAhead id="jo-chem" autoFocus={layout === 'stepper'} placeholder="e.g. ferric chloride, caustic soda, PAM…"
            search={searchCatalogue} itemView={catalogueItemView} onPick={pick}
            emptyText="No product found. Try a shorter term or the common name." />
          <p className="jo-hint"><Link to="/intelligence/products">Browse by family</Link></p>
        </>
      ),
      canNext: !!pid,
      nextLabel: 'Next: region',
      onNext: () => setStep(1),
    },
    {
      key: 'region',
      rail: 'Region',
      railSub: regionName,
      title: 'Purchasing region',
      why: 'Default region for the cost index and producers. Each page can switch region.',
      body: (
        <div className="jo-region-grid" role="radiogroup" aria-label="Region">
          {REGIONS.map((r) => {
            const has = !chem || priced.has(r.code);
            return (
              <button key={r.code} type="button" role="radio" aria-checked={region === r.code}
                className={`jo-region ${region === r.code ? 'on' : ''} ${has ? '' : 'off'}`}
                onClick={() => { setRegion(r.code); syncUrl({ region: r.code }); }}>
                <span className="jo-region-name">{r.name}</span>
                <span className="jo-region-sub">{chem ? (has ? 'Cost index available' : 'No formula in this region') : r.code}</span>
              </button>
            );
          })}
        </div>
      ),
      canNext: !!pid,
      nextLabel: `Open ${chem?.name || 'product'}`,
      onNext: open,
    },
  ];

  return (
    <StartShell journey={j} steps={steps} step={step} setStep={setStep} layout={layout} busy={busy}
      endLabel="cost drivers"
      footer={<SampleLine journeyKey="buy_new" pid={pid || undefined} region={region}
        text="Sample company: team prices beside the market" />} />
  );
}
