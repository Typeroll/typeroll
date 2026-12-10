// Site members through lib/site-members.ts: who may invite, the invite and
// accept rules, changes, removal, leaving, revoking, resending, the audit
// trail with its retention, and the same flows on the sharded store.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { paths, siteMemberIndexKey, type SiteMember, type SiteMemberAuditEntry } from '@typeroll/shared';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { getStore, type ConditionalEffect } from '../../lib/datastore';
import {
  SITE_INVITE_PENDING_LIMIT, acceptSiteInvite, createSiteInvite, describeSiteInvite, forgetSiteMembers, listOrganizationSiteAccess,
  listSiteAccess, listSiteMemberAudit, removeSiteMember, resendSiteInvite, revokeSiteInvite, siteInviteToken, updateSiteMember,
  type SiteMemberActor,
} from '../../lib/site-members';
import { hasSiteMemberships, listSiteMemberships, readSiteMember, resolveSiteMembership } from '../../lib/site-member-access';
import { _setAccountMailSenderForTests, type AccountMail } from '../../lib/identity/account-mail';
import { shardFor } from '../../lib/store/sharded-store';
import {
  NOW, OWNER, SIBLING, SITE, addSiteMember, adminActor, editorActor, inviteIdOf, ownerActor, ref, seedOwner, seedSite,
} from './site-members-fixtures';

const DAY = 86_400_000;
const GUEST = { userId: 'guest-user', email: 'guest@guest.example' };
const OTHER = { userId: 'other-user', email: 'other@guest.example' };
const orgKey: SiteMemberActor = { kind: 'org_key', id: 'api_key:abc123' };
const platform = (reason = 'Support ticket 42'): SiteMemberActor => ({ kind: 'platform_admin', id: 'ops-1', email: 'ops@platform.example', reason });

const invite = (body: Record<string, unknown>, actor: SiteMemberActor = ownerActor, extra: { send?: boolean; now?: number } = { send: false }) =>
  createSiteInvite({ ref, actor, via: 'portal', body, ...extra });
const codeOf = async (work: Promise<unknown>) => {
  try { await work; return 'ok'; } catch (error) { return `${(error as { status?: number }).status}:${(error as { code?: string }).code}`; }
};
const inviteIndex = (inviteId: string) => `${paths.orgSiteMemberIndex(OWNER)}/${siteMemberIndexKey('invite', SITE, inviteId)}`;
const auditEntries = async () => getStore().listDocs<SiteMemberAuditEntry>(paths.siteMemberAudit(OWNER, SITE));

beforeEach(async () => {
  makeTmpFixtures();
  await resetDatastore();
  await seedOwner();
});
afterEach(() => { vi.unstubAllEnvs(); _setAccountMailSenderForTests(null); vi.restoreAllMocks(); });

describe('creating invites', () => {
  it('lets owners, administrators and organization keys invite', async () => {
    for (const [actor, email] of [[ownerActor, 'a@guest.example'], [adminActor, 'b@guest.example'], [orgKey, 'c@guest.example']] as const) {
      const created = await invite({ email, role: 'viewer', capabilities: ['forms'] }, actor);
      expect(created.invite).toMatchObject({ email, role: 'viewer', capabilities: ['forms'], state: 'active' });
      expect(created.mail).toBe('not_sent');
      expect(created.invite_url).toContain('/join/site?invite=');
    }
    const entries = await auditEntries();
    expect(entries.map(entry => entry.actor.kind).sort()).toEqual(['org_key', 'org_member', 'org_member']);
    expect(entries.find(entry => entry.actor.kind === 'org_key')).toMatchObject({ action: 'invite_created', via: 'portal', actor: { id: 'api_key:abc123' }, target_email: 'c@guest.example' });
  });

  it('refuses an editor, a site member and a platform administrator (even with a reason)', async () => {
    expect(await codeOf(invite({ email: GUEST.email }, editorActor))).toBe('403:site_member_permission');
    expect(await codeOf(invite({ email: GUEST.email }, { kind: 'site_member', userId: 'x' }))).toBe('403:site_member_permission');
    expect(await codeOf(invite({ email: GUEST.email }, platform()))).toBe('403:site_member_permission');
    expect(await codeOf(invite({ email: GUEST.email }, { kind: 'org_member', userId: 'b', role: 'builder' }))).toBe('403:site_member_permission');
    expect(await auditEntries()).toEqual([]);
  });

  it('refuses duplicates, organization members, existing site members and archived sites', async () => {
    await invite({ email: GUEST.email });
    expect(await codeOf(invite({ email: GUEST.email.toUpperCase() }))).toBe('409:invite_exists');
    expect(await codeOf(invite({ email: 'Editor@Owner.Example' }))).toBe('409:already_org_member');
    await addSiteMember(OTHER, 'editor');
    expect(await codeOf(invite({ email: OTHER.email }))).toBe('409:already_site_member');
    await getStore().updateDoc(paths.site(OWNER, SITE), { lifecycle: { status: 'archived' } });
    expect(await codeOf(invite({ email: 'new@guest.example' }))).toBe('409:site_archived');
    expect(await codeOf(createSiteInvite({ ref: { orgId: OWNER, siteId: 'missing' }, actor: ownerActor, via: 'api', body: { email: 'x@y.example' } }))).toBe('404:not_found');
    expect(await codeOf(createSiteInvite({ ref: { orgId: OWNER, siteId: '../x' }, actor: ownerActor, via: 'api', body: { email: 'x@y.example' } }))).toBe('404:not_found');
  });

  it('holds at most the pending limit of active invites', async () => {
    const future = new Date(Date.now() + 5 * DAY).toISOString();
    for (let i = 0; i < SITE_INVITE_PENDING_LIMIT; i++) {
      await getStore().setDoc(paths.siteMemberInvite(OWNER, SITE, `pendinginvite${String(i).padStart(4, '0')}`), {
        site_id: SITE, owner_org_id: OWNER, email: `p${i}@guest.example`, role: 'viewer', capabilities: [], created_by: 'owner-user',
        created_at: new Date().toISOString(), expires_at: future, revoked_at: null, used_by: null, used_at: null, schema_version: 1,
      });
    }
    expect(await codeOf(invite({ email: GUEST.email }))).toBe('409:invite_limit');
    // A revoked one frees a slot.
    await revokeSiteInvite({ ref, actor: ownerActor, via: 'portal', inviteId: 'pendinginvite0000' });
    expect(await codeOf(invite({ email: GUEST.email }))).toBe('ok');
  });

  it('withholds the mail outside the allowed recipient domains, and mails inside them', async () => {
    const sent: AccountMail[] = [];
    _setAccountMailSenderForTests(async mail => { sent.push(mail); });
    vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.stubEnv('MAIL_ALLOWED_RECIPIENT_DOMAINS', 'allowed.example');
    vi.stubEnv('ACCOUNT_EMAIL', '{"type":"test"}');
    const withheld = await invite({ email: GUEST.email }, ownerActor, {});
    expect(withheld.mail).toBe('withheld');
    expect(sent).toEqual([]);
    const mailed = await invite({ email: 'person@allowed.example' }, ownerActor, {});
    expect(mailed.mail).toBe('sent');
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ to: 'person@allowed.example' });
    expect(sent[0]!.text).toContain(mailed.invite_url);
    expect(sent[0]!.text).toContain('Site A');
  });

  it('reports a mail failure without losing the invite', async () => {
    _setAccountMailSenderForTests(async () => { throw new Error('smtp down'); });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const created = await invite({ email: GUEST.email }, ownerActor, {});
    expect(created.mail).toBe('failed');
    expect((await listSiteAccess(ref)).invites).toHaveLength(1);
  });
});

describe('accepting invites', () => {
  async function pending(email = GUEST.email, extra: Record<string, unknown> = {}, now?: number) {
    const created = await invite({ email, role: 'editor', capabilities: ['publish'], ...extra }, ownerActor, { send: false, now });
    const inviteId = inviteIdOf(created.invite_url);
    return { inviteId, token: siteInviteToken(OWNER, SITE, inviteId) };
  }

  it('creates the membership, the indexes and the audit record in one step', async () => {
    const { token, inviteId } = await pending();
    expect(await describeSiteInvite(token)).toMatchObject({ site_name: 'Site A', organization_name: 'Owner Org', role: 'editor', email: GUEST.email, state: 'active' });
    expect(await acceptSiteInvite(token, { ...GUEST, email: 'GUEST@guest.example', displayName: 'Guest' })).toEqual(ref);
    expect(await readSiteMember(OWNER, SITE, GUEST.userId)).toMatchObject({ role: 'editor', capabilities: ['publish'], display_name: 'Guest', invite_id: inviteId, owner_org_id: OWNER });
    expect(await getStore().getDoc(paths.userSiteMembership(GUEST.userId, OWNER, SITE))).toMatchObject({ owner_org_id: OWNER, site_id: SITE });
    expect(await getStore().getDoc(paths.orgSiteMemberIndexEntry(OWNER, SITE, GUEST.userId))).toMatchObject({ kind: 'member', role: 'editor' });
    expect((await listSiteAccess(ref)).invites[0]).toMatchObject({ state: 'used' });
    expect(await describeSiteInvite(token)).toMatchObject({ state: 'used' });
    expect((await auditEntries()).find(entry => entry.action === 'invite_accepted')).toMatchObject({
      actor: { kind: 'site_member', id: GUEST.userId }, target_user_id: GUEST.userId, after: { role: 'editor', capabilities: ['publish'] },
    });
    expect(await hasSiteMemberships(GUEST.userId)).toBe(true);
    expect((await listSiteMemberships(GUEST.userId)).map(entry => [entry.ownerOrgId, entry.siteId, entry.permission, entry.design])).toEqual([[OWNER, SITE, 'write', false]]);
    const overview = await listOrganizationSiteAccess(OWNER);
    expect(overview.people).toEqual([expect.objectContaining({ user_id: GUEST.userId, sites: [expect.objectContaining({ site_id: SITE, site_name: 'Site A', role: 'editor' })] })]);
    expect(overview.invites).toEqual([]);
  });

  it('is idempotent for the same person', async () => {
    const { token } = await pending();
    await acceptSiteInvite(token, GUEST);
    expect(await acceptSiteInvite(token, GUEST)).toEqual(ref);
    expect((await auditEntries()).filter(entry => entry.action === 'invite_accepted')).toHaveLength(1);
  });

  it('refuses another email address, another person, junk, and revoked or expired invites', async () => {
    const { token, inviteId } = await pending();
    expect(await codeOf(acceptSiteInvite(token, { userId: 'someone', email: 'someone@guest.example' }))).toBe('403:invite_email_mismatch');
    expect(await codeOf(acceptSiteInvite('junk', GUEST))).toBe('400:invite_invalid');
    expect(await codeOf(acceptSiteInvite(siteInviteToken(OWNER, SITE, 'nosuchinvite00000000'), GUEST))).toBe('400:invite_invalid');
    expect(await codeOf(acceptSiteInvite(token, GUEST, Date.now() + 8 * DAY))).toBe('400:invite_invalid');
    await revokeSiteInvite({ ref, actor: adminActor, via: 'portal', inviteId });
    expect(await codeOf(acceptSiteInvite(token, GUEST))).toBe('400:invite_invalid');
    expect(await readSiteMember(OWNER, SITE, GUEST.userId)).toBeNull();
  });

  it('refuses a used invite for a second account with the same address', async () => {
    const { token } = await pending();
    await acceptSiteInvite(token, GUEST);
    expect(await codeOf(acceptSiteInvite(token, { userId: 'guest-second-account', email: GUEST.email }))).toBe('400:invite_used');
  });

  it('refuses a person who joined the organization meanwhile', async () => {
    const { token } = await pending();
    await getStore().setDoc(`${paths.members(OWNER)}/${GUEST.userId}`, { role: 'viewer', email: 'different@guest.example' });
    expect(await codeOf(acceptSiteInvite(token, GUEST))).toBe('409:already_org_member');
  });

  it('refuses an archived site and a deleted site', async () => {
    const { token } = await pending();
    await getStore().updateDoc(paths.site(OWNER, SITE), { lifecycle: { status: 'archived' } });
    expect(await codeOf(acceptSiteInvite(token, GUEST))).toBe('409:site_archived');
    await getStore().deleteDoc(paths.site(OWNER, SITE));
    expect(await codeOf(acceptSiteInvite(token, GUEST))).toBe('404:not_found');
  });

  it('refuses a second membership of a site with the same id in another organization (site_id_conflict)', async () => {
    await getStore().setDoc(paths.org('other-org'), { name: 'Other Org', roles_enforced: true });
    await getStore().setDoc(`${paths.members('other-org')}/other-owner`, { role: 'owner', email: 'o@other.example' });
    await seedSite('other-org', SITE, 'Other site A');
    await addSiteMember(GUEST, 'viewer', [], { orgId: 'other-org', siteId: SITE },
      { kind: 'org_member', userId: 'other-owner', role: 'owner' });
    const { token } = await pending();
    expect(await codeOf(acceptSiteInvite(token, GUEST))).toBe('409:site_id_conflict');
    expect((await resolveSiteMembership(GUEST.userId, SITE))?.ownerOrgId).toBe('other-org');
    // A stale index entry without a live membership is no conflict.
    await removeSiteMember({ ref: { orgId: 'other-org', siteId: SITE }, actor: { kind: 'site_member', userId: GUEST.userId }, via: 'portal', userId: GUEST.userId });
    await getStore().setDoc(paths.userSiteMembership(GUEST.userId, 'other-org', SITE), { owner_org_id: 'other-org', site_id: SITE });
    expect(await acceptSiteInvite(token, GUEST)).toEqual(ref);
  });
});

describe('changing, removing, leaving, revoking and resending', () => {
  beforeEach(async () => { await addSiteMember(GUEST, 'viewer', ['forms']); });

  it('updates role and capabilities with an audit record, and refuses non-managers', async () => {
    const updated = await updateSiteMember({ ref, actor: adminActor, via: 'api', userId: GUEST.userId, body: { role: 'builder', capabilities: ['dns', 'publish'] }, now: NOW });
    expect(updated).toMatchObject({ role: 'builder', capabilities: ['publish', 'dns'], updated_at: new Date(NOW).toISOString() });
    expect(await getStore().getDoc(paths.orgSiteMemberIndexEntry(OWNER, SITE, GUEST.userId))).toMatchObject({ role: 'builder' });
    expect((await auditEntries()).find(entry => entry.action === 'member_updated')).toMatchObject({
      actor: { kind: 'org_member', id: ADMIN_ID }, via: 'api', before: { role: 'viewer', capabilities: ['forms'] }, after: { role: 'builder', capabilities: ['publish', 'dns'] }, reason: null,
    });
    // No change, no audit.
    await updateSiteMember({ ref, actor: adminActor, via: 'api', userId: GUEST.userId, body: { role: 'builder' } });
    expect((await auditEntries()).filter(entry => entry.action === 'member_updated')).toHaveLength(1);
    expect(await codeOf(updateSiteMember({ ref, actor: editorActor, via: 'portal', userId: GUEST.userId, body: { role: 'editor' } }))).toBe('403:site_member_permission');
    expect(await codeOf(updateSiteMember({ ref, actor: { kind: 'site_member', userId: GUEST.userId }, via: 'portal', userId: GUEST.userId, body: { capabilities: ['publish', 'dns', 'forms'] } }))).toBe('403:site_member_permission');
    expect(await codeOf(updateSiteMember({ ref, actor: platform('  '), via: 'operator', userId: GUEST.userId, body: { role: 'editor' } }))).toBe('400:reason_required');
    expect(await codeOf(updateSiteMember({ ref, actor: ownerActor, via: 'portal', userId: 'nobody', body: { role: 'editor' } }))).toBe('404:member_not_found');
  });

  it('removes a member: membership, indexes and audit', async () => {
    expect(await removeSiteMember({ ref, actor: orgKey, via: 'api', userId: GUEST.userId })).toEqual({ removed: true, user_id: GUEST.userId });
    expect(await readSiteMember(OWNER, SITE, GUEST.userId)).toBeNull();
    expect(await getStore().getDoc(paths.userSiteMembership(GUEST.userId, OWNER, SITE))).toBeNull();
    expect(await getStore().getDoc(paths.orgSiteMemberIndexEntry(OWNER, SITE, GUEST.userId))).toBeNull();
    expect(await hasSiteMemberships(GUEST.userId)).toBe(false);
    expect((await auditEntries()).find(entry => entry.action === 'member_removed')).toMatchObject({
      actor: { kind: 'org_key', id: 'api_key:abc123' }, via: 'api', target_user_id: GUEST.userId, before: { role: 'viewer', capabilities: ['forms'] },
    });
    expect(await codeOf(removeSiteMember({ ref, actor: orgKey, via: 'api', userId: GUEST.userId }))).toBe('404:member_not_found');
  });

  it('lets a site member leave, but not remove anyone else', async () => {
    await addSiteMember(OTHER, 'editor');
    const self: SiteMemberActor = { kind: 'site_member', userId: GUEST.userId, email: GUEST.email };
    expect(await codeOf(removeSiteMember({ ref, actor: self, via: 'portal', userId: OTHER.userId }))).toBe('403:site_member_permission');
    await removeSiteMember({ ref, actor: self, via: 'portal', userId: GUEST.userId });
    expect(await readSiteMember(OWNER, SITE, GUEST.userId)).toBeNull();
    expect((await auditEntries()).find(entry => entry.action === 'member_left')).toMatchObject({ actor: { kind: 'site_member', id: GUEST.userId }, target_user_id: GUEST.userId });
    expect(await readSiteMember(OWNER, SITE, OTHER.userId)).not.toBeNull();
  });

  it('decides whether an invite is still active by the time it is given', async () => {
    const created = await invite({ email: 'new@guest.example' });
    const inviteId = inviteIdOf(created.invite_url);
    const token = siteInviteToken(OWNER, SITE, inviteId);
    const later = Date.now() + 8 * DAY;
    expect((await listSiteAccess(ref)).invites[0]).toMatchObject({ id: inviteId, state: 'active' });
    expect((await listSiteAccess(ref, { now: later })).invites[0]).toMatchObject({ id: inviteId, state: 'expired' });
    expect((await listOrganizationSiteAccess(OWNER, { now: later })).invites).toEqual([]);
    expect(await describeSiteInvite(token, later)).toMatchObject({ state: 'expired' });
    expect(await codeOf(resendSiteInvite({ ref, actor: ownerActor, via: 'portal', inviteId, now: later }))).toBe('409:invite_not_active');
    expect(await codeOf(revokeSiteInvite({ ref, actor: ownerActor, via: 'portal', inviteId, now: later }))).toBe('409:invite_not_active');
    // An invite that has run out no longer blocks a new one for the same address.
    const again = await invite({ email: 'new@guest.example' }, ownerActor, { send: false, now: later });
    expect(again.invite).toMatchObject({ state: 'active', created_at: new Date(later).toISOString() });
  });

  it('revokes and resends active invites only', async () => {
    const created = await invite({ email: 'new@guest.example' });
    const inviteId = inviteIdOf(created.invite_url);
    expect(await getStore().getDoc(inviteIndex(inviteId))).not.toBeNull();
    vi.stubEnv('MAIL_ALLOWED_RECIPIENT_DOMAINS', 'allowed.example');
    vi.spyOn(console, 'info').mockImplementation(() => {});
    const resent = await resendSiteInvite({ ref, actor: adminActor, via: 'portal', inviteId });
    expect(resent).toMatchObject({ invite_url: created.invite_url, mail: 'withheld' });
    expect(await codeOf(resendSiteInvite({ ref, actor: editorActor, via: 'portal', inviteId }))).toBe('403:site_member_permission');
    expect(await codeOf(revokeSiteInvite({ ref, actor: editorActor, via: 'portal', inviteId }))).toBe('403:site_member_permission');
    expect(await revokeSiteInvite({ ref, actor: platform(), via: 'operator', inviteId, now: NOW })).toMatchObject({ state: 'revoked', revoked_at: new Date(NOW).toISOString() });
    expect(await getStore().getDoc(inviteIndex(inviteId))).toBeNull();
    expect(await codeOf(revokeSiteInvite({ ref, actor: ownerActor, via: 'portal', inviteId }))).toBe('409:invite_not_active');
    expect(await codeOf(resendSiteInvite({ ref, actor: ownerActor, via: 'portal', inviteId }))).toBe('409:invite_not_active');
    expect(await codeOf(revokeSiteInvite({ ref, actor: ownerActor, via: 'portal', inviteId: 'bad id' }))).toBe('404:invite_not_found');
    const actions = (await auditEntries()).map(entry => entry.action);
    expect(actions).toEqual(expect.arrayContaining(['invite_resent', 'invite_revoked']));
    expect((await auditEntries()).find(entry => entry.action === 'invite_revoked')).toMatchObject({ actor: { kind: 'platform_admin', id: 'ops-1' }, via: 'operator', reason: 'Support ticket 42' });
  });
});

const ADMIN_ID = 'admin-user';

describe('audit retention', () => {
  it('hides and purges records past delete_at, newest first otherwise', async () => {
    await addSiteMember(GUEST, 'viewer');
    const old = NOW - 731 * DAY;
    await updateSiteMember({ ref, actor: ownerActor, via: 'portal', userId: GUEST.userId, body: { role: 'editor' }, now: old });
    await updateSiteMember({ ref, actor: ownerActor, via: 'portal', userId: GUEST.userId, body: { role: 'builder' }, now: NOW });
    const stored = await auditEntries();
    const expired = stored.find(entry => entry.at === new Date(old).toISOString())!;
    expect(Date.parse(expired.delete_at) - old).toBe(730 * DAY);

    const visible = await listSiteMemberAudit(ref, { now: NOW });
    expect(visible.map(entry => entry.at)).not.toContain(new Date(old).toISOString());
    expect(visible.every(entry => !('delete_at' in entry))).toBe(true);
    expect(visible.map(entry => entry.id)).toEqual([...visible.map(entry => entry.id)].sort().reverse());
    expect((await auditEntries()).map(entry => entry.id)).not.toContain(expired.id);
    expect(await auditEntries()).toHaveLength(stored.length - 1);
    expect(await listSiteMemberAudit(ref, { now: NOW, limit: 1 })).toHaveLength(1);

    // Two years after everything, nothing is left.
    expect(await listSiteMemberAudit(ref, { now: Date.now() + 731 * DAY })).toEqual([]);
    expect(await auditEntries()).toEqual([]);
  });
});

describe('deleting a site', () => {
  it('forgetSiteMembers drops the index entries of its members and invites', async () => {
    await addSiteMember(GUEST, 'editor');
    await addSiteMember(OTHER, 'viewer', [], { orgId: OWNER, siteId: SIBLING });
    const created = await invite({ email: 'pending@guest.example' });
    await forgetSiteMembers(ref);
    expect(await getStore().getDoc(paths.userSiteMembership(GUEST.userId, OWNER, SITE))).toBeNull();
    expect(await getStore().getDoc(paths.orgSiteMemberIndexEntry(OWNER, SITE, GUEST.userId))).toBeNull();
    expect(await getStore().getDoc(inviteIndex(inviteIdOf(created.invite_url)))).toBeNull();
    // The other site's entries stay.
    expect(await getStore().getDoc(paths.userSiteMembership(OTHER.userId, OWNER, SIBLING))).not.toBeNull();
  });

  it('the index alone grants nothing', async () => {
    await getStore().setDoc(paths.userSiteMembership(GUEST.userId, OWNER, SITE), { owner_org_id: OWNER, site_id: SITE });
    expect(await resolveSiteMembership(GUEST.userId, SITE)).toBeNull();
    expect(await hasSiteMemberships(GUEST.userId)).toBe(false);
    // A record that names someone else is ignored too.
    await getStore().setDoc(paths.siteMember(OWNER, SITE, GUEST.userId), {
      user_id: 'someone-else', site_id: SITE, owner_org_id: OWNER, email: GUEST.email, role: 'editor', capabilities: [], added_at: '', added_by: '', schema_version: 1,
    } satisfies SiteMember as unknown as Record<string, unknown>);
    expect(await resolveSiteMembership(GUEST.userId, SITE)).toBeNull();
  });
});

describe('site members on the sharded store', () => {
  let counter = 0;
  const calls: Array<{ key: string; effects: ConditionalEffect[] }> = [];
  beforeEach(async () => {
    const { ShardedStore } = await import('../../lib/store/sharded-store');
    const { SqlDocumentEngine } = await import('../../lib/store/sql-engine');
    const { localTransport } = await import('../../lib/store/sql-store');
    const { nodeSqliteDriver } = await import('../../lib/store/node-sqlite');
    const { setRuntimeStore } = await import('../../lib/datastore');
    const engines = new Map<string, InstanceType<typeof SqlDocumentEngine>>();
    const store = new ShardedStore({ transport: name => {
      if (!engines.has(name)) engines.set(name, new SqlDocumentEngine(nodeSqliteDriver()));
      return localTransport(engines.get(name)!);
    } }, () => `id${++counter}`);
    setRuntimeStore(() => store);
    calls.length = 0;
    const original = store.compareAndReplaceDoc.bind(store);
    vi.spyOn(store, 'compareAndReplaceDoc').mockImplementation(async (key, expected, data, effects) => {
      calls.push({ key, effects: effects ?? [] });
      return original(key, expected, data, effects);
    });
    await seedOwner();
  });
  afterEach(async () => { (await import('../../lib/datastore')).setRuntimeStore(null); });

  it('invites, accepts, updates and removes with guards on one shard and replacements across', async () => {
    await addSiteMember(GUEST, 'editor', ['forms']);
    expect(await readSiteMember(OWNER, SITE, GUEST.userId)).toMatchObject({ role: 'editor' });
    expect((await listSiteMemberships(GUEST.userId)).map(entry => entry.siteId)).toEqual([SITE]);
    expect((await listOrganizationSiteAccess(OWNER)).people.map(person => person.user_id)).toEqual([GUEST.userId]);
    await updateSiteMember({ ref, actor: ownerActor, via: 'portal', userId: GUEST.userId, body: { role: 'builder' } });
    await removeSiteMember({ ref, actor: { kind: 'site_member', userId: GUEST.userId }, via: 'portal', userId: GUEST.userId });
    expect(await readSiteMember(OWNER, SITE, GUEST.userId)).toBeNull();
    expect(await hasSiteMemberships(GUEST.userId)).toBe(false);
    expect((await listSiteMemberAudit(ref)).map(entry => entry.action)).toEqual(expect.arrayContaining(['invite_created', 'invite_accepted', 'member_updated', 'member_left']));

    const memberCalls = calls.filter(call => call.key.includes('/site_member'));
    expect(memberCalls.length).toBeGreaterThanOrEqual(4);
    for (const { key, effects } of memberCalls) {
      for (const effect of effects) {
        const sameShard = JSON.stringify(shardFor(effect.path)) === JSON.stringify(shardFor(key));
        const guarded = effect.guardOnly || Object.hasOwn(effect, 'expected') || !effect.replace;
        if (!sameShard) expect(guarded, `${key} → ${effect.path}`).toBe(false);
      }
    }
    // The accept commit really did reach other objects (the person's and the organization's index).
    const accept = memberCalls.find(call => call.effects.some(effect => effect.path.startsWith('user_site_memberships/')))!;
    expect(accept.effects.some(effect => shardFor(effect.path).kind === 'global')).toBe(true);
    expect(accept.effects.some(effect => shardFor(effect.path).kind === 'org')).toBe(true);
  });
});
