// Shared seed for the site-member tests (not a test file itself).
//
// One owning organization with an owner, an administrator and an editor, two
// sites (the invited one and a sibling) and helpers that create site members
// through the real invite → accept path, never by writing the record.

import { MAIN_VERSION_ID, paths, type SiteCapability, type SiteRole } from '@typeroll/shared';
import { getStore } from '../../lib/datastore';
import { acceptSiteInvite, createSiteInvite, siteInviteToken, type SiteMemberActor } from '../../lib/site-members';

export const OWNER = 'owner-org';
export const SITE = 'site-a';
export const SIBLING = 'site-b';
export const NOW = Date.parse('2026-06-01T12:00:00.000Z');

export const OWNER_USER = { userId: 'owner-user', email: 'owner@owner.example' };
export const ADMIN_USER = { userId: 'admin-user', email: 'admin@owner.example' };
export const EDITOR_USER = { userId: 'editor-user', email: 'editor@owner.example' };

export const ownerActor: SiteMemberActor = { kind: 'org_member', userId: OWNER_USER.userId, email: OWNER_USER.email, role: 'owner' };
export const adminActor: SiteMemberActor = { kind: 'org_member', userId: ADMIN_USER.userId, email: ADMIN_USER.email, role: 'admin' };
export const editorActor: SiteMemberActor = { kind: 'org_member', userId: EDITOR_USER.userId, email: EDITOR_USER.email, role: 'editor' };

export const ref = { orgId: OWNER, siteId: SITE };

export async function seedSite(orgId: string, siteId: string, name = siteId, extra: Record<string, unknown> = {}): Promise<void> {
  const store = getStore();
  await store.setDoc(paths.site(orgId, siteId), { name, created_at: new Date(NOW).toISOString(), ...extra });
  await store.setDoc(paths.version(orgId, siteId, MAIN_VERSION_ID), { name: 'Main', kind: 'main', created_at: new Date(NOW).toISOString() });
}

export async function seedOwner(): Promise<void> {
  const store = getStore();
  await store.setDoc(paths.org(OWNER), { name: 'Owner Org', roles_enforced: true });
  await store.setDoc(`${paths.members(OWNER)}/${OWNER_USER.userId}`, { role: 'owner', email: OWNER_USER.email });
  await store.setDoc(`${paths.members(OWNER)}/${ADMIN_USER.userId}`, { role: 'admin', email: ADMIN_USER.email });
  await store.setDoc(`${paths.members(OWNER)}/${EDITOR_USER.userId}`, { role: 'editor', email: EDITOR_USER.email });
  await seedSite(OWNER, SITE, 'Site A');
  await seedSite(OWNER, SIBLING, 'Site B');
}

/** An invite id from the URL the invite returned. */
export function inviteIdOf(url: string): string {
  const token = new URL(url, 'https://portal.test').searchParams.get('invite')!;
  return Buffer.from(token, 'base64url').toString('utf-8').split('::')[3]!;
}

/** Invite and accept: the only way a test creates a site member. */
export async function addSiteMember(person: { userId: string; email: string }, role: SiteRole, capabilities: SiteCapability[] = [],
  site = ref, actor: SiteMemberActor = ownerActor): Promise<{ inviteId: string; token: string }> {
  const created = await createSiteInvite({ ref: site, actor, via: 'portal', body: { email: person.email, role, capabilities }, send: false });
  const inviteId = inviteIdOf(created.invite_url);
  const token = siteInviteToken(site.orgId, site.siteId, inviteId);
  await acceptSiteInvite(token, person);
  return { inviteId, token };
}
