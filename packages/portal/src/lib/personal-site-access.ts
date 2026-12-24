import { paths, type Site, type SiteCapability, type SiteShare, type SharePermission } from '@typeroll/shared';
import { accessDecisions } from './access-provider';
import { getStore } from './datastore';
import { listOrganizations } from './organization-session';
import { resolveOwnerOrgAccess } from './member-role';
import { hydrateSharedSites, shareGrantsAccess } from './shares';
import { listSiteMemberships, resolveSiteMembershipAt } from './site-member-access';
import type { SiteMemberGrant } from './site-authority';

/** How a personal connection reaches a site, and what it may do there. */
export interface PersonalSite {
  siteId: string; ownerOrgId: string;
  /** The organization through which access is granted; '' for a site member, who has none. */
  accessOrgId: string;
  access: 'organization' | 'share' | 'site_member';
  permission: SharePermission; site: Site & { id: string };
  siteMember?: SiteMemberGrant;
  /** Set by an external access provider (lib/access-provider): design work and the granted site capabilities. */
  design?: boolean;
  capabilities?: SiteCapability[];
  /** The person changes only these content types (lib/content-limit.ts); `permission` is then `read`. */
  contentTypes?: string[];
}

export const personalOrganizations = (userId: string) => listOrganizations({ userId, email: '', orgId: undefined });

/**
 * Whether the person may create a personal connection (an MCP connection or a
 * personal API token). Built in, anyone signed in may: the connection reaches
 * what the person reaches, checked on every use. With an external access
 * provider the person must hold access somewhere (an Organization, or
 * `typeroll.site.read` in a group), so a connection is never minted for
 * someone the provider gives nothing.
 */
export async function mayCreatePersonalConnection(userId: string): Promise<boolean> {
  const decisions = accessDecisions();
  if (decisions.managesMembership) return true;
  return (await decisions.organizations({ userId })).length > 0 || (await decisions.memberSites(userId)).length > 0;
}

/** Discover candidates from the index, but authorize against live membership and shares.
 * `allowedOrgIds` (an organization-restricted token) limits the organizations
 * whose membership or shares may grant access. */
export async function personalSites(userId: string, allowedOrgIds?: string[]): Promise<PersonalSite[]> {
  const result = new Map<string, PersonalSite>();
  const rank = { read: 0, write: 1, admin: 2 };
  for (const org of await personalOrganizations(userId)) {
    if (allowedOrgIds && !allowedOrgIds.includes(org.id)) continue;
    const [owned, shared, access] = await Promise.all([
      getStore().listDocs<Site>(paths.sites(org.id)), hydrateSharedSites(org.id),
      resolveOwnerOrgAccess(org.id, userId),
    ]);
    const liveShared = (await Promise.all(shared.map(async ({ site, share }) => {
      const canonical = await getStore().getDoc<SiteShare>(paths.share(share.owner_org_id, site.id, share.id));
      return canonical && shareGrantsAccess(canonical) && canonical.owner_org_id === share.owner_org_id
        && canonical.site_id === site.id && canonical.shared_with_org_id === org.id
        && Object.hasOwn(rank, canonical.permission) ? { site, share: canonical } : null;
    }))).filter((entry): entry is NonNullable<typeof entry> => entry !== null);
    // Built in, every Site of the organization gets the member role's authority;
    // an external provider decides per Site (its group).
    const decisions = accessDecisions();
    const ownedGrants = decisions.managesMembership
      ? owned.map(site => ({ site, permission: access.permission }))
      : (await Promise.all(owned.map(async site => ({ site, grant: await decisions.organizationSite(userId, org.id, site) }))))
        .flatMap(({ site, grant }) => grant ? [{ site, permission: grant.permission, design: grant.design, capabilities: grant.capabilities, ...(grant.content_types ? { contentTypes: grant.content_types } : {}) }] : []);
    const candidates: PersonalSite[] = [
      ...ownedGrants.map(grant => ({ siteId: grant.site.id, ownerOrgId: org.id, accessOrgId: org.id, access: 'organization' as const, ...grant })),
      ...liveShared.map(({ site, share }) => ({ siteId: site.id, ownerOrgId: share.owner_org_id, accessOrgId: org.id, access: 'share' as const, permission: share.permission, site })),
    ];
    for (const candidate of candidates) {
      const key = JSON.stringify([candidate.ownerOrgId, candidate.siteId]);
      const existing = result.get(key);
      if (!existing || rank[candidate.permission] > rank[existing.permission]
          || (candidate.ownerOrgId === candidate.accessOrgId && rank[candidate.permission] === rank[existing.permission])) {
        result.set(key, candidate);
      }
    }
  }
  // Site memberships: one site each, no organization. An organization grant
  // to the same site takes precedence (a member there is refused as a site
  // member anyway).
  for (const membership of await listSiteMemberships(userId)) {
    if (allowedOrgIds && !allowedOrgIds.includes(membership.ownerOrgId)) continue;
    const key = JSON.stringify([membership.ownerOrgId, membership.siteId]);
    if (result.has(key)) continue;
    result.set(key, {
      siteId: membership.siteId, ownerOrgId: membership.ownerOrgId, accessOrgId: '', access: 'site_member',
      permission: membership.permission, site: membership.site, siteMember: membership.grant,
      ...(membership.grant.content_types ? { contentTypes: membership.grant.content_types } : {}),
    });
  }
  return [...result.values()];
}

/** Site calls read only this site and its grants, not every site's content tree.
 * With `allowedOrgIds`, a share counts only when its recipient organization is
 * allowed, so a restricted token cannot reach a site through another one. */
export async function resolvePersonalSite(userId: string, ownerOrgId: string, siteId: string, allowedOrgIds?: string[]) {
  if (![ownerOrgId, siteId].every(id => id && id.length <= 128 && id !== '.' && id !== '..' && !/[/\\\x00-\x1f]/.test(id))) return null;
  const { organizationMembership } = await import('./organization-session');
  const store = getStore();
  const site = await store.getDoc<Site>(paths.site(ownerOrgId, siteId));
  if (!site) return null;
  let best: PersonalSite | null = null;
  const membership = !allowedOrgIds || allowedOrgIds.includes(ownerOrgId)
    ? await organizationMembership(userId, ownerOrgId)
    : null;
  let role: import('@typeroll/shared').MemberRole | undefined;
  const decisions = accessDecisions();
  if (membership && decisions.managesMembership) {
    const access = await resolveOwnerOrgAccess(ownerOrgId, userId);
    const { permission } = access;
    role = access.role;
    best = { site, siteId, ownerOrgId, accessOrgId: ownerOrgId, access: 'organization', permission };
    if (permission === 'admin') return { ...best, role };
  } else if (membership) {
    // An external provider decides per Site; no grant falls through to an external membership.
    const grant = await decisions.organizationSite(userId, ownerOrgId, { ...site, id: siteId });
    if (grant) return { site, siteId, ownerOrgId, accessOrgId: ownerOrgId, access: 'organization' as const, permission: grant.permission, role: grant.role, design: grant.design, capabilities: grant.capabilities, ...(grant.content_types ? { contentTypes: grant.content_types } : {}) };
  }
  // Shares are Core's own grants; an external provider replaces them.
  const shares = decisions.managesMembership ? await store.listDocs<import('@typeroll/shared').SiteShare>(paths.shares(ownerOrgId, siteId)) : [];
  const rank = { read: 0, write: 1, admin: 2 };
  for (const share of shares) {
    if (!shareGrantsAccess(share) || share.owner_org_id !== ownerOrgId || share.site_id !== siteId || !Object.hasOwn(rank, share.permission)) continue;
    if (allowedOrgIds && !allowedOrgIds.includes(share.shared_with_org_id)) continue;
    if (best && rank[share.permission] <= rank[best.permission]) continue;
    const member = await organizationMembership(userId, share.shared_with_org_id);
    if (!member || !await store.getDoc(paths.sharesWithOrgEntry(member.id, share.id))) continue;
    best = { site, siteId, ownerOrgId, accessOrgId: member.id, access: 'share', permission: share.permission };
    // The role belongs to the owning organization; a share grants without it.
    role = undefined;
  }
  if (best) return { ...best, role };
  // A site membership: only when no organization grant reaches the site, and
  // only when the token may be used with the owning organization's sites.
  if (allowedOrgIds && !allowedOrgIds.includes(ownerOrgId)) return null;
  const siteMembership = await resolveSiteMembershipAt(userId, ownerOrgId, siteId);
  if (!siteMembership) return null;
  return {
    site: siteMembership.site, siteId, ownerOrgId, accessOrgId: '', access: 'site_member' as const,
    permission: siteMembership.permission, siteMember: siteMembership.grant, design: siteMembership.design, role: undefined,
    ...(siteMembership.grant.content_types ? { contentTypes: siteMembership.grant.content_types } : {}),
  };
}
