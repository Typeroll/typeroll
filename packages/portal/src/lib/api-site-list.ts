// What GET /api/v1/sites adds to each Site beyond its identity, and the
// Organization-level answer beside the list. Kept cheap on purpose: the list
// is the first call of every client, so each Site costs one small document
// read (its last publication) and each Organization one settings read; the
// person's access groups come from their kept access answer. A Site the
// caller administers costs one more read, of its app installations, for
// `can.films`; only a Site with a film app enabled goes on to its release.

import { fallBack } from './runtime/error-log';
import type { OrganizationAiSettings, SharePermission, Site, SiteCapability } from '@typeroll/shared';
import { accessDecisions, linkedAccessProvider } from './access-provider';
import { accessGroupWords, organizationAccessGroups, type AccessGroupOption } from './access-provider/site-groups';
import type { AccessGroupWords } from './access-provider/group-words';
import { readAiSettings } from './ai/organization-ai';
import type { ApiContext } from './api-auth';
import { personalOrganizations } from './personal-site-access';
import { versionPublication } from './publishing/site-preview';
import { libraryFilmAvailability } from './media/library-films';
import { siteActions, type SiteActions } from './site-actions';
import type { SiteAccessKind, SiteMemberGrant } from './site-authority';

/** One reachable Site as personalSites or listAllowedSites answers it. */
export interface ListedSite {
  site: Site & { id: string };
  ownerOrgId: string;
  permission: SharePermission;
  access?: 'organization' | 'share' | 'site_member';
  siteMember?: SiteMemberGrant | null;
  capabilities?: SiteCapability[];
  contentTypes?: string[];
}

/**
 * Whether saved changes wait for a publication. The count is not known here:
 * it compares everything saved with the last publication, which is what
 * GET …/publishing/impact does for one Site.
 */
export interface PendingChanges {
  /** `never_published`: the Site has no publication yet. `unknown`: it has one; read …/publishing/impact for the count. */
  state: 'never_published' | 'unknown';
  /** Always null in the list. */
  count: null;
  /** The last publication of the main version, when there is one. */
  last_publication: { id: string; content_cutoff: string | null } | null;
}

export interface SiteListDetails {
  pending_changes: PendingChanges;
  /** The Site's access group (a workspace, where the provider calls it that); null without an access provider, and for a Site shared in from another Organization. */
  access_group: { id: string | null; name: string | null; default: boolean } | null;
  can: SiteActions;
}

export interface ListedOrganization {
  id: string;
  name?: string;
  role?: string;
  /** Whether the caller may create a Site here now (POST /api/v1/sites answers the same). */
  can_create_sites: boolean;
  /** What people call an access group here ("workspace"); only with an access provider. */
  access_group_label?: AccessGroupWords;
}

type Reference = { publication_id?: string; content_cutoff?: string };

async function pendingChanges(orgId: string, siteId: string): Promise<PendingChanges> {
  const unknown: PendingChanges = { state: 'unknown', count: null, last_publication: null };
  const reference = await versionPublication<Reference>(orgId, siteId, 'main').catch(fallBack('api-site-list/pendingChanges', undefined));
  if (reference === undefined) return unknown;
  if (!reference?.publication_id) return { state: 'never_published', count: null, last_publication: null };
  return { ...unknown, last_publication: { id: reference.publication_id, content_cutoff: typeof reference.content_cutoff === 'string' ? reference.content_cutoff : null } };
}

/** Reads shared by the Sites of one Organization, asked once each. */
function perOrganization<T>(read: (orgId: string) => Promise<T>): (orgId: string) => Promise<T> {
  const asked = new Map<string, Promise<T>>();
  return orgId => {
    let answer = asked.get(orgId);
    if (!answer) asked.set(orgId, answer = read(orgId));
    return answer;
  };
}

function accessGroup(site: Site, groups: AccessGroupOption[] | null, own: boolean): SiteListDetails['access_group'] {
  if (!linkedAccessProvider() || !own) return null;
  const stored = typeof site.access_group === 'string' && site.access_group ? site.access_group : null;
  const group = groups?.find(candidate => stored ? candidate.id === stored : candidate.default);
  return { id: stored ?? group?.id ?? null, name: group?.name ?? null, default: group ? group.default : stored === null };
}

/** `pending_changes`, `access_group` and `can` for every listed Site, in the order given. */
export async function siteListDetails(ctx: ApiContext, entries: ListedSite[]): Promise<SiteListDetails[]> {
  const userId = ctx.personalUserId ?? null;
  const aiSettings = perOrganization<OrganizationAiSettings | null>(orgId => readAiSettings(orgId).catch(fallBack('api-site-list/readAiSettings', null)));
  // The person's own groups in the Organization; a key carries no person to ask.
  const groups = perOrganization<AccessGroupOption[] | null>(async orgId => userId && linkedAccessProvider()
    ? (await organizationAccessGroups(userId, orgId).catch(fallBack('api-site-list/organizationAccessGroups', null)))?.groups ?? null
    : null);
  return Promise.all(entries.map(async entry => {
    const access: SiteAccessKind = entry.access ?? 'key';
    // A Site reached through a share is in a group of the Organization that owns it, which the caller is not in.
    const own = access !== 'share' && (userId !== null || entry.ownerOrgId === ctx.tokenOrgId);
    const [pending, settings, ownGroups] = await Promise.all([
      pendingChanges(entry.ownerOrgId, entry.site.id), aiSettings(entry.ownerOrgId), own ? groups(entry.ownerOrgId) : null,
    ]);
    return {
      pending_changes: pending,
      access_group: accessGroup(entry.site, ownGroups, own),
      can: await siteActions({
        site: entry.site, ownerOrgId: entry.ownerOrgId, permission: entry.permission, access,
        siteMember: entry.siteMember ?? null, capabilities: userId ? entry.capabilities : ctx.keyCapabilities,
        contentTypes: entry.contentTypes, readOnly: ctx.tokenReadOnly === true, personalUserId: userId, aiSettings: settings,
        // An app's own credential sends no film (library-film-callers.ts).
        filmsAvailable: async () => !ctx.extensionIdentity && (await libraryFilmAvailability({ orgId: entry.ownerOrgId, siteId: entry.site.id, permission: 'admin' })
          .catch(fallBack('api-site-list/libraryFilmAvailability', { available: false }))).available,
      }),
    };
  }));
}

/**
 * The Organizations the caller works in, with whether they may create a Site
 * there: the decision POST /api/v1/sites makes (authorizeSiteCreation), so
 * the two cannot disagree. A site member's Organization is not listed: they
 * have no role in it.
 */
export async function listedOrganizations(ctx: ApiContext): Promise<ListedOrganization[]> {
  const label = linkedAccessProvider() ? { access_group_label: await accessGroupWords() } : {};
  if (!ctx.personalUserId) {
    // A key bound to one Site creates none; an Organization key is asked like the route asks it.
    const allowed = ctx.tokenSiteId === null && (await accessDecisions().siteCreation(null, ctx.tokenOrgId)).allowed;
    return [{ id: ctx.tokenOrgId, can_create_sites: allowed, ...label }];
  }
  const userId = ctx.personalUserId;
  const organizations = (await personalOrganizations(userId)).filter(entry => !ctx.personalAllowedOrgIds || ctx.personalAllowedOrgIds.includes(entry.id));
  return Promise.all(organizations.map(async organization => ({
    id: organization.id, name: organization.name, role: organization.role,
    // A read-only token creates nothing, whatever the person may.
    can_create_sites: ctx.tokenReadOnly !== true
      && (await accessDecisions().siteCreation(userId, organization.id).catch(fallBack('api-site-list/siteCreation', { allowed: false }))).allowed,
    ...label,
  })));
}
