import { currentAccessRequest, organizationRequestRefusal } from './organization-access';
import { siteMemberSurface, siteMemberSurfaceRefusal } from './site-member-surface';
// Centralized auth, authorization, and JSON-response helpers used by every
// API route. Routes call requireSession() / requireSiteAccess() and short-
// circuit if a Response comes back instead of the resource.
//
// Why: the API used to repeat the same 5-line "load session, return 401, load
// site, return 404" boilerplate per route, with subtle inconsistencies (some
// routes returned plain text, others JSON). Centralizing this also makes the
// org/tenant ownership check unmissable — every route that takes a siteId
// MUST call requireSiteAccess and use the site doc it returns, not the
// session.orgId alone, because that's the only way to guarantee the site
// actually belongs to the user's org.

import type { AstroCookies } from 'astro';
import { paths, MAIN_VERSION_ID, ARCHIVED_SITE_MESSAGE, SITE_TRANSFER_FROZEN_MESSAGE, isArchivedSite, siteTransferFrozen } from '@typeroll/shared';
import type { MemberRole, Site, SiteCapability, SiteShare, SharePermission, SiteVersion } from '@typeroll/shared';
import { getSession, isPendingSession, type Session } from './auth';
import { getStore } from './datastore';
import { resolveOwnerOrgAccess, siteDesignAccess } from './member-role';
import { accessDecisions } from './access-provider';
import { resolveSiteMembership, resolveSiteMembershipAt } from './site-member-access';
import type { SiteMemberGrant } from './site-authority';
import { contentLimitRefusal, contentWriteAllowed } from './content-limit';
import { safeReturnPath } from './return-path';
import { inRequestLanguage } from './api-language';
import { shareGrantsAccess } from './shares';
import { listOrganizations } from './organization-session';

export type GuardResult<T> = { ok: true; value: T } | { ok: false; response: Response };

export function json(data: unknown, status = 200): Response {
  // A refusal's text and what visitors see, in the caller's language when it names one (lib/api-language.ts).
  return new Response(JSON.stringify(inRequestLanguage(data)), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

export async function requireSession(cookies: AstroCookies): Promise<GuardResult<Session>> {
  const session = await getSession(cookies);
  if (!session) return { ok: false, response: json({ error: 'Your session has ended. Sign in again in another tab, then try again here.', code: 'session_ended' }, 401) };
  return { ok: true, value: session };
}

/**
 * Like requireSession but also asserts that orgId is set (rejects pending
 * sessions with 403). Use this in API routes that are org-scoped but don't
 * take a siteId (and thus can't use requireSiteAccess).
 */
export async function requireFullSession(cookies: AstroCookies): Promise<GuardResult<FullSession>> {
  const result = await requireSession(cookies);
  if (!result.ok) return result;
  if (isPendingSession(result.value)) {
    return { ok: false, response: json({ error: 'Organization not set up. Visit /onboarding.' }, 403) };
  }
  // This guard is organization-scoped. Site routes use requireSiteAccess,
  // which resolves the owning organization before evaluating access.
  const refusal = await organizationRequestRefusal(result.value.orgId!);
  if (refusal) return { ok: false, response: refusal };
  return { ok: true, value: result.value as FullSession };
}

/**
 * Defense-in-depth: a requested id is rejected unless it matches the
 * branch-id grammar enforced at create time (kebab-case ASCII, max 64).
 * Today the fixtures store's `path.resolve()` guard and Firestore's literal-
 * segment semantics would already contain any traversal-shaped input — but
 * the allowlist keeps a future, less paranoid store from inheriting a hole.
 */
const VERSION_ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;

export type VersionResolution =
  | { ok: true; versionId: string }
  | { ok: false; requested: string };

/**
 * Resolve a version id the caller asked for *explicitly* — a `?version=<id>`
 * query parameter on an API request. An id that doesn't name a version of this
 * site is refused, never replaced.
 *
 * The replacement is what this exists to prevent: a request names a branch,
 * gets a 200, and is answered about main. The caller cannot tell, and on a
 * write it means a mistyped or stale branch name silently mutates production
 * main. Callers turn `ok: false` into a 404 that names the version.
 *
 * `undefined`, an empty string and `main` all resolve to main — asking for
 * nothing is not asking for something that doesn't exist.
 */
export async function resolveRequestedVersion(
  orgId: string,
  siteId: string,
  requested: string | undefined | null,
): Promise<VersionResolution> {
  const id = (requested ?? '').trim();
  if (!id || id === MAIN_VERSION_ID) return { ok: true, versionId: MAIN_VERSION_ID };
  if (!VERSION_ID_RE.test(id)) return { ok: false, requested: id };
  const doc = await getStore().getDoc<SiteVersion>(paths.version(orgId, siteId, id));
  return doc ? { ok: true, versionId: id } : { ok: false, requested: id };
}

/** The one 404 body for a version that doesn't exist on this site. */
export function unknownVersionResponse(requested: string): Response {
  return json({ error: `Unknown version "${requested}"` }, 404);
}

/**
 * Resolve the *advisory* active version for a site, falling back to main if
 * the requested id doesn't exist on this site. Used by requireSiteAccess and
 * the app shell, whose input is the site-agnostic `typeroll_version` cookie:
 * a cookie set on one site legitimately names a branch a sibling site never
 * had, and the portal must render main there rather than 404. The shell shows
 * which version answered, so the substitution is visible to the person making
 * it — unlike the API path, which must use resolveRequestedVersion.
 */
export async function resolveVersionId(
  orgId: string,
  siteId: string,
  requested: string | undefined,
): Promise<string> {
  const resolved = await resolveRequestedVersion(orgId, siteId, requested);
  return resolved.ok ? resolved.versionId : MAIN_VERSION_ID;
}

/**
 * A Session narrowed so that orgId is guaranteed to be a string.
 * requireSiteAccess returns this so callers can use session.orgId safely.
 */
export type FullSession = Session & { orgId: string };

/**
 * The session inside a site context. `orgId` is the organization the caller
 * works in, and is undefined for a person who reached the site only as a
 * site member and belongs to no organization. It is never the site's owner
 * when the caller is not a member there: use owner_org_id for data paths and
 * `access`/`is_owner` for authority.
 */
export type SiteSession = Session;

export type SiteContext = {
  session: SiteSession;
  /**
   * How the caller reached the site: as a member of the owning organization,
   * through a cross-organization share to the organization they work in, or
   * as a site member (a person given this one site, not the organization).
   */
  access: 'organization' | 'share' | 'site_member';
  /** The site member's role and capabilities; null unless access is 'site_member'. */
  site_member: SiteMemberGrant | null;
  site: Site & { id: string };
  versionId: string;
  /**
   * What the session is allowed to do on this site. For an owned site this
   * comes from the caller's org role (`'admin'` unless the org opted into
   * `roles_enforced` — see lib/member-role.ts); otherwise it's the permission
   * level from the matching SiteShare.
   */
  permission: SharePermission;
  /**
   * The caller's org role, when it was actually consulted — i.e. an owned
   * site in an org with enforcement on. Undefined for shared-in sites (a
   * share grants permission directly, without reference to the recipient
   * org's internal roles) and for orgs that haven't opted in. Present for
   * display; authorization decisions belong to `permission`.
   */
  role?: MemberRole;
  /**
   * Design work on this site (colours, fonts, styles, Site CSS, site field
   * definitions, the Fonts library, full-design package imports): admin
   * permission, or the builder role in the owning organization
   * (member-role.ts → siteDesignAccess). Gate with requireDesign.
   */
  design: boolean;
  /**
   * The site capabilities (publish, dns, forms) an external access provider
   * granted (lib/access-provider). Unset with Core's built-in access, where
   * they follow `permission` (lib/site-authority.ts).
   */
  granted_capabilities?: SiteCapability[];
  /**
   * Set when the person changes only these content types (lib/content-limit.ts).
   * `permission` is then `read`, except for a request that changes a page of
   * one of them, where the guard has raised it to `write`.
   */
  content_types?: string[];
  /**
   * Org that owns the site. Equal to session.orgId for owned sites, otherwise
   * the share's owner_org_id. ALL datastore paths inside a site MUST be built
   * with this id — using session.orgId silently misroutes reads/writes when
   * the site is shared in. The "use guard.value.owner_org_id" discipline is
   * the shared-site equivalent of "use site.id, not params.siteId".
   */
  owner_org_id: string;
  /**
   * True when the caller's own org owns this site (as opposed to reaching it
   * through a SiteShare). Computed here so routes never have to compare
   * `session.orgId` themselves — that comparison reads exactly like the
   * misrouted-datastore-path bug the org-id discipline test greps for, and
   * the distinction belongs in the guard rather than in every caller.
   *
   * Used where "can this session act as the site's owner" differs from "may
   * this session read/write": minting site API keys, sharing the site, the
   * organization collection, and owner-organization data such as Hosting
   * Groups and API key metadata. It does not gate block JS in previews: the
   * editor canvas never runs block JS, and other previews run it in an
   * opaque-origin sandbox, whoever views them.
   */
  is_owner: boolean;
};

/**
 * Gate an ORG-level route (one with no siteId, so requireSiteAccess can't
 * run) on the caller holding admin authority in their own org.
 *
 * This exists because org-scoped API keys are a privilege-escalation path
 * around the site-level role check: a key minted here carries `permission:
 * 'admin'` over every site the org owns plus every site shared into it
 * (see api-auth.ts → resolveTokenSite). An editor who can mint one has
 * simply routed around `requirePermission(ctx, 'admin')` on all 47 site
 * routes. Any future org-level mutation should use this too.
 */
export async function requireOrgAdmin(
  session: FullSession,
): Promise<GuardResult<FullSession>> {
  const { permission } = await resolveOwnerOrgAccess(session.orgId, session.userId);
  if (permission !== 'admin') {
    return { ok: false, response: json({ error: 'Insufficient permission' }, 403) };
  }
  const refusal = await organizationRequestRefusal(session.orgId);
  return refusal ? { ok: false, response: refusal } : { ok: true, value: session };
}

/**
 * A signed-in organization owner or admin, for organization settings that
 * hold credentials (publishing accounts, the AI key). Stricter than
 * requireOrgAdmin: the member role must be owner or admin even when the
 * organization has not opted into role enforcement, so new credential
 * surfaces never inherit the legacy "every member is admin" behaviour.
 */
export async function requireOrganizationOwnerOrAdmin(
  cookies: AstroCookies,
  refusal: string,
): Promise<GuardResult<FullSession>> {
  const session = await requireFullSession(cookies);
  if (!session.ok) return session;
  return organizationOwnerOrAdmin(session.value, session.value.orgId, refusal);
}

/**
 * The same check for an organization other than the active one, such as the organization where a person started
 * a flow that returns while another organization is active.
 */
export async function organizationOwnerOrAdmin(session: Session, orgId: string, refusal: string): Promise<GuardResult<FullSession>> {
  const scoped: FullSession = { ...session, orgId };
  const forbidden = () => {
    const response = json({ error: refusal }, 403);
    response.headers.set('Cache-Control', 'no-store');
    return { ok: false as const, response };
  };
  if (!orgId) return forbidden();
  const admin = await requireOrgAdmin(scoped);
  if (!admin.ok) return admin;
  const role = await accessDecisions().organizationRole(session.userId, orgId);
  if (role !== 'owner' && role !== 'admin') return forbidden();
  return { ok: true, value: scoped };
}

/**
 * Permission ordering — higher number = more authority. Used by
 * requirePermission to compare a context's permission against the level a
 * mutating route demands. Owner-org users always carry `'admin'` here.
 */
const PERMISSION_RANK: Record<SharePermission, number> = { read: 0, write: 1, admin: 2 };

/**
 * Gate a route on a minimum permission level. Pair with requireSiteAccess in
 * any mutating handler:
 *
 *   const guard = await requireSiteAccess(cookies, params.siteId);
 *   if (!guard.ok) return guard.response;
 *   const write = requirePermission(guard.value, 'write');
 *   if (!write.ok) return write.response;
 *   const { owner_org_id } = guard.value;  // use this for paths.*()
 *
 * An archived site refuses anything above `read` here rather than in each of
 * the 60-odd mutating routes. Archiving that only hid the site from a list
 * would be a label, not a state: an agent, an API key or a bookmarked URL
 * would keep writing to it. Reads stay open so the site remains inspectable,
 * which is the point of archiving instead of destroying.
 *
 * Restoring is the one write that must survive this gate — see
 * `requireSiteLifecycleChange`, which does not route through here.
 */
export function requirePermission(
  ctx: SiteContext,
  required: SharePermission,
): GuardResult<SiteContext> {
  if (PERMISSION_RANK[ctx.permission] < PERMISSION_RANK[required]) {
    return { ok: false, response: json(ctx.content_types && required === 'write' ? contentLimitRefusal(ctx.content_types) : { error: 'Insufficient permission' }, 403) };
  }
  if (required !== 'read' && isArchivedSite(ctx.site)) {
    return { ok: false, response: json({ error: ARCHIVED_SITE_MESSAGE }, 409) };
  }
  // A site being transferred to another Organization is frozen the same way.
  if (required !== 'read' && siteTransferFrozen(ctx.site)) {
    return { ok: false, response: json({ error: SITE_TRANSFER_FROZEN_MESSAGE, code: 'site_transfer_in_progress' }, 409) };
  }
  return { ok: true, value: ctx };
}

/**
 * Gate design work (SiteContext.design): an administrator, or a builder of
 * the owning organization. Builders get design without the administrator's
 * publishing, domains, keys, sharing, members and lifecycle; an editor and a
 * write share are refused. Like requirePermission, an archived site refuses.
 */
export function requireDesign(ctx: SiteContext): GuardResult<SiteContext> {
  if (!ctx.design) {
    return { ok: false, response: json({ error: 'This needs design permission on the site (an administrator or builder)', code: 'design_permission_required' }, 403) };
  }
  return requirePermission(ctx, 'write');
}

/**
 * The organization collection is the owning organization's: its owners,
 * administrators and builders (and every member while the organization does
 * not enforce roles). A share never qualifies, however privileged, so a
 * client given one site does not see the agency's collection; the refusal is
 * a 404, the same answer as for a collection that is not there.
 */
export function requireCollectionAccess(ctx: SiteContext): GuardResult<SiteContext> {
  if (!ctx.is_owner || !ctx.design) return { ok: false, response: json({ error: 'Not found', code: 'not_found' }, 404) };
  return { ok: true, value: ctx };
}

/**
 * requirePermission for actions only the owning organization may take, however
 * privileged a cross-org share is: sharing the site further, and minting
 * credentials (site API keys, Extension installation credentials). Credentials
 * are stored under the owner and would otherwise outlive the share that let
 * the recipient create them.
 */
export function requireOwnerPermission(
  ctx: SiteContext,
  required: SharePermission,
  refusal = 'Only the owning organization can do this',
): GuardResult<SiteContext> {
  if (!ctx.is_owner) return { ok: false, response: json({ error: refusal }, 403) };
  return requirePermission(ctx, required);
}

/**
 * Gate for changing the lifecycle itself. Separate from requirePermission
 * because that one refuses every write on an archived site, which would make
 * restoring impossible.
 *
 * Owner-org admins only: a cross-org share, however privileged, must not be
 * able to retire or revive someone else's site.
 */
export function requireSiteLifecycleChange(ctx: SiteContext): GuardResult<SiteContext> {
  if (!ctx.is_owner) {
    return { ok: false, response: json({ error: 'Only the owning organization can change a site lifecycle' }, 403) };
  }
  if (PERMISSION_RANK[ctx.permission] < PERMISSION_RANK.admin) {
    return { ok: false, response: json({ error: 'Insufficient permission' }, 403) };
  }
  if (siteTransferFrozen(ctx.site)) {
    return { ok: false, response: json({ error: SITE_TRANSFER_FROZEN_MESSAGE, code: 'site_transfer_in_progress' }, 409) };
  }
  return { ok: true, value: ctx };
}

/**
 * The live shares granting `recipientOrgId` access to a site with this id,
 * one per owning organization. Each is the canonical record from the owner's
 * collection (the flat index is just the discovery hop — its body is
 * duplicated and could be stale). A revoked share is treated as no share at
 * all.
 *
 * More than one is possible: a site id is unique within an organization, not
 * across them, and shares made before they needed the recipient's acceptance
 * are in effect. Callers must not pick one of several (SiteOwnerConflict).
 */
async function resolveShares(
  recipientOrgId: string,
  siteId: string,
): Promise<SiteShare[]> {
  // Shares are Core's own grants; an external access provider replaces them.
  if (!accessDecisions().managesMembership) return [];
  const store = getStore();
  const indexEntries = (await store.listDocs<SiteShare>(paths.sharesWithOrg(recipientOrgId)))
    .filter((s) => s.site_id === siteId && shareGrantsAccess(s));
  const byOwner = new Map<string, SiteShare>();
  for (const indexEntry of indexEntries) {
    if (byOwner.has(indexEntry.owner_org_id)) continue;
    // Re-fetch the canonical record so a stale index can't grant access.
    const canonical = await store.getDoc<SiteShare>(
      paths.share(indexEntry.owner_org_id, siteId, indexEntry.id),
    );
    // Ended, or offered and not accepted by the recipient: no share at all.
    if (!canonical || !shareGrantsAccess(canonical)) continue;
    if (canonical.shared_with_org_id !== recipientOrgId) continue;
    // The record was read beneath this owner; that is the owner it speaks for.
    byOwner.set(indexEntry.owner_org_id, { ...canonical, owner_org_id: indexEntry.owner_org_id });
  }
  return [...byOwner.values()];
}

/**
 * A site id that names sites of more than one organization for this caller:
 * several organizations shared a site with that id to the caller's
 * organization, or one did and the person is a site member of another's.
 * Nothing in a portal URL says which is meant, so none is chosen.
 */
export interface SiteOwnerConflict {
  conflict: { site_id: string; organizations: string[] };
}

/** The header that names the owning organization, as on the public API (api-auth.ts ORGANIZATION_HEADER). */
const OWNER_ORGANIZATION_HEADER = 'Typeroll-Organization';
/**
 * How the portal names the owner, where a browser cannot send the header: a
 * link from the dashboard carries `?owner={organization id}`, and the choice
 * is kept per site id in a cookie so the pages and API calls that follow
 * reach the same site. A choice only selects among the sites the caller
 * already reaches with that id; it never grants access to one.
 */
export const SITE_OWNER_PARAM = 'owner';
const SITE_OWNER_COOKIE = 'typeroll_site_owner';
const SITE_OWNER_CHOICES = 20;

/** The link for a site of `ownerOrgId`, naming the owner when the id alone would not say which site is meant. */
export function siteOwnerLink(siteId: string, ownerOrgId: string, named: boolean): string {
  const path = `/app/sites/${encodeURIComponent(siteId)}`;
  return named ? `${path}?${SITE_OWNER_PARAM}=${encodeURIComponent(ownerOrgId)}` : path;
}

/** The owner choices the request's cookie keeps: site id → organization id. */
function keptSiteOwners(request: Request): URLSearchParams {
  const raw = (request.headers.get('cookie') ?? '').split(';').map(part => part.trim())
    .find(part => part.startsWith(`${SITE_OWNER_COOKIE}=`))?.slice(SITE_OWNER_COOKIE.length + 1) ?? '';
  try { return new URLSearchParams(decodeURIComponent(raw)); } catch { return new URLSearchParams(); }
}

/**
 * The owner a portal link names. Only on a page, and only when the link was
 * followed from the portal itself: a link from elsewhere does not choose
 * which of two sites a person works on.
 */
function linkedSiteOwner(request: Request): string | undefined {
  const url = new URL(request.url);
  if (!url.pathname.startsWith('/app/')) return undefined;
  const owner = url.searchParams.get(SITE_OWNER_PARAM)?.trim();
  if (!owner) return undefined;
  const fetchSite = request.headers.get('sec-fetch-site');
  if (fetchSite) return fetchSite === 'same-origin' ? owner : undefined;
  // Browsers leave Sec-Fetch-Site out on plain http: fall back to where the link was.
  let from: string | null = null;
  try { from = new URL(request.headers.get('referer') ?? '').host; } catch { from = null; }
  return from !== null && from === url.host ? owner : undefined;
}

/** The owning organization the request names for this site id: the header, a portal link, or the kept choice. */
function declaredSiteOwner(siteId: string): string | undefined {
  const request = currentAccessRequest();
  if (!request) return undefined;
  return request.headers.get(OWNER_ORGANIZATION_HEADER)?.trim() || linkedSiteOwner(request) || keptSiteOwners(request).get(siteId) || undefined;
}

/** Keep the owner a portal link named for this site id, newest first, for the requests that follow. */
function keepSiteOwnerChoice(cookies: AstroCookies, siteId: string, ownerOrgId: string): void {
  const request = currentAccessRequest();
  if (!request || linkedSiteOwner(request) !== ownerOrgId) return;
  const kept = keptSiteOwners(request);
  kept.delete(siteId);
  const next = new URLSearchParams([[siteId, ownerOrgId], ...[...kept.entries()].slice(0, SITE_OWNER_CHOICES - 1)]);
  cookies.set(SITE_OWNER_COOKIE, next.toString(), {
    path: '/', httpOnly: true, sameSite: 'lax', secure: new URL(request.url).protocol === 'https:', maxAge: 60 * 60 * 24 * 30,
  });
}

export const SITE_OWNER_AMBIGUOUS = 'site_owner_ambiguous';

/** The one refusal body for a site id that more than one reachable organization uses. */
export function siteOwnerConflictBody(conflict: SiteOwnerConflict['conflict']) {
  return {
    error: `More than one Organization you can reach has a Site with the id "${conflict.site_id}". `
      + `Name the owning Organization with the ${OWNER_ORGANIZATION_HEADER} header; in the portal, open the Site from the dashboard.`,
    code: SITE_OWNER_AMBIGUOUS,
    site_id: conflict.site_id,
    organizations: conflict.organizations,
  };
}

/** Signing in, then back to the page that needed it. */
function signInPathFor(url: URL | undefined): string {
  const next = url ? safeReturnPath(url.pathname + url.search) : null;
  return next && next !== '/app' ? `/login?next=${encodeURIComponent(next)}` : '/login';
}

/**
 * Like requireSiteAccess but for Astro pages — returns either the resolved
 * context or the redirect URL the page should send the user to. Use as:
 *
 *   const ctx = await loadSiteContext(Astro);
 *   if ('redirect' in ctx) return Astro.redirect(ctx.redirect);
 *   const { session, site, versionId } = ctx;
 */
export async function loadSiteContext(
  astro: { cookies: AstroCookies; params: Record<string, string | undefined>; locals: App.Locals; url?: URL },
): Promise<SiteContext | { redirect: string }> {
  const siteId = astro.params.siteId;
  const sessionResult = await requireSession(astro.cookies);
  if (!sessionResult.ok) return { redirect: signInPathFor(astro.url) };
  const session = sessionResult.value;
  // Pending session (no org) → middleware should have redirected; guard here too.
  if (!siteId) return { redirect: isPendingSession(session) ? '/onboarding' : '/app' };
  const resolved = await resolveSiteContextOrConflict(session, siteId, astro.locals.versionId);
  // The id alone does not say which organization's site is meant: the dashboard offers each of them.
  if (resolved && 'conflict' in resolved) return { redirect: `/app?ambiguous_site=${encodeURIComponent(siteId)}` };
  const ctx = resolved;
  if (ctx) keepSiteOwnerChoice(astro.cookies, siteId, ctx.owner_org_id);
  // An organization-less person reaches a site only as its site member.
  if (!ctx && isPendingSession(session)) return { redirect: '/onboarding' };
  if (ctx && await organizationRequestRefusal(ctx.owner_org_id)) return { redirect: `/app/settings/access?site=${encodeURIComponent(siteId)}` };
  if (ctx && siteMemberSurfaceDenied(ctx)) return { redirect: `/app/sites/${encodeURIComponent(siteId)}` };
  return ctx ? await withContentWrite(ctx) : { redirect: await unreachableSiteRedirect(session, siteId, astro.locals.versionId, astro.url) };
}

/** The dashboard's notice for a Site address that opens nothing for this person (pages/app/index.astro). */
export const SITE_UNAVAILABLE_PARAM = 'site_unavailable';

/**
 * Where a page goes when the Site does not open in the Organization the person works in. When exactly one
 * of their other Organizations reaches it, the portal opens it there: through /app/switch, which selects
 * the Organization as the organization switcher does and asks first when the link came from another site.
 * Otherwise the dashboard says that no such Site is available. Each Organization is asked with the same
 * resolver as the page itself, so the Site opens after the switch; nothing is selected or granted here.
 */
async function unreachableSiteRedirect(session: Session, siteId: string, requestedVersionId: string | undefined, url?: URL): Promise<string> {
  const reached: string[] = [];
  for (const organization of await listOrganizations(session)) {
    if (organization.id === session.orgId) continue;
    const there = await resolveSiteContextOrConflict({ ...session, orgId: organization.id }, siteId, requestedVersionId);
    if (there && !('conflict' in there)) reached.push(organization.id);
  }
  if (reached.length !== 1) return `/app?${SITE_UNAVAILABLE_PARAM}=${encodeURIComponent(siteId)}`;
  const sitePath = `/app/sites/${encodeURIComponent(siteId)}`;
  const asked = url ? safeReturnPath(`${url.pathname}${url.search}`) : null;
  const next = asked && (asked === sitePath || asked.startsWith(`${sitePath}/`) || asked.startsWith(`${sitePath}?`)) ? asked : sitePath;
  return `/app/switch?organization_id=${encodeURIComponent(reached[0]!)}&next=${encodeURIComponent(next)}`;
}

/**
 * The one site-resolution path, shared by requireSiteAccess (API routes,
 * answers with Responses) and loadSiteContext (Astro pages, answers with
 * redirects). Returns null when the site is neither owned nor shared in —
 * each caller renders that refusal in its own idiom.
 *
 * Deliberately one function: these were two copies, and the copy behind
 * loadSiteContext silently missed org-role enforcement when it landed, so
 * pages would have rendered admin affordances to an editor whose API calls
 * then 403'd.
 */
export async function resolveSiteContext(
  session: Session,
  siteId: string,
  requestedVersionId: string | undefined,
): Promise<SiteContext | null> {
  const resolved = await resolveSiteContextOrConflict(session, siteId, requestedVersionId);
  // A site id that more than one reachable organization uses grants nothing here.
  return resolved && 'conflict' in resolved ? null : resolved;
}

/**
 * resolveSiteContext, telling a site id that names sites of several
 * organizations apart from one that names none. The request may name the
 * owner (declaredSiteOwner): that selects one of the sites the caller reaches
 * with this id, and is ignored when it names none of them.
 */
async function resolveSiteContextOrConflict(
  session: Session,
  siteId: string,
  requestedVersionId: string | undefined,
): Promise<SiteContext | SiteOwnerConflict | null> {
  // Precedence: the organization the caller works in owns the site, then a
  // share to that organization, then a site membership of the person.
  // Returning null doubles as the cross-tenant access denial — callers can't
  // distinguish "doesn't exist" from "not yours".
  const declared = declaredSiteOwner(siteId);
  const viaOwner = session.orgId ? await resolveOwnedSiteContext(session as FullSession, siteId) : null;
  // A site of the caller's own organization wins over the same id elsewhere,
  // unless the request names another organization whose site the caller reaches.
  const namesAnother = Boolean(declared) && declared !== session.orgId;
  const own = async (): Promise<SiteContext> => {
    const versionId = await resolveVersionId(viaOwner!.context!.owner_org_id, siteId, requestedVersionId);
    return { session, versionId, site_member: null, ...viaOwner!.context! };
  };
  if (viaOwner?.context && !namesAnother) return own();
  // Shares are read when the organization has no site with this id, or another owner is named.
  const shared = session.orgId && (!viaOwner?.owned || namesAnother) ? await resolveSharedSites(session.orgId, siteId) : [];
  // A site member is never a member of the owning organization: is_owner is
  // false, no organization role is consulted and session.orgId stays the
  // person's own organization (or undefined).
  let membership = await resolveSiteMembership(session.userId, siteId);
  if (namesAnother && membership?.ownerOrgId !== declared) membership = await resolveSiteMembershipAt(session.userId, declared!, siteId) ?? membership;
  let share: (typeof shared)[number] | null = shared[0] ?? null;
  const organizations = [...new Set([...shared.map(entry => entry.share.owner_org_id), ...(membership ? [membership.ownerOrgId] : [])])].sort();
  if (viaOwner?.context) {
    // The named organization is not one whose site the caller reaches: the own site, as without a name.
    if (!organizations.includes(declared!)) return own();
    share = shared.find(entry => entry.share.owner_org_id === declared) ?? null;
    if (membership?.ownerOrgId !== declared) membership = null;
  } else if (organizations.length > 1) {
    if (!declared || !organizations.includes(declared)) return { conflict: { site_id: siteId, organizations } };
    share = shared.find(entry => entry.share.owner_org_id === declared) ?? null;
    if (membership?.ownerOrgId !== declared) membership = null;
  }
  if (share) {
    const versionId = await resolveVersionId(share.share.owner_org_id, siteId, requestedVersionId);
    return {
      session, versionId, site_member: null,
      site: share.site, access: 'share', permission: share.share.permission, role: undefined, owner_org_id: share.share.owner_org_id,
      design: siteDesignAccess(share.share.permission, undefined), is_owner: false,
    };
  }
  if (!membership) return null;
  const versionId = await resolveVersionId(membership.ownerOrgId, siteId, requestedVersionId);
  return {
    session, site: membership.site, versionId,
    access: 'site_member', site_member: membership.grant,
    ...(membership.grant.content_types ? { content_types: membership.grant.content_types } : {}),
    permission: membership.permission, role: undefined,
    design: membership.design, owner_org_id: membership.ownerOrgId, is_owner: false,
  };
}

/**
 * The site at the caller's own organization. `owned` says the organization
 * has a site with this id; `context` is null when it has none, or when the
 * person holds no grant on it there.
 */
async function resolveOwnedSiteContext(
  session: FullSession,
  siteId: string,
): Promise<{ owned: boolean; context: Omit<SiteContext, 'session' | 'versionId' | 'site_member'> | null }> {
  // Reading the site at the user's org path is the primary authorization
  // check: if the site exists there, the user's org owns it. Firestore
  // security rules can (and should) layer additional checks for direct DB
  // access, but every path-mediated read/write goes through this code path.
  const owned = await getStore().getDoc<Site & { id: string }>(paths.site(session.orgId, siteId));
  if (!owned) return { owned: false, context: null };
  // Owned site — authority comes from the access decisions: built in, the
  // caller's org role ('admin', today's behaviour, unless the org opted
  // into enforcement); with an external provider, the Site's group.
  const grant = await accessDecisions().organizationSite(session.userId, session.orgId, { ...owned, id: siteId });
  // No grant through the organization: the person may still be an
  // external member of the Site's group (resolveSiteContext goes on).
  if (!grant) return { owned: true, context: null };
  return {
    owned: true,
    context: {
      site: owned, access: 'organization', permission: grant.permission, role: grant.role, owner_org_id: session.orgId,
      design: grant.design, is_owner: true,
      ...(grant.capabilities ? { granted_capabilities: grant.capabilities } : {}),
      ...(grant.content_types ? { content_types: grant.content_types } : {}),
    },
  };
}

/**
 * The cross-org share index: a site not owned by this org may still be
 * reachable via a SiteShare granting the session's org some level of access.
 * One entry per owning organization whose site exists.
 */
async function resolveSharedSites(orgId: string, siteId: string): Promise<Array<{ share: SiteShare; site: Site & { id: string } }>> {
  const out: Array<{ share: SiteShare; site: Site & { id: string } }> = [];
  for (const share of await resolveShares(orgId, siteId)) {
    const site = await getStore().getDoc<Site & { id: string }>(paths.site(share.owner_org_id, siteId));
    if (site) out.push({ share, site });
  }
  return out;
}

export async function requireSiteAccess(
  cookies: AstroCookies,
  siteId: string | undefined,
  locals?: Pick<App.Locals, 'versionId'>,
): Promise<
  GuardResult<SiteContext>
> {
  if (!siteId) return { ok: false, response: json({ error: 'Missing siteId' }, 400) };
  const sessionResult = await requireSession(cookies);
  if (!sessionResult.ok) return sessionResult;

  const resolved = await resolveSiteContextOrConflict(sessionResult.value, siteId, locals?.versionId);
  // 409 rather than 404: the caller reaches the site, but the id does not say which organization's.
  if (resolved && 'conflict' in resolved) return { ok: false, response: json(siteOwnerConflictBody(resolved.conflict), 409) };
  const ctx = resolved;
  // A pending session (no org) reaches a site only as its site member.
  if (!ctx && isPendingSession(sessionResult.value)) {
    return { ok: false, response: json({ error: 'Organization not set up' }, 403) };
  }
  if (!ctx) return { ok: false, response: json({ error: 'Site not found' }, 404) };
  const refusal = await organizationRequestRefusal(ctx.owner_org_id);
  if (refusal) return { ok: false, response: refusal };
  const surface = siteMemberSurfaceDenied(ctx);
  if (surface) return { ok: false, response: json(surface, 403) };
  return { ok: true, value: await withContentWrite(ctx) };
}

/** Raises a limited person's permission for a request that changes content within their limit. */
async function withContentWrite(ctx: SiteContext): Promise<SiteContext> {
  const request = ctx.content_types && currentAccessRequest();
  if (!request) return ctx;
  const allowed = await contentWriteAllowed({
    pathname: new URL(request.url).pathname, method: request.method, orgId: ctx.owner_org_id, siteId: ctx.site.id, versionId: ctx.versionId,
    limit: ctx.content_types!, uploaders: [ctx.session.userId],
  });
  return allowed ? { ...ctx, permission: 'write' } : ctx;
}

/**
 * The parts of a site a site member never reaches (or reaches only with a
 * capability), from the request being served. Fails closed: a site member
 * outside a request scope is refused everything.
 */
function siteMemberSurfaceDenied(ctx: SiteContext): ReturnType<typeof siteMemberSurfaceRefusal> | null {
  if (ctx.access !== 'site_member') return null;
  const request = currentAccessRequest();
  if (!request) return { error: 'This part of the site is not available to site members.', code: 'site_member_not_allowed' };
  const decision = siteMemberSurface(new URL(request.url).pathname, ctx.site_member?.capabilities ?? []);
  return decision.allowed ? null : siteMemberSurfaceRefusal(decision);
}
