import axios from 'axios';

// ConfirmProvider registers itself here so the 429 interceptor can use the
// custom dialog instead of window.alert (which is blocked in some browsers).
let _alertFn = (msg) => window.alert(msg);
export const registerAlertFn = (fn) => { _alertFn = fn; };

// In dev: empty baseURL → Vite proxy forwards /api and /auth to the backend.
// In prod: VITE_API_BASE_URL points at the deployed backend (e.g. https://api.yourdomain.com).
const api = axios.create({
  baseURL: import.meta.env.VITE_API_BASE_URL || '',
  withCredentials: true,  // Send cookies (JWT) with every request
});

// Scrum 9 — silent refresh: on a 401, try POST /auth/refresh (the browser attaches
// the HttpOnly ca_refresh cookie automatically — nothing to read in JS) once before
// giving up and redirecting to /login. Concurrent 401s share one in-flight refresh
// call instead of each firing their own.
let _refreshPromise = null;
function silentRefresh() {
  if (!_refreshPromise) {
    _refreshPromise = api.post('/auth/refresh', null, { _isRefreshCall: true })
      .then(() => true)
      .catch(() => false)
      .finally(() => { _refreshPromise = null; });
  }
  return _refreshPromise;
}

// Response interceptor: redirect to login on 401, surface 429 rate limits, handle 403
api.interceptors.response.use(
  (response) => response,
  async (error) => {
    const status = error.response?.status;
    const config = error.config || {};
    if (status === 401) {
      // Don't try to refresh off the refresh call's own 401, and only retry once
      // per original request (avoids a refresh-retry-refresh loop).
      if (!config._isRefreshCall && !config._retriedAfterRefresh) {
        const refreshed = await silentRefresh();
        if (refreshed) {
          config._retriedAfterRefresh = true;
          return api(config);
        }
      }
      if (window.location.pathname !== '/login') {
        window.location.href = '/login';
      }
    } else if (status === 403) {
      // Journeys build: a refused action explains itself and the person stays
      // where they are (it used to throw them to /dashboard with a generic
      // message, so they never saw the page's own explanation). The page's own
      // error handling still runs on the rejected promise.
      const method = (config.method || 'get').toLowerCase();
      const what = method === 'get' ? 'see this' : 'make this change';
      if (_toastFn && !config._quiet403) {
        _toastFn(`Your role can't ${what}. Ask your team's owner or an admin for the right, or switch team.`, 'error');
      }
    } else if (status === 429) {
      const retryAfter = error.response?.headers?.['retry-after'];
      const msg = retryAfter
        ? `Too many requests. Try again in ${retryAfter}s.`
        : 'Too many requests. Please slow down.';
      _alertFn(msg);
    }
    return Promise.reject(error);
  }
);

const BAD_LINK_MESSAGE = 'This link is not valid or the item no longer exists.';

// A rejected value that is a segment of the page's own URL came from the link
// (/cost-models/<id>/evolution posts the id in the body), not from a form.
const inPageUrl = (v) => typeof v === 'string' && v !== ''
  && window.location.pathname.split('/').some((s) => {
    try { return decodeURIComponent(s) === v; } catch { return false; }
  });

/**
 * Convert an Axios error into a human-readable string.
 * Handles Pydantic validation arrays, plain strings, and fallbacks.
 * A malformed id from the URL (a 422 on a path parameter, or on a value taken
 * from the page's URL) and an unmatched route (FastAPI's bare "Not Found")
 * read as a bad link, not as Pydantic text; a 404 with its own message
 * ("Cost model not found") keeps it.
 */
export function formatApiError(err) {
  const detail = err?.response?.data?.detail;
  if (!detail) return err?.message || 'An unexpected error occurred.';
  if (err.response.status === 404 && detail === 'Not Found') return BAD_LINK_MESSAGE;
  if (typeof detail === 'string') return detail;
  if (err.response.status === 422 && Array.isArray(detail) && detail.length
      && detail.every(d => d?.loc?.[0] === 'path' || inPageUrl(d?.input))) return BAD_LINK_MESSAGE;
  if (Array.isArray(detail)) {
    return detail.map(d => {
      const field = d.loc?.slice(-1)[0];
      return field ? `${field}: ${d.msg}` : d.msg;
    }).join('; ');
  }
  return String(detail);
}

// Toast function registered by ToastProvider so the interceptor can show 403 toasts.
let _toastFn = null;
export const registerToastFn = (fn) => { _toastFn = fn; };

export default api;