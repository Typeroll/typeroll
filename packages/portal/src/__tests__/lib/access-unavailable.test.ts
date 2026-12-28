// The page for an external access provider that cannot answer
// (pages/access-unavailable.astro), shown by the middleware in place of the
// page asked for: the portal's ordinary layout, "Try again" and "Sign out",
// 503 and no-store as before. It asks nobody anything and starts nothing by
// itself, so it can neither fail the same way nor loop.
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('astro:middleware', () => ({ defineMiddleware: (handler: unknown) => handler }));
vi.mock('../../lib/data-schema', () => ({ requireCurrentDataSchema: vi.fn() }));
const auth = vi.hoisted(() => ({ lookup: vi.fn() }));
vi.mock('../../lib/auth', async importOriginal => ({
  ...await importOriginal<typeof import('../../lib/auth')>(),
  getSessionIdentity: auth.lookup,
}));
import { onRequest } from '../../middleware';
import { ACCESS_UNAVAILABLE_PAGE, AccessProviderFailure } from '../../lib/access-provider/errors';

const ORIGIN = 'https://portal.example.test';
const page = fs.readFileSync(fileURLToPath(new URL('../../pages/access-unavailable.astro', import.meta.url)), 'utf8');

/** A request whose page (or session lookup) fails; `rendered` are the pages the middleware showed instead. */
async function visit(pathname: string, options: { method?: string; failure?: AccessProviderFailure; renders?: boolean; origin?: string } = {}) {
  const url = new URL(`${options.origin ?? ORIGIN}${pathname}`);
  const rendered: Request[] = [];
  const locals = { versionId: 'main' } as App.Locals;
  const next = async (payload?: Request) => {
    if (!payload) throw options.failure ?? AccessProviderFailure.unavailable();
    rendered.push(payload);
    if (options.renders === false) throw new Error('synthetic render failure');
    return new Response('<h1>Try again in a moment</h1>', { status: locals.accessUnavailable!.status, headers: { 'Content-Type': 'text/html' } });
  };
  const request = new Request(url, { method: options.method ?? 'GET', headers: { origin: url.origin } });
  const response = await onRequest({ url, request, cookies: { get: () => undefined }, locals, redirect: (to: string) => new Response(null, { status: 302, headers: { location: to } }) } as never, next as never) as Response;
  return { response, rendered, locals };
}

beforeEach(() => {
  vi.stubEnv('SERVICE_ROLE', 'portal');
  vi.stubEnv('DEPLOY_QUEUE', 'cloud_tasks');
  vi.stubEnv('PORTAL_PUBLIC_URL', ORIGIN);
  auth.lookup.mockReset().mockResolvedValue({ userId: 'u1', email: 'ada@example.test', orgId: 'acme', emailVerified: true });
});
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe('the page for an access provider that cannot answer', () => {
  it('is shown once in place of the page, with its status and a way to ask again', async () => {
    const { response, rendered, locals } = await visit('/app/sites/shop?tab=1');
    expect(response.status).toBe(503);
    expect(rendered.map(request => [request.method, new URL(request.url).pathname])).toEqual([['GET', ACCESS_UNAVAILABLE_PAGE]]);
    expect(locals.accessUnavailable).toMatchObject({ status: 503, retry: '/app/sites/shop?tab=1' });
    expect(response.headers.get('x-frame-options')).toBe('DENY');
    expect(response.headers.get('location')).toBeNull();
  });

  it('is shown when the session lookup is what failed, without asking again', async () => {
    auth.lookup.mockRejectedValue(AccessProviderFailure.unavailable());
    const { response, rendered } = await visit('/app');
    expect(response.status).toBe(503);
    expect(rendered).toHaveLength(1);
    expect(auth.lookup).toHaveBeenCalledTimes(1);
  });

  it('opens the portal after a change, and never another site', async () => {
    expect((await visit('/app/settings', { method: 'POST' })).locals.accessUnavailable?.retry).toBe('/app');
    expect((await visit('//elsewhere.example.test/x')).locals.accessUnavailable?.retry).toBe('/elsewhere.example.test/x');
  });

  it('gives way to plain text, with the same status and headers, when it cannot be rendered', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { response } = await visit('/app', { renders: false });
    expect(response.status).toBe(503);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('retry-after')).toBe('5');
    expect(await response.text()).toContain('Try again in a moment');
  });

  it('is not shown on API routes, for a sign-in that must be renewed or by the forms service', async () => {
    const api = await visit('/api/sites/shop');
    expect(api.rendered).toEqual([]);
    expect(await api.response.json()).toMatchObject({ code: 'access_provider_unavailable' });
    const signIn = await visit('/app', { failure: AccessProviderFailure.signInRequired() });
    expect(signIn.rendered).toEqual([]);
    expect(signIn.response.headers.get('location')).toBe('/login?error=access_sign_in_required&next=%2Fapp');
    vi.stubEnv('SERVICE_ROLE', 'forms');
    expect((await visit('/api/readyz')).rendered).toEqual([]);
  });

  it('is not shown on an isolated preview host, which has no sign-in', async () => {
    vi.stubEnv('PREVIEW_ORIGIN_TEMPLATE', 'https://{scope}.previews.example.net');
    const { response, rendered } = await visit('/preview/ticket/home', { origin: 'https://abc.previews.example.net' });
    expect(rendered).toEqual([]);
    expect(response.status).toBe(503);
    expect(response.headers.get('content-type')).toContain('text/plain');
  });

  it('uses the public layout, needs nobody’s access and does nothing by itself', () => {
    expect(page).toContain('<MarketingLayout');
    expect([...page.matchAll(/from '([^']+)'/g)].map(match => match[1])).toEqual(['../layouts/MarketingLayout.astro', '../lib/access-provider/errors', '../i18n/core-page']);
    expect(page).toContain("if (!failure) return Astro.redirect('/app');");
    expect(page).toContain("href={failure.retry}>{t('core.common.try_again')}</a>");
    expect(page).toContain('<form method="POST" action="/api/auth/logout">');
    expect(page).not.toMatch(/<script|http-equiv|client:/);
  });
});
