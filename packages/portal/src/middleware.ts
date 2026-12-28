import { isPreviewHost, previewHostAllows, previewOriginConfig } from './lib/preview-origin';
import { withAccessRequest, OrganizationAccessError } from './lib/organization-access';
import { ACCESS_UNAVAILABLE_PAGE, AccessProviderFailure, accessProviderFailureResponse, accessUnavailablePage } from './lib/access-provider/errors';
import { AccessManagedExternally, managedResponse, membershipManagedResponse } from './lib/access-provider/managed';
import { allowNavigationScript } from './lib/access-provider/navigation';
import { requireCurrentDataSchema } from './lib/data-schema';
import { defineMiddleware } from 'astro:middleware';
import type { APIContext, MiddlewareHandler, MiddlewareNext } from 'astro';
import { MAIN_VERSION_ID } from '@typeroll/shared';
import { enforceCsrf } from './lib/csrf';
import { getSessionIdentity } from './lib/auth';
import { pageInterfaceLanguage } from './lib/interface-language';
import { safeReturnPath } from './lib/return-path';
import { hasSiteMemberships } from './lib/site-member-access';
import { isSiteMemberAppPath } from './lib/site-member-surface';
import { serviceRole } from './lib/release';
import { schedulingMode } from './lib/scheduling/transport';
import { StorageDocumentError } from './lib/firestore-codec';
import { measureRequestStep, withApiRequestTiming } from './lib/runtime/request-timing';
import { logError, withErrorLog } from './lib/runtime/error-log';
import { finishAfterResponse } from './lib/runtime/background-tasks';
import { publicRequestOrigin } from './lib/preview-headers';

/**
 * The active site version (main vs a branch) travels in a cookie. Middleware
 * pulls it out and parks it on Astro.locals so pages and API routes don't
 * have to do their own cookie parsing.
 *
 * The cookie is *advisory* — every guard that actually loads versioned data
 * still validates the version against the current site, because a cookie set
 * for one site (e.g. "spring-redesign") would otherwise leak to a sibling
 * site that doesn't have that branch. See lib/access.ts:resolveVersionId.
 */

// Paths that a pending (org-less) session can still access. Everything else
// under /app or / gets bounced to /onboarding.
// SERVICE_ROLE=forms: this instance is the public forms service
// (forms.typeroll.com) — same image as the portal, locked to the forms
// surface. Everything else 404s so the portal admin/API never rides on
// the public hostname.
const FORMS_ROLE_ALLOWED = [
  '/api/forms/',
  '/api/analytics/',
  '/api/healthz',
  '/api/readyz',
  '/api/version',
];

const ONBOARDING_EXEMPT_PREFIXES = [
  '/onboarding',
  '/login',
  '/api/',
  '/_astro/',
  '/favicon',
];

// Scheduled-publishing sweep, local-dev flavor. Deployed Workers use store
// alarms and the Cron trigger; with the local scheduler the first request
// lazily starts a once-a-minute in-process interval.
// Sweep errors are logged and swallowed — a broken sweep must never take
// the portal down.
let sweepTimerStarted = false;
function ensureDevPublishSweep(): void {
  if (sweepTimerStarted) return;
  sweepTimerStarted = true;
  if (serviceRole() !== 'portal') return;
  // Deployed Workers sweep from their Cron trigger; only local development polls.
  if (schedulingMode() !== 'local') return;
  setInterval(() => {
    requireCurrentDataSchema().then(() => import('./lib/scheduled-publish'))
      .then(({ runPublishSweep }) => runPublishSweep())
      .then((r) => {
        const n = r.pages_published + r.pages_unpublished;
        if (n > 0) console.log(`[publish-sweep] fired: ${JSON.stringify(r)}`);
      })
      .catch((e) => console.error('[publish-sweep] failed:', e));
  }, 60_000).unref?.();
}

// Anti-framing for portal documents (clickjacking). Every HTML page the portal
// serves is denied to all framers, except the preview documents the portal
// frames itself (editor canvases, review panes, revision and link previews),
// which stay frameable by the portal's own origin. Forms and Extension
// endpoints answer customer sites and Extension hosts, so their framing is
// left to the route. A route that already states a framing policy keeps it.
const SELF_FRAMED_PATHS = [
  /^\/api\/sites\/[^/]+\/preview\//,
  /^\/api\/sites\/[^/]+\/pages\/[^/]+\/revisions\/[^/]+\/preview$/,
  /^\/preview\//,
];
const ROUTE_OWNED_FRAMING_PREFIXES = ['/api/forms/', '/api/extensions/'];

function applyFramingPolicy(pathname: string, response: Response, isolatedHost = false): Response {
  if (ROUTE_OWNED_FRAMING_PREFIXES.some((prefix) => pathname.startsWith(prefix))) return response;
  if (!/^\s*text\/html\b/i.test(response.headers.get('content-type') ?? '')) return response;
  const selfFramed = SELF_FRAMED_PATHS.some((pattern) => pattern.test(pathname));
  const missingFrameAncestors = !/(^|[;,]\s*)frame-ancestors\b/i.test(response.headers.get('content-security-policy') ?? '');
  const missingFrameOptions = !response.headers.has('x-frame-options');
  if (!missingFrameAncestors && !missingFrameOptions) return response;
  const apply = (headers: Headers) => {
    // A second policy is enforced alongside any existing one (e.g. a preview's sandbox).
    if (missingFrameAncestors) headers.append('Content-Security-Policy', isolatedHost ? `frame-ancestors 'self' ${previewOriginConfig()!.portal}` : selfFramed ? "frame-ancestors 'self'" : "frame-ancestors 'none'");
    if (missingFrameOptions && !isolatedHost) headers.set('X-Frame-Options', selfFramed ? 'SAMEORIGIN' : 'DENY');
  };
  try {
    apply(response.headers);
    return response;
  } catch {
    // Immutable headers (Response.redirect, fetched responses): copy once.
    const copy = new Response(response.body, response);
    apply(copy.headers);
    return copy;
  }
}

/**
 * Browsers must use the declared Content-Type of every portal response (API
 * JSON, media, uploads, previews) instead of guessing one, so a response is
 * never run as a script or rendered as HTML it was not served as.
 */
function applyNoSniff(response: Response): Response {
  if (response.headers.has('x-content-type-options')) return response;
  try {
    response.headers.set('X-Content-Type-Options', 'nosniff');
    return response;
  } catch {
    // Immutable headers (Response.redirect, fetched responses): copy once.
    const copy = new Response(response.body, response);
    copy.headers.set('X-Content-Type-Options', 'nosniff');
    return copy;
  }
}

const handleRequest = (async (context, next) => {
  if (isPreviewHost(context.url) && !previewHostAllows(context.request)) return new Response('Not found', { status: 404, headers: { 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow' } });
  // An authorized transfer can install the schema. Its handler checks the
  // current schema before exporting any stored documents.
  const isStoreTransfer = context.url.pathname === '/api/internal/store-transfer' && context.request.method === 'POST';
  if (!isStoreTransfer && !['/api/healthz', '/api/version'].includes(context.url.pathname)) {
    try { await measureRequestStep('schema', () => requireCurrentDataSchema()); }
    catch (error) {
      logError('data_schema_unavailable', error);
      return new Response('Typeroll is being upgraded. Please try again shortly.', {
        status: 503, headers: { 'Cache-Control': 'no-store', 'Retry-After': '60', 'Content-Type': 'text/plain; charset=utf-8' },
      });
    }
  }
  const role = serviceRole();
  ensureDevPublishSweep();
  if (role === 'forms') {
    const path = new URL(context.request.url).pathname;
    if (!FORMS_ROLE_ALLOWED.some((p) => path.startsWith(p))) {
      return new Response('Not found', { status: 404 });
    }
  }

  const csrfReject = enforceCsrf({ request: context.request, url: context.url });
  if (csrfReject) return csrfReject;

  const cookie = context.cookies.get('typeroll_version')?.value;
  context.locals.versionId = cookie?.trim() || MAIN_VERSION_ID;

  // Redirect authenticated users without an org to /onboarding.
  // Only applies to app routes and the root path — API routes, login,
  // onboarding itself, and static assets are exempt.
  const pathname = context.url.pathname;
  const isAppOrRoot = pathname === '/' || pathname.startsWith('/app');
  if (isAppOrRoot && !ONBOARDING_EXEMPT_PREFIXES.some((p) => pathname.startsWith(p))) {
    // An account without a confirmed email may only see "Check your email".
    // Everything else rejects it centrally because getSession() returns null.
    const identity = await getSessionIdentity(context.cookies);
    if (identity && !identity.emailVerified) {
      return context.redirect(pathname === '/app' || pathname === '/' ? '/verify-email' : `/verify-email?next=${encodeURIComponent(context.url.pathname + context.url.search)}`);
    }
    // A signed-out visit to an application page goes to /login and comes back to the same page afterwards.
    // With provider-only sign-in /login continues straight to the provider.
    if (!identity && ['GET', 'HEAD'].includes(context.request.method) && (pathname === '/app' || pathname.startsWith('/app/'))) {
      const next = safeReturnPath(pathname + context.url.search);
      return context.redirect(next && next !== '/app' ? `/login?next=${encodeURIComponent(next)}` : '/login');
    }
    // The person's language, read here because a page that has begun to stream can no longer set its cookie.
    if (identity && ['GET', 'HEAD'].includes(context.request.method)) context.locals.interfaceLanguage = await pageInterfaceLanguage(context, identity.userId);
    const session = identity;
    if (session && !session.orgId && !(isSiteMemberAppPath(pathname) && await hasSiteMemberships(session.userId))) {
      return context.redirect(pathname === '/app' ? '/onboarding' : `/onboarding?next=${encodeURIComponent(context.url.pathname + context.url.search)}`);
    }

  }

  try {
    // A provider's shared navigation script may load on signed-in pages (lib/access-provider/navigation.ts).
    const response = applyFramingPolicy(pathname, await allowNavigationScript(pathname, await withAccessRequest(context.request, next)), isPreviewHost(context.url));
    if (!isPreviewHost(context.url)) return response;
    // Preview capabilities are carried in signed URLs, never session cookies.
    const isolated = new Response(response.body, response);
    isolated.headers.delete('Set-Cookie');
    isolated.headers.set('Cache-Control', 'no-store');
    isolated.headers.set('Referrer-Policy', 'no-referrer');
    isolated.headers.set('X-Robots-Tag', 'noindex, nofollow');
    return isolated;
  }
  catch (error) {
    if (error instanceof OrganizationAccessError) return error.response();
    if (context.url.pathname.startsWith('/api/') && error instanceof StorageDocumentError) {
      return new Response(JSON.stringify({ error: error.message, code: error.code, ...(error.field ? { field: error.field } : {}) }), {
        status: error.status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
      });
    }
    throw error;
  }
}) satisfies MiddlewareHandler;

/**
 * An external access provider that cannot answer refuses the request (lib/access-provider):
 * the session lookup, a guard or a page may be where it was first asked.
 */
async function refuseWhenAccessUnavailable(work: () => Promise<Response>, context: APIContext, next: MiddlewareNext): Promise<Response> {
  // Read now: showing another page in place of this one changes the context's address.
  const { url, request } = context;
  try {
    // Core's own people management is off while an external provider decides access.
    return await membershipManagedResponse(url) ?? await work();
  } catch (error) {
    if (error instanceof AccessProviderFailure) return await accessUnavailable(error, url, request, context, next) ?? accessProviderFailureResponse(error, url);
    if (error instanceof AccessManagedExternally) return managedResponse(url);
    throw error;
  }
}

/**
 * The page for a provider that cannot answer, in place of the one asked for. It runs without this middleware,
 * so nothing asks the provider again. Null where it does not belong (an API route, a preview host, the forms
 * service) or cannot be rendered.
 */
async function accessUnavailable(error: AccessProviderFailure, url: URL, request: Request, context: APIContext, next: MiddlewareNext): Promise<Response | null> {
  const page = accessUnavailablePage(error, request, url);
  if (!page || isPreviewHost(url) || serviceRole() !== 'portal') return null;
  context.locals.accessUnavailable = page;
  try {
    // A request of its own: the one that failed may have had its body read.
    return applyFramingPolicy(url.pathname, await next(new Request(new URL(ACCESS_UNAVAILABLE_PAGE, url))));
  } catch (cause) {
    console.error('[access] the page for an unavailable access provider failed:', cause instanceof Error ? cause.message : 'unknown error');
    return null;
  }
}

/** An installation whose public address is HTTPS is used over HTTPS only. Local and plain-HTTP development addresses are left alone. */
function httpsOnly(): boolean {
  return /^https:\/\//i.test(process.env.PORTAL_PUBLIC_URL?.trim() ?? '');
}

/** The HTTPS address of a request that arrived over plain HTTP, when this installation is HTTPS only. */
function httpsAddress(request: Request): string | null {
  if (!httpsOnly() || !publicRequestOrigin(request).startsWith('http://')) return null;
  const url = new URL(request.url);
  // A request to the process itself, such as a container health check, never left the machine.
  if (/^(localhost|127(\.\d{1,3}){3}|\[::1\])$/i.test(url.hostname)) return null;
  url.protocol = 'https:';
  return url.toString();
}

/**
 * Tells the browser to keep using HTTPS for this host, and to send only the origin to other sites.
 * The host alone, without subdomains: other names under the same domain belong to the operator.
 */
function applyTransportPolicy(response: Response): Response {
  const hsts = httpsOnly() && !response.headers.has('strict-transport-security');
  const referrer = !response.headers.has('referrer-policy');
  if (!hsts && !referrer) return response;
  const apply = (headers: Headers) => {
    if (hsts) headers.set('Strict-Transport-Security', 'max-age=31536000');
    if (referrer) headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  };
  try {
    apply(response.headers);
    return response;
  } catch {
    const copy = new Response(response.body, response);
    apply(copy.headers);
    return copy;
  }
}

export const onRequest = defineMiddleware((context, next) => {
  const secure = httpsAddress(context.request);
  // 308 keeps the method, so nothing is replayed as a GET; the browser asks again over HTTPS.
  if (secure) return new Response(null, { status: 308, headers: { Location: secure, 'Cache-Control': 'no-store' } });
  return withErrorLog(context, () => withApiRequestTiming(context.request, async () =>
    applyTransportPolicy(applyNoSniff(await refuseWhenAccessUnavailable(() => handleRequest(context, next), context, next)))), finishAfterResponse);
});
