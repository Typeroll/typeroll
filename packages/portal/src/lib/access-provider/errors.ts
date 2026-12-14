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

/**
 * The response for a failure: JSON on API routes, a redirect to sign in again
 * or a plain page elsewhere. Never cached.
 */
export function accessProviderFailureResponse(error: AccessProviderFailure, url: URL): Response {
  const headers: Record<string, string> = { 'Cache-Control': 'no-store' };
  if (error.code === ACCESS_PROVIDER_UNAVAILABLE) headers['Retry-After'] = '5';
  if (url.pathname.startsWith('/api/')) {
    return new Response(JSON.stringify({ error: error.message, code: error.code }), { status: error.status, headers: { ...headers, 'Content-Type': 'application/json' } });
  }
  if (error.code === ACCESS_SIGN_IN_REQUIRED) {
    const next = `${url.pathname}${url.search}`;
    return new Response(null, { status: 303, headers: { ...headers, Location: `/login?error=${ACCESS_SIGN_IN_REQUIRED}&next=${encodeURIComponent(next)}` } });
  }
  const body = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Try again in a moment</title>`
    + `<main style="font-family:system-ui,sans-serif;max-width:32rem;margin:4rem auto;padding:0 1rem"><h1>Try again in a moment</h1><p>${error.message}</p><p><a href="${escapeAttribute(url.pathname + url.search)}">Try again</a></p></main></html>`;
  return new Response(body, { status: error.status, headers: { ...headers, 'Content-Type': 'text/html; charset=utf-8' } });
}

function escapeAttribute(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
