// Leaving nothing behind: a person's access to single sites when they join or
// are removed from the organization, signing out to change account, and the
// sign-in redirect that remembers the page.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { paths, type SiteMemberAuditEntry } from '@typeroll/shared';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { loadSiteContext } from '../../lib/access';
import { describeClient, displayName } from '../../lib/account-security';
import { getStore } from '../../lib/datastore';
import { createInvite } from '../../lib/invite';
import { removeMember } from '../../lib/members';
import { hasSiteMemberships, readSiteMember } from '../../lib/site-member-access';
import { POST as logout } from '../../pages/api/auth/logout';
import { OWNER, OWNER_USER, SIBLING, SITE, addSiteMember, ref, seedOwner, seedSite } from './site-members-fixtures';

const GUEST = { userId: 'dev-user', email: 'dev@typeroll.local' };
const owner = { userId: OWNER_USER.userId, role: 'owner' as const };
const memberPath = `${paths.members(OWNER)}/${GUEST.userId}`;
const history = async (siteId: string) => (await getStore().listDocs<SiteMemberAuditEntry>(paths.siteMemberAudit(OWNER, siteId))).map(entry => [entry.action, entry.reason ?? null]);

beforeEach(async () => { makeTmpFixtures(); await resetDatastore(); await seedOwner(); });
afterEach(() => vi.unstubAllEnvs());

describe('site access of someone who is also an organization member', () => {
  it('ends with the membership of the organization, and is recorded', async () => {
    await addSiteMember(GUEST, 'builder');
    await addSiteMember(GUEST, 'editor', [], { orgId: OWNER, siteId: SIBLING });
    await getStore().setDoc(memberPath, { role: 'editor', email: GUEST.email });
    await removeMember(OWNER, owner, GUEST.userId);
    expect(await getStore().getDoc(memberPath)).toBeNull();
    expect(await readSiteMember(OWNER, SITE, GUEST.userId)).toBeNull();
    expect(await readSiteMember(OWNER, SIBLING, GUEST.userId)).toBeNull();
    expect(await hasSiteMemberships(GUEST.userId)).toBe(false);
    expect(await getStore().listDocs(paths.userSiteMemberships(GUEST.userId))).toEqual([]);
    expect(await history(SITE)).toContainEqual(['member_removed', 'Removed from the organization']);
  });

  it('leaves sites of other organizations alone', async () => {
    await getStore().setDoc(paths.org('elsewhere'), { name: 'Elsewhere' });
    await seedSite('elsewhere', 'their-site', 'Theirs');
    await addSiteMember(GUEST, 'editor', [], { orgId: 'elsewhere', siteId: 'their-site' });
    await getStore().setDoc(memberPath, { role: 'editor', email: GUEST.email });
    await removeMember(OWNER, owner, GUEST.userId);
    expect(await readSiteMember('elsewhere', 'their-site', GUEST.userId)).not.toBeNull();
  });

  it('is kept when the removal is refused', async () => {
    await addSiteMember(GUEST, 'editor');
    await getStore().setDoc(memberPath, { role: 'owner', email: GUEST.email });
    await expect(removeMember(OWNER, { userId: 'admin-user', role: 'admin' }, GUEST.userId)).rejects.toMatchObject({ code: 'owner_required' });
    expect(await readSiteMember(OWNER, SITE, GUEST.userId)).not.toBeNull();
  });

  it('is replaced by the organization role when they join', async () => {
    await addSiteMember(GUEST, 'editor');
    vi.stubEnv('FORMS_HMAC_SECRET', 'test-invite-secret-0123456789-0123456789');
    vi.stubEnv('PORTAL_PUBLIC_URL', 'https://portal.test');
    const created = await createInvite({ orgId: OWNER, ttlDays: 7, createdBy: { id: OWNER_USER.userId }, role: 'editor' });
    const { POST } = await import('../../pages/api/orgs/invite/join');
    const cookies = { get: () => undefined, set: vi.fn(), delete: vi.fn() };
    const response = await POST({ request: new Request('https://portal.test/api/orgs/invite/join', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token: created.inviteUrl }) }), cookies, params: {}, locals: {} } as never);
    expect(response.status, await response.clone().text()).toBe(200);
    expect(await getStore().getDoc(memberPath)).toMatchObject({ role: 'editor' });
    expect(await readSiteMember(OWNER, SITE, GUEST.userId)).toBeNull();
    expect(await history(SITE)).toContainEqual(['member_removed', 'Joined the organization']);
  });
});

describe('leaving an organization over the API', () => {
  it('works for any member on themselves only, and never for the last owner', async () => {
    const { createPersonalConnection } = await import('../../lib/api-keys');
    const { DELETE } = await import('../../pages/api/v1/organization/members/[memberId]');
    const { token } = await createPersonalConnection('editor-user', 'Assistant');
    const ownerToken = (await createPersonalConnection(OWNER_USER.userId, 'Assistant')).token;
    const remove = async (credential: string, memberId: string) => (await DELETE({
      request: new Request(`https://portal.test/api/v1/organization/members/${memberId}`, { method: 'DELETE', headers: { authorization: `Bearer ${credential}`, 'typeroll-organization': OWNER } }),
      params: { memberId },
    } as never) as Response).status;
    expect(await remove(token, 'admin-user')).toBe(403);
    expect(await remove(token, 'editor-user')).toBe(200);
    expect(await getStore().getDoc(`${paths.members(OWNER)}/editor-user`)).toBeNull();
    expect(await remove(token, 'editor-user')).toBe(403);
    expect(await remove(ownerToken, OWNER_USER.userId)).toBe(409);
  });
});

describe('signing out and in again', () => {
  const signOut = async (next?: string, env: Record<string, string> = {}) => {
    for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
    const url = new URL('https://portal.test/api/auth/logout');
    const set = vi.fn();
    const response = await logout({
      url, cookies: { get: () => undefined, set, delete: vi.fn(), has: () => false },
      request: new Request(url, { method: 'POST', ...next === undefined ? {} : { body: new URLSearchParams({ next }) } }),
      redirect: (location: string, status = 302) => new Response(null, { status, headers: { location } }),
    } as never) as Response;
    return { location: response.headers.get('location'), set };
  };

  it('returns to the page that asked for another account, and only to a portal page', async () => {
    const invitation = '/join/organization?invite=abc';
    expect((await signOut(invitation)).location).toBe(invitation);
    expect((await signOut('https://evil.example/')).location).toBe('/');
    expect((await signOut()).location).toBe('/');
  });

  it('sends a signed-out visit back to the same page after sign-in', async () => {
    vi.stubEnv('AUTH_SECRET', 'test-auth-secret-with-enough-characters');
    vi.stubEnv('PORTAL_PUBLIC_URL', 'https://portal.test');
    const url = new URL(`https://portal.test/app/sites/${ref.siteId}/pages?type=news`);
    const result = await loadSiteContext({ cookies: { get: () => undefined, set: vi.fn(), delete: vi.fn(), has: () => false } as never, params: { siteId: SITE }, locals: { versionId: 'main' } as never, url });
    expect(result).toEqual({ redirect: `/login?next=${encodeURIComponent(url.pathname + url.search)}` });
  });

  it('never uses no-referrer on a page with a form to the portal: the browser would send `Origin: null`', () => {
    const root = new URL('../../pages/', import.meta.url);
    for (const page of ['join/site.astro', 'join/organization.astro', 'mcp/consent.astro', 'app/sites/[siteId]/extensions/[installationId]/[pageId].astro']) {
      expect(readFileSync(new URL(page.replaceAll('[', '%5B').replaceAll(']', '%5D'), root), 'utf8'), page).not.toContain("'Referrer-Policy', 'no-referrer'");
    }
  });
});

describe('the account page', () => {
  it('names browsers and devices', () => {
    expect(describeClient('Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1')).toBe('Safari on iPhone');
    expect(describeClient('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36')).toBe('Chrome on Mac');
    expect(describeClient('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0')).toBe('Edge on Windows');
    expect(describeClient(null)).toBe('Unknown browser');
  });

  it('accepts a name, trimmed, and refuses an empty, long or marked-up one', () => {
    expect(displayName('  Ada   Lovelace ')).toBe('Ada Lovelace');
    for (const value of ['', '   ', 'x'.repeat(81), '<b>Ada</b>', null, 5]) expect(displayName(value)).toBeNull();
  });
});
