// Deleting a person's account.
//
// Two ways lead here. With standard sign-in the person deletes their own
// account on the portal page ACCOUNT_DELETION_PATH (pages/account/delete.astro,
// POST /api/account/delete). With provider-only sign-in the account is the
// identity provider's: the person deletes it there, and the provider tells
// Typeroll with a signed event (access-provider/access-events.ts).
//
// A deletion is never refused because of what the person owns: only the
// account goes, never an Organization or a Site. The page says before the
// confirmation which Organizations are left without any member, and which
// without an owner (organizationsLeftBehind). Nobody is made an owner in
// their place; an installation's operator can add one (the operator API may
// write a member document). Leaving an Organization any other way keeps the
// last-owner rule (lib/members.ts).
//
// What a deletion removes, in this order, so that a failure part way never
// leaves a removed person with access:
//   1. every delegated credential stops (personal API tokens, AI connections,
//      devices of the Typeroll app), by the account's `credentialsValidAfter`;
//   2. the person's memberships: of Organizations and of single Sites. Where
//      they are the only member, the pending invitations to that Organization
//      and to its Sites are revoked first: nobody is left who vouches for an
//      invitation or could take it back, and one of them could make a
//      stranger the administrator of an Organization without members. Where
//      other members stay, invitations stay too: an administrator there can
//      still revoke them;
//   3. the records of their connections and devices, and the indexes that
//      only point to their memberships;
//   4. the account: its sessions, its logins and the user record. An external
//      access provider is asked to forget the person first (the Better Auth
//      delete hooks in identity/portal-auth.ts); when it cannot, the account
//      stays, already without access, and the deletion can be tried again.
//
// What stays: the content the person made and the history of what they did
// belong to the Organization, and Organization and Site API keys they created
// keep working until someone revokes them (as when a member is removed).
// History that names the person (audit entries, who created or changed
// something) keeps their user id and, where it was recorded, their name or
// address. Their conversations with the built-in assistant stay stored with
// the Site version they belong to (lib/chat/conversations.ts): only the person
// could read them, so nobody can afterwards, and they are erased with the
// version or the Site. There is no index of a person's conversations to
// delete them by.

import { paths, type Member, type Site } from '@typeroll/shared';
import { forgetProviderPerson } from './access-provider/sign-in';
import { listPersonalConnections, revokePersonalConnection } from './api-keys';
import { getStore } from './datastore';
import { PORTAL_AUTH_PREFIX } from './identity/constants';
import { getPortalAuth } from './identity/portal-auth';
import { MemberError, removeMember } from './members';
import { builtInListOrganizations, indexedOrganizationIds } from './organization-session';
import { ignoreError } from './runtime/error-log';
import { SiteMemberError, endSiteMembershipsIn, listOrganizationSiteAccess, revokeSiteInvite } from './site-members';
import { listInvites, revokeInvite } from './invite';

export interface OrganizationName { id: string; name: string }

export type AccountRemoval =
  | { ok: true }
  /** The members changed meanwhile, or the access provider could not let go; try again. `changed`: credentials have ended already. */
  | { ok: false; code: 'try_again'; changed?: boolean }
  | { ok: false; code: 'not_found' };

const USER_ID = /^[A-Za-z0-9_-]{1,128}$/;

/** What deleting the account leaves behind in the Organizations where the person is the only member or the only owner. */
export interface LeftBehind {
  /** The person is the only member: left without any member. */
  withoutMembers: Array<OrganizationName & { sites: string[] }>;
  /** The person is the only owner and `members` others stay: left without an owner. `membersUrl`: where they can make someone else an owner first. */
  withoutOwner: Array<OrganizationName & { members: number; membersUrl: string }>;
}

/** Read from Core's own members, for the page and for the deletion itself. */
export async function organizationsLeftBehind(person: { userId: string; orgId?: string }): Promise<LeftBehind> {
  const store = getStore();
  const left: LeftBehind = { withoutMembers: [], withoutOwner: [] };
  for (const organization of await builtInListOrganizations({ userId: person.userId, orgId: person.orgId })) {
    const others = (await store.listDocs<Member>(paths.members(organization.id))).filter(member => member.id !== person.userId);
    const name = { id: organization.id, name: organization.name };
    if (!others.length) {
      const sites = (await store.listDocs<Site>(paths.sites(organization.id))).map(site => site.name || site.id).sort((a, b) => a.localeCompare(b));
      left.withoutMembers.push({ ...name, sites });
    } else if (organization.role === 'owner' && !others.some(member => member.role === 'owner')) {
      left.withoutOwner.push({ ...name, members: others.length, membersUrl: `/app/switch?${new URLSearchParams({ organization_id: organization.id, to: 'members' })}` });
    }
  }
  return left;
}

/** Revoke what is still open to join an Organization that is about to have no member. Runs while the person is still one. */
async function revokePendingInvitations(orgId: string, person: { userId: string; email?: string | null }, role: Member['role']): Promise<void> {
  for (const invite of await listInvites(orgId)) {
    if (!invite.revoked_at) await revokeInvite(orgId, invite.id, { id: person.userId, ...(person.email ? { email: person.email } : {}) });
  }
  // Site invitations are revoked by someone who manages the Organization, as everywhere else.
  if (role !== 'owner' && role !== 'admin') return;
  for (const invite of (await listOrganizationSiteAccess(orgId)).invites) {
    await revokeSiteInvite({ ref: { orgId, siteId: invite.site_id }, actor: { kind: 'org_member', userId: person.userId, role }, via: 'portal', inviteId: invite.id })
      .catch(error => { if (!(error instanceof SiteMemberError)) throw error; });
  }
}

/**
 * Delete the account of `person`. `memberships` says who decides them: `core`
 * (Core's own members; the person leaves every Organization, also as its last owner or member) or
 * `provider` (an external access provider decides, so Core only removes what
 * it still stores about the person).
 */
export async function removeAccount(person: { userId: string; email?: string | null; orgId?: string }, memberships: 'core' | 'provider'): Promise<AccountRemoval> {
  const { userId } = person;
  const auth = getPortalAuth();
  if (!auth || !USER_ID.test(userId)) return { ok: false, code: 'not_found' };
  const store = getStore();
  const userPath = `${PORTAL_AUTH_PREFIX}_user/${userId}`;
  if (!await store.getDoc(userPath)) return { ok: false, code: 'not_found' };

  // An access provider that cannot let go of the person refuses the deletion before anything changes
  // (the delete hooks ask again, which it answers the same).
  try { await forgetProviderPerson(undefined, { id: userId }); }
  catch { return { ok: false, code: 'try_again' }; }

  // 1. Delegated credentials stop before anything else changes.
  if (!await store.compareAndUpdateDoc(userPath, () => true, { credentialsValidAfter: new Date().toISOString() })) return { ok: false, code: 'not_found' };

  // 2. Memberships.
  if (memberships === 'core') {
    for (const organization of await builtInListOrganizations({ userId, orgId: person.orgId })) {
      try {
        const alone = !(await store.listDocs<Member>(paths.members(organization.id))).some(member => member.id !== userId);
        if (alone) await revokePendingInvitations(organization.id, person, organization.role);
        await removeMember(organization.id, { userId, role: organization.role }, userId, { accountDeleted: true });
      } catch (error) {
        // The members changed while saving, or an access provider took over meanwhile.
        if (error instanceof MemberError) return { ok: false, code: 'try_again', changed: true };
        throw error;
      }
    }
  } else {
    // The provider decides who belongs where; what Core still stores only names the person.
    for (const orgId of await indexedOrganizationIds(userId)) {
      await store.deleteDoc(`${paths.members(orgId)}/${userId}`);
      await store.deleteDoc(`user_organizations/${encodeURIComponent(userId)}/organizations/${orgId}`).catch(ignoreError('account-deletion/removeAccount/organizationIndex'));
    }
  }
  const invited = await store.listDocs<{ owner_org_id?: string }>(paths.userSiteMemberships(userId));
  for (const orgId of new Set(invited.map(entry => entry.owner_org_id).filter((id): id is string => typeof id === 'string'))) {
    await endSiteMembershipsIn(orgId, userId, { actor: { kind: 'site_member', userId, email: person.email ?? null }, via: 'portal', reason: 'Deleted their account' });
  }

  // 3. Connections, tokens and devices: revoked one by one too, then their records go.
  for (const connection of await listPersonalConnections(userId)) {
    if (!connection.revoked_at) await revokePersonalConnection(userId, connection.id);
    await store.deleteDoc(`personal_connections/${encodeURIComponent(userId)}/connections/${connection.id}`);
  }
  for (const slot of await store.listDocs(`personal_connections/${encodeURIComponent(userId)}/devices`)) await store.deleteDoc(`personal_connections/${encodeURIComponent(userId)}/devices/${slot.id}`);
  await store.deleteDoc(`personal_connections/${encodeURIComponent(userId)}`).catch(ignoreError('account-deletion/removeAccount/connections'));
  for (const entry of await store.listDocs(paths.userSiteMemberships(userId))) await store.deleteDoc(`${paths.userSiteMemberships(userId)}/${entry.id}`).catch(ignoreError('account-deletion/removeAccount/siteIndex'));
  await store.deleteDoc(paths.userSiteMembershipsRoot(userId)).catch(ignoreError('account-deletion/removeAccount/siteIndexRoot'));
  await store.deleteDoc(`user_organizations/${encodeURIComponent(userId)}`).catch(ignoreError('account-deletion/removeAccount/organizationIndexRoot'));

  // 4. Sessions, logins and the user record. The delete hooks ask an access provider to forget the person first.
  try {
    await (await auth.$context).internalAdapter.deleteUser(userId);
  } catch (error) {
    console.error(JSON.stringify({ event: 'account_deletion_incomplete', user_id: userId, error: error instanceof Error ? error.message.slice(0, 200) : 'unknown' }));
    return { ok: false, code: 'try_again', changed: true };
  }
  if (await store.getDoc(userPath)) return { ok: false, code: 'try_again', changed: true };
  console.log(JSON.stringify({ event: 'account_deleted', user_id: userId, by: memberships === 'core' ? 'person' : 'provider' }));
  return { ok: true };
}
