/**
 * The backend API client shared by the sign-in page and the Studio.
 *
 * In production the API lives on its own host (`VITE_API_BASE`, e.g. https://api.vallixlabs.com) and the
 * browser proves who is calling with the session cookie that host set at sign-in, so every request is sent
 * with `credentials: 'include'`. In dev the base is empty and the Vite proxy keeps the browser on one origin.
 */

/** Where the API is. Empty means "this origin" (dev, behind the Vite proxy). */
export const API_BASE: string = (import.meta.env.VITE_API_BASE ?? '').replace(/\/+$/, '');

// Every request carries this header. The backend refuses POSTs without it, which stops another site from
// driving the API through the browser (a custom header needs CORS approval, and the backend approves only
// the Vallix frontend's origin).
const CLIENT_HEADER = { 'X-Vallix-Client': 'workbench' };

/** An HTTP error from the API, with the backend's `detail` message when it sent one. */
export class ApiError extends Error {
  status: number;
  /** Seconds to wait, from a 429's Retry-After header. */
  retryAfter: number | null;
  constructor(status: number, message: string, retryAfter: number | null = null) {
    super(message);
    this.status = status;
    this.retryAfter = retryAfter;
  }
}

/** The session is missing or expired. */
export class UnauthorizedError extends ApiError {
  constructor(message = 'sign in required') {
    super(401, message);
  }
}

/** The API could not be reached at all (network down, backend or tunnel not answering). */
export class UnreachableError extends Error {}

/** What the user can still spend on Anvayah. `unlimited` is the admin (no balance). Absent from an older backend. */
export type Credits = { unlimited: boolean; balance: number | null; pdf_page_cost: number };

/** The two products. A user may have either or both. */
export type Product = 'tvarit' | 'anvayah';

/** `products` and `credits` are absent from an older backend: then the user has both products. `credits` is also absent
 * when the user has no Anvayah (credits are Anvayah's). */
export type Me = { email: string; name: string; picture: string | null; products?: Product[]; credits?: Credits };

/** Where a finished sign-in may return to (the backend's NEXT_PATHS): the Studio's entrance and the team's pages. */
export type NextPath = '/workbench' | '/tracker' | '/task';
export const nextPath = (v: string | null): NextPath => (v === '/tracker' || v === '/task' ? v : '/workbench');

/**
 * Sign-in is a full-page navigation: the backend redirects to Google and back. The backend only returns to the
 * paths above; `/workbench` forwards to the Studio.
 */
export function signInUrl(next: NextPath = '/workbench'): string {
  return `${API_BASE}/auth/google/login?next=${encodeURIComponent(next)}`;
}

/** GitHub sign-in is the same kind of full-page navigation, to the backend's GitHub route. */
export function githubSignInUrl(next: NextPath = '/workbench'): string {
  return `${API_BASE}/auth/github/login?next=${encodeURIComponent(next)}`;
}

/** Which ways to sign in the backend has set up (Google is always on). */
export type Methods = { google: boolean; github: boolean; email: boolean };

/** The waiting page's question to the backend: has the e-mailed link been used (on this or another device) yet? */
export type EmailStatus = { status: 'pending' | 'ok' | 'denied' | 'gone' | 'failed'; next?: string };

/** One API call. Throws UnauthorizedError (401), ApiError (any other non-2xx) or UnreachableError. */
export async function request(path: string, init?: RequestInit): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(`${API_BASE}${path}`, {
      ...init,
      credentials: 'include',
      headers: { ...CLIENT_HEADER, ...(init?.headers ?? {}) },
    });
  } catch {
    throw new UnreachableError('the API is not answering');
  }
  if (res.ok) return res;
  if (res.status === 401) throw new UnauthorizedError();
  let detail = '';
  try {
    const body = await res.json();
    if (body && typeof body.detail === 'string') detail = body.detail;
  } catch {
    /* not JSON: a proxy or tunnel error page */
  }
  // 502/503/504 without a backend `detail` come from the tunnel: the backend itself is down.
  if (!detail && res.status >= 502 && res.status <= 504) throw new UnreachableError('the API is not answering');
  const ra = Number(res.headers.get('Retry-After'));
  throw new ApiError(res.status, detail || `${res.status} ${res.statusText}`, Number.isFinite(ra) && ra > 0 ? ra : null);
}

export const api = {
  /** The signed-in account; throws UnauthorizedError when signed out. */
  me: async () => (await request('/api/me')).json() as Promise<Me>,
  logout: async () => { await request('/auth/logout', { method: 'POST' }); },
  methods: async () => (await request('/auth/methods')).json() as Promise<Methods>,
  /** Ask for a sign-in link by e-mail. The answer is the same for every address. The waiting cookie is set by the backend. */
  emailStart: async (email: string) => {
    await request('/auth/email/start', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email }) });
  },
  emailPoll: async () => (await request('/auth/email/poll', { method: 'POST' })).json() as Promise<EmailStatus>,
};
