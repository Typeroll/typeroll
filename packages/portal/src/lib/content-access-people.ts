// Who is limited to some content types on a site, and choosing the types
// (lib/content-limit.ts). Owners and administrators of the Organization that
// owns the site, in the portal and through the API and MCP.
//
// With built-in access the limit is part of the site member's record
// (lib/site-members.ts). While an external access provider decides access, the
// provider says that a person is limited and the site says to what
// (lib/site-content-access.ts); choosing types for somebody the provider does
// not limit is refused, because it would change nothing.

import { normalizeContentLimit, paths, roleCanManageOrganization, type Site } from '@typeroll/shared';
import { getStore } from './datastore';
import { accessDecisions, type OrganizationPerson } from './access-provider';
import { externalSiteGrant, internalSiteGrant } from './access-provider/capabilities';
import { AccessProviderFailure } from './access-provider/errors';
import { contentTypeOptions, type ContentTypeOption } from './content-type-options';
import { contentTypesFor, setContentTypes } from './site-content-access';
import { assertContentTypesExist, listSiteAccess, siteAccessAuditEffect, updateSiteMember, SiteMemberError, type SiteMemberActor, type SiteMemberVia, type SiteRef } from './site-members';
import { vstore } from './version-store';

const MANAGER_REQUIRED = 'Only owners and administrators of the organization that owns this site choose what its people may change.';
const PERSON_REQUIRED = 'Choosing content types needs a person while access is managed outside Typeroll: use a personal connection of an owner or administrator.';

export { contentTypeOptions, type ContentTypeOption };

export interface ContentAccessPerson {
  user_id: string;
  name: string | null;
  /** The content types they may change; empty: none is chosen yet, so they change nothing. */
  content_types: string[];
}
export interface ContentAccessView {
  managed_by: 'core' | 'provider';
  /** What may be chosen. */
  content_types: ContentTypeOption[];
  /** The limited people only; everybody else's access follows from their role. */
  people: ContentAccessPerson[];
}

export const groupOf = (site: Pick<Site, 'access_group'>): string => typeof site.access_group === 'string' ? site.access_group : '';

/** Whether the provider limits this person on the group's Sites. */
export function isContentLimited(person: Pick<OrganizationPerson, 'group'>): boolean {
  const { internal = false, capabilities = [] } = person.group ?? {};
  return (internal ? internalSiteGrant(capabilities) : externalSiteGrant(capabilities))?.content_limited === true;
}

/** The person acting at the provider, or a refusal. */
async function providerManager(ref: SiteRef, actor: SiteMemberActor): Promise<string> {
  if (actor.kind !== 'org_member') throw new SiteMemberError(actor.kind === 'org_key' ? PERSON_REQUIRED : MANAGER_REQUIRED, 403, 'site_member_permission');
  if (!roleCanManageOrganization(await accessDecisions().organizationRole(actor.userId, ref.orgId) ?? undefined)) throw new SiteMemberError(MANAGER_REQUIRED, 403, 'site_member_permission');
  return actor.userId;
}

async function providerPeople(ref: SiteRef, actingUserId: string): Promise<OrganizationPerson[]> {
  const site = await getStore().getDoc<Site>(paths.site(ref.orgId, ref.siteId));
  if (!site) throw new SiteMemberError('Site not found', 404, 'site_not_found');
  try {
    return (await accessDecisions().organizationPeople(ref.orgId, { group: groupOf(site), actingUserId })).filter(isContentLimited);
  } catch (error) {
    if (error instanceof AccessProviderFailure) throw new SiteMemberError('The people of this site cannot be read right now. Try again in a moment.', 503, 'access_provider_unavailable');
    throw error;
  }
}

/** The limited people of a site with their types. The caller has checked the actor with built-in access. */
export async function listContentAccess(ref: SiteRef, actor: SiteMemberActor): Promise<ContentAccessView> {
  const managed = !accessDecisions().managesMembership;
  const options = await contentTypeOptions(ref);
  if (!managed) {
    const { members } = await listSiteAccess(ref);
    return { managed_by: 'core', content_types: options, people: members.flatMap(member => member.content_types ? [{ user_id: member.user_id, name: member.display_name, content_types: member.content_types }] : []) };
  }
  const people = await providerPeople(ref, await providerManager(ref, actor));
  return {
    managed_by: 'provider', content_types: options,
    people: await Promise.all(people.map(async person => ({
      user_id: person.user_id, name: person.display_name?.trim() || null, content_types: await contentTypesFor(ref.orgId, ref.siteId, person.user_id) ?? [],
    }))),
  };
}

/** Choose the content types one person may change. */
export async function chooseContentTypes(args: { ref: SiteRef; actor: SiteMemberActor; via: SiteMemberVia; userId: string; contentTypes: unknown; now?: number }): Promise<ContentAccessPerson> {
  const { ref, actor, userId } = args;
  const types = normalizeContentLimit(args.contentTypes);
  if (!types?.length) throw new SiteMemberError('content_types must name at least one content type.', 400, 'invalid_content_types');
  if (accessDecisions().managesMembership) {
    const member = await updateSiteMember({ ref, actor, via: args.via, userId, body: { content_types: types }, now: args.now });
    return { user_id: member.user_id, name: member.display_name, content_types: member.content_types ?? [] };
  }
  const person = (await providerPeople(ref, await providerManager(ref, actor))).find(entry => entry.user_id === userId);
  if (!person) throw new SiteMemberError('This person is not limited to chosen content types. Give them that role first, where people are managed.', 409, 'not_content_limited');
  await assertContentTypesExist(ref, types);
  const before = await contentTypesFor(ref.orgId, ref.siteId, userId) ?? [];
  const answer = { user_id: userId, name: person.display_name?.trim() || null, content_types: types };
  if (before.join() === types.join()) return answer;
  const now = args.now ?? Date.now();
  await setContentTypes({ orgId: ref.orgId, siteId: ref.siteId, userId, email: person.email ?? null, contentTypes: types, by: actor.kind === 'org_member' ? actor.userId : '', now });
  const entry = (content_types: string[]) => ({ role: 'editor' as const, capabilities: [], content_types });
  const audit = siteAccessAuditEffect(ref, {
    action: 'content_types_changed', actor: { kind: 'org_member', id: actor.kind === 'org_member' ? actor.userId : '', email: actor.kind === 'org_member' ? actor.email ?? null : null }, via: args.via,
    target_user_id: userId, target_email: person.email ?? null, before: entry(before), after: entry(types),
  }, now);
  await getStore().setDoc(audit.path, audit.data);
  return answer;
}
