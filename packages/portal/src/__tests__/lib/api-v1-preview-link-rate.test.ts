// POST /api/v1/sites/{siteId}/preview-link stores nothing, so it is counted
// with reads and cannot use up the write limit saving depends on. Who may mint
// a link is unchanged: write permission, and never on a frozen Site.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { paths } from '@typeroll/shared';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';

import { getStore } from '../../lib/datastore';
import { withAccessRequest } from '../../lib/organization-access';
import { requireApiKey } from '../../lib/api-auth';
import { createPersonalConnection } from '../../lib/api-keys';
import { rememberOrganization } from '../../lib/organization-session';
import { POST as mintLink } from '../../pages/api/v1/sites/[siteId]/preview-link';
import { EDITOR_USER, OWNER, SITE, addSiteMember, seedOwner } from './site-members-fixtures';

const OTHER = 'other-org';
const VIEWER = { userId: 'viewer-user', email: 'viewer@client.example' };
const STRANGER = { userId: 'stranger', email: 'stranger@other.example' };

const post = (token: string, path: string, organization = OWNER) => new Request(`https://portal.test/api/v1/sites/${SITE}/${path}`, {
  method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Typeroll-Organization': organization, 'Content-Type': 'application/json' }, body: '{}',
});
async function mint(token: string, organization = OWNER): Promise<number> {
  const request = post(token, 'preview-link', organization);
  const response = await withAccessRequest(request, async () => (mintLink as (context: never) => Promise<Response>)({ request, params: { siteId: SITE }, cookies: { get: () => undefined }, locals: {} } as never));
  return response.status;
}
async function write(token: string): Promise<number> {
  const request = post(token, 'redirects');
  const guard = await withAccessRequest(request, () => requireApiKey(request, SITE));
  return guard.ok ? 200 : guard.response.status;
}
const personal = async (userId: string, limits: Parameters<typeof createPersonalConnection>[3] = {}) =>
  (await createPersonalConnection(userId, 'app', 'api_token', limits)).token;

beforeEach(async () => {
  makeTmpFixtures();
  await resetDatastore();
  vi.stubEnv('PREVIEW_HMAC_SECRET', 'synthetic-preview-signing-secret-32-characters');
  vi.stubEnv('PORTAL_PUBLIC_URL', 'https://portal.test');
  await seedOwner();
  await rememberOrganization(EDITOR_USER.userId, OWNER);
});

describe('POST /preview-link rate limit', () => {
  it('does not use up the write limit', async () => {
    const token = await personal(EDITOR_USER.userId);
    for (let i = 0; i < 61; i++) expect(await mint(token)).toBe(200);
    // All sixty writes of the minute are still there, and the sixty-first is refused as before.
    for (let i = 0; i < 60; i++) expect(await write(token)).toBe(200);
    expect(await write(token)).toBe(429);
    expect(await mint(token)).toBe(200);
  }, 30_000);

  it('still refuses everyone who may not write, and a frozen Site', async () => {
    expect(await mint(await personal(EDITOR_USER.userId, { read_only: true }))).toBe(403);
    await addSiteMember(VIEWER, 'viewer');
    expect(await mint(await personal(VIEWER.userId))).toBe(403);
    await getStore().setDoc(paths.org(OTHER), { name: 'Other' });
    await getStore().setDoc(`${paths.members(OTHER)}/${STRANGER.userId}`, { role: 'owner', email: STRANGER.email });
    await rememberOrganization(STRANGER.userId, OTHER);
    expect([403, 404]).toContain(await mint(await personal(STRANGER.userId), OTHER));
    expect([403, 404]).toContain(await mint(await personal(STRANGER.userId)));
    const editor = await personal(EDITOR_USER.userId);
    await getStore().updateDoc(paths.site(OWNER, SITE), { transfer: { id: 'transfer-1', status: 'executing' } });
    expect(await mint(editor)).toBe(409);
    await getStore().updateDoc(paths.site(OWNER, SITE), { transfer: null, lifecycle: { status: 'archived', archived_at: '2026-06-01T00:00:00.000Z', archived_by: 'owner' } });
    expect(await mint(editor)).toBe(409);
  });
});
