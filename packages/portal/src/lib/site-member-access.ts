// Reading site memberships for authorization. The person's index
// (user_site_memberships/{uid}/sites) only discovers candidates; the
// canonical record under the site grants access, and only while it names the
// same person, site and organization with a known role.
//
// No organization membership is consulted or implied: a site member is not a
// member of the site's organization, and nothing here may set or read
// session.orgId.

import {
  SITE_ROLE_PERMISSION, isSiteRole, normalizeSiteCapabilities, paths, siteRoleCanDesign,
  type SharePermission, type Site, type SiteMember,
} from '@typeroll/shared';
import { getStore } from './datastore';
import { isIdSegment } from './id-segment';
import type { SiteMemberGrant } from './site-authority';

export interface ResolvedSiteMembership {
  ownerOrgId: string;
  siteId: string;
  site: Site & { id: string };
  member: SiteMember & { id: string };
  grant: SiteMemberGrant;
  permission: SharePermission;
  design: boolean;
}

interface IndexEntry { owner_org_id?: unknown; site_id?: unknown }

const validId = (value: unknown): value is string => typeof value === 'string' && isIdSegment(value);

/** The canonical membership, or null when it is missing, malformed or names someone else. */
export async function readSiteMember(ownerOrgId: string, siteId: string, userId: string): Promise<(SiteMember & { id: string }) | null> {
  if (!validId(ownerOrgId) || !validId(siteId) || !validId(userId)) return null;
  const member = await getStore().getDoc<SiteMember>(paths.siteMember(ownerOrgId, siteId, userId));
  if (!member || member.user_id !== userId || member.site_id !== siteId || member.owner_org_id !== ownerOrgId) return null;
  if (!isSiteRole(member.role) || normalizeSiteCapabilities(member.capabilities) === null) return null;
  return member;
}

/** A site membership of `userId` on `ownerOrgId`/`siteId`, with the site, or null. */
export async function resolveSiteMembershipAt(userId: string, ownerOrgId: string, siteId: string): Promise<ResolvedSiteMembership | null> {
  const member = await readSiteMember(ownerOrgId, siteId, userId);
  if (!member) return null;
  const site = await getStore().getDoc<Site>(paths.site(ownerOrgId, siteId));
  if (!site) return null;
  const grant: SiteMemberGrant = { role: member.role, capabilities: normalizeSiteCapabilities(member.capabilities) ?? [] };
  return {
    ownerOrgId, siteId, site, member, grant,
    permission: SITE_ROLE_PERMISSION[member.role],
    design: siteRoleCanDesign(member.role),
  };
}

/** Every live site membership of a person, verified against the canonical records. */
export async function listSiteMemberships(userId: string): Promise<ResolvedSiteMembership[]> {
  if (!validId(userId)) return [];
  const entries = await getStore().listDocs<IndexEntry>(paths.userSiteMemberships(userId));
  const resolved = await Promise.all(entries.map(entry =>
    validId(entry.owner_org_id) && validId(entry.site_id)
      ? resolveSiteMembershipAt(userId, entry.owner_org_id, entry.site_id)
      : Promise.resolve(null)));
  return resolved.filter((entry): entry is ResolvedSiteMembership => entry !== null)
    .sort((a, b) => (a.site.name ?? a.siteId).localeCompare(b.site.name ?? b.siteId) || a.ownerOrgId.localeCompare(b.ownerOrgId));
}

/**
 * The membership a portal URL `/app/sites/{siteId}` names. Portal URLs carry
 * no organization, so accepting an invite refuses a second membership with
 * the same site id (site-members.ts); with one candidate this is exact.
 */
export async function resolveSiteMembership(userId: string, siteId: string): Promise<ResolvedSiteMembership | null> {
  if (!validId(siteId) || !validId(userId)) return null;
  const entries = await getStore().listDocs<IndexEntry>(paths.userSiteMemberships(userId));
  const candidates = entries.filter(entry => entry.site_id === siteId && validId(entry.owner_org_id))
    .map(entry => entry.owner_org_id as string).sort();
  for (const ownerOrgId of candidates) {
    const resolved = await resolveSiteMembershipAt(userId, ownerOrgId, siteId);
    if (resolved) return resolved;
  }
  return null;
}

/** Whether a person has any live site membership (an organization-less person may then use the portal). */
export async function hasSiteMemberships(userId: string): Promise<boolean> {
  if (!validId(userId)) return false;
  const entries = await getStore().listDocs<IndexEntry>(paths.userSiteMemberships(userId));
  for (const entry of entries) {
    if (validId(entry.owner_org_id) && validId(entry.site_id) && await readSiteMember(entry.owner_org_id, entry.site_id, userId)) return true;
  }
  return false;
}
