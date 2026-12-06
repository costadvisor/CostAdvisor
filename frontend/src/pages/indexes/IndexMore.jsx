/* The index analysis: volatility, seasonality and the Library's dossier
 * notes on it, in plain words. Used on the index page (/indexes/:id) and in
 * the Index Library popup; it replaces components/IndexIntelPanel (fix round,
 * R4), with the same three reads and the same rules:
 *
 *  - the season note and its twelve monthly factors come from ONE response
 *    (GET /api/seasonality/series/:id), so the words and the bars agree;
 *  - a swing percentile says what it is compared with (how many indexes, and
 *    when that comparison was measured);
 *  - no producer share is shown (house rule 6), and the API serves none;
 *  - a missing profile is a reason, not a flat line: "not enough history to
 *    tell" is a different answer from "no season".
 *
 * Library text (drivers, chain, notes, negotiation points) is rendered as
 * stored. Only stray line-break codes are cleaned, and stored values such as a
 * producer's role are given words. Field names, method names and calibration
 * ids stay out of the page. */
import { useEffect, useState } from 'react';
import api from '../../api';
import { MONTHS, MONTH_INITIALS, date as fmtDate, ordinal } from '../../utils/format';

/* Stored line breaks arrive as a literal backslash-n in some Library labels. */
const clean = (t) => (t == null ? '' : String(t)
  .replace(/\/\s*(?:\\n|\n)\s*/g, '/') // a break after a slash joins the two words: "A/\nB" reads "A/B"
  .replace(/\\n|\n/g, ' ')
  .replace(/\s{2,}/g, ' ')
  .trim());

const ROLE_WORDS = { price_setter: 'Sets the price', producer: 'Producer' };
const roleWords = (r) => ROLE_WORDS[r] || clean(r).replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());

const SPLIT_WORDS = { demand: 'Demand split', supply: 'Supply split' };
const splitWords = (k) => SPLIT_WORDS[k] || clean(k).replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());

const TIER_WORDS = { low: 'Low seasonality', modest: 'Moderate seasonality', meaningful: 'Strong seasonality' };

/* A note whose label is only the Library's stage marker (a word and a number) is
 * its working label, not a note for a buyer. */
const isWorkingLabel = (label) => /^pass\s*\d+$/i.test(clean(label));

function reasonOf(err) {
  const d = err?.response?.data?.detail;
  return typeof d === 'string' ? d : null;
}

/* ── How much it swings ──────────────────────────────────────────────────── */

function SwingCard({ commodityId }) {
  const [state, setState] = useState({ loading: true, vol: null });

  useEffect(() => {
    if (!commodityId) return undefined;
    let cancelled = false;
    setState({ loading: true, vol: null });
    api.get(`/api/dossiers/series/${commodityId}/volatility`)
      .then(({ data }) => { if (!cancelled) setState({ loading: false, vol: data }); })
      .catch(() => { if (!cancelled) setState({ loading: false, vol: null }); });
    return () => { cancelled = true; };
  }, [commodityId]);

  const { loading, vol } = state;
  if (loading || !vol) return null;
  const pct = vol.percentile;
  const measured = pct !== null && pct !== undefined;
  const tone = pct >= 70 ? 'is-high' : pct >= 40 ? 'is-mid' : 'is-low';

  return (
    <section className="ca-card idxm-card" aria-labelledby="idxm-swing-h">
      <h3 id="idxm-swing-h" className="ca-card-title idxm-title">Volatility</h3>
      {!measured ? (
        /* "Not measurable" is not "calm": say which one this is. */
        <p className="idxm-text">
          {/fewer than/i.test(vol.reason || '')
            ? 'Not enough monthly history to measure volatility (not the same as low volatility).'
            : 'Not measured yet.'}
        </p>
      ) : (
        <>
          <p className="idxm-lead">
            <b className="ca-num">{ordinal(pct)}</b> percentile: more volatile than {pct}% of the
            {vol.n_series ? ` ${vol.n_series}` : ''} indexes in the Library.
          </p>
          <div className={`idxm-meter ${tone}`} aria-hidden><span style={{ width: `${pct}%` }} /></div>
          {vol.method === 'mom_pct_stdev' && vol.dispersion != null && (
            <p className="idxm-text">
              Typical month-to-month move: <span className="ca-num">±{vol.dispersion.toFixed(1)}%</span>.
            </p>
          )}
          {/* The comparison behind the percentile, in words; its id stays in the tooltip. */}
          <p className="idxm-note" title={vol.calibration_id ? `Comparison ${String(vol.calibration_id).slice(0, 8)}` : undefined}>
            Compared with {vol.n_series ? `${vol.n_series} indexes` : 'the Library'}
            {vol.calibration_computed_at ? `, measured ${fmtDate(vol.calibration_computed_at)}` : ''}.
          </p>
        </>
      )}
    </section>
  );
}

/* ── Its season ──────────────────────────────────────────────────────────── */

function SeasonBars({ factors, peak, trough }) {
  // Deviation from 100 both ways off a shared centre line, so a 3-point month
  // and a 30-point month are not drawn the same height.
  const max = Math.max(6, ...factors.map((f) => Math.abs(f - 100)));
  return (
    <div className="idxm-season" role="img"
      aria-label={`Seasonal pattern by month: highest in ${MONTHS[peak - 1]}, lowest in ${MONTHS[trough - 1]}`}>
      {factors.map((f, i) => {
        const dev = f - 100;
        const frac = Math.abs(dev) / max;
        const kind = i + 1 === peak ? 'is-peak' : i + 1 === trough ? 'is-trough' : '';
        return (
          <div key={MONTHS[i]} className={`idxm-season-col ${kind}`}
            title={`${MONTHS[i]}: ${dev >= 0 ? '+' : '−'}${Math.abs(dev).toFixed(1)} points against the yearly average`}>
            <div className="idxm-season-up">{dev > 0 && <span style={{ height: `${frac * 100}%` }} />}</div>
            <div className="idxm-season-mid" />
            <div className="idxm-season-down">{dev < 0 && <span style={{ height: `${frac * 100}%` }} />}</div>
            <span className="idxm-season-m">{MONTH_INITIALS[i]}</span>
          </div>
        );
      })}
    </div>
  );
}

function SeasonCard({ commodityId, region }) {
  const [state, setState] = useState({ loading: true });

  useEffect(() => {
    if (!commodityId) return undefined;
    let cancelled = false;
    setState({ loading: true });
    api.get(`/api/seasonality/series/${commodityId}`, { params: region ? { region } : {} })
      .then(({ data }) => { if (!cancelled) setState({ loading: false, profile: data }); })
      .catch((err) => { if (!cancelled) setState({ loading: false, reason: reasonOf(err) }); });
    return () => { cancelled = true; };
  }, [commodityId, region]);

  const { loading, profile, reason } = state;
  return (
    <section className="ca-card idxm-card" aria-labelledby="idxm-season-h">
      <h3 id="idxm-season-h" className="ca-card-title idxm-title">
        Seasonality
        {profile && (
          <span className={`idxm-chip is-${profile.tier}`}>
            {TIER_WORDS[profile.tier] || 'Seasonality'} · {profile.spread.toFixed(1)} points high to low
          </span>
        )}
      </h3>
      {loading && <p className="idxm-text">Loading…</p>}
      {!loading && !profile && (
        <p className="idxm-text">
          {/at least/i.test(reason || '')
            ? 'Not enough monthly history to measure seasonality.'
            : 'No seasonal pattern on record for this index.'}
        </p>
      )}
      {profile && (
        <>
          {/* The note is written server-side from these same twelve numbers. */}
          <p className="idxm-text">{clean(profile.note).replace(/\s*\([^)]*method\)/i, '')}</p>
          <SeasonBars factors={profile.factors} peak={profile.peak_month} trough={profile.trough_month} />
          <p className="idxm-note">
            From {profile.window_months} months of history{profile.region ? `, ${profile.region}` : ''}.
          </p>
        </>
      )}
    </section>
  );
}

/* ── The Library's notes ─────────────────────────────────────────────────── */

function Drivers({ drivers }) {
  if (!drivers.length) return null;
  return (
    <div className="idxm-block">
      <h4 className="idxm-h4">Drivers</h4>
      <div className="ca-scroll-x ca-scroll-x--full">
        <table className="ca-table idxm-table">
          <thead>
            <tr>
              <th scope="col">Driver</th>
              <th scope="col" className="right" title="Correlation: 1 moves together, 0 unrelated, −1 opposite">Moves with it</th>
              <th scope="col">Delay</th>
              <th scope="col">Strength</th>
            </tr>
          </thead>
          <tbody>
            {drivers.map((d, i) => (
              // eslint-disable-next-line react/no-array-index-key
              <tr key={i}>
                <td>{clean(d.provider || d.category) || '—'}</td>
                <td className="right ca-num">
                  {d.correlation === null || d.correlation === undefined ? '—' : d.correlation.toFixed(2)}
                </td>
                {/* The stored wording is the answer; an unparsed delay must not read as "immediate". */}
                <td className={d.lag_raw ? '' : 'idxm-muted'}>{clean(d.lag_raw) || 'not stated'}</td>
                <td>
                  {clean(d.signal_raw) || '—'}
                  {d.move_raw && <span className="idxm-muted"> · {clean(d.move_raw)}</span>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function Chain({ chain }) {
  if (!chain.length) return null;
  return (
    <div className="idxm-block">
      <h4 className="idxm-h4">Price transmission</h4>
      <ol className="idxm-chain">
        {chain.map((n, i) => (
          // eslint-disable-next-line react/no-array-index-key
          <li key={i}>
            <span className="idxm-chain-step" title={n.detail ? clean(n.detail) : undefined}>{clean(n.label)}</span>
            {i < chain.length - 1 && <span className="idxm-chain-arrow" aria-hidden>→</span>}
          </li>
        ))}
      </ol>
    </div>
  );
}

function Splits({ splits }) {
  if (!splits.length) return null;
  const groups = {};
  splits.forEach((s) => { (groups[s.split_type] ||= []).push(s); });
  return (
    <div className="idxm-block idxm-splits">
      {Object.entries(groups).map(([kind, rows]) => (
        <div key={kind}>
          <h4 className="idxm-h4">{splitWords(kind)}</h4>
          {rows.map((s, i) => (
            // eslint-disable-next-line react/no-array-index-key
            <div key={i} className="idxm-split">
              <span className="idxm-split-label">{clean(s.label)}</span>
              <span className="idxm-split-bar" aria-hidden>
                {s.pct !== null && s.pct !== undefined && <span style={{ width: `${Math.min(100, s.pct)}%` }} />}
              </span>
              <span className="idxm-split-pct ca-num">{s.pct === null || s.pct === undefined ? '—' : `${s.pct}%`}</span>
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

function Producers({ roles }) {
  if (!roles.length) return null;
  return (
    <div className="idxm-block">
      <h4 className="idxm-h4">Producers and price setters</h4>
      <div className="ca-scroll-x ca-scroll-x--full">
        <table className="ca-table idxm-table">
          <thead>
            <tr><th scope="col">Company</th><th scope="col">Role</th><th scope="col">Location</th></tr>
          </thead>
          <tbody>
            {roles.map((r, i) => (
              // eslint-disable-next-line react/no-array-index-key
              <tr key={i}>
                <td title={r.raw_name && r.raw_name !== r.producer_name ? `The source says: ${clean(r.raw_name)}` : undefined}>
                  {clean(r.producer_name || r.raw_name) || '—'}
                </td>
                <td>{roleWords(r.role)}</td>
                <td>{clean(r.location) || '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

const NO_NOTES = 'No dossier for this index yet.';

function NotesCard({ commodityId, region }) {
  const [state, setState] = useState({ loading: true });

  useEffect(() => {
    if (!commodityId) return undefined;
    let cancelled = false;
    setState({ loading: true });
    const params = region ? { region } : {};
    // Most series have no notes, and the notes read answers that with a 404
    // (logged as a console error on every index opened). The talking-points
    // read answers 200 with the series that have them, so ask it first.
    api.get('/api/dossiers/talking-points', { params: { ids: String(commodityId), ...params } })
      .then(({ data }) => {
        if (cancelled) return null;
        if (!data?.points?.[String(commodityId)]) {
          setState({ loading: false });
          return null;
        }
        return api.get(`/api/dossiers/series/${commodityId}`, { params })
          .then(({ data: dossier }) => { if (!cancelled) setState({ loading: false, dossier: dossier || null }); });
      })
      .catch(() => { if (!cancelled) setState({ loading: false }); });
    return () => { cancelled = true; };
  }, [commodityId, region]);

  const { loading, dossier } = state;
  if (loading) return null;
  if (!dossier) {
    return (
      <section className="ca-card idxm-card" aria-labelledby="idxm-notes-h">
        <h3 id="idxm-notes-h" className="ca-card-title idxm-title">Dossier</h3>
        <p className="idxm-text">{NO_NOTES}</p>
      </section>
    );
  }

  const flags = (dossier.flags || []).filter((f) => !isWorkingLabel(f.label));
  const where = dossier.resolved_from === 'region' && dossier.region ? `for ${dossier.region}` : 'for every region';
  return (
    <section className="ca-card idxm-card" aria-labelledby="idxm-notes-h">
      <h3 id="idxm-notes-h" className="ca-card-title idxm-title">
        Dossier <span className="idxm-title-sub">{where}</span>
      </h3>

      {flags.length > 0 && (
        <ul className="idxm-flags" aria-label="Flags">
          {flags.map((f, i) => (
            // eslint-disable-next-line react/no-array-index-key
            <li key={i} className={`idxm-flag is-${f.severity === 'high' ? 'high' : f.severity === 'medium' ? 'medium' : 'plain'}`}
              title={f.detail ? clean(f.detail) : undefined}>
              {clean(f.label)}
            </li>
          ))}
        </ul>
      )}

      <Drivers drivers={dossier.drivers || []} />
      <Chain chain={dossier.chain || []} />
      <Splits splits={dossier.splits || []} />
      <Producers roles={dossier.producer_roles || []} />

      {(dossier.pointers || []).length > 0 && (
        <div className="idxm-block">
          <h4 className="idxm-h4">Negotiation pointers</h4>
          <ul className="idxm-points">
            {dossier.pointers.map((p, i) => (
              // eslint-disable-next-line react/no-array-index-key
              <li key={i}>
                <strong>{clean(p.title)}</strong>
                {p.body && <span className="idxm-muted"> — {clean(p.body)}</span>}
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

export default function IndexMore({ commodityId, region }) {
  // FX pair rows carry no commodity id: there is no series to look up.
  if (!commodityId) return null;
  return (
    <div className="idxm">
      <div className="idxm-pair">
        <SwingCard commodityId={commodityId} />
        <SeasonCard commodityId={commodityId} region={region} />
      </div>
      <NotesCard commodityId={commodityId} region={region} />
    </div>
  );
}
