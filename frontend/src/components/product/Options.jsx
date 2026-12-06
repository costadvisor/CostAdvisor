import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import api, { formatApiError } from '../../api';
import { optionsFor } from './nextStep';
import './options.css';

/* One compact "Options" row for a supply line (restore round R-FLOW): the
 * category strategy's Opportunities and the Library producers of the
 * product, region preset (nextStep.optionsFor). Shown on the product page,
 * the brief and the prep, so "this price is too high" leads to "who else
 * makes it" in one click from each.
 *
 * A category the team has not started is started on click (POST
 * /api/strategy/categories/{slug}/adopt, idempotent) when the reader may
 * edit strategy; the link then opens it. `extra` adds page-specific links
 * after the two (each { label, to }). */
export default function Options({ home, extra = [] }) {
  const navigate = useNavigate();
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState(null);
  const opts = [...optionsFor(home), ...extra];
  if (!opts.length) return null;

  const start = async (o) => {
    setBusy(o.key);
    setError(null);
    try {
      await api.post(`/api/strategy/categories/${encodeURIComponent(o.adopt)}/adopt`, null,
        { params: { team_id: home.team_id } });
      navigate(o.to);
    } catch (err) {
      setError(formatApiError(err));
      setBusy(null);
    }
  };

  return (
    <nav className="po-row ca-no-print" aria-label="Options">
      <span className="po-label">Options</span>
      {opts.map((o) => {
        const body = (
          <>
            <span className="po-name">{busy === o.key ? 'Starting…' : o.label}</span>
            {o.detail && <span className="po-detail">{o.detail}</span>}
          </>
        );
        return o.adopt ? (
          <button key={o.key} type="button" className="po-opt" onClick={() => start(o)} disabled={!!busy}
            title={`Starts the ${o.detail} category strategy and opens its Opportunities`}>
            {body}
          </button>
        ) : (
          <Link key={o.key || o.to} className="po-opt" to={o.to}>{body}</Link>
        );
      })}
      {error && <span className="po-error" role="alert">{error}</span>}
    </nav>
  );
}
