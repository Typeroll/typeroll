// The identity and access interface: every decision about who may work in an
// Organization and what they may do on a Site goes through accessDecisions().
//
// Who is signed in is decided by the session (lib/auth.ts → getSession, with
// password, GitHub or OpenID Connect sign-in). What that person may do is
// decided here, by one of two implementations:
//
// - built-in (./built-in.ts): Core's own organization members and roles,
//   Site shares, site members and invitations. Today's behaviour, unchanged;
//   used whenever no external provider is bound.
// - external (./external.ts): an access provider bound to the portal Worker
//   as `ACCESS_PROVIDER` (./contract.ts). Its answers replace Core's members,
//   roles, shares and site members; Core's own management of those is then
//   switched off (managesMembership is false).
//
// A bound provider decides access only in the mode `enforce` (the default).
// In the mode `link` (ACCESS_PROVIDER_MODE=link) Core only tells it who signed
// in through OpenID Connect (`signedIn`) and who it should forget (`forget`),
// so a deployment can link people to the provider's accounts before it hands
// over access; every decision, every management screen and Organization
// creation stay built in, and Organizations a `signedIn` answer names are not
// created.
//
// Callers do not use this module directly: the guards and lookups they
// already use (lib/access.ts, lib/api-auth.ts, lib/organization-session.ts,
// lib/member-role.ts, lib/site-member-access.ts, lib/personal-site-access.ts)
// ask accessDecisions(), so the portal, the REST API and MCP (which calls the
// REST API) decide alike.

import type { MemberRole, Site, SiteCapability, SharePermission } from '@typeroll/shared';
import type { OrganizationChoice } from '../organization-session';
import type { ResolvedSiteMembership } from '../site-member-access';
import type { OwnerOrgAccess } from '../member-role';
import type { AccessCapability, AccessProviderDescription, AccessProviderMethods } from './contract';
import { builtInAccess } from './built-in';
import { externalAccess, externalAccessDescription, organizationManageUrl } from './external';

export { AccessProviderFailure, accessProviderFailureResponse } from './errors';

/** What a person may do on a Site through the Organization that owns it. */
export interface OrganizationSiteGrant {
  permission: SharePermission;
  /** The person's Organization role, for display; authorization uses `permission`. */
  role?: MemberRole;
  design: boolean;
  /**
   * The site capabilities (publish, dns, forms) granted explicitly. Only an
   * external provider sets it; without it they follow the permission
   * (lib/site-authority.ts).
   */
  capabilities?: SiteCapability[];
  /** Set when the person changes only these content types (lib/content-limit.ts); `permission` is then `read`. */
  content_types?: string[];
}

/** A person of an Organization, for display and email. Never an access decision. */
export interface OrganizationPerson {
  user_id: string;
  /** From the person's account in this deployment (or, built in, their member record). */
  email: string | null;
  display_name: string | null;
  /** Their role in the Organization; null for someone who only holds capabilities in a group. */
  role: MemberRole | null;
  /** When they joined, where known (built in); null with an external provider. */
  joined_at: string | null;
  /** With a group: whether they work for the Organization there, and their capabilities in it. */
  group?: { internal: boolean; capabilities: AccessCapability[] };
}

export type SiteCreationDecision =
  | { allowed: true; /** The access group the new Site belongs to; null for the default. */ group: string | null }
  | { allowed: false; status: number; code: string; message: string };

export interface AccessDecisions {
  readonly kind: 'built-in' | 'external';
  /**
   * Whether Core's own organization members, roles, invitations, Site shares
   * and site members decide access. False with an external provider: their
   * screens and APIs are then read-only or refused (code
   * `access_managed_externally`), because writing them would change nothing.
   */
  readonly managesMembership: boolean;
  /** The Organizations the person works in. `orgId` is a session's legacy single-organization claim. */
  organizations(person: { userId: string; orgId?: string }): Promise<OrganizationChoice[]>;
  /** The person's membership of one Organization, or null. */
  organization(userId: string, orgId: string): Promise<OrganizationChoice | null>;
  /** The person's role in the Organization for Organization-wide decisions, or null. */
  organizationRole(userId: string, orgId: string): Promise<MemberRole | null>;
  /** Organization-wide authority (requireOrgAdmin): `admin` administers the Organization. */
  organizationAccess(orgId: string, userId: string): Promise<OwnerOrgAccess>;
  /** What the person may do on a Site of `orgId` as a member of that Organization, or null. */
  organizationSite(userId: string, orgId: string, site: Site & { id: string }): Promise<OrganizationSiteGrant | null>;
  /** The Sites of `orgId` the person may open as a member of that Organization, from `sites`. */
  visibleOrganizationSites<T extends Site & { id: string }>(userId: string, orgId: string, sites: T[]): Promise<T[]>;
  /** Sites the person reaches without belonging to the owning Organization (site members). */
  memberSites(userId: string): Promise<ResolvedSiteMembership[]>;
  /** One such Site; with `ownerOrgId` only in that Organization. */
  memberSite(userId: string, siteId: string, ownerOrgId?: string): Promise<ResolvedSiteMembership | null>;
  /** Whether the person (null: an Organization API key) may create a Site in `orgId`, and in which group. */
  siteCreation(userId: string | null, orgId: string): Promise<SiteCreationDecision>;
  /**
   * The Organization's people for display and email: without `group`, those with a role in the Organization;
   * with `group` (a Site's `access_group`, '' for the default), those holding capabilities there. Built in,
   * `group` is ignored. `actingUserId` is the person Core asks for, when there is one.
   */
  organizationPeople(orgId: string, options?: { group?: string; actingUserId?: string | null }): Promise<OrganizationPerson[]>;
  /** Core no longer links `userId` to the provider; resolves only when the provider has let go. */
  forget(userId: string): Promise<void>;
  /** External only: the id of the Organization's default group as the person's access answer names it, or null. */
  defaultGroup?(userId: string, orgId: string): Promise<string | null>;
}

let binding: (() => AccessProviderMethods | null | undefined) | null = null;

/** Registered by the Worker entry: the `ACCESS_PROVIDER` binding, when this deployment has one. */
export function setAccessProviderRuntime(factory: (() => AccessProviderMethods | null | undefined) | null): void {
  binding = factory;
}

/**
 * What a bound provider is for (ACCESS_PROVIDER_MODE): `enforce` (the default) decides access; `link` only
 * receives sign-ins and forget requests while Core keeps deciding. Any other value throws, so a misspelt mode
 * never hands over access, nor silently keeps it.
 */
export type AccessProviderMode = 'link' | 'enforce';

export function accessProviderMode(env: Record<string, string | undefined> = process.env): AccessProviderMode {
  const value = env.ACCESS_PROVIDER_MODE?.trim().toLowerCase();
  if (!value) return 'enforce';
  if (value === 'link' || value === 'enforce') return value;
  throw new Error('ACCESS_PROVIDER_MODE must be "link" or "enforce"');
}

/** The bound provider service in either mode, for sign-ins and forget requests; or null. */
export function linkedAccessProvider(): AccessProviderMethods | null {
  const service = binding?.() ?? null;
  // Checked even here, so that a misspelt mode fails every path alike.
  if (service) accessProviderMode();
  return service;
}

/** The bound provider service when it decides access (mode `enforce`), or null. */
export function boundAccessProvider(): AccessProviderMethods | null {
  const service = linkedAccessProvider();
  return service && accessProviderMode() === 'enforce' ? service : null;
}

/** The access decisions in effect for this deployment. */
export function accessDecisions(): AccessDecisions {
  const service = boundAccessProvider();
  return service ? externalAccess(service) : builtInAccess;
}

/**
 * The deciding provider's name and management address, or null (none deciding, or it does not say). For a page
 * about one Organization, or a Site of it, `manage_url` is where those people are managed when the provider names
 * such an address.
 */
export async function accessProviderDescription(about?: { userId: string; orgId: string; site?: Pick<Site, 'access_group'> | null }): Promise<AccessProviderDescription | null> {
  const service = boundAccessProvider();
  if (!service) return null;
  const [description, manageUrl] = await Promise.all([
    externalAccessDescription(service),
    about ? organizationManageUrl(service, about.userId, about.orgId, about.site) : null,
  ]);
  return description && manageUrl ? { ...description, manage_url: manageUrl } : description;
}

/**
 * The site capabilities an organization or site API key created now by `userId` holds: null with built-in
 * access (the key's permission decides, as always); with an external provider, exactly what the creator holds
 * on `site`, or for an organization key in the Organization's default group. A key never holds more than the
 * person who created it, and keeps what it was given (it carries no person to ask again).
 */
export async function apiKeyCapabilities(userId: string, orgId: string, site: (Site & { id: string }) | null): Promise<SiteCapability[] | null> {
  const decisions = accessDecisions();
  if (decisions.kind !== 'external') return null;
  const grant = await decisions.organizationSite(userId, orgId, site ?? ({ id: '' } as Site & { id: string }));
  return grant?.capabilities ?? [];
}

/** True when an external access provider decides access (Core's member management is off). */
export function externalAccessActive(): boolean {
  return accessDecisions().kind === 'external';
}
