// What a caller may do on one site beyond the read/write/admin ladder: the
// site capabilities (publish, dns, forms) and the surfaces a site member
// never reaches in v1 (the built-in AI assistant, app panels).
//
// One answer for every caller, so the portal, the public API, MCP (which
// calls the API) and the platform operator agree:
//
//   - admin permission (organization owners and administrators, every member
//     of an organization that does not enforce roles, organization and site
//     API keys, admin shares) holds every capability;
//   - organization members and shares below admin hold `forms`, which keeps
//     today's behaviour: everyone who could read a site could read its form
//     submissions;
//   - a site member holds exactly the capabilities they were given;
//   - an Extension installation credential follows its permission, as above:
//     its scopes already decide what it reaches. An installation granted
//     while an external access provider decides holds no capability its
//     granter lacked (lib/extensions/scope-capabilities.ts).
//
// Other agents build on this: DNS record editing gates on canManageSiteDns,
// publishing on `publish`. Add a capability to SITE_CAPABILITIES (shared) and
// here; never derive one from a site role.

import { SITE_CAPABILITIES, type SharePermission, type SiteCapability, type SiteRole } from '@typeroll/shared';
import { json, requirePermission, type GuardResult, type SiteContext } from './access';
import { withApiIdentity, type ApiContext } from './api-auth';
import { capabilityRefusal } from './site-member-surface';
import { externalAccessActive } from './access-provider';

/** How a caller reached a site. */
export type SiteAccessKind = 'organization' | 'share' | 'site_member' | 'key' | 'extension';

export interface SiteMemberGrant {
  role: SiteRole; capabilities: SiteCapability[];
  /** An editor who changes only these content types (lib/content-limit.ts). */
  content_types?: string[];
}

export interface SiteAuthority {
  access: SiteAccessKind;
  permission: SharePermission;
  site_member?: SiteMemberGrant | null;
  /** Granted by an external access provider (lib/access-provider): exactly these, whatever the permission. */
  granted_capabilities?: SiteCapability[] | null;
  /** Set when the caller changes only these content types (lib/content-limit.ts). */
  content_types?: readonly string[] | null;
}

const ALL: ReadonlySet<SiteCapability> = new Set(SITE_CAPABILITIES);
const FORMS_ONLY: ReadonlySet<SiteCapability> = new Set(['forms']);

/**
 * The capabilities a caller holds on the site. A person limited to some
 * content types never holds `publish` here: what publishes everything that is
 * saved stays closed to them, and only a deploy asks canPublishWithinLimit.
 */
export function siteCapabilities(authority: SiteAuthority): ReadonlySet<SiteCapability> {
  const granted = grantedCapabilities(authority);
  return authority.content_types && granted.has('publish') ? new Set([...granted].filter(capability => capability !== 'publish')) : granted;
}

/**
 * A limited person who was given `publish`: they may publish while every
 * saved change is in their content types (lib/publishing/content-limit.ts).
 */
export function canPublishWithinLimit(authority: SiteAuthority): boolean {
  return !!authority.content_types?.length && grantedCapabilities(authority).has('publish');
}

function grantedCapabilities(authority: SiteAuthority): ReadonlySet<SiteCapability> {
  if (authority.access === 'site_member') return new Set(authority.site_member?.capabilities ?? []);
  if (authority.granted_capabilities) return new Set(authority.granted_capabilities);
  if (authority.permission === 'admin') return ALL;
  return FORMS_ONLY;
}

export function hasSiteCapability(authority: SiteAuthority, capability: SiteCapability): boolean {
  return siteCapabilities(authority).has(capability);
}

/** DNS records of the site. The DNS editing routes gate on this. */
export function canManageSiteDns(authority: SiteAuthority): boolean {
  return hasSiteCapability(authority, 'dns');
}

/** Publishing the site (deploys, rebuilds). */
export function canPublishSite(authority: SiteAuthority): boolean {
  return hasSiteCapability(authority, 'publish');
}

/**
 * The refusal of a change that would also publish (a domain declared or
 * activated with auto_deploy, a file published to the live media host) when
 * the caller does not hold `publish`. Admin permission alone is not enough
 * once an access provider grants capabilities separately. The change is
 * refused, never carried out without its publication.
 */
export function publishRequiredRefusal(message: string): ReturnType<typeof capabilityRefusal> {
  return { ...capabilityRefusal('publish'), error: message };
}

/**
 * Domain changes that publish or switch live traffic: preparing a domain
 * change (it republishes main for the new origins), approving its cutover and
 * rolling it back (both change which site answers the domain), and launching a
 * hosted site on its domain (domain/activate) or removing it (DELETE domain).
 * Like a deploy,
 * they need `publish` on top of the admin permission domain management needs;
 * reading, previewing and saving inert settings stay at admin.
 */
export const DOMAIN_TRAFFIC_ACTIONS: ReadonlySet<string> = new Set(['prepare', 'approve', 'rollback']);
export const DOMAIN_TRAFFIC_REFUSAL = 'Preparing, approving or rolling back a domain change publishes the site or switches its live traffic, which needs the publish capability on the site.';

export const DOMAIN_REMOVAL_REFUSAL = 'Removing the domain takes the site off it, which changes what visitors reach there and needs the publish capability on the site.';

/** Hosting migration actions that switch the live site to the other account or back (owner-only routes). */
export const HOSTING_TRAFFIC_ACTIONS: ReadonlySet<string> = new Set(['approve', 'rollback']);
export const HOSTING_TRAFFIC_REFUSAL = 'Approving or rolling back a hosting migration switches which account serves the live site, which needs the publish capability on the site.';

export const DOMAIN_LAUNCH_REFUSAL = 'Activating the domain launches the site on it, which switches its live traffic and needs the publish capability on the site.';

export const DOMAIN_AUTO_DEPLOY_REFUSAL = 'This also publishes the site (auto_deploy), which needs the publish capability on the site. Send auto_deploy: false to change the domain without publishing, and let someone who can publish deploy it.';

/**
 * The built-in AI assistant and the workflows that call the organization's
 * own AI key. Closed to site members in v1: the key is the organization's and
 * so is its bill. A later `ai` capability opens it here.
 */
export function canUseSiteAi(authority: SiteAuthority): boolean {
  return authority.access !== 'site_member';
}

/** App and Extension panels and settings. Closed to site members in v1. */
export function canUseSiteApps(authority: SiteAuthority): boolean {
  return authority.access !== 'site_member';
}


/**
 * Session routes: refuse unless the caller holds `capability`. With
 * `write`, an archived site refuses as every other write does.
 */
export function requireSiteCapability(
  ctx: SiteContext,
  capability: SiteCapability,
  options: { write?: boolean } = {},
): GuardResult<SiteContext> {
  if (!hasSiteCapability(ctx, capability)) return { ok: false, response: json(capabilityRefusal(capability), 403) };
  if (options.write) {
    // The capability replaces the permission level; the archive rule still applies.
    const archived = requirePermission({ ...ctx, permission: 'admin' }, 'write');
    if (!archived.ok) return archived;
  }
  return { ok: true, value: ctx };
}

/** API routes (and MCP, which calls them): the same rule as requireSiteCapability. */
export function requireApiSiteCapability(ctx: ApiContext, capability: SiteCapability): GuardResult<ApiContext> {
  if (!hasSiteCapability(apiSiteAuthority(ctx), capability)) {
    return { ok: false, response: withApiIdentity(ctx, json(capabilityRefusal(capability), 403)) };
  }
  return { ok: true, value: ctx };
}

/** The `/api/v1` refusal of a change that also publishes, or null when the caller holds `publish`. */
export function apiPublishRequired(ctx: ApiContext, message: string): Response | null {
  return canPublishSite(apiSiteAuthority(ctx)) ? null : withApiIdentity(ctx, json(publishRequiredRefusal(message), 403));
}

/** The SiteAuthority of an API caller. */
export function apiSiteAuthority(ctx: Pick<ApiContext, 'access' | 'permission' | 'siteMember' | 'extensionIdentity' | 'grantedCapabilities' | 'contentTypes'>): SiteAuthority {
  const access: SiteAccessKind = ctx.extensionIdentity ? 'extension' : ctx.access ?? 'key';
  // An installation granted while an access provider decided never uses a capability its granter lacked
  // (lib/extensions/scope-capabilities.ts); one granted before keeps what its permission gives.
  const installer = ctx.extensionIdentity?.capabilities;
  const granted = installer
    ? [...siteCapabilities({ access, permission: ctx.permission })].filter(capability => installer.includes(capability))
    : ctx.grantedCapabilities ?? null;
  return { access, permission: ctx.permission, site_member: ctx.siteMember ?? null, granted_capabilities: granted, content_types: ctx.contentTypes ?? null };
}

/**
 * The capabilities a person or key grants with an Extension installation's
 * scopes: what they hold on the site while an external access provider
 * decides access, null with built-in access (lib/extensions/scope-capabilities.ts).
 */
export function granterCapabilities(authority: SiteAuthority): SiteCapability[] | null {
  return externalAccessActive() ? [...siteCapabilities(authority)] : null;
}
