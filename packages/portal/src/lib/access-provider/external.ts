// Access decisions from an external access provider (./contract.ts).
//
// One provider call answers everything about a person: their Organizations,
// the groups they belong to and the capabilities they hold in each. Answers
// are cached in the isolate for ACCESS_CACHE_MS (successful answers only, so
// a refusal or a failure is asked again next time). A failure is never
// answered from Core's own members and roles: the request is refused with
// AccessProviderFailure (./errors.ts), which the middleware turns into a
// clear response.

import { isOrganizationRole, paths, type MemberRole, type Organization, type Site } from '@typeroll/shared';
import { getStore } from '../datastore';
import { PORTAL_AUTH_PREFIX } from '../identity/constants';
import type { OrganizationChoice } from '../organization-session';
import type { ResolvedSiteMembership } from '../site-member-access';
import {
  ACCESS_PROVIDER_API, ACCESS_PROVIDER_VERSION,
  type AccessGroup, type AccessMember, type AccessProviderDescription, type AccessProviderMethods, type AccessResult, type PersonAccess,
} from './contract';
import { CREATE_GRANT, externalSiteGrant, internalSiteGrant, knownCapabilities } from './capabilities';
import { AccessProviderFailure } from './errors';
import type { AccessDecisions, OrganizationPerson, OrganizationSiteGrant, SiteCreationDecision } from './index';

/** How long a person's access is reused. Providers may ask for at most a minute. */
export const ACCESS_CACHE_MS = 30_000;
const CACHE_LIMIT = 1_000;
const ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

export interface KnownOrganization {
  id: string;
  name: string;
  role: MemberRole | null;
  groups: AccessGroup[];
}

interface Known { organizations: KnownOrganization[] }

type SiteDoc = Site & { id: string };

const implementations = new WeakMap<AccessProviderMethods, AccessDecisions>();
const cache = new Map<string, { expires: number; value: Known }>();
const pending = new Map<string, Promise<Known>>();
const peopleCache = new Map<string, { expires: number; value: OrganizationPerson[] }>();
let description: { service: AccessProviderMethods; value: Promise<AccessProviderDescription | null> } | null = null;

/** Tests: forget every cached answer. */
export function _resetExternalAccessForTests(): void {
  cache.clear();
  pending.clear();
  peopleCache.clear();
  description = null;
}

/** Ask the provider again for this person's access next time, e.g. after an Organization of theirs was created here. */
export function forgetCachedAccess(userId: string): void {
  cache.delete(userId);
}

/**
 * The person's role and groups in one Organization as the provider answers them, or null when it names no such
 * Organization (or the Organization does not exist here). `fresh` asks the provider again instead of reusing a
 * cached answer, and keeps the new one: decisions that must hold at the time of the change (moving a Site to
 * another access group) use it. A failure throws AccessProviderFailure, like every access question.
 */
export async function providerOrganization(service: AccessProviderMethods, userId: string, orgId: string, options: { fresh?: boolean } = {}): Promise<KnownOrganization | null> {
  const pick = (value: Known) => value.organizations.find(organization => organization.id === orgId) ?? null;
  if (!options.fresh) {
    const hit = cache.get(userId);
    if (hit && hit.expires > Date.now()) return pick(hit.value);
  }
  const value = await load(service, userId);
  cache.delete(userId);
  if (cache.size >= CACHE_LIMIT) cache.delete(cache.keys().next().value!);
  cache.set(userId, { expires: Date.now() + ACCESS_CACHE_MS, value });
  return pick(value);
}

/** A management address Typeroll links to: `https:` only, so a provider's answer never becomes a `javascript:` or other non-web link. */
function safeManageUrl(value: unknown): string | null {
  if (typeof value !== 'string' || !/^https:\/\//i.test(value)) return null;
  try { return new URL(value).protocol === 'https:' ? value : null; } catch { return null; }
}

/**
 * The provider's name and management address for notices, or null when it does not say. A successful answer
 * is kept for the isolate; a failure is asked again next time. `manage_url` is checked here, once, for every
 * page and response that links to it: anything but an `https:` address reads as null.
 */
export function externalAccessDescription(service: AccessProviderMethods): Promise<AccessProviderDescription | null> {
  if (description?.service !== service) {
    const entry: { service: AccessProviderMethods; value: Promise<AccessProviderDescription | null> } = {
      service,
      value: Promise.resolve().then(() => service.describe()).then(result =>
        result?.ok === true && result.value?.api === ACCESS_PROVIDER_API && result.value.version === ACCESS_PROVIDER_VERSION
          ? { ...result.value, manage_url: safeManageUrl(result.value.manage_url) } : null)
        .catch(() => null)
        .then(value => {
          if (value === null && description === entry) description = null;
          return value;
        }),
    };
    description = entry;
  }
  return description.value;
}

export function externalAccess(service: AccessProviderMethods): AccessDecisions {
  let implementation = implementations.get(service);
  if (!implementation) {
    implementation = createExternalAccess(service);
    implementations.set(service, implementation);
  }
  return implementation;
}

function createExternalAccess(service: AccessProviderMethods): AccessDecisions {
  const known = (userId: string): Promise<Known> => {
    const hit = cache.get(userId);
    if (hit && hit.expires > Date.now()) return Promise.resolve(hit.value);
    let inflight = pending.get(userId);
    if (!inflight) {
      inflight = load(service, userId).then(value => {
        if (cache.size >= CACHE_LIMIT) cache.delete(cache.keys().next().value!);
        cache.set(userId, { expires: Date.now() + ACCESS_CACHE_MS, value });
        return value;
      }).finally(() => pending.delete(userId));
      pending.set(userId, inflight);
    }
    return inflight;
  };
  const organizationOf = async (userId: string, orgId: string) =>
    (await known(userId)).organizations.find(organization => organization.id === orgId) ?? null;

  return {
    kind: 'external',
    managesMembership: false,
    organizations: async ({ userId }) => (await known(userId)).organizations
      .filter((organization): organization is KnownOrganization & { role: MemberRole } => organization.role !== null)
      .map(organization => ({ id: organization.id, name: organization.name, role: organization.role }))
      .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id)),
    organization: async (userId, orgId) => {
      const organization = await organizationOf(userId, orgId);
      return organization?.role ? { id: organization.id, name: organization.name, role: organization.role } as OrganizationChoice : null;
    },
    organizationRole: async (userId, orgId) => (await organizationOf(userId, orgId))?.role ?? null,
    organizationAccess: async (orgId, userId) => {
      const role = (await organizationOf(userId, orgId))?.role ?? undefined;
      // Organization-wide authority belongs to the Organization's owners and administrators.
      return { permission: role === 'owner' || role === 'admin' ? 'admin' : 'read', ...(role ? { role } : {}) };
    },
    organizationSite: async (userId, orgId, site) => {
      const organization = await organizationOf(userId, orgId);
      const group = organization ? groupOf(organization, site) : null;
      if (!organization || !group?.internal) return null;
      const grant = internalSiteGrant(group.capabilities);
      if (!grant) return null;
      return { ...grant, ...(organization.role ? { role: organization.role } : {}) } satisfies OrganizationSiteGrant;
    },
    visibleOrganizationSites: async (userId, orgId, sites) => {
      const organization = await organizationOf(userId, orgId);
      if (!organization) return [];
      return sites.filter(site => {
        const group = groupOf(organization, site);
        return group?.internal === true && internalSiteGrant(group.capabilities) !== null;
      });
    },
    memberSites: async userId => {
      const out: ResolvedSiteMembership[] = [];
      const organizations = (await known(userId)).organizations
        .filter(organization => organization.groups.some(group => !group.internal && externalSiteGrant(group.capabilities)));
      // Each Organization's Sites live in its own store object: list a few at a time, not one after another.
      const sites: Array<Array<Site & { id: string }>> = [];
      for (let offset = 0; offset < organizations.length; offset += 8) {
        sites.push(...await Promise.all(organizations.slice(offset, offset + 8).map(organization => getStore().listDocs<Site>(paths.sites(organization.id)))));
      }
      organizations.forEach((organization, index) => {
        for (const site of sites[index]!) {
          const membership = externalMembership(userId, organization, site);
          if (membership) out.push(membership);
        }
      });
      return out.sort((a, b) => (a.site.name ?? a.siteId).localeCompare(b.site.name ?? b.siteId) || a.ownerOrgId.localeCompare(b.ownerOrgId));
    },
    memberSite: async (userId, siteId, ownerOrgId) => {
      if (!ID.test(siteId)) return null;
      const organizations = (await known(userId)).organizations
        .filter(organization => (ownerOrgId === undefined || organization.id === ownerOrgId)
          && organization.groups.some(group => !group.internal))
        .sort((a, b) => a.id.localeCompare(b.id));
      for (const organization of organizations) {
        const site = await getStore().getDoc<Site>(paths.site(organization.id, siteId));
        const membership = site ? externalMembership(userId, organization, { ...site, id: siteId }) : null;
        if (membership) return membership;
      }
      return null;
    },
    siteCreation: async (userId, orgId): Promise<SiteCreationDecision> => {
      // An Organization API key was created by an administrator for the whole Organization.
      if (userId === null) return { allowed: true, group: null };
      const organization = await organizationOf(userId, orgId);
      const groups = organization?.role
        ? organization.groups.filter(group => group.internal && group.capabilities.includes(CREATE_GRANT))
        : [];
      const group = groups.find(candidate => candidate.default) ?? groups[0];
      if (!group) {
        return { allowed: false, status: 403, code: 'site_create_not_allowed', message: 'You may not create Sites in this Organization. Ask an owner to give you that permission.' };
      }
      return { allowed: true, group: group.id };
    },
    organizationPeople: async (orgId, options = {}) => {
      // `group` '' is the Organization's default group (a Site without access_group).
      if (!ID.test(orgId) || (options.group && !ID.test(options.group))) return [];
      const acting = options.actingUserId && ID.test(options.actingUserId) ? options.actingUserId : undefined;
      // An answer read with one person's authority is theirs; without one it is shared.
      const key = JSON.stringify([orgId, options.group ?? null, acting ?? null]);
      const hit = peopleCache.get(key);
      if (hit && hit.expires > Date.now()) return hit.value;
      const value = await people(service, orgId, options.group, acting);
      if (peopleCache.size >= CACHE_LIMIT) peopleCache.delete(peopleCache.keys().next().value!);
      peopleCache.set(key, { expires: Date.now() + ACCESS_CACHE_MS, value });
      return value;
    },
    defaultGroup: async (userId, orgId) => (await organizationOf(userId, orgId))?.groups.find(group => group.default)?.id ?? null,
    forget: async userId => {
      if (!ID.test(userId)) return;
      let result: AccessResult<{ forgotten: boolean }>;
      try {
        result = await service.forget({ user_id: userId });
      } catch (error) {
        console.error(JSON.stringify({ event: 'access_provider_unreachable', error: error instanceof Error ? error.message.slice(0, 300) : 'unknown' }));
        throw AccessProviderFailure.unavailable();
      }
      if (result?.ok !== true) {
        console.error(JSON.stringify({ event: 'access_provider_refused', code: result?.ok === false ? String(result.error?.code).slice(0, 80) : 'invalid_response' }));
        throw AccessProviderFailure.unavailable();
      }
      cache.delete(userId);
      peopleCache.clear();
    },
  };
}

/**
 * The provider's people of an Organization, joined to accounts in this deployment. Email addresses come from
 * Core's own accounts, never from the provider, and only for an active account with a confirmed address; people
 * who never signed in here are left out. A failure throws, like an access question.
 */
async function people(service: AccessProviderMethods, orgId: string, group: string | undefined, acting: string | undefined): Promise<OrganizationPerson[]> {
  let result: AccessResult<{ members: AccessMember[] }>;
  try {
    result = await service.members({
      organization_id: orgId,
      ...(group ? { group_id: group } : group === '' ? { default_group: true } : {}),
      ...(acting ? { acting_user_id: acting } : {}),
    });
  } catch (error) {
    console.error(JSON.stringify({ event: 'access_provider_unreachable', error: error instanceof Error ? error.message.slice(0, 300) : 'unknown' }));
    throw AccessProviderFailure.unavailable();
  }
  if (result?.ok !== true || !Array.isArray(result.value?.members)) {
    console.error(JSON.stringify({ event: 'access_provider_refused', code: result?.ok === false ? String(result.error?.code).slice(0, 80) : 'invalid_response' }));
    throw AccessProviderFailure.unavailable();
  }
  const seen = new Set<string>();
  const entries = result.value.members.filter(member => member && typeof member.user_id === 'string' && ID.test(member.user_id)
    && !seen.has(member.user_id) && seen.add(member.user_id));
  const accounts = await Promise.all(entries.map(member =>
    getStore().getDoc<{ email?: unknown; name?: unknown; emailVerified?: unknown; disabled?: unknown }>(`${PORTAL_AUTH_PREFIX}_user/${member.user_id}`)));
  const out: OrganizationPerson[] = [];
  entries.forEach((member, index) => {
    const account = accounts[index];
    if (!account || account.disabled === true) return;
    const role = isOrganizationRole(member.role) ? member.role : null;
    // Without a group the question is who has a role in the Organization itself.
    if (group === undefined && role === null) return;
    const name = typeof member.name === 'string' && member.name.trim() ? member.name.trim().slice(0, 200)
      : typeof account.name === 'string' && account.name ? account.name : null;
    const email = account.emailVerified === true && typeof account.email === 'string' && account.email.includes('@') ? account.email : null;
    const entry: OrganizationPerson = { user_id: member.user_id!, email, display_name: name, role, joined_at: null };
    if (group !== undefined) {
      const internal = member.group?.internal === true;
      // As for access: `create` and `admin` are for people who work for the Organization.
      const capabilities = knownCapabilities(member.group?.capabilities)
        .filter(capability => internal || (capability !== CREATE_GRANT && capability !== 'typeroll.site.admin'));
      entry.group = { internal, capabilities };
    }
    out.push(entry);
  });
  return out;
}

/** The group a Site belongs to for this person: its own, or the Organization's default. */
function groupOf(organization: KnownOrganization, site: Pick<Site, 'access_group'>): AccessGroup | null {
  const id = typeof site.access_group === 'string' && site.access_group ? site.access_group : null;
  return organization.groups.find(group => id ? group.id === id : group.default) ?? null;
}

/** An external member's Site, shaped like a site membership (Core keeps no record of it). */
function externalMembership(userId: string, organization: KnownOrganization, site: SiteDoc): ResolvedSiteMembership | null {
  const group = groupOf(organization, site);
  if (!group || group.internal) return null;
  const grant = externalSiteGrant(group.capabilities);
  if (!grant) return null;
  return {
    ownerOrgId: organization.id, siteId: site.id, site,
    member: {
      id: userId, user_id: userId, site_id: site.id, owner_org_id: organization.id, email: '',
      role: grant.role, capabilities: grant.capabilities, added_at: '', added_by: 'access_provider', schema_version: 1,
    },
    grant: { role: grant.role, capabilities: grant.capabilities },
    permission: grant.permission,
    design: grant.design,
  };
}

/** One line for a provider call that took a second or more, so slow sign-ins can be traced to the provider or not. */
export function logSlowAccessProviderCall(method: 'access' | 'signed_in', started: number, now = Date.now()): void {
  const ms = now - started;
  if (ms >= 1_000) console.warn(JSON.stringify({ event: 'access_provider_slow', method, ms }));
}

async function load(service: AccessProviderMethods, userId: string): Promise<Known> {
  if (!ID.test(userId)) throw AccessProviderFailure.signInRequired();
  let result: AccessResult<PersonAccess>;
  const started = Date.now();
  try {
    result = await service.access({ user_id: userId });
    logSlowAccessProviderCall('access', started);
  } catch (error) {
    console.error(JSON.stringify({ event: 'access_provider_unreachable', error: error instanceof Error ? error.message.slice(0, 300) : 'unknown' }));
    throw AccessProviderFailure.unavailable();
  }
  if (result?.ok !== true) {
    const code = result?.ok === false ? result.error?.code : 'invalid_response';
    console.error(JSON.stringify({ event: 'access_provider_refused', code: typeof code === 'string' ? code.slice(0, 80) : 'unknown' }));
    if (code === 'sign_in_required') throw AccessProviderFailure.signInRequired();
    throw AccessProviderFailure.unavailable();
  }
  return { organizations: await knownOrganizations(result.value) };
}

/**
 * The provider's answer, checked and limited to Organizations this
 * deployment has. Malformed entries are dropped; a malformed answer as a
 * whole is a failure.
 */
async function knownOrganizations(access: PersonAccess): Promise<KnownOrganization[]> {
  if (!access || !Array.isArray(access.organizations)) throw AccessProviderFailure.unavailable();
  const candidates: KnownOrganization[] = [];
  const seen = new Set<string>();
  for (const entry of access.organizations) {
    if (!entry || typeof entry.id !== 'string' || !ID.test(entry.id) || seen.has(entry.id) || !Array.isArray(entry.groups)) continue;
    seen.add(entry.id);
    const groups: AccessGroup[] = [];
    let hasDefault = false;
    for (const group of entry.groups) {
      if (!group || typeof group.id !== 'string' || !ID.test(group.id) || groups.some(known => known.id === group.id)) continue;
      const internal = group.internal === true;
      // `create` and `admin` are for people who work for the Organization.
      const capabilities = knownCapabilities(group.capabilities)
        .filter(capability => internal || (capability !== CREATE_GRANT && capability !== 'typeroll.site.admin'));
      const isDefault: boolean = group.default === true && !hasDefault;
      hasDefault ||= isDefault;
      groups.push({ id: group.id, name: typeof group.name === 'string' ? group.name : group.id, default: isDefault, internal, capabilities });
    }
    candidates.push({
      id: entry.id,
      name: typeof entry.name === 'string' && entry.name ? entry.name : entry.id,
      role: isOrganizationRole(entry.role) ? entry.role : null,
      groups,
    });
  }
  // Only Organizations that exist here: the provider may know Organizations that never used this deployment.
  const existing = await Promise.all(candidates.map(candidate => getStore().getDoc<Organization>(paths.org(candidate.id))));
  return candidates.filter((_, index) => existing[index] !== null);
}
