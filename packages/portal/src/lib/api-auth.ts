import { ASSISTANT_SCRIPT_REFUSAL, aiScriptsEnabled } from './block-script-gate';
import { identifyRequest, logSkipped } from './runtime/error-log';
import { withUnsavedWorkingCopyWarnings } from './unsaved-warning';
import { organizationRequestRefusal } from './organization-access';
import { authorizeRequestTiming, measureRequestStep, measureRequestSync, withoutRequestTiming } from './runtime/request-timing';
// Auth guard for the public REST API at /api/v1/*. Mirrors the shape of
// requireSiteAccess() in lib/access.ts but auths with a bearer token instead
// of a session cookie, and binds the request to the site declared in the
// URL (not just the org).
//
// What this guard does:
//   1. Reads the Authorization header.
//   2. Verifies the token via verifyApiToken (timing-safe hash compare).
//   3. Resolves site access from the manual key scope or the personal user's
//      current membership/shares. Personal requests require an explicit org.
//   4. Loads the Site doc so callers can use site.id + site.name.
//   5. Resolves the optional ?version=<id> query into a trusted versionId,
//      refusing with 404 when the id doesn't name a version of this site.
//   6. Fires a non-blocking recordKeyUse so the UI shows last-used info.
//
// Any failure returns a 401/403 Response. Routes call this and short-circuit
// the same way they do for requireSiteAccess.

import { paths, MAIN_VERSION_ID, ARCHIVED_SITE_MESSAGE, EXTENSION_SCOPE_REGISTRY, SITE_TRANSFER_FROZEN_MESSAGE, isArchivedSite, siteTransferFrozen } from '@typeroll/shared';
import type { ExtensionScope, MemberRole, Site, SharePermission, SiteCapability } from '@typeroll/shared';
import { getStore } from './datastore';
import { json, resolveRequestedVersion, siteOwnerConflictBody, unknownVersionResponse, type SiteOwnerConflict } from './access';
import { inRequestLanguage } from './api-language';
import { apiKeyCreatedOutsideOwner, recordKeyUse, verifyApiToken, type VerifiedKey } from './api-keys';
import { CHAT_TURN_PREFIX, verifyChatTurnToken } from './chat/turn-token';
import { verifyMobileAccessToken } from './mobile-app';
import { accountAllowsDelegatedAccess } from './identity/account-standing';
import { rateLimit } from './rate-limit';
import { recordAudit, previewBody, shouldAudit } from './api-audit';
import { hydrateCanonicalSharedSites } from './shares';
import { authClientAddress } from './auth-request';
import { resolvePersonalSite } from './personal-site-access';
import type { SiteAccessKind, SiteMemberGrant } from './site-authority';
import { capabilityRefusal, siteMemberSurface, siteMemberSurfaceRefusal } from './site-member-surface';
import { organizationMembership } from './organization-session';
import { siteDesignAccess } from './member-role';
import { contentLimitRefusal, contentWriteAllowed } from './content-limit';

export interface ApiContext {
  personalUserId?: string;
  /** Organizations a personal API token is limited to; absent means all of the person's. */
  personalAllowedOrgIds?: string[];
  /** Org that owns the resolved site (owner-side). For owned sites this is
   *  the token's org; for shared-in sites accessed via an org-scoped key
   *  it's the original owner. Always the org to use for datastore paths. */
  orgId: string;
  /** Original org of the presenting token. Useful for audit ("which org's
   *  key touched this site") — differs from orgId when the token reaches
   *  a shared-in site. */
  tokenOrgId: string;
  /** Site binding of the presented key: a site id for site-scoped keys,
   *  `null` for org-scoped keys. Routes without a {siteId} URL segment
   *  (the /v1/sites listing) branch on this instead of sniffing the
   *  placeholder site fields. */
  tokenSiteId: string | null;
  siteId: string;
  site: Site & { id: string };
  versionId: string;
  keyPrefix: string;
  /** Effective site permission: manual key authority, a share's permission,
   *  or the personal user's live portal role. Mutating routes gate on this. */
  permission: SharePermission;
  /** Original request — kept on the context so route handlers can build
   *  audit entries and rate-limit-aware responses without re-threading
   *  arguments around. */
  request: Request;
  /** Stable identifier of the resource this request targets, for audit
   *  log paths. Equal to the URL pathname; doesn't include the origin. */
  path: string;
  /** Present when the caller used a scoped Extension installation credential. */
  extensionIdentity?: {
    installationId: string; extensionId?: string; scopes: ExtensionScope[];
    /** The scope this request runs under (extensionScopeForApiRequest, or an alternative such as `site:handover`). */
    scope?: ExtensionScope;
    /** The capabilities its granter held (ExtensionInstallation.capabilities); apiSiteAuthority intersects them. */
    capabilities?: SiteCapability[] | null;
  };
  /**
   * Design work below admin: a personal connection of a builder in the
   * owning organization (member-role.ts → siteDesignAccess). Admin permission
   * always designs; check with apiCanDesign.
   */
  design?: boolean;
  /**
   * How the caller reached the site: an API key ('key'), a personal
   * connection through organization membership or a share, or a site member
   * (a person given this one site). Undefined is treated as 'key'.
   */
  access?: SiteAccessKind;
  /** A site member's role and capabilities (site-authority.ts). */
  siteMember?: SiteMemberGrant | null;
  /** Site capabilities an external access provider granted (lib/access-provider); unset with built-in access. */
  grantedCapabilities?: SiteCapability[];
  /** As SiteContext.content_types: the caller changes only these content types (lib/content-limit.ts). */
  contentTypes?: string[];
  /**
   * Root routes, personal connection only: false when the person is a member
   * of the Organization without being its owner or administrator. Only the
   * Site creation routes admit such a caller (SITE_CREATION_ROUTES).
   */
  organizationAdmin?: boolean;
  /** Root routes: a read-only personal token. Site routes fold it into `permission`. */
  tokenReadOnly?: boolean;
  /**
   * The caller is a device signed in with the Typeroll app (lib/mobile-app.ts):
   * the person's own access, as in the portal. `keyPrefix` names the device's
   * connection. Account routes (lib/mobile-account.ts) admit only such a caller.
   */
  mobileApp?: boolean;
  /** When the presented access token ends (ms epoch); set for a device of the Typeroll app. */
  credentialExpiresAtMs?: number;
  /**
   * Set for a device of the Typeroll app: asks again whether the presented
   * token is still accepted (device signed in, account in good standing), for
   * a response that stays open (lib/mobile-app.ts endStreamAt).
   */
  credentialStillValid?: () => Promise<boolean>;
  /**
   * Root routes, organization and site keys: the site capabilities recorded
   * on the key at creation. Site routes carry them as `grantedCapabilities`;
   * a root route has no site to apply them to and only reports them.
   */
  keyCapabilities?: SiteCapability[];
}

/**
 * Resolve which org owns `urlSiteId` for the given token, honoring both
 * direct ownership and cross-org sharing. Returns null if the token cannot
 * reach this site at all (site-scoped key mismatch, no share, etc.).
 *
 * For site-scoped tokens, only the bound site is reachable.
 * For org-scoped tokens, owned + shared-in sites are reachable.
 *
 * A site of the token's own organization wins unless `declaredOrgId` names
 * another organization that shares a site with this id. Among shared-in sites
 * the id may name sites of several organizations (shares made before they
 * needed the recipient's acceptance): then `declaredOrgId`, the
 * Typeroll-Organization header, selects one, and without it the answer is a
 * conflict rather than whichever share comes first.
 */
async function resolveTokenSite(
  tokenOrgId: string,
  tokenSiteId: string | null,
  urlSiteId: string,
  declaredOrgId?: string,
): Promise<{
  ownerOrgId: string;
  permission: SharePermission;
  site: Site & { id: string };
} | SiteOwnerConflict | null> {
  const store = getStore();
  if (tokenSiteId !== null) {
    // Site-scoped key — only the bound site is reachable, full admin.
    if (tokenSiteId !== urlSiteId) return null;
    const site = await store.getDoc<Site>(paths.site(tokenOrgId, urlSiteId));
    if (!site) return null;
    return { ownerOrgId: tokenOrgId, permission: 'admin', site };
  }
  // Org-scoped key — check owned-by-tokenOrgId first.
  const owned = await store.getDoc<Site>(paths.site(tokenOrgId, urlSiteId));
  // The organization's own site wins, unless the request names another
  // organization that shares a site with this id with it.
  const namesAnother = Boolean(declaredOrgId) && declaredOrgId !== tokenOrgId;
  if (owned && !namesAnother) return { ownerOrgId: tokenOrgId, permission: 'admin', site: owned };
  // Fall back to shared-in via the cross-org share index. The index is only
  // the discovery hop: each entry is re-read from the owner's canonical share
  // record, as requireSiteAccess does, so a stale index cannot grant access.
  const shared = await hydrateCanonicalSharedSites(tokenOrgId);
  const matches = shared.filter((s) => s.site.id === urlSiteId);
  const organizations = [...new Set(matches.map((s) => s.share.owner_org_id))].sort();
  if (owned) {
    const named = matches.find((s) => s.share.owner_org_id === declaredOrgId);
    return named ? { ownerOrgId: named.share.owner_org_id, permission: named.share.permission, site: named.site }
      : { ownerOrgId: tokenOrgId, permission: 'admin', site: owned };
  }
  const match = organizations.length > 1 ? matches.find((s) => s.share.owner_org_id === declaredOrgId) : matches[0];
  if (!match) return organizations.length > 1 ? { conflict: { site_id: urlSiteId, organizations } } : null;
  return {
    ownerOrgId: match.share.owner_org_id,
    permission: match.share.permission,
    site: match.site,
  };
}

// Rate limits per key, sliding-window-style (lib/rate-limit uses fixed
// windows but at our scale the difference is invisible). Writes are 10x
// stricter than reads because they're the expensive thing — both for us
// and for the customer's site state.
const READ_LIMIT = 600;   // requests/min
const WRITE_LIMIT = 60;
const WINDOW_MS = 60_000;

export type GuardResult<T> = { ok: true; value: T } | { ok: false; response: Response };

function getBearer(request: Request): string | null {
  const h = request.headers.get('authorization') ?? '';
  if (!h.toLowerCase().startsWith('bearer ')) return null;
  return h.slice(7).trim() || null;
}

type VerifiedBearer = VerifiedKey & { tokenExpiresAtMs?: number };

/**
 * The credential behind a bearer token of the REST API: an API key or
 * personal token, or an access token of the Typeroll app (`trm1_`, audience
 * and scope `mobile`, lib/mobile-app.ts). No other `trm1_` token is one: an
 * MCP or build-agent token has another audience. A device's own key is
 * accepted only inside the app's token, never presented as is.
 */
async function verifyBearer(token: string, request: Request): Promise<VerifiedBearer | null> {
  if (token.startsWith('trm1_')) return verifyMobileAccessToken(token, request);
  const verified = await verifyApiToken(token);
  return verified?.mobileApp ? null : verified;
}

/** The fields a device of the Typeroll app adds to the request's context. */
function mobileContext(verified: VerifiedBearer, token: string, request: Request): Pick<ApiContext, 'mobileApp' | 'credentialExpiresAtMs' | 'credentialStillValid'> {
  if (!verified.mobileApp) return {};
  return {
    mobileApp: true, ...(verified.tokenExpiresAtMs ? { credentialExpiresAtMs: verified.tokenExpiresAtMs } : {}),
    credentialStillValid: async () => await verifyBearer(token, request) !== null,
  };
}

/**
 * Which query parameter names the *site* version on this route.
 *
 * `?version=` means the block package's semver on the blocks export route —
 * `?name=trip&version=2` packs a package, it does not select a branch. There
 * the site version travels as `?version_branch=`, the name the MCP tool has
 * always shown its callers. Everywhere else `?version=` is the site version.
 *
 * One parameter with two meanings is the defect this guard exists to stop, so
 * the two are separated on the wire rather than guessed apart by shape.
 */
function siteVersionParam(pathname: string): 'version' | 'version_branch' {
  return /\/blocks\/export\/?$/.test(pathname) ? 'version_branch' : 'version';
}

/**
 * The one map from a site API route to the Extension scope an installation
 * credential needs for it. Deny by default: a route that is not listed here is
 * unreachable with an installation credential, whatever scopes it holds.
 *
 * Matching is anchored on the part of the path AFTER `/api/v1/sites/{siteId}`.
 * The site id, page ids, form ids and branch names are customer-chosen words,
 * so a pattern matched anywhere in the full path would let a site called
 * "media" or a branch called "styles" turn `/shares` or `/versions/.../merge`
 * into a content route.
 */
const SITE_API_PATH = /^\/api\/v1\/sites\/[^/]+(\/.*)?$/;
const ID = '[^/]+';
type ExtensionRouteRule = {
  path: RegExp;
  scope: (write: boolean, method: string) => ExtensionScope | null;
};
const EXTENSION_ROUTE_RULES: ExtensionRouteRule[] = [
  { path: /^\/delivery\/inbound(?:\/[a-f0-9]{64})?$/, scope: (_w, m) => (m === 'GET' ? 'email:inbound:status' : null) },
  { path: /^\/delivery\/email$/, scope: (_w, m) => (['GET', 'POST'].includes(m) ? 'email:send' : null) },
  { path: /^\/delivery\/queues\/policy$/, scope: (_w, m) => m === 'GET' ? 'email:send' : null },
  { path: /^\/delivery\/queues(?:\/[a-f0-9]{64})?$/, scope: (_w, m) => (['GET', 'POST'].includes(m) ? 'email:send' : null) },
  { path: /^\/delivery\/email\/[a-f0-9]{64}$/, scope: (_w, m) => (m === 'GET' ? 'email:send' : null) },
  { path: /^\/extensions\/self$/, scope: (w) => (w ? null : 'extension:config:read') },
  { path: /^\/extensions\/(?:invoke|peers)$/, scope: (_w, m) => ['GET', 'POST'].includes(m) ? 'extensions:invoke' : null },
  { path: /^\/apps\/documentation$/, scope: (w) => (w ? null : 'content:read') },
  { path: /^\/(?:deploy|deploys(?:\/[^/]+)?)$/, scope: () => 'deploy:request' },
  { path: new RegExp(`^/forms/${ID}/intake-responses$`), scope: (w) => (w ? 'email:send' : 'forms:intake:read') },
  { path: new RegExp(`^/forms/${ID}/submissions(?:/${ID})?$`), scope: (w) => (w ? null : 'submissions:read') },
  { path: new RegExp(`^/forms/${ID}/(?:actions|intake)$`), scope: (w, m) => (m === 'POST' ? 'forms:execute' : w ? 'forms:write' : 'forms:read') },
  { path: new RegExp(`^/forms(?:/${ID})?$`), scope: (w) => (w ? 'forms:write' : 'forms:read') },
  // Purging media is a lifecycle action of the owning organization.
  // Originals an app keeps in the Organization's own storage: every method under the one scope, and an
  // installation reaches only its own (lib/app-originals).
  { path: /^\/app-originals(?:\/.*)?$/, scope: () => 'originals:write' },
  { path: /^\/media\/purge$/, scope: () => null },
  { path: /^\/media(?:\/.*)?$/, scope: (w) => (w ? 'media:write' : 'media:read') },
  { path: new RegExp(`^/pages/${ID}/owner-fields$`), scope: () => 'content:owner' },
  { path: new RegExp(`^/pages/${ID}/published$`), scope: (_w, m) => m === 'GET' ? 'content:read' : null },
  { path: new RegExp(`^/containers/${ID}/${ID}/blocks(?:/.*)?$`), scope: (w) => (w ? 'content:write' : 'content:read') },
  // Site fields have their own scopes: their values steer what the site shows
  // (opening hours, a booking toggle) and their definitions are site admin.
  { path: /^\/site-fields(?:\/.*)?$/, scope: (w) => (w ? 'site_fields:write' : 'site_fields:read') },
  // Live snippets change the live site at once, without a publication.
  { path: /^\/snippets(?:\/.*)?$/, scope: (w) => (w ? 'snippets:write' : 'snippets:read') },
  // The Fonts library reads like settings. Adding or removing a font file
  // records a licence confirmation, which stays with a site administrator.
  { path: /^\/fonts(?:\/.*)?$/, scope: (w) => (w ? null : 'content:read') },
  // The organization collection: an app lists entries and adds its own
  // ready-made ones (an app changes only entries it added; see
  // lib/collections). Inserting into the site stays with people.
  { path: new RegExp(`^/collection(?:/${ID}/media/${ID})?$`), scope: (_w, m) => (m === 'GET' ? 'collection:read' : null) },
  { path: /^\/collection\/import$/, scope: (_w, m) => (m === 'POST' ? 'collection:write' : null) },
  { path: new RegExp(`^/collection/${ID}$`), scope: (_w, m) => (m === 'GET' ? 'collection:read' : m === 'PATCH' || m === 'DELETE' ? 'collection:write' : null) },
  { path: /^\/collection(?:\/.*)?$/, scope: () => null },
  // Site records: the notebook, and each app's own namespace. Restoring a
  // revision stays with site administrators. Which namespaces a credential
  // reaches is decided per record type by its grants (lib/site-records/api.ts).
  { path: /^\/notebook(?:\/.*)?$/, scope: (w) => (w ? 'site:notebook:write' : 'site:notebook:read') },
  { path: /^\/records\/[^/]+\/[^/]+\/[^/]+\/revisions\/[^/]+\/restore$/, scope: () => null },
  { path: /^\/records\/notebook(?:\/.*)?$/, scope: (w) => (w ? 'site:notebook:write' : 'site:notebook:read') },
  { path: /^\/records(?:\/.*)?$/, scope: (w) => (w ? 'site:records:write' : 'site:records:read') },
  {
    path: /^\/(?:pages|content-types|partials|menus|block-types|block-templates|blocks|settings|styles)(?:\/.*)?$/,
    scope: (w) => (w ? 'content:write' : 'content:read'),
  },
];

/**
 * Narrower scopes that may stand in for the route's own scope, each limited
 * further by the route: `site:handover` reads the settings and writes only
 * their `handover` key (pages/api/v1/sites/[siteId]/settings.ts).
 */
const EXTENSION_ALTERNATIVE_SCOPES: Array<{ path: RegExp; scope: (method: string) => ExtensionScope | null }> = [
  { path: /^\/settings$/, scope: (m) => (m === 'GET' || m === 'HEAD' || m === 'PATCH' ? 'site:handover' : null) },
  // Reading records: an app that writes its own also reads them, the notebook
  // grants reach the type list, and other apps' shareable types are read
  // with site:records:shared:read. Each type is checked again per namespace.
  ...(['site:records:write', 'site:records:shared:read'] as const).map(scope => (
    { path: /^\/records(?:\/(?!notebook(?:\/|$))[^/]+(?:\/.*)?)?$/, scope: (m: string) => (m === 'GET' || m === 'HEAD' ? scope : null) })),
  { path: /^\/notebook(?:\/.*)?$/, scope: (m) => (m === 'GET' || m === 'HEAD' ? 'site:notebook:write' : null) },
  { path: /^\/records\/notebook(?:\/.*)?$/, scope: (m) => (m === 'GET' || m === 'HEAD' ? 'site:notebook:write' : null) },
  ...(['site:notebook:read', 'site:notebook:write'] as const).map(scope => (
    { path: /^\/records$/, scope: (m: string) => (m === 'GET' || m === 'HEAD' ? scope : null) })),
];

/** The scope an installation credential's request runs under: the route's own, else a held alternative; null when refused. */
export function extensionGrantedScope(pathname: string, method: string, held: readonly ExtensionScope[]): ExtensionScope | null {
  const own = extensionScopeForApiRequest(pathname, method);
  if (own && held.includes(own)) return own;
  const match = SITE_API_PATH.exec(pathname);
  const rest = (match?.[1] ?? '').replace(/\/+$/, '');
  if (!match || !rest) return null;
  for (const alternative of EXTENSION_ALTERNATIVE_SCOPES) {
    if (!alternative.path.test(rest)) continue;
    const scope = alternative.scope(method);
    if (scope && held.includes(scope)) return scope;
  }
  return null;
}

export function extensionScopeForApiRequest(pathname: string, method: string): ExtensionScope | null {
  const match = SITE_API_PATH.exec(pathname);
  if (!match) return null;
  const rest = (match[1] ?? '').replace(/\/+$/, '');
  if (!rest) return null;
  const write = method !== 'GET' && method !== 'HEAD';
  const rule = EXTENSION_ROUTE_RULES.find((candidate) => candidate.path.test(rest));
  return rule ? rule.scope(write, method) : null;
}

/**
 * The site permission an installation credential acts with on one request:
 * the minimum the matched scope requires, never more. Routes that gate on
 * `admin` therefore refuse a `content:write` or `media:write` caller, and the
 * routes no scope maps to are refused before they run.
 */
export function extensionPermissionForScope(scope: ExtensionScope): SharePermission {
  return EXTENSION_SCOPE_REGISTRY[scope]?.minimum_permission ?? 'read';
}

async function requireExtensionApiCredential(
  request: Request,
  urlSiteId: string,
  token: string,
): Promise<GuardResult<ApiContext>> {
  const ownerOrgId = request.headers.get('x-typeroll-organization-id') ?? '';
  const installationId = request.headers.get('x-typeroll-installation-id') ?? '';
  if (!ownerOrgId || !installationId || ownerOrgId.includes('/') || installationId.includes('/')) {
    return { ok: false, response: json({ error: 'Invalid or revoked token' }, 401) };
  }
  const { authenticateInstallationCredential } = await import('./extensions/auth');
  let authenticated: Awaited<ReturnType<typeof authenticateInstallationCredential>>;
  try {
    authenticated = await authenticateInstallationCredential({
      ownerOrgId,
      siteId: urlSiteId,
      installationId,
      credential: token,
    });
  } catch (error) {
    logSkipped('api-auth/requireExtensionApiCredential/authenticateInstallationCredential', error);
    return { ok: false, response: json({ error: 'Invalid or revoked token' }, 401) };
  }
  const pathname = new URL(request.url).pathname;
  // The scope map reads the path after the site segment; that segment must
  // name the site this request was routed to, or the two could disagree.
  let pathSiteId: string | null = null;
  try { pathSiteId = decodeURIComponent(pathname.split('/')[4] ?? ''); } catch { pathSiteId = null; }
  const requiredScope = pathSiteId === urlSiteId ? extensionGrantedScope(pathname, request.method, authenticated.scopes) : null;
  if (!requiredScope) {
    return { ok: false, response: json({ error: 'Extension credential lacks the required scope' }, 403) };
  }
  const site = await getStore().getDoc<Site>(paths.site(ownerOrgId, urlSiteId));
  if (!site) return { ok: false, response: json({ error: 'Invalid or revoked token' }, 401) };
  const resolvedVersion = await resolveRequestedVersion(
    ownerOrgId, urlSiteId,
    new URL(request.url).searchParams.get(siteVersionParam(pathname)),
  );
  if (!resolvedVersion.ok) {
    return { ok: false, response: unknownVersionResponse(resolvedVersion.requested) };
  }
  const versionId = resolvedVersion.versionId;
  const isWrite = request.method !== 'GET' && request.method !== 'HEAD';
  // An archived site is inspectable but frozen, for an installation exactly
  // as for a person. Refused before the rate-limit bucket: a write that can
  // never succeed should not spend the installation's budget.
  if (isWrite && isArchivedSite(site)) {
    return { ok: false, response: json({ error: ARCHIVED_SITE_MESSAGE }, 409) };
  }
  if (isWrite && siteTransferFrozen(site)) {
    return { ok: false, response: json({ error: SITE_TRANSFER_FROZEN_MESSAGE, code: 'site_transfer_in_progress' }, 409) };
  }
  const limit = await rateLimit(`${isWrite ? 'ew' : 'er'}:${installationId}`, isWrite ? WRITE_LIMIT : READ_LIMIT, WINDOW_MS, { scope: paths.site(ownerOrgId, urlSiteId) });
  if (!limit.allowed) return { ok: false, response: json({ error: 'Rate limit exceeded' }, 429) };
  // Block code (an Embed block's JavaScript and other fields a block type
  // declares as code) stays with site administrators, on every content route.
  if (isWrite && requiredScope === 'content:write') {
    const refused = await installationCodeRefusal(request, pathname, { orgId: ownerOrgId, siteId: urlSiteId, versionId });
    if (refused) return { ok: false, response: refused };
  }
  return {
    ok: true,
    value: {
      orgId: ownerOrgId,
      tokenOrgId: ownerOrgId,
      tokenSiteId: urlSiteId,
      siteId: urlSiteId,
      site,
      versionId,
      keyPrefix: `extension:${installationId}`,
      permission: extensionPermissionForScope(requiredScope),
      request,
      path: pathname,
      extensionIdentity: {
        installationId, extensionId: authenticated.installation.extension_id, scopes: authenticated.scopes, scope: requiredScope,
        capabilities: Array.isArray(authenticated.installation.capabilities) ? authenticated.installation.capabilities : null,
      },
    },
  };
}

/**
 * A 403 when an installation credential's JSON body would add or change block
 * code (lib/installation-script-guard.ts), else null. The body is read from a
 * clone whatever its declared content type, because routes parse JSON without
 * checking it; a body that is not JSON carries no block tree.
 */
async function installationCodeRefusal(
  request: Request,
  pathname: string,
  ctx: { orgId: string; siteId: string; versionId: string },
  message?: string,
  code = 'installation_code_refused',
): Promise<Response | null> {
  let body: unknown;
  try { body = JSON.parse(await request.clone().text()); } catch { return null; }
  const { INSTALLATION_SCRIPT_REFUSAL, installationCodeWrites } = await import('./installation-script-guard');
  const rest = (SITE_API_PATH.exec(pathname)?.[1] ?? '').replace(/\/+$/, '');
  const refused = await installationCodeWrites(ctx, rest, body);
  return refused.length ? json({ error: message ?? INSTALLATION_SCRIPT_REFUSAL, code, details: { paths: refused } }, 403) : null;
}

function clientIp(request: Request): string | undefined {
  // The leftmost X-Forwarded-For value is whatever the client wrote. Only the
  // configured trusted proxy hops are believed (AUTH_TRUST_PROXY_HOPS); with
  // none configured no address is recorded rather than a forged one.
  return authClientAddress(request, '') || undefined;
}

/**
 * Lighter variant for routes that don't have a {siteId} URL segment.
 * Verifies the token and returns the site it's bound to. Useful only for
 * the /v1/sites listing endpoint — every other route should use
 * requireApiKey which also enforces "URL site == token site".
 */
/**
 * An optional declaration of the organization the caller believes it is
 * addressing, checked against the one the key actually resolves to.
 *
 * A site id is unique within an organization and not across them. `moveria-se`
 * exists in two, and on 2026-09-21 a shared key resolved it to the wrong one,
 * succeeded, and produced an internally coherent measurement of a different
 * site that refuted a correct bug report. Nothing in the request or the
 * response said which organization had been reached.
 *
 * Carried in a header rather than the path, because the path is not changing:
 * not API routes, not media URLs. Absent, behaviour is exactly as before, so
 * no existing caller breaks. Present and wrong, the request fails instead of
 * quietly doing the right thing to the wrong site.
 *
 * 409 rather than 403: the caller is authorized and the request is well
 * formed. What conflicts is its belief about where it is pointed.
 */
export const ORGANIZATION_HEADER = 'Typeroll-Organization';

export function organizationMismatch(request: Request, resolvedOrgId: string): Response | null {
  const declared = request.headers.get(ORGANIZATION_HEADER)?.trim();
  if (!declared || declared === resolvedOrgId) return null;
  return json(
    {
      error: `This key resolves to organization "${resolvedOrgId}", not the declared "${declared}". `
        + 'A site id is unique within an organization and not across them, so the same id may name a different site here.',
      declared_organization: declared,
      resolved_organization: resolvedOrgId,
    },
    409,
  );
}

/**
 * Root routes a personal connection of any member of the Organization may
 * call, as any member may open the portal's New site page: the route then
 * asks authorizeSiteCreation (lib/access-provider/site-creation.ts), which
 * decides exactly as the portal does. Every other root route needs an owner
 * or administrator.
 */
const SITE_CREATION_ROUTES: Record<string, string> = {
  '/api/v1/sites': 'POST',
  '/api/v1/sites/create-and-migrate': 'POST',
  '/api/v1/sites/create-and-plan': 'POST',
  '/api/v1/organization/access-groups': 'GET',
};

async function resolveAnyApiKey(request: Request): Promise<GuardResult<ApiContext>> {
  const token = getBearer(request);
  if (!token) {
    return {
      ok: false,
      response: json(
        { error: 'Missing bearer token. Send Authorization: Bearer typeroll_live_<...>' },
        401,
      ),
    };
  }
  if (token.startsWith('tri_')) {
    return { ok: false, response: json({ error: 'Extension credentials require a site-bound API route' }, 403) };
  }
  const verified = await verifyBearer(token, request);
  if (!verified) {
    return { ok: false, response: json({ error: 'Invalid or revoked token' }, 401) };
  }
  if (verified.personalUserId) {
    const pathname = new URL(request.url).pathname.replace(/\/$/, '');
    const accessRead = request.method === 'GET' && pathname === '/api/v1/access';
    const discovery = request.method === 'GET' && ['/api/v1/sites', '/api/v1/organizations'].includes(pathname);
    // Discovery lists everything the person can reach; it never takes an organization from the request.
    const orgId = discovery ? '' : request.headers.get(ORGANIZATION_HEADER)?.trim() || '';
    if (orgId && verified.allowedOrgIds && !verified.allowedOrgIds.includes(orgId)) {
      return { ok: false, response: json({ error: `This token is not allowed to use organization "${orgId}".`, code: 'token_organization_not_allowed' }, 403) };
    }
    const membership = orgId ? await organizationMembership(verified.personalUserId, orgId) : null;
    // Root routes historically trust org API keys as administrators. Keep that
    // invariant; personal discovery is the only exception and never mutates.
    // Anyone may leave an organization (lib/members.ts refuses the last owner).
    const leaving = request.method === 'DELETE' && pathname === `/api/v1/organization/members/${encodeURIComponent(verified.personalUserId)}`;
    const organizationAdmin = !!membership && ['owner', 'admin'].includes(membership.role);
    const siteCreation = SITE_CREATION_ROUTES[pathname] === request.method;
    if (!discovery && (!membership || (!accessRead && !leaving && !siteCreation && !organizationAdmin))) {
      return { ok: false, response: json({ error: 'Select an organization where you are an owner or administrator using Typeroll-Organization.' }, 403) };
    }
    const isWrite = request.method !== 'GET' && request.method !== 'HEAD';
    if (isWrite && verified.readOnly) return { ok: false, response: json({ error: 'This token is read-only.', code: 'token_read_only' }, 403) };
    const rl = await rateLimit(`${isWrite ? 'w' : 'r'}:${verified.prefix}`, isWrite ? WRITE_LIMIT : READ_LIMIT, WINDOW_MS);
    if (!rl.allowed) return { ok: false, response: json({ error: 'Rate limit exceeded' }, 429) };
    return { ok: true, value: {
      personalUserId: verified.personalUserId, personalAllowedOrgIds: verified.allowedOrgIds, orgId, tokenOrgId: orgId, tokenSiteId: null,
      siteId: '', site: { id: '' } as Site & { id: string }, versionId: MAIN_VERSION_ID,
      keyPrefix: verified.prefix, permission: discovery || accessRead ? 'read' : organizationAdmin || leaving ? 'admin' : isWrite ? 'write' : 'read', request, path: pathname,
      ...(discovery ? {} : { organizationAdmin }),
      ...(verified.readOnly ? { tokenReadOnly: true } : {}),
      ...mobileContext(verified, token, request),
    } };
  }
  // Checked against the token's own organization here: with no site in the
  // URL, "which organization am I on" is a question about the key itself, and
  // it is the question a caller listing sites is usually asking.
  const declaredMismatch = organizationMismatch(request, verified.orgId);
  if (declaredMismatch) return { ok: false, response: declaredMismatch };

  // For org-scoped tokens we have no specific site yet — return a context
  // where site fields are placeholders; the listing route branches on
  // tokenSiteId and resolves its reach via listAllowedSites instead of
  // reading the placeholder. Site-scoped tokens still load the single site
  // they're bound to.
  const store = getStore();
  let site: Site & { id: string };
  let ownerOrgId = verified.orgId;
  let siteId: string;
  if (verified.siteId === null) {
    siteId = '';
    site = { id: '', name: '', hosting_adapter: 'cloudflare', created_at: '' } as Site & { id: string };
  } else {
    const loaded = await store.getDoc<Site>(paths.site(verified.orgId, verified.siteId));
    if (!loaded) return { ok: false, response: json({ error: 'Invalid or revoked token' }, 401) };
    site = loaded;
    siteId = verified.siteId;
    ownerOrgId = verified.orgId;
  }

  const isWrite = request.method !== 'GET' && request.method !== 'HEAD';
  const limit = isWrite ? WRITE_LIMIT : READ_LIMIT;
  const rl = await rateLimit(`${isWrite ? 'w' : 'r'}:${verified.prefix}`, limit, WINDOW_MS);
  if (!rl.allowed) {
    const retryAfter = Math.ceil((rl.resetAt - Date.now()) / 1000);
    return {
      ok: false,
      response: new Response(
        JSON.stringify({ error: 'Rate limit exceeded', retry_after_seconds: retryAfter }),
        { status: 429, headers: { 'Content-Type': 'application/json', 'Retry-After': String(retryAfter) } },
      ),
    };
  }

  void withoutRequestTiming(() => recordKeyUse(verified.orgId, verified.siteId, verified.prefix, clientIp(request)));
  return {
    ok: true,
    value: {
      orgId: ownerOrgId,
      tokenOrgId: verified.orgId,
      tokenSiteId: verified.siteId,
      siteId,
      site,
      versionId: MAIN_VERSION_ID,
      keyPrefix: verified.prefix,
      permission: 'admin',
      ...(verified.capabilities ? { keyCapabilities: verified.capabilities } : {}),
      request,
      path: new URL(request.url).pathname,
    },
  };
}

export interface RequireApiKeyOptions {
  /**
   * Let a write through on an archived site. Only for the routes that act on
   * the lifecycle itself — restoring, and purging media of a retired site —
   * which then gate on `requireApiSiteLifecycleChange`. Mirrors the session
   * side, where those routes use requireSiteLifecycleChange instead of
   * requirePermission. Extension credentials are never let through.
   */
  allowArchivedWrites?: boolean;
  /**
   * A POST that only computes an answer and writes nothing (validating or
   * previewing a block type definition). It counts as a read: a read-only
   * share may call it, an archived site answers it, and it uses the read
   * rate-limit bucket.
   */
  sideEffectFree?: boolean;
  /**
   * The site capability that authorizes this write on its own (publishing
   * needs `publish`). A site member holding it may write here even when their
   * role only reads; a read-only token still cannot.
   */
  capability?: SiteCapability;
  /**
   * The route authorizes the write by who the caller is: a site member
   * leaving the site. Lets a viewer through the read-only check; the route
   * must refuse anything but the caller's own record.
   */
  siteMemberSelfService?: boolean;
  /**
   * A POST a caller with read permission may make, because the route decides
   * by what is opened: launching an app page, which asks for its own
   * `minimum_permission` as opening it in the portal does. It stays a write
   * for the archive and transfer freeze and for the rate limit. A read-only
   * token calls it as a reader.
   */
  readerAllowed?: boolean;
  /**
   * A POST that stores nothing: it needs write permission and respects the
   * archive and transfer freeze like any write, but is counted in the read
   * rate-limit bucket (minting a preview link signs a token and costs what
   * one preview view costs).
   */
  readRateLimit?: boolean;
}

/**
 * True for a call of the built-in assistant (lib/chat/turn-token.ts) on a site that has not switched on
 * "Allow AI to write block scripts". Such a call may not add or change code that runs in visitors' browsers.
 */
export function assistantCodeGated(ctx: { keyPrefix: string; site: Pick<Site, 'ai_scripts_enabled'> }): boolean {
  return isAssistantCall(ctx) && !aiScriptsEnabled(ctx.site);
}

/** True for a call the built-in assistant makes for a person. */
export function isAssistantCall(ctx: { keyPrefix: string }): boolean {
  return ctx.keyPrefix.startsWith('chat-');
}

/** A chat turn token as a personal credential; null unless it is valid for this site and organization. */
async function chatTurnKey(token: string, urlSiteId: string, declaredOrg: string | undefined): Promise<VerifiedKey | null> {
  const grant = verifyChatTurnToken(token);
  if (!grant || grant.siteId !== urlSiteId || grant.orgId !== declaredOrg) return null;
  // As for any delegated credential: a disabled account or revoked credentials end it at once.
  if (!await accountAllowsDelegatedAccess(grant.userId, grant.issuedAt)) return null;
  identifyRequest({ key: 'chat', user_id: grant.userId });
  return { orgId: '', siteId: null, prefix: `chat-${grant.userId}`, personalUserId: grant.userId };
}

/** What apiAccessRefusal reads: the caller's access to one site and what the route asks for. */
export interface ApiAccessQuestion {
  /** A request that changes something (not GET, HEAD or a side-effect-free POST). */
  isWrite: boolean;
  /** The permission after a read-only token and a content limit were applied. */
  permission: SharePermission;
  /** A read-only personal token. */
  readOnly: boolean;
  /** Set for a site member: their grant. */
  siteMember: SiteMemberGrant | null;
  /** A person limited to these content types (lib/content-limit.ts). */
  contentTypes?: readonly string[];
  /** The site capabilities an external access provider granted the person. */
  providerCapabilities?: readonly SiteCapability[];
  /** RequireApiKeyOptions.capability and .siteMemberSelfService of the route. */
  capability?: SiteCapability;
  siteMemberSelfService?: boolean;
}

/**
 * The 403 body when the caller's role does not allow the request, or null.
 * The one decision of the site guard (resolveApiKey) about roles; the Site
 * list (lib/site-actions.ts) asks it too, so `can` there cannot disagree with
 * what the routes answer.
 */
export function apiAccessRefusal(q: ApiAccessQuestion): Record<string, unknown> | null {
  const memberCapabilities = q.siteMember?.capabilities ?? [];
  const limitedMayPublish = !!q.contentTypes && !q.readOnly && q.capability === 'publish'
    && !!q.providerCapabilities?.includes('publish');
  const siteMemberMayWrite = !!q.siteMember && !q.readOnly && (
    !!q.siteMemberSelfService
    || (q.capability !== undefined && memberCapabilities.includes(q.capability)));
  // A site member without the capability the route names is told which one
  // is missing, whatever their role, as the portal does.
  if (q.siteMember && q.capability !== undefined && !q.readOnly && !memberCapabilities.includes(q.capability)) {
    return capabilityRefusal(q.capability);
  }
  if (q.isWrite && q.permission === 'read' && q.contentTypes && !q.readOnly && !siteMemberMayWrite && !limitedMayPublish) {
    return contentLimitRefusal(q.contentTypes);
  }
  if (q.isWrite && q.permission === 'read' && !siteMemberMayWrite && !limitedMayPublish) {
    return { error: 'This token has read-only access to this site' };
  }
  return null;
}

async function resolveApiKey(
  request: Request,
  urlSiteId: string | undefined,
  options: RequireApiKeyOptions = {},
): Promise<GuardResult<ApiContext>> {
  if (!urlSiteId) {
    return { ok: false, response: json({ error: 'Missing siteId' }, 400) };
  }
  const token = getBearer(request);
  if (!token) {
    // 401 vs 403: missing credential is 401 ("authenticate"); valid but
    // wrong-site is 403 ("authenticated but forbidden").
    return {
      ok: false,
      response: json(
        { error: 'Missing bearer token. Send Authorization: Bearer typeroll_live_<...>' },
        401,
      ),
    };
  }
  if (token.startsWith('tri_')) return requireExtensionApiCredential(request, urlSiteId, token);
  const declaredOrg = request.headers.get(ORGANIZATION_HEADER)?.trim();
  // The built-in assistant's own calls (lib/chat/turn-token.ts) are the
  // person's, on the one site their conversation belongs to.
  const verified = token.startsWith(CHAT_TURN_PREFIX)
    ? await chatTurnKey(token, urlSiteId, declaredOrg)
    : await verifyBearer(token, request);
  if (!verified) {
    return { ok: false, response: json({ error: 'Invalid or revoked token' }, 401) };
  }
  if (verified.personalUserId && !declaredOrg) {
    return { ok: false, response: json({ error: 'Select a site first. Personal connections require Typeroll-Organization.' }, 400) };
  }
  if (verified.personalUserId && verified.allowedOrgIds && !verified.allowedOrgIds.includes(declaredOrg!)) {
    return { ok: false, response: json({ error: `This token is not allowed to use organization "${declaredOrg}".`, code: 'token_organization_not_allowed' }, 403) };
  }
  const resolved = verified.personalUserId
    ? await resolvePersonalSite(verified.personalUserId, declaredOrg!, urlSiteId, verified.allowedOrgIds)
    : await resolveTokenSite(verified.orgId, verified.siteId, urlSiteId, declaredOrg);
  if (resolved && 'conflict' in resolved) {
    // 409 as for a declared organization that does not match: the key reaches
    // the site, but the id alone does not say which organization's.
    return { ok: false, response: json(siteOwnerConflictBody(resolved.conflict), 409) };
  }
  if (!resolved) {
    // The key itself is valid, so say the Site is out of reach rather than
    // blaming the key: an agent told its key is revoked switches credentials
    // and can end up in the wrong Organization. The answer is the same for a
    // Site that does not exist and one owned by another Organization.
    return { ok: false, response: json({
      error: verified.siteId !== null
        ? `This key is bound to Site ${verified.siteId}. Use a key for Site ${urlSiteId}.`
        : `No Site ${urlSiteId} is available to this key's Organization. List reachable Sites with GET /api/v1/sites.`,
      code: 'site_not_found',
      ...(verified.personalUserId ? {} : { details: { organization_id: verified.orgId } }),
    }, 404) };
  }
  const { ownerOrgId, site } = resolved;
  const personalGrant = 'access' in resolved
    ? resolved as { access: SiteAccessKind; siteMember?: SiteMemberGrant }
    : null;
  // A read-only personal token reads, whatever the person's role.
  let permission: SharePermission = verified.readOnly ? 'read' : resolved.permission;
  const declaredMismatch = organizationMismatch(request, ownerOrgId);
  if (declaredMismatch) return { ok: false, response: declaredMismatch };

  // ?version=<id> resolves through the one resolver in lib/access. An id that
  // doesn't name a version of this site is refused with 404 rather than
  // answered about main: 98 v1 routes come through here and 70 of them write,
  // so a lenient fallback turns a stale branch name into a silent write to
  // production main. The advisory cookie path keeps its fallback; an explicit
  // query parameter does not.
  const url = new URL(request.url);
  const resolvedVersion = await resolveRequestedVersion(
    ownerOrgId, urlSiteId, url.searchParams.get(siteVersionParam(url.pathname)),
  );
  if (!resolvedVersion.ok) {
    return { ok: false, response: unknownVersionResponse(resolvedVersion.requested) };
  }
  const versionId = resolvedVersion.versionId;

  // Block writes through a read-only share before any rate-limit work —
  // a write rejected at the share level shouldn't even consume the write
  // bucket. For site-scoped keys permission is always 'admin'.
  const isWrite = request.method !== 'GET' && request.method !== 'HEAD' && !options.sideEffectFree;
  if (personalGrant?.access === 'site_member') {
    const surface = siteMemberSurface(url.pathname, personalGrant.siteMember?.capabilities ?? []);
    if (!surface.allowed) {
      const body = siteMemberSurfaceRefusal(surface);
      return { ok: false, response: json(body, 403) };
    }
  }
  // A person limited to some content types reads; a request that changes one of their pages writes.
  const contentTypes = verified.personalUserId
    ? (resolved as { contentTypes?: string[] }).contentTypes ?? personalGrant?.siteMember?.content_types : undefined;
  if (isWrite && contentTypes && !verified.readOnly && await contentWriteAllowed({
    pathname: url.pathname, method: request.method, orgId: ownerOrgId, siteId: urlSiteId, versionId,
    limit: contentTypes, uploaders: [verified.personalUserId!, `api-key:${verified.prefix}`],
  })) permission = 'write';
  const refusal = apiAccessRefusal({
    isWrite: isWrite && !options.readerAllowed, permission, readOnly: !!verified.readOnly,
    siteMember: personalGrant?.access === 'site_member' ? personalGrant.siteMember ?? { role: 'viewer', capabilities: [] } : null,
    contentTypes, providerCapabilities: (resolved as { capabilities?: SiteCapability[] }).capabilities,
    capability: options.capability, siteMemberSelfService: options.siteMemberSelfService,
  });
  if (refusal) return { ok: false, response: json(refusal, 403) };
  // Same rule as the session API: archived means frozen, not hidden. Without
  // this an API key or an MCP agent would keep writing to a site the portal
  // no longer shows anyone.
  if (isWrite && isArchivedSite(site) && !options.allowArchivedWrites) {
    return { ok: false, response: json({ error: ARCHIVED_SITE_MESSAGE }, 409) };
  }
  // Frozen while a transfer to another Organization executes; nothing bypasses it.
  if (isWrite && siteTransferFrozen(site)) {
    return { ok: false, response: json({ error: SITE_TRANSFER_FROZEN_MESSAGE, code: 'site_transfer_in_progress' }, 409) };
  }
  // Rate limit per key. Reads and writes share separate buckets so a
  // chatty read agent doesn't starve a deploy-trigger write.
  const countedAsWrite = isWrite && !options.readRateLimit;
  const bucketKey = `${countedAsWrite ? 'w' : 'r'}:${verified.prefix}`;
  const limit = countedAsWrite ? WRITE_LIMIT : READ_LIMIT;
  const rl = await rateLimit(bucketKey, limit, WINDOW_MS);
  if (!rl.allowed) {
    const retryAfter = Math.ceil((rl.resetAt - Date.now()) / 1000);
    return {
      ok: false,
      response: new Response(
        JSON.stringify({
          error: 'Rate limit exceeded',
          limit,
          window_seconds: WINDOW_MS / 1000,
          retry_after_seconds: retryAfter,
        }),
        {
          status: 429,
          headers: {
            'Content-Type': 'application/json',
            'Retry-After': String(retryAfter),
            'X-RateLimit-Limit': String(limit),
            'X-RateLimit-Remaining': '0',
            'X-RateLimit-Reset': String(Math.floor(rl.resetAt / 1000)),
          },
        },
      ),
    };
  }

  // Telemetry fire-and-forget. Failures here must NOT affect the response.
  void withoutRequestTiming(() => recordKeyUse(verified.orgId, verified.siteId, verified.prefix, clientIp(request)));
  // A provider's grant for a person; for an organization or site key, what its creator held (api-keys.ts).
  const grantedCapabilities = verified.personalUserId
    ? 'capabilities' in resolved ? (resolved as { capabilities?: SiteCapability[] }).capabilities : undefined
    : verified.capabilities;

  // The built-in assistant writes block code only where the site allows it
  // (lib/block-script-gate.ts), on every route that takes a block tree.
  if (assistantCodeGated({ keyPrefix: verified.prefix, site }) && request.method !== 'GET' && request.method !== 'HEAD') {
    const refused = await installationCodeRefusal(request, new URL(request.url).pathname, { orgId: ownerOrgId, siteId: urlSiteId, versionId }, ASSISTANT_SCRIPT_REFUSAL, 'assistant_code_refused');
    if (refused) return { ok: false, response: refused };
  }

  return {
    ok: true,
    value: {
      orgId: ownerOrgId,
      // A site member has no organization: '' never equals the owner, so the
      // owner-side checks (isApiSiteOwner, requireApiCollection) refuse.
      tokenOrgId: 'accessOrgId' in resolved && typeof resolved.accessOrgId === 'string' ? resolved.accessOrgId : verified.orgId,
      access: personalGrant?.access ?? 'key',
      siteMember: personalGrant?.siteMember ?? null,
      personalUserId: verified.personalUserId,
      tokenSiteId: verified.siteId,
      siteId: urlSiteId,
      site,
      versionId,
      keyPrefix: verified.prefix,
      permission,
      design: personalGrant?.siteMember
        ? permission !== 'read' && personalGrant.siteMember.role === 'builder'
        : typeof (resolved as { design?: boolean }).design === 'boolean'
          // An external access provider's grant decides design work (lib/access-provider).
          ? permission !== 'read' && (resolved as { design?: boolean }).design === true
          : siteDesignAccess(permission, (resolved as { role?: MemberRole }).role),
      ...(grantedCapabilities ? {
        // A read-only token keeps only what reading allows.
        grantedCapabilities: grantedCapabilities.filter(capability => !verified.readOnly || capability === 'forms'),
      } : {}),
      ...(contentTypes ? { contentTypes } : {}),
      ...mobileContext(verified, token, request),
      request,
      path: new URL(request.url).pathname,
    },
  };
}

/**
 * Whether an API caller may do design work on the site: admin permission (an
 * organization or site key, an admin share, an owner or administrator's
 * personal connection), or a builder's personal connection.
 */
export function apiCanDesign(ctx: Pick<ApiContext, 'permission' | 'design'>): boolean {
  return ctx.permission === 'admin' || ctx.design === true;
}

/**
 * The organization collection over the API: an organization API key of the
 * owning organization, a personal connection of an owner, administrator or
 * builder there, or an app installation on one of its sites with the
 * `collection:*` scopes (lib/collections checks what an app may change).
 * A share never qualifies, nor does a site-scoped key: both are given one
 * site, not the organization's collection. Refused as 404.
 */
export function requireApiCollection(ctx: ApiContext): GuardResult<ApiContext> {
  const refused = { ok: false as const, response: apiError('Not found', 404, ctx, { code: 'not_found' }) };
  if (ctx.access === 'site_member' || ctx.orgId !== ctx.tokenOrgId) return refused;
  if (ctx.extensionIdentity) return ctx.extensionIdentity.extensionId ? { ok: true, value: ctx } : refused;
  if (!ctx.personalUserId && ctx.tokenSiteId !== null) return refused;
  if (!apiCanDesign(ctx)) return refused;
  return { ok: true, value: ctx };
}

/**
 * True when the caller acts for the organization that owns the site: an
 * org-scoped key of that organization, a site-scoped key the owning
 * organization minted, or a personal connection through owner-organization
 * membership. False for any caller that reaches the site through a cross-org
 * share, for a site key minted through a share (see apiKeyCreatedOutsideOwner)
 * and for Extension installation credentials. Owner-only actions (sharing the
 * site, minting credentials, changing its lifecycle) gate on this as well as
 * on `admin`.
 *
 * Site-scoped keys are stored under the owning organization whoever minted
 * them. Before minting was restricted to the owner, an administrator of a
 * share recipient could mint one, and it would pass the organization check.
 */
export async function isApiSiteOwner(ctx: ApiContext): Promise<boolean> {
  if (ctx.extensionIdentity || ctx.access === 'site_member' || ctx.orgId !== ctx.tokenOrgId) return false;
  if (!ctx.personalUserId && ctx.tokenSiteId !== null
    && await apiKeyCreatedOutsideOwner(ctx.orgId, ctx.tokenSiteId, ctx.keyPrefix)) return false;
  return true;
}

/**
 * API-key counterpart of lib/access.ts → requireSiteLifecycleChange, for
 * archiving, restoring and purging a retired site's media.
 *
 * Owner-organization admins only, exactly as in the portal: an org-scoped key
 * of the owning organization or a site-scoped key it minted (both resolve to
 * `admin`). A key that reaches the site through a cross-org share is refused
 * however privileged the share, and so is an Extension installation
 * credential (see isApiSiteOwner).
 */
export async function requireApiSiteLifecycleChange(ctx: ApiContext): Promise<GuardResult<ApiContext>> {
  if (!await isApiSiteOwner(ctx)) {
    return { ok: false, response: apiError('Only the owning organization can change a site lifecycle', 403, ctx) };
  }
  if (ctx.permission !== 'admin') {
    return { ok: false, response: apiError('Insufficient permission (admin required)', 403, ctx) };
  }
  return { ok: true, value: ctx };
}

export const OWNER_AUTHORITY_REQUIRED = 'owner_authority_required';

/**
 * Owner authority over the site: a personal connection (an MCP connection or
 * a personal API token) of a person who is, right now, an owner of the
 * organization that owns the site. Checked against the live Member document
 * whether or not the organization enforces roles, because owner is the one
 * role every organization has.
 *
 * Organization and site API keys are refused: they carry no person, and an
 * administrator can mint them. So are cross-organization shares and Extension
 * installation credentials, however privileged.
 */
export async function requireApiOwnerAuthority(ctx: ApiContext, action: string): Promise<GuardResult<ApiContext>> {
  const refuse = (message: string) => ({ ok: false as const, response: apiError(message, 403, ctx, { code: OWNER_AUTHORITY_REQUIRED }) });
  if (!await isApiSiteOwner(ctx)) return refuse(`Only an owner of the organization that owns this site can ${action}.`);
  if (!ctx.personalUserId) {
    return refuse(`Only an organization owner can ${action}, through their own MCP connection or personal API token. Organization and site API keys cannot.`);
  }
  const membership = await organizationMembership(ctx.personalUserId, ctx.orgId);
  if (membership?.role !== 'owner') return refuse(`Only an owner of the organization that owns this site can ${action}.`);
  return { ok: true, value: ctx };
}

/**
 * Build a JSON response with the audit log fired off for writes. Use this
 * instead of `json()` in /api/v1 handlers so the audit happens at the same
 * point the response is sent.
 *
 * The `bodyForAudit` is the parsed request body that the route already
 * read; we don't re-read the request stream here. Pass `undefined` for
 * GETs (they're filtered out by shouldAudit anyway).
 */
/**
 * Which site, in which organization, this call actually reached.
 *
 * A site id is unique within an organization, not across them, and
 * resolveTokenSite deliberately prefers the token's own org — that is the
 * tenant boundary working. The hazard is not cross-tenant access, it's
 * ambiguity: an integrator holding a key for the wrong organization, using an
 * id that exists in both, edits the wrong site and gets a 200 with nothing in
 * the response to say so.
 *
 * The site header is omitted rather than sent empty for org-scoped listing
 * contexts, whose site fields are placeholders. A header that is sometimes a
 * lie is worse than one that is sometimes absent.
 */
export function apiIdentityHeaders(ctx: Pick<ApiContext, 'orgId' | 'siteId'>): Record<string, string> {
  return {
    'Typeroll-Organization-Id': ctx.orgId,
    ...(ctx.siteId ? { 'Typeroll-Site-Id': ctx.siteId } : {}),
  };
}

/**
 * Stamp identity onto a response this module did not build — a delegated
 * handler, or a raw body like the export archive.
 *
 * Exists because apiResponse is the seam for 101 of the 105 v1 routes and not
 * for the other four, and those four are where extension integrators work.
 * Rebuilds rather than mutates: a Response's headers are immutable once it has
 * been constructed by some code paths.
 */
export function withApiIdentity(ctx: Pick<ApiContext, 'orgId' | 'siteId'>, response: Response): Response {
  const headers = new Headers(response.headers);
  for (const [name, value] of Object.entries(apiIdentityHeaders(ctx))) headers.set(name, value);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

export function apiResponse(
  ctx: ApiContext,
  data: unknown,
  status = 200,
  bodyForAudit?: unknown,
): Response {
  if (shouldAudit(ctx.request.method)) {
    void withoutRequestTiming(() => recordAudit({
      orgId: ctx.orgId,
      siteId: ctx.siteId,
      keyPrefix: ctx.keyPrefix,
      actorUserId: ctx.personalUserId,
      method: ctx.request.method,
      path: ctx.path,
      status,
      ip: clientIp(ctx.request),
      userAgent: ctx.request.headers.get('user-agent') ?? undefined,
      bodyPreview: previewBody(bodyForAudit),
    }));
  }
  // A successful write that left an unsaved draft says so (lib/unsaved-warning.ts).
  const answer = status >= 200 && status < 300 ? withUnsavedWorkingCopyWarnings(data, { method: ctx.request.method, path: ctx.path }) : data;
  // The texts a person reads, in the caller's language when the request names one (lib/api-language.ts).
  return measureRequestSync('response', () => new Response(JSON.stringify(inRequestLanguage(answer)), {
    status,
    headers: { 'Content-Type': 'application/json', ...apiIdentityHeaders(ctx) },
  }));
}

/** Convenience for "this argument was malformed" responses that DON'T need
 *  to go through the audit log (no write was attempted). */
export function apiError(message: string, status = 400, ctx?: Pick<ApiContext, 'orgId' | 'siteId'>, extra?: { code?: string; details?: Record<string, unknown> }): Response {
  // `ctx` is optional because many callers raise before a site is resolved.
  // Pass it wherever one exists: a 404 is precisely when the caller wants to
  // know which site was consulted, since the thing they asked for may well
  // exist on the site they meant. `extra` adds a stable `code` and `details`.
  const body = { error: message, ...(extra?.code ? { code: extra.code } : {}), ...(extra?.details ? { details: extra.details } : {}) };
  return ctx ? withApiIdentity(ctx, json(body, status)) : json(body, status);
}

/**
 * Resolve every site a token can act on, together with its permission level.
 * Used by the hosted MCP route to build the per-tool-call `siteId ∈ allowed`
 * guard. For site-scoped tokens this is a single-entry list with permission
 * `'admin'`; for org-scoped tokens it's all owned sites + shared-in sites
 * (with each share's permission carried through).
 */
export async function listAllowedSites(
  tokenOrgId: string,
  tokenSiteId: string | null,
): Promise<Array<{
  siteId: string;
  ownerOrgId: string;
  permission: SharePermission;
  site: Site & { id: string };
}>> {
  const store = getStore();
  if (tokenSiteId !== null) {
    const site = await store.getDoc<Site>(paths.site(tokenOrgId, tokenSiteId));
    if (!site) return [];
    return [{ siteId: tokenSiteId, ownerOrgId: tokenOrgId, permission: 'admin', site }];
  }
  const owned = await store.listDocs<Site>(paths.sites(tokenOrgId));
  const shared = await hydrateCanonicalSharedSites(tokenOrgId);
  return [
    ...owned.map((s) => ({
      siteId: s.id,
      ownerOrgId: tokenOrgId,
      permission: 'admin' as const,
      site: s,
    })),
    ...shared.map(({ site, share }) => ({
      siteId: site.id,
      ownerOrgId: share.owner_org_id,
      permission: share.permission,
      site,
    })),
  ];
}

export async function requireAnyApiKey(request: Request): Promise<GuardResult<ApiContext>> {
  const result = await resolveAnyApiKey(request);
  if (!result.ok) return result;
  const refusal = await organizationRequestRefusal(result.value.orgId, request);
  return refusal ? { ok: false, response: refusal } : result;
}
export async function requireApiKey(request: Request, siteId: string | undefined, options: RequireApiKeyOptions = {}): Promise<GuardResult<ApiContext>> {
  return measureRequestStep('authentication', async () => {
    const result = await resolveApiKey(request, siteId, options);
    if (!result.ok) return result;
    const refusal = await organizationRequestRefusal(result.value.orgId, request, options.sideEffectFree);
    if (refusal) return { ok: false, response: refusal };
    authorizeRequestTiming();
    return result;
  });
}
