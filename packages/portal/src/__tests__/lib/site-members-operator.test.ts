// Platform administration of site members through the Core operator API:
// reads, and changes that need the acting administrator and a reason. There
// is no way to invite.

import { beforeEach, describe, expect, it } from 'vitest';
import { paths, type SiteMemberAuditEntry } from '@typeroll/shared';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { getStore, type ReadWriteStore } from '../../lib/datastore';
import { OPERATOR_API_FEATURES, OPERATOR_API_METHOD_NAMES, OPERATOR_API_VERSION, createOperatorApi, type OperatorApiMethods } from '../../lib/operator-api';
import { createSiteInvite } from '../../lib/site-members';
import { readSiteMember } from '../../lib/site-member-access';
import { OWNER, SITE, addSiteMember, inviteIdOf, ownerActor, ref, seedOwner } from './site-members-fixtures';

const GUEST = { userId: 'guest-user', email: 'guest@guest.example' };
const operator = { id: 'ops-1', email: 'ops@platform.example' };
let api: OperatorApiMethods;

beforeEach(async () => {
  makeTmpFixtures();
  await resetDatastore();
  await seedOwner();
  await addSiteMember(GUEST, 'viewer', ['forms']);
  api = createOperatorApi();
});

const auditEntries = () => getStore().listDocs<SiteMemberAuditEntry>(paths.siteMemberAudit(OWNER, SITE));

describe('operator API: site members', () => {
  it('announces the feature without a version bump', async () => {
    expect(OPERATOR_API_VERSION).toBe(1);
    expect(OPERATOR_API_FEATURES).toEqual(['site_members', 'site_dns', 'site_transfers', 'site_transfer_hook_events', 'platform_storage_leftovers', 'form_delivery_failures']);
    expect(await api.describe()).toMatchObject({ api: 'typeroll-operator', version: 1, features: ['site_members', 'site_dns', 'site_transfers', 'site_transfer_hook_events', 'platform_storage_leftovers', 'form_delivery_failures'] });
    for (const name of OPERATOR_API_METHOD_NAMES) expect(typeof api[name], name).toBe('function');
  });

  it('has no method that invites or creates access', () => {
    const siteMemberMethods = OPERATOR_API_METHOD_NAMES.filter(name => /site ?member/i.test(name));
    expect(siteMemberMethods.sort()).toEqual([
      'listOrganizationSiteMembers', 'listPersonSiteMemberships', 'listSiteMembers', 'readSiteMemberAudit',
      'removeSiteMember', 'revokeSiteMemberInvite', 'updateSiteMember',
    ].sort());
    for (const name of OPERATOR_API_METHOD_NAMES) {
      expect(name, name).not.toMatch(/^(?:create|invite|add|resend|accept)/i);
      expect(name, name).not.toMatch(/(?:Create|Resend|Accept)/);
    }
    expect('inviteSiteMember' in api || 'createSiteMemberInvite' in api || 'resendSiteMemberInvite' in api).toBe(false);
  });

  it('reads a site, an organization and a person', async () => {
    expect((await api.listSiteMembers(ref)).members.map(member => member.user_id)).toEqual([GUEST.userId]);
    expect((await api.listOrganizationSiteMembers(OWNER)).people.map(person => person.user_id)).toEqual([GUEST.userId]);
    expect(await api.listPersonSiteMemberships(GUEST.userId)).toEqual({
      sites: [expect.objectContaining({ org_id: OWNER, site_id: SITE, site_name: 'Site A', role: 'viewer', capabilities: ['forms'] })],
    });
    expect((await api.readSiteMemberAudit({ ...ref, limit: 10 })).entries.map(entry => entry.action)).toEqual(expect.arrayContaining(['invite_created', 'invite_accepted']));
    await expect(api.readSiteMemberAudit({ ...ref, limit: 0 })).rejects.toThrow(/invalid_request/);
    await expect(api.readSiteMemberAudit({ ...ref, limit: 201 })).rejects.toThrow(/invalid_request/);
    await expect(api.listSiteMembers({ orgId: '../x', siteId: SITE })).rejects.toThrow(/invalid_request/);
    await expect(api.listPersonSiteMemberships('a/b')).rejects.toThrow(/invalid_request/);
  });

  it('requires the acting administrator and a reason for every change', async () => {
    const base = { ...ref, userId: GUEST.userId, role: 'editor' as const };
    await expect(api.updateSiteMember({ ...base, reason: 'Ticket 1' } as never)).rejects.toThrow(/invalid_request/);
    await expect(api.updateSiteMember({ ...base, operator: { id: '  ' }, reason: 'Ticket 1' })).rejects.toThrow(/invalid_request/);
    await expect(api.updateSiteMember({ ...base, operator } as never)).rejects.toThrow(/invalid_request/);
    await expect(api.updateSiteMember({ ...base, operator, reason: '   ' })).rejects.toThrow(/invalid_request/);
    await expect(api.updateSiteMember({ ...base, operator, reason: 'x'.repeat(501) })).rejects.toThrow(/invalid_request/);
    await expect(api.removeSiteMember({ ...ref, userId: GUEST.userId, operator, reason: '' })).rejects.toThrow(/invalid_request/);
    await expect(api.revokeSiteMemberInvite({ ...ref, inviteId: 'abcdefghijklmnop', operator } as never)).rejects.toThrow(/invalid_request/);
    await expect(api.updateSiteMember({ ...base, userId: '../x', operator, reason: 'Ticket 1' })).rejects.toThrow(/invalid_request/);
    expect(await readSiteMember(OWNER, SITE, GUEST.userId)).toMatchObject({ role: 'viewer' });
  });

  it('changes and removes with the reason in the site audit, via operator', async () => {
    const updated = await api.updateSiteMember({ ...ref, userId: GUEST.userId, operator, reason: '  Ticket 7  ', role: 'editor', capabilities: ['publish'] });
    expect(updated).toEqual({ ok: true, value: expect.objectContaining({ role: 'editor', capabilities: ['publish'] }) });
    expect((await auditEntries()).find(entry => entry.action === 'member_updated')).toMatchObject({
      via: 'operator', reason: 'Ticket 7', actor: { kind: 'platform_admin', id: 'ops-1', email: 'ops@platform.example' },
      before: { role: 'viewer', capabilities: ['forms'] }, after: { role: 'editor', capabilities: ['publish'] },
    });
    expect(await api.removeSiteMember({ ...ref, userId: GUEST.userId, operator, reason: 'Ticket 8' })).toEqual({ ok: true, value: { removed: true, user_id: GUEST.userId } });
    expect((await auditEntries()).find(entry => entry.action === 'member_removed')).toMatchObject({ via: 'operator', reason: 'Ticket 8', actor: { kind: 'platform_admin' } });
    expect(await readSiteMember(OWNER, SITE, GUEST.userId)).toBeNull();
  });

  it('returns refusals of the shared rules as results', async () => {
    expect(await api.removeSiteMember({ ...ref, userId: 'nobody', operator, reason: 'Ticket 9' }))
      .toEqual({ ok: false, status: 404, code: 'member_not_found', error: expect.any(String) });
    expect(await api.updateSiteMember({ ...ref, userId: GUEST.userId, operator, reason: 'Ticket 9' }))
      .toMatchObject({ ok: false, status: 400, code: 'empty_change' });
    await getStore().updateDoc(paths.site(OWNER, SITE), { lifecycle: { status: 'archived' } });
    expect(await api.updateSiteMember({ ...ref, userId: GUEST.userId, operator, reason: 'Ticket 9', role: 'editor' }))
      .toMatchObject({ ok: false, status: 409, code: 'site_archived' });
  });

  it('uses the store and clock it was given', async () => {
    const fixed = new Date('2026-06-01T10:00:00.000Z');
    let reads = 0;
    const counted = () => new Proxy(getStore(), { get(target, key) {
      const value = Reflect.get(target, key);
      if (typeof value !== 'function') return value;
      return (...args: unknown[]) => { reads++; return value.apply(target, args); };
    } }) as ReadWriteStore;
    const scoped = createOperatorApi({ store: counted, now: () => fixed });
    expect((await scoped.listSiteMembers(ref)).members).toHaveLength(1);
    expect(reads).toBeGreaterThan(0);
    const before = reads;
    expect(await scoped.updateSiteMember({ ...ref, userId: GUEST.userId, operator, reason: 'Ticket 3', role: 'editor' })).toMatchObject({ ok: true });
    expect(reads).toBeGreaterThan(before);
    expect(await readSiteMember(OWNER, SITE, GUEST.userId)).toMatchObject({ role: 'editor', updated_at: fixed.toISOString() });
    expect((await auditEntries()).find(entry => entry.action === 'member_updated')).toMatchObject({ at: fixed.toISOString() });
    // An invite created now has expired by the operator's clock a month on.
    await createSiteInvite({ ref, actor: ownerActor, via: 'portal', body: { email: 'new@guest.example' }, send: false });
    const monthOn = createOperatorApi({ now: () => new Date(Date.now() + 30 * 86_400_000) });
    expect((await monthOn.listSiteMembers(ref)).invites.find(invite => invite.email === 'new@guest.example')).toMatchObject({ state: 'expired' });
    expect((await api.listSiteMembers(ref)).invites.find(invite => invite.email === 'new@guest.example')).toMatchObject({ state: 'active' });
    expect((await monthOn.listOrganizationSiteMembers(OWNER)).invites).toEqual([]);
  });

  it('revokes an active invite with a reason; a second revoke is a refusal result', async () => {
    const created = await createSiteInvite({ ref, actor: ownerActor, via: 'portal', body: { email: 'new@guest.example' }, send: false });
    const inviteId = inviteIdOf(created.invite_url);
    expect(await api.revokeSiteMemberInvite({ ...ref, inviteId, operator, reason: 'Sent to the wrong person' }))
      .toEqual({ ok: true, value: expect.objectContaining({ state: 'revoked', email: 'new@guest.example' }) });
    expect((await auditEntries()).find(entry => entry.action === 'invite_revoked'))
      .toMatchObject({ via: 'operator', reason: 'Sent to the wrong person', actor: { kind: 'platform_admin', id: 'ops-1' } });
    expect(await api.revokeSiteMemberInvite({ ...ref, inviteId, operator, reason: 'again' }))
      .toMatchObject({ ok: false, status: 409, code: 'invite_not_active' });
  });
});
