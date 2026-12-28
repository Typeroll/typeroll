import { requireAuthOrigin } from './auth-request';
import { isLoopbackUrl, isProductionRuntime } from './local-e2e';
// Hand-rolled CSRF / origin protection. Replaces Astro's built-in
// `checkOrigin` because that middleware unconditionally blocked
// bearer-authed API DELETE calls (no Origin header on a curl/MCP
// request). Logic lives here in plain TS so it's testable without
// booting Astro.

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

// Routes that opt out because they have their own auth/anti-abuse
// protection:
//   /api/forms/submit — HMAC token + per-IP rate limit + honeypot
//   /api/forms/options — the same HMAC form token + per-IP rate limit; read-only
//     live choices that a published form on the customer's domain requests
//   /api/forms/ticket — the same HMAC form token + per-IP rate limit; issues a
//     signed per-page-view ticket and stores nothing
//   /api/forms/failure — the same HMAC form token + per-IP and per-form rate
//     limits; a published form reports that a visitor could not send it, and
//     only counters change
//   /api/analytics/events — site-bound HMAC + origin/rule validation + rate limits
//   /api/extensions/public-token/* — stored site-origin allowlist + per-IP rate limit;
//     this endpoint is intentionally called by customer sites, not the portal
//   /api/extensions/token — server-to-server launch-code exchange authenticated
//     with an Extension client secret and a short-lived single-use code
//   /api/auth/dev-session — local-only test authentication
//   POST /api/public/email/unsubscribe — see EMAIL_UNSUBSCRIBE_PATH below
const CREDENTIAL_PATH = /^\/api\/auth\/(?!dev-session$|e2e-session$|logout$|backchannel-logout$)/;

const CSRF_EXEMPT_PATHS = new Set([
  // Bearer-token only (TYPEROLL_STORE_TRANSFER_TOKEN), never cookies; 404 without it.
  '/api/internal/store-transfer',
  // Exact SNS topic allowlist + certificate/signature verification in the route.
  '/api/webhooks/email/ses',
  '/api/webhooks/email/inbound-ses',
  '/api/forms/submit',
  '/api/forms/options',
  '/api/forms/ticket',
  '/api/forms/failure',
  '/api/analytics/events',
  '/api/extensions/token',
  '/api/auth/dev-session',
  // OpenID Connect back-channel logout: posted by the sign-in provider, server
  // to server; a logout token signed by the provider is the authorization, and
  // it can only end sessions.
  '/api/auth/backchannel-logout',
  // The access provider asks which Sites one of its Organizations still has,
  // server to server; a token signed by the sign-in provider is the
  // authorization, no cookie is read, and nothing changes.
  '/api/access-provider/sites',
  // The sign-in provider says that someone's access changed or that a person
  // deleted their account there, server to server; a single-use token signed by
  // the provider is the authorization, no cookie is read, and it only works with
  // provider-only sign-in.
  '/api/access-provider/access-events',
  // MCP Streamable HTTP transport — Bearer-authed, not browser-driven.
  '/api/mcp',
  // Build agent registration — a build_agent OAuth access token only, never cookies.
  '/api/build-agents',
]);

// The unsubscribe confirmation POST. Its random per-message token is the
// authorization: the route reads no cookie, refuses an unknown token before it
// records anything, and only ever adds an opt-out. The confirmation page is
// served with `Referrer-Policy: no-referrer`, so browsers post it with
// `Origin: null`. Exact path, POST only; any other method still needs the
// portal Origin.
const EMAIL_UNSUBSCRIBE_PATH = '/api/public/email/unsubscribe';

// The PUT that brings a file to an upload link (/upload/{id}.{secret}). The
// secret in the address is the authorization: the route reads no cookie,
// refuses an unknown or used link before it stores anything, and only ever
// adds one media item. Agents send it with curl (no Origin), and the link's
// page is served with `Referrer-Policy: no-referrer`, so browsers send
// `Origin: null`. PUT only; any other method still needs the portal Origin.
const UPLOAD_LINK_PATH = /^\/upload\/[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{32}$/;

// Prefix-based exemptions. MCP endpoints (hosted-MCP transport + OAuth
// shim) are not browser-driven — they're posted to by Claude Desktop /
// claude.ai / custom connectors that authenticate via a credential issued by
// /token, or by passing a raw typeroll_live_ key. Either way they have no
// cookie surface to abuse, so CSRF is moot. The consent form's POST
// /api/mcp/oauth/complete IS browser-driven and requires the exact configured
// portal Origin before these protocol exemptions are evaluated.
const CSRF_EXEMPT_PREFIXES = [
  // Build runner endpoints exclusively validate revocable runner/attempt tokens.
  '/api/builds/runner/',
  // Build agents authenticate with their agent credential, never cookies.
  '/api/build-agents/',
  '/api/mcp/',
  // Browser-facing Extension token minting performs its own exact site-origin
  // validation before issuing a short-lived installation assertion. The
  // generic portal-origin check must not reject that customer-site Origin
  // before the route-specific check can run.
  '/api/extensions/public-token/',
];

// The one origin the portal's own pages post from: PORTAL_PUBLIC_URL,
// compared as scheme, host and port. Preview hosts accept only GET/HEAD and
// the Forms role serves only the exempt Forms and Analytics routes, so no
// other origin needs cookie-authenticated writes. A local run without
// PORTAL_PUBLIC_URL accepts only its own loopback origin.
function originAllowed(origin: string, url: URL, env: Record<string, string | undefined> = process.env): boolean {
  let candidate: string;
  try {
    candidate = new URL(origin).origin;
  } catch {
    return false;
  }
  const configured = env.PORTAL_PUBLIC_URL?.trim();
  if (configured) {
    try {
      return candidate === new URL(configured).origin;
    } catch {
      return false;
    }
  }
  return !isProductionRuntime(env) && isLoopbackUrl(url) && candidate === url.origin;
}

/**
 * Decide whether a request should be blocked by CSRF protection.
 * Returns a 403 Response when it should be blocked, null when it should
 * be allowed through.
 *
 * Protection model:
 *  - Safe methods (GET/HEAD/OPTIONS): pass.
 *  - `Authorization: Bearer typeroll_live_*`: pass. API keys are their own
 *    CSRF protection — they're not in cookies the browser sends
 *    automatically.
 *  - Installation bearer credentials: pass only on the site-bound public API,
 *    where every route authenticates the credential and its granted scopes.
 *  - Exempt paths: pass.
 *  - Otherwise: require an Origin header equal to the PORTAL_PUBLIC_URL
 *    origin (scheme, host and port). Real browsers send Origin on every
 *    state-changing fetch, so cookie-authed editor calls keep working.
 *    Non-browser clients without an API key get a structured 403
 *    pointing at the fix.
 */
export function enforceCsrf(args: { request: Request; url: URL }): Response | null {
  const { request, url } = args;
  if (SAFE_METHODS.has(request.method)) return null;
  // Credential endpoints (Better Auth and the confirmation routes) require this exact portal origin.
  if (CREDENTIAL_PATH.test(url.pathname) || url.pathname === '/api/mcp/oauth/complete') return requireAuthOrigin(request);
  if (CSRF_EXEMPT_PATHS.has(url.pathname)) return null;
  if (url.pathname === EMAIL_UNSUBSCRIBE_PATH && request.method === 'POST') return null;
  if (request.method === 'PUT' && UPLOAD_LINK_PATH.test(url.pathname)) return null;
  if (CSRF_EXEMPT_PREFIXES.some((p) => url.pathname.startsWith(p))) return null;

  const auth = request.headers.get('authorization') ?? '';
  if (auth.toLowerCase().startsWith('bearer typeroll_live_')) return null;
  // The built-in assistant's own calls to the site API (lib/chat/turn-token.ts): a sealed
  // token the portal issues to itself, never a cookie. Only the site API accepts it.
  if (url.pathname.startsWith('/api/v1/sites/') && /^Bearer typeroll_chat_\S+$/i.test(auth)) return null;

  // The Typeroll app's access token (lib/mobile-app.ts): a bearer credential the REST API
  // verifies itself, never a cookie. requireApiKey refuses it without falling back to a session.
  if (url.pathname.startsWith('/api/v1/') && /^Bearer trm1_\S+$/i.test(auth)) return null;

  // Installation credentials are explicit server-to-server authorization.
  // Limit the exemption to bearer-only routes; never let a token-shaped header
  // exempt a cookie-authenticated portal route. requireApiKey rejects invalid
  // or revoked credentials without falling back to a browser session.
  if (url.pathname.startsWith('/api/v1/sites/') && /^Bearer tri_\S+$/i.test(auth)) return null;

  const origin = request.headers.get('origin');
  if (origin && originAllowed(origin, url)) return null;

  return new Response(
    JSON.stringify({
      error: 'CSRF check failed: Origin header missing or not allowed.',
      detail: origin
        ? `Got Origin "${origin}", which is not this portal's origin. Set PORTAL_PUBLIC_URL to your portal's canonical URL if this is a self-hosted deployment.`
        : `No Origin header on ${request.method} request. Browsers send this automatically; non-browser clients should authenticate with an API key (Authorization: Bearer typeroll_live_…) instead.`,
      method: request.method,
      url: url.pathname,
    }),
    { status: 403, headers: { 'content-type': 'application/json' } },
  );
}
