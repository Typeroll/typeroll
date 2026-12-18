// Failures of an external access provider. Core fails closed: when the
// provider cannot answer, the request is refused, never decided by Core's
// own (switched-off) members and roles. Thrown from the access decisions and
// turned into a response once, in the middleware.

export const ACCESS_SIGN_IN_REQUIRED = 'access_sign_in_required';
export const ACCESS_PROVIDER_UNAVAILABLE = 'access_provider_unavailable';
export const ACCESS_MANAGED_EXTERNALLY = 'access_managed_externally';

export class AccessProviderFailure extends Error {
  constructor(
    readonly code: typeof ACCESS_SIGN_IN_REQUIRED | typeof ACCESS_PROVIDER_UNAVAILABLE,
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'AccessProviderFailure';
  }

  static signInRequired(): AccessProviderFailure {
    return new AccessProviderFailure(ACCESS_SIGN_IN_REQUIRED, 401, 'Your sign-in needs to be renewed before your access can be checked. Sign in again.');
  }

  static unavailable(): AccessProviderFailure {
    return new AccessProviderFailure(ACCESS_PROVIDER_UNAVAILABLE, 503, 'Your access cannot be checked right now, so nothing was done. Try again in a moment.');
  }
}

/** The page that says access cannot be checked right now. Rendered by the middleware, never a place to go. */
export const ACCESS_UNAVAILABLE_PAGE = '/access-unavailable';

/** Never cached; a client may ask again soon. */
export const ACCESS_UNAVAILABLE_HEADERS = { 'Cache-Control': 'no-store', 'Retry-After': '5' };

/**
 * What pages/access-unavailable.astro shows, for a failure the person can only wait out; null for the others.
 * "Try again" opens the same address, always on this origin. After a change (a POST) it opens the portal.
 */
export function accessUnavailablePage(error: AccessProviderFailure, request: Request, url: URL): App.Locals['accessUnavailable'] | null {
  if (error.code !== ACCESS_PROVIDER_UNAVAILABLE || url.pathname.startsWith('/api/')) return null;
  const again = ['GET', 'HEAD'].includes(request.method);
  // One leading slash: "//host" would be another site.
  return { status: error.status, message: error.message, retry: again ? `${url.pathname.replace(/^\/+/, '/')}${url.search}` : '/app' };
}

/**
 * The response for a failure: JSON on API routes, a redirect to sign in again,
 * or plain text where the page above cannot be shown. Never cached.
 */
export function accessProviderFailureResponse(error: AccessProviderFailure, url: URL): Response {
  const headers: Record<string, string> = error.code === ACCESS_PROVIDER_UNAVAILABLE ? { ...ACCESS_UNAVAILABLE_HEADERS } : { 'Cache-Control': 'no-store' };
  if (url.pathname.startsWith('/api/')) {
    return new Response(JSON.stringify({ error: error.message, code: error.code }), { status: error.status, headers: { ...headers, 'Content-Type': 'application/json' } });
  }
  if (error.code === ACCESS_SIGN_IN_REQUIRED) {
    const next = `${url.pathname}${url.search}`;
    return new Response(null, { status: 303, headers: { ...headers, Location: `/login?error=${ACCESS_SIGN_IN_REQUIRED}&next=${encodeURIComponent(next)}` } });
  }
  return new Response(error.message, { status: error.status, headers: { ...headers, 'Content-Type': 'text/plain; charset=utf-8' } });
}
