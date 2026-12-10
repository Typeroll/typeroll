// The onboarding redirect for organization-less sessions: a person with a
// live site membership may open the dashboard, their sites and their AI
// connections; everything else (and everyone without a membership) is sent to
// onboarding as before.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';

const mocks = vi.hoisted(() => ({ identity: vi.fn() }));
vi.mock('astro:middleware', () => ({ defineMiddleware: (handler: unknown) => handler }));
vi.mock('../../lib/data-schema', () => ({ requireCurrentDataSchema: vi.fn() }));
vi.mock('../../lib/auth', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../lib/auth')>(),
  getSessionIdentity: mocks.identity,
}));

import { onRequest } from '../../middleware';
import { removeSiteMember } from '../../lib/site-members';
import { SITE, addSiteMember, ownerActor, ref, seedOwner } from './site-members-fixtures';

const GUEST = { userId: 'guest-user', email: 'guest@guest.example' };

async function visit(pathname: string): Promise<{ status: number; redirect: string | null }> {
  const url = new URL(pathname, 'https://cms.example.test');
  let redirect: string | null = null;
  const context = {
    url, request: new Request(url), cookies: { get: () => undefined }, locals: {},
    redirect: (target: string) => { redirect = target; return new Response(null, { status: 302 }); },
  };
  const response = await onRequest(context as never, (async () => new Response('<p>ok</p>', { headers: { 'Content-Type': 'text/html' } })) as never) as Response;
  return { status: response.status, redirect };
}

beforeEach(async () => {
  vi.stubEnv('DEPLOY_QUEUE', 'cloud_tasks');
  vi.stubEnv('SERVICE_ROLE', 'portal');
  makeTmpFixtures();
  await resetDatastore();
  await seedOwner();
  mocks.identity.mockResolvedValue({ ...GUEST, orgId: undefined, emailVerified: true });
});

describe('middleware for organization-less site members', () => {
  it('lets a site member open the dashboard, their site and AI connections', async () => {
    await addSiteMember(GUEST, 'editor');
    for (const pathname of ['/app', `/app/sites/${SITE}`, `/app/sites/${SITE}/pages/home`, '/app/settings/ai-connections']) {
      expect(await visit(pathname), pathname).toEqual({ status: 200, redirect: null });
    }
  });

  it('sends a site member to onboarding for organization pages and new sites', async () => {
    await addSiteMember(GUEST, 'editor');
    expect(await visit('/app/settings/members')).toEqual({ status: 302, redirect: `/onboarding?next=${encodeURIComponent('/app/settings/members')}` });
    expect(await visit('/app/sites/new')).toEqual({ status: 302, redirect: `/onboarding?next=${encodeURIComponent('/app/sites/new')}` });
    expect((await visit('/')).redirect).toBe(`/onboarding?next=${encodeURIComponent('/')}`);
  });

  it('redirects everyone without a live membership as before', async () => {
    expect(await visit('/app')).toEqual({ status: 302, redirect: '/onboarding' });
    expect((await visit(`/app/sites/${SITE}`)).redirect).toBe(`/onboarding?next=${encodeURIComponent(`/app/sites/${SITE}`)}`);
    // A removed membership no longer counts.
    await addSiteMember(GUEST, 'viewer');
    expect((await visit('/app')).redirect).toBeNull();
    await removeSiteMember({ ref, actor: ownerActor, via: 'portal', userId: GUEST.userId });
    expect(await visit('/app')).toEqual({ status: 302, redirect: '/onboarding' });
  });

  it('leaves API routes and sessions with an organization alone', async () => {
    expect((await visit(`/api/sites/${SITE}/pages`)).redirect).toBeNull();
    mocks.identity.mockResolvedValue({ ...GUEST, orgId: 'guest-org', emailVerified: true });
    expect((await visit('/app/settings/members')).redirect).toBeNull();
  });
});
