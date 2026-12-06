/* Shared pieces of the supplier record (approvals, documents, contacts, the
 * contact log): the API call, form fields, and the status mark (a shape and
 * a word, never colour alone). */
import api, { formatApiError } from '../../api';

/* One write to the record: POST, PATCH or DELETE under
 * /api/suppliers/{id}/{kind}[/{item}]. Answers null, or the server's message. */
export async function send(method, supplierId, teamId, kind, itemId, data) {
  try {
    await api.request({
      method,
      url: `/api/suppliers/${supplierId}/${kind}${itemId ? `/${itemId}` : ''}`,
      params: { team_id: teamId },
      data,
    });
    return null;
  } catch (err) {
    // Pydantic prefixes a validator's own message; the message is enough.
    return formatApiError(err).replace(/\bValue error, /g, '');
  }
}

/* Text as the API takes it: trimmed, and blank goes as null. */
export const text = (v) => {
  const s = (v ?? '').toString().trim();
  return s || null;
};
export const num = (v) => (v === '' || v == null || !Number.isFinite(Number(v)) ? null : Number(v));

export const labelsOf = (list) => Object.fromEntries((list || []).map((r) => [r.code, r.label]));

export const isLink = (s) => /^https?:\/\/\S+$/i.test(s || '');

/* A table cell's classes, plus `sr-blank` when it has nothing to show (the
 * phone layout leaves those out). */
export const blank = (cls, value) => [cls, value ? '' : 'sr-blank'].filter(Boolean).join(' ') || undefined;

/* Status: shape + word. Shapes: dot (filled circle), ring (hollow circle),
 * diamond, square, dash, check. Tones follow the theme's accents. */
export function Mark({ shape, tone, children, title }) {
  return (
    <span className={`sr-mark sr-tone-${tone}`} title={title}>
      <i className={`sr-shape sr-shape-${shape}`} aria-hidden="true" />
      <span>{children}</span>
    </span>
  );
}

export const APPROVAL_LOOK = {
  not_engaged: ['dash', 'grey'],
  in_qualification: ['ring', 'blue'],
  conditionally_approved: ['diamond', 'amber'],
  approved: ['dot', 'green'],
  rejected: ['square', 'red'],
};

export const DOC_STATUS_LOOK = {
  missing: ['dash', 'grey'],
  requested: ['ring', 'blue'],
  received: ['check', 'green'],
};

export function Field({ label, hint, wide, children }) {
  return (
    <label className={`sr-field${wide ? ' sr-field-wide' : ''}`}>
      <span className="sr-field-label">{label}</span>
      {children}
      {hint && <span className="sr-field-hint">{hint}</span>}
    </label>
  );
}

export function FormFoot({ busy, error, onCancel, saveLabel = 'Save' }) {
  return (
    <div className="sr-form-foot">
      {error && <p className="sr-form-error" role="alert">{error}</p>}
      <div className="sr-form-buttons">
        <button type="submit" className="ca-btn ca-btn-primary ca-btn-sm" disabled={busy}>
          {busy ? 'Saving…' : saveLabel}
        </button>
        <button type="button" className="ca-btn ca-btn-ghost ca-btn-sm" onClick={onCancel} disabled={busy}>Cancel</button>
      </div>
    </div>
  );
}

/* An empty card line. */
export function Empty({ children }) {
  return <div className="sr-empty">{children}</div>;
}
