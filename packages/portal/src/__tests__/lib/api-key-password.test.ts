// Organization and Site API keys outlive the session that mints them, like a
// personal API token: minting one in the portal more than ten minutes after
// signing in needs the person's password (password_required).

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { APIRoute } from 'astro';
import { paths } from '@typeroll/shared';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { getPortalAuth, _resetPortalAuthForTests } from '../../lib/identity/portal-auth';
import { RECENT_SIGN_IN_MS } from '../../lib/recent-sign-in';

const { session } = vi.hoisted(() => ({ session: vi.fn() }));
vi.mock('../../lib/auth', async original => ({
  ...await original<typeof import('../../lib/auth')>(),
  getSession: session,
}));

const PASSWORD = 'correct horse battery';
const ORG = 'org-a';
const SITE = 'site-a';
const USER = 'owner-user';
const cookies = { get: () => undefined, set: () => {}, delete: () => {} } as never;

function signedIn(agoMs: number): void {
  session.mockResolvedValue({ userId: USER, email: 'owner@example.test', orgId: ORG, emailVerified: true, authSource: 'account', signedInAtMs: Date.now() - agoMs });
}

async function post(route: APIRoute, url: string, params: Record<string, string> = {}, password?: string): Promise<Response> {
  const request = new Request(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'CI', ...(password ? { password } : {}) }) });
  return await route({ request, cookies, params, locals: {} } as never) as Response;
}

afterEach(() => { vi.unstubAllEnvs(); _resetPortalAuthForTests(); });

beforeEach(async () => {
  makeTmpFixtures();
  await resetDatastore();
  const { getStore } = await import('../../lib/datastore');
  vi.stubEnv('AUTH_SECRET', 'test-auth-secret-0123456789abcdef-0123456789');
  vi.stubEnv('PORTAL_PUBLIC_URL', 'https://portal.test');
  const context = await getPortalAuth()!.$context;
  await context.internalAdapter.linkAccount({ userId: USER, providerId: 'credential', accountId: USER, password: await context.password.hash(PASSWORD) });
  await getStore().setDoc(paths.org(ORG), { name: 'Org A' });
  await getStore().setDoc(`${paths.members(ORG)}/${USER}`, { role: 'owner' });
  await getStore().setDoc(paths.site(ORG, SITE), { name: 'Site A', created_at: new Date().toISOString() });
});

describe('minting API keys after an older sign-in', () => {
  it('refuses an Organization API key without the password, and allows it with the password or after a recent sign-in', async () => {
    const { POST } = await import('../../pages/api/orgs/api-keys/index');
    const { listApiKeys } = await import('../../lib/api-keys');
    signedIn(RECENT_SIGN_IN_MS + 1000);
    const stale = await post(POST, 'https://portal.test/api/orgs/api-keys');
    expect(stale.status).toBe(403);
    expect(await stale.json()).toMatchObject({ code: 'password_required' });
    expect((await post(POST, 'https://portal.test/api/orgs/api-keys', {}, 'not the password at all')).status).toBe(403);
    expect(await listApiKeys(ORG, null)).toEqual([]);
    expect((await post(POST, 'https://portal.test/api/orgs/api-keys', {}, PASSWORD)).status).toBe(200);

    signedIn(60_000);
    const fresh = await post(POST, 'https://portal.test/api/orgs/api-keys');
    expect(fresh.status).toBe(200);
    expect(await listApiKeys(ORG, null)).toHaveLength(2);
  });

  it('refuses a Site API key without the password, and allows it with the password or after a recent sign-in', async () => {
    const { POST } = await import('../../pages/api/sites/[siteId]/api-keys/index');
    const { listApiKeys } = await import('../../lib/api-keys');
    const url = `https://portal.test/api/sites/${SITE}/api-keys`;
    signedIn(RECENT_SIGN_IN_MS + 1000);
    const stale = await post(POST, url, { siteId: SITE });
    expect(stale.status).toBe(403);
    expect(await stale.json()).toMatchObject({ code: 'password_required' });
    expect((await post(POST, url, { siteId: SITE }, 'not the password at all')).status).toBe(403);
    expect(await listApiKeys(ORG, SITE)).toEqual([]);
    expect((await post(POST, url, { siteId: SITE }, PASSWORD)).status).toBe(200);

    signedIn(60_000);
    const fresh = await post(POST, url, { siteId: SITE });
    expect(fresh.status).toBe(200);
    expect(await listApiKeys(ORG, SITE)).toHaveLength(2);
  });

  it('refuses a session without a recorded sign-in time', async () => {
    const { POST } = await import('../../pages/api/orgs/api-keys/index');
    session.mockResolvedValue({ userId: USER, email: 'owner@example.test', orgId: ORG, emailVerified: true, authSource: 'account' });
    const response = await post(POST, 'https://portal.test/api/orgs/api-keys');
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ code: 'password_required' });
  });
});
