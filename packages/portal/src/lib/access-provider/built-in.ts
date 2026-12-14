// The built-in access decisions: Core's own organization members and roles
// (opt-in role enforcement), Site shares, site members and invitations.
// This is exactly the behaviour Core had before the access interface; each
// method delegates to the implementation that has always made the decision.

import { paths, type Member, type MemberRole } from '@typeroll/shared';
import { getStore } from '../datastore';
import { builtInListOrganizations, builtInOrganizationMembership } from '../organization-session';
import { builtInResolveOwnerOrgAccess, siteDesignAccess } from '../member-role';
import { builtInListSiteMemberships, builtInResolveSiteMembership, builtInResolveSiteMembershipAt } from '../site-member-access';
import type { AccessDecisions } from './index';

export const builtInAccess: AccessDecisions = {
  kind: 'built-in',
  managesMembership: true,
  organizations: person => builtInListOrganizations({ userId: person.userId, orgId: person.orgId }),
  organization: (userId, orgId) => builtInOrganizationMembership(userId, orgId),
  // The member document's role as stored, as the Organization-wide checks have always read it.
  organizationRole: async (userId, orgId) => (await getStore().getDoc<Member>(`${paths.members(orgId)}/${userId}`))?.role as MemberRole | undefined ?? null,
  organizationAccess: (orgId, userId) => builtInResolveOwnerOrgAccess(orgId, userId),
  organizationSite: async (userId, orgId) => {
    // The caller has established that the person works in `orgId`; every Site
    // of the Organization gets the same authority from the member's role.
    const { permission, role } = await builtInResolveOwnerOrgAccess(orgId, userId);
    return { permission, role, design: siteDesignAccess(permission, role) };
  },
  visibleOrganizationSites: async (_userId, _orgId, sites) => sites,
  memberSites: userId => builtInListSiteMemberships(userId),
  memberSite: (userId, siteId, ownerOrgId) => ownerOrgId === undefined
    ? builtInResolveSiteMembership(userId, siteId)
    : builtInResolveSiteMembershipAt(userId, ownerOrgId, siteId),
  // Every member of the Organization may create a Site in it.
  siteCreation: async () => ({ allowed: true, group: null }),
  organizationPeople: async orgId => (await getStore().listDocs<Member>(paths.members(orgId))).map(member => ({
    user_id: member.id,
    email: typeof member.email === 'string' && member.email ? member.email : null,
    display_name: member.display_name ?? null,
    role: member.role as MemberRole,
    // A missing date stays unparsable, as the notices have always read it.
    joined_at: member.joined_at ?? '',
  })),
  forget: async () => {},
};
