// ---------------------------------------------------------------------------
// Single HTTP client for the Express gateway.
//
// The frontend no longer talks to Python at all. Auth travels in httpOnly
// cookies, so every request needs credentials:'include' -- without it the
// browser silently omits the cookie and everything 401s.
// ---------------------------------------------------------------------------

export const API_BASE = import.meta.env?.VITE_API_BASE || 'http://localhost:4000';

let refreshInFlight = null;

/**
 * Refresh the access token, coalescing concurrent attempts.
 *
 * Without the shared promise, a dashboard that fires several requests at once
 * would trigger several parallel refreshes. Refresh tokens rotate and are
 * single-use, so the slower ones would present an already-revoked token — which
 * the backend treats as theft and responds to by killing every session. The
 * user gets logged out for loading a page. Hence: one refresh, shared.
 */
async function refreshSession() {
  if (!refreshInFlight) {
    refreshInFlight = fetch(`${API_BASE}/api/auth/refresh`, {
      method: 'POST',
      credentials: 'include',
    })
      .then((r) => r.ok)
      .catch(() => false)
      .finally(() => {
        refreshInFlight = null;
      });
  }
  return refreshInFlight;
}

export class ApiError extends Error {
  constructor(message, status, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/**
 * fetch() with cookies, one automatic retry after a token refresh, and errors
 * raised as ApiError so callers can branch on status.
 */
export async function apiFetch(path, options = {}, { retry = true } = {}) {
  const res = await fetch(`${API_BASE}${path}`, {
    ...options,
    credentials: 'include',
    headers: {
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...options.headers,
    },
  });

  if (res.status === 401 && retry) {
    let code;
    try {
      code = (await res.clone().json()).code;
    } catch {
      /* no body */
    }
    // Only an *expired* token is worth retrying. A malformed or absent one
    // means the session is genuinely gone.
    if (code === 'TOKEN_EXPIRED' && (await refreshSession())) {
      return apiFetch(path, options, { retry: false });
    }
  }

  return res;
}

export async function apiJson(path, options = {}, cfg = {}) {
  const res = await apiFetch(path, options, cfg);
  let body = null;
  try {
    body = await res.json();
  } catch {
    /* empty body */
  }
  if (!res.ok) {
    throw new ApiError(
      body?.error || `Request failed (${res.status})`,
      res.status,
      body?.code,
    );
  }
  return body;
}

/**
 * Open an SSE stream. Kept separate from apiJson because the response body must
 * stay a stream — reading it as JSON would defeat the whole point.
 */
export async function apiStream(path, payload) {
  let res = await apiFetch(path, { method: 'POST', body: JSON.stringify(payload) });

  if (!res.ok || !res.body) {
    let body = null;
    try {
      body = await res.json();
    } catch {
      /* empty */
    }
    throw new ApiError(
      body?.error || `Request failed (${res.status})`,
      res.status,
      body?.code,
    );
  }
  return res;
}
