// The people with access, read-only, for the Members, Site access and Site
// People pages while an external access provider decides access. People are
// managed at the provider; these lists only show whom it names.
//
// The same people may read them as with Core's own records: owners and
// administrators of the Organization, checked here against the provider's
// answer for the viewer. The provider is asked on the viewer's behalf
// (`acting_user_id`). A list that cannot be read is `unavailable`, never an
// error page: the pages still say where people are managed.

import { ORGANIZATION_ROLES, isDemoSite, paths, roleCanManageOrganization, type Site } from '@typeroll/shared';
import { getStore } from '../datastore';
import { externalSiteGrant, internalSiteGrant } from './capabilities';
import { AccessProviderFailure } from './errors';
import { accessDecisions, type OrganizationPerson } from './index';
import { groupOf, isContentLimited } from '../content-access-people';
import { contentTypesFor } from '../site-content-access';
import { organizationRoleDescription, organizationRoleName, roleWords, siteCapabilityName, siteRoleName, type RolesT } from '../../i18n/roles';

export interface ManagedPerson {
  id: string;
  name: string;
  /** The confirmed address of their account here, when `name` is not already it. */
  email: string | null;
  /** What they may do, e.g. "Editor · Publish"; empty when `sites` says it per Site. */
  access: string;
  detail?: string;
  /** On a Site's People page: the person changes only these content types; empty until some are chosen. */
  content_types?: string[];
  /** On the Site access page: the Sites they reach. */
  sites?: Array<{ id: string; name: string; access: string }>;
}

export type ManagedPeople =
  | { state: 'listed'; people: ManagedPerson[] }
  | { state: 'unavailable' }
  /** The viewer is neither owner nor administrator. */
  | { state: 'not_allowed' };

/** Each access group is one question to the provider; with more, the Site access page names no people. */
export const MAX_LISTED_GROUPS = 60;
const PARALLEL_GROUPS = 6;

/** The people with a role in the Organization itself. */
export function managedOrganizationMembers(orgId: string, viewerId: string, t?: RolesT): Promise<ManagedPeople> {
  return listed(orgId, viewerId, async () => {
    const people = await accessDecisions().organizationPeople(orgId, { actingUserId: viewerId });
    return people.flatMap(person => person.role ? [{ person, role: person.role }] : [])
      .sort((a, b) => ORGANIZATION_ROLES.indexOf(a.role) - ORGANIZATION_ROLES.indexOf(b.role) || byName(a.person, b.person))
      .map(({ person, role }) => ({ ...identity(person, t), access: organizationRoleName(role, t), detail: organizationRoleDescription(role, t) }));
  });
}

/** The people who can open the Site: those with access in its access group. */
export function managedSitePeople(orgId: string, site: Pick<Site, 'access_group'> & { id: string }, viewerId: string, t?: RolesT): Promise<ManagedPeople> {
  return listed(orgId, viewerId, async () => {
    const people = await accessDecisions().organizationPeople(orgId, { group: groupOf(site), actingUserId: viewerId });
    const listed = await Promise.all([...people].sort(byName).map(async person => {
      const access = siteAccess(person, t);
      if (!access) return [];
      return [{ ...identity(person, t), access, ...(isContentLimited(person) ? { content_types: await contentTypesFor(orgId, site.id, person.user_id) ?? [] } : {}) }];
    }));
    return listed.flat();
  });
}

/** The people who reach single Sites without belonging to the Organization (external members of access groups). */
export function managedSiteAccess(orgId: string, viewerId: string, t?: RolesT): Promise<ManagedPeople> {
  return listed(orgId, viewerId, async () => {
    const decisions = accessDecisions();
    const sites = (await decisions.visibleOrganizationSites(viewerId, orgId, await getStore().listDocs<Site>(paths.sites(orgId))))
      .filter(site => !isDemoSite(site)).sort((a, b) => a.name.localeCompare(b.name));
    const groups = [...new Set(sites.map(groupOf))];
    if (groups.length > MAX_LISTED_GROUPS) return null;
    const byGroup = new Map<string, OrganizationPerson[]>();
    for (let index = 0; index < groups.length; index += PARALLEL_GROUPS) {
      await Promise.all(groups.slice(index, index + PARALLEL_GROUPS).map(async group => {
        byGroup.set(group, await decisions.organizationPeople(orgId, { group, actingUserId: viewerId }));
      }));
    }
    const found = new Map<string, { person: OrganizationPerson; sites: NonNullable<ManagedPerson['sites']> }>();
    for (const site of sites) {
      for (const person of byGroup.get(groupOf(site)) ?? []) {
        const access = person.group?.internal === false ? siteAccess(person, t) : null;
        if (!access) continue;
        const entry = found.get(person.user_id) ?? { person, sites: [] };
        entry.sites.push({ id: site.id, name: site.name || site.id, access });
        found.set(person.user_id, entry);
      }
    }
    return [...found.values()].sort((a, b) => byName(a.person, b.person)).map(entry => ({ ...identity(entry.person, t), access: '', sites: entry.sites }));
  });
}

async function listed(orgId: string, viewerId: string, read: () => Promise<ManagedPerson[] | null>): Promise<ManagedPeople> {
  if (!roleCanManageOrganization(await accessDecisions().organizationRole(viewerId, orgId) ?? undefined)) return { state: 'not_allowed' };
  try {
    const people = await read();
    return people ? { state: 'listed', people } : { state: 'unavailable' };
  } catch (error) {
    if (error instanceof AccessProviderFailure) return { state: 'unavailable' };
    throw error;
  }
}

const nameOf = (person: OrganizationPerson): string => person.display_name?.trim() || person.email || 'Name not known';
const byName = (a: OrganizationPerson, b: OrganizationPerson): number => nameOf(a).localeCompare(nameOf(b));

function identity(person: OrganizationPerson, t?: RolesT): { id: string; name: string; email: string | null } {
  // The list is ordered by the English name (byName); only what is shown reads in the person's language.
  const name = person.display_name?.trim() || person.email || (t ? t('core.roles.name_unknown') : nameOf(person));
  return { id: person.user_id, name, email: person.email === name ? null : person.email };
}

/** What a person of an access group may do on its Sites, e.g. "Editor · Publish"; null without access to them. */
function siteAccess(person: OrganizationPerson, t?: RolesT): string | null {
  const { internal = false, capabilities = [] } = person.group ?? {};
  const grant = internal ? internalSiteGrant(capabilities) : externalSiteGrant(capabilities);
  if (!grant) return null;
  const level = grant.permission === 'admin' ? organizationRoleName('admin', t)
    : grant.content_limited ? (t ?? roleWords())('core.roles.site.editor_of_chosen', { role: siteRoleName('editor', t) })
    : siteRoleName(grant.permission === 'read' ? 'viewer' : grant.design ? 'builder' : 'editor', t);
  return [level, ...grant.capabilities.map(capability => siteCapabilityName(capability, t))].join(' · ');
}
