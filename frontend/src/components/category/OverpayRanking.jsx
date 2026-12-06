import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Meter } from '../charts';
import { moneyShort, pctSigned, swingWords, strategyPath } from './jcat';
import { PER_YEAR_LABEL, PER_YEAR_NOTE, SPEND_LABEL, SPEND_NOTE } from '../../utils/currency';

/* Spend and savings potential by category: every category the team's
 * products reach, ranked by savings potential, each with two bars on one
 * scale per column (spend, savings potential) and how much its costs swing.
 * The category overview's main chart.
 *
 *   <OverpayRanking data={home.overpay} currency="EUR" size="large" />
 *
 * size="large" lists every category (the director's view); "compact" the top
 * six with "Show all". Each name opens the category's Spend Analysis. */

const SPEND = 'var(--accent4)';
const SAVINGS = 'var(--accent2)';

function tagOf(r) {
  if (!r.adopted) return { text: 'Not started', muted: true };
  return { text: r.owner ? r.owner.name : 'No owner' };
}

export default function OverpayRanking({ data, currency: cur, size = 'compact' }) {
  const large = size === 'large';
  const [all, setAll] = useState(large);
  if (!data) return null;
  // A team with no prices has no reporting currency yet (null): show euros.
  const currency = cur ?? 'EUR';
  const rows = data.categories || [];
  const total = data.total || {};

  if (!(total.spend > 0)) {
    return (
      <div className="hm-empty-block">
        <p className="hm-empty">No spend recorded yet. Spend and savings potential start with the first product in Portfolio that has a price paid and a volume.</p>
      </div>
    );
  }

  const maxSpend = Math.max(1, ...rows.map((r) => r.spend || 0));
  const maxSave = Math.max(1, ...rows.map((r) => r.above_per_year || 0));
  const limit = 6;
  const shown = all ? rows : rows.slice(0, limit);

  return (
    <div className="hm-cat">
      <div className="ui-chart-legend hm-legend hm-cat-legend">
        <span className="ui-chart-legend-item"><span className="ui-chart-key bar" style={{ '--key': SPEND }} />{SPEND_LABEL}</span>
        <span className="ui-chart-legend-item"><span className="ui-chart-key bar" style={{ '--key': SAVINGS }} />{PER_YEAR_LABEL}</span>
      </div>
      <div className="hm-cat-head" aria-hidden>
        <span>Category</span>
        <span>{SPEND_LABEL}</span>
        <span>{PER_YEAR_LABEL}</span>
        <span className="hm-cat-swing">Cost swing</span>
      </div>
      <ol className="hm-cat-rows">
        {shown.map((r) => {
          const tag = tagOf(r);
          const sw = swingWords(r.swing);
          return (
            <li key={r.slug} className={`hm-cat-row${r.adopted ? '' : ' is-off'}`}>
              <div className="hm-cat-name">
                <Link to={strategyPath(r.slug, 'spend')}>{r.name}</Link>
                <span className={`hm-cat-tag${tag.muted ? ' is-muted' : ''}`}>{tag.text}</span>
              </div>
              <div className="hm-cat-bar" title={`${SPEND_LABEL}: ${moneyShort(r.spend, currency)}`}>
                <Meter value={r.spend || 0} max={maxSpend} color={SPEND} width="100%" />
                <span className="hm-cat-val">{moneyShort(r.spend, currency)}</span>
              </div>
              <div className="hm-cat-bar" title={`${PER_YEAR_LABEL}: ${moneyShort(r.above_per_year, currency)}, ${pctSigned(r.gap_pct)} of spend`}>
                <Meter value={r.above_per_year || 0} max={maxSave} color={SAVINGS} width="100%" />
                <span className="hm-cat-val">{moneyShort(r.above_per_year, currency)}<small>{pctSigned(r.gap_pct)}</small></span>
              </div>
              <div className="hm-cat-swing" title="Month-on-month movement of the category's should-cost (Library measure)">
                {sw ? <>{sw.text}<small>{sw.band}</small></> : '—'}
              </div>
            </li>
          );
        })}
      </ol>
      {rows.length > limit && (
        <button type="button" className="hm-more" onClick={() => setAll((a) => !a)} aria-expanded={all}>
          {all ? `Show the top ${limit}` : `Show all ${rows.length} categories`}
        </button>
      )}
      <p className="hm-note">
        {PER_YEAR_NOTE} {SPEND_NOTE} A product can sit in two categories, so rows can overlap; the totals count each line once.
      </p>
    </div>
  );
}
