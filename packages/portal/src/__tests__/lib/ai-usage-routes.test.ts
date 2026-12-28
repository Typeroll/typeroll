// Who may read what the Organization's AI keys have cost.
//   Portal: GET /api/orgs/ai/usage                 owners and admins
//   API:    GET /api/v1/organization/ai/usage      organization key, or a personal connection of an owner or admin
//   Page:   /app/settings/ai-assistant/usage       the same guard as the AI assistant settings
//
// The cookie-less dev session is `dev-user` in organization `default`.

import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { APIRoute } from 'astro';
import { paths } from '@typeroll/shared';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';

const ORG = 'default';
const OTHER_ORG = 'other-org';
const SITE = 'mysite';
const FAKE_KEY = 'sk-ant-api03-FAKE-usage-route-key-0000LAST';
const origin = 'https://portal.test';
const cookies = { get: () => undefined, set: () => {}, delete: () => {} } as never;

async function store() { return (await import('../../lib/datastore')).getStore(); }

async function call(route: APIRoute, path: string, init: { token?: string; headers?: Record<string, string> } = {}) {
  const request = new Request(`${origin}${path}`, { headers: { ...(init.token ? { authorization: `Bearer ${init.token}` } : {}), ...(init.headers ?? {}) } });
  const response = await route({ request, url: new URL(request.url), cookies, params: {}, locals: {} } as never) as Response;
  const text = await response.text();
  return { status: response.status, text, json: (text ? JSON.parse(text) : {}) as any, headers: response.headers };
}

async function setRole(role: string, enforced = false) {
  const s = await store();
  await s.setDoc(paths.org(ORG), { name: 'Default', roles_enforced: enforced });
  await s.setDoc(`${paths.members(ORG)}/dev-user`, { role });
}

async function token(orgId: string, siteId: string | null) {
  const { createApiKey } = await import('../../lib/api-keys');
  return (await createApiKey({ orgId, siteId, name: 'seed', createdBy: 'seed@example.test' })).token;
}

beforeEach(async () => {
  makeTmpFixtures();
  await resetDatastore();
  vi.stubEnv('INTEGRATIONS_SECRET_KEY', 'synthetic-encryption-key-for-tests-only-32chars');
  vi.stubEnv('PORTAL_PUBLIC_URL', origin);
  vi.stubEnv('ANTHROPIC_BASE_URL', '');
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-03-15T09:00:00Z'));
  const s = await store();
  await s.setDoc(paths.site(ORG, SITE), { name: 'My Site', created_at: '2026-01-01' });
  await setRole('owner');
  const { setAiKey } = await import('../../lib/ai/organization-ai');
  await setAiKey(ORG, { userId: 'owner' }, FAKE_KEY, (async () => new Response('{}', { status: 200 })) as never);
  const { recordAiUsage } = await import('../../lib/ai/usage-ledger');
  const { ASSISTANT_MODEL } = await import('../../lib/ai/models');
  const use = { orgId: ORG, siteId: SITE, provider: 'anthropic', model: ASSISTANT_MODEL, purpose: 'assistant' as const, output_tokens: 10 };
  await recordAiUsage({ ...use, input_tokens: 2000, at: new Date('2026-02-10T10:00:00Z') });
  await recordAiUsage({ ...use, input_tokens: 500, at: new Date('2026-03-14T10:00:00Z') });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('GET /api/orgs/ai/usage', () => {
  it('gives an owner the last 30 days by default, a month when asked, and never caches or shows the key', async () => {
    const { GET } = await import('../../pages/api/orgs/ai/usage');
    const recent = await call(GET, '/api/orgs/ai/usage');
    expect(recent.status).toBe(200);
    expect(recent.headers.get('cache-control')).toBe('no-store');
    expect(recent.json.period).toEqual({ id: '30d', kind: 'last_30_days', label: 'Last 30 days', from: '2026-02-14', to: '2026-03-15' });
    expect(recent.json.total).toMatchObject({ requests: 1, input_tokens: 500 });
    expect(recent.json.sites).toEqual([expect.objectContaining({ site_id: SITE, site_name: 'My Site', deleted: false, requests: 1 })]);
    expect(recent.json.keys).toEqual([expect.objectContaining({ provider: 'anthropic', last4: 'LAST', current: true })]);
    expect(recent.json.periods.map((period: { id: string }) => period.id)).toEqual(['30d', '2026-03', '2026-02']);
    expect(recent.json).toMatchObject({ currency: 'USD', estimate: true, recorded_since: '2026-02-10' });
    expect(recent.text).not.toContain(FAKE_KEY);
    expect(recent.text).not.toContain('encrypted');

    const month = await call(GET, '/api/orgs/ai/usage?period=2026-02');
    expect(month.json.period).toMatchObject({ id: '2026-02', kind: 'month', from: '2026-02-01', to: '2026-02-28' });
    expect(month.json.total).toMatchObject({ requests: 1, input_tokens: 2000 });
    expect((await call(GET, '/api/orgs/ai/usage?period=30d')).json.total).toEqual(recent.json.total);
  });

  it('refuses a period that is neither', async () => {
    const { GET } = await import('../../pages/api/orgs/ai/usage');
    const bad = await call(GET, '/api/orgs/ai/usage?period=2026-13');
    expect(bad.status).toBe(400);
    expect(bad.json.code).toBe('invalid_period');
  });

  it('lets an admin read it', async () => {
    await setRole('admin', true);
    const { GET } = await import('../../pages/api/orgs/ai/usage');
    expect((await call(GET, '/api/orgs/ai/usage')).status).toBe(200);
  });

  it.each([['editor', false], ['editor', true], ['builder', true], ['missing', false]])('refuses %s (roles enforced: %s)', async (role, enforced) => {
    if (role === 'missing') await (await store()).deleteDoc(`${paths.members(ORG)}/dev-user`);
    else await setRole(role, enforced);
    const { GET } = await import('../../pages/api/orgs/ai/usage');
    const refused = await call(GET, '/api/orgs/ai/usage');
    expect(refused.status).toBe(403);
    expect(refused.text).not.toContain('cost_usd');
  });
});

describe('GET /api/v1/organization/ai/usage', () => {
  it('gives an organization key its own Organization\'s usage only', async () => {
    const { GET } = await import('../../pages/api/v1/organization/ai/usage');
    const own = await call(GET, '/api/v1/organization/ai/usage?period=2026-02', { token: await token(ORG, null) });
    expect(own.status).toBe(200);
    expect(own.headers.get('cache-control')).toBe('no-store');
    expect(own.json.total).toMatchObject({ requests: 1, input_tokens: 2000 });
    expect(own.json.sites[0]).toMatchObject({ site_id: SITE, keys: [expect.objectContaining({ last4: 'LAST' })] });
    expect(own.text).not.toContain(FAKE_KEY);

    const other = await call(GET, '/api/v1/organization/ai/usage?period=2026-02', { token: await token(OTHER_ORG, null) });
    expect(other.status).toBe(200);
    expect(other.json).toMatchObject({ total: { requests: 0 }, sites: [], recorded_since: null });

    const bad = await call(GET, '/api/v1/organization/ai/usage?period=last-week', { token: await token(ORG, null) });
    expect(bad.status).toBe(400);
    expect(bad.json.code).toBe('invalid_period');
  });

  it('refuses a key bound to one Site, and a request without a key', async () => {
    const { GET } = await import('../../pages/api/v1/organization/ai/usage');
    expect((await call(GET, '/api/v1/organization/ai/usage', { token: await token(ORG, SITE) })).status).toBe(403);
    expect((await call(GET, '/api/v1/organization/ai/usage')).status).toBe(401);
  });

  it('gives a personal connection the usage only where the person is an owner or admin', async () => {
    const { createPersonalConnection } = await import('../../lib/api-keys');
    const { GET } = await import('../../pages/api/v1/organization/ai/usage');
    const s = await store();
    await s.setDoc(paths.org(ORG), { name: 'Default', roles_enforced: true });
    await s.setDoc(`${paths.members(ORG)}/person`, { role: 'editor' });
    const personal = (await createPersonalConnection('person', 'Connector')).token;
    const headers = { 'Typeroll-Organization': ORG };
    expect((await call(GET, '/api/v1/organization/ai/usage', { token: personal, headers })).status).toBe(403);
    await s.setDoc(`${paths.members(ORG)}/person`, { role: 'admin' });
    expect((await call(GET, '/api/v1/organization/ai/usage', { token: personal, headers })).status).toBe(200);
  });
});

describe('the usage page', () => {
  const read = (relative: string) => fs.readFileSync(fileURLToPath(new URL(relative, import.meta.url)), 'utf8');

  it('is guarded like the AI assistant settings and linked from them', () => {
    const page = read('../../pages/app/settings/ai-assistant/usage.astro');
    const guard = page.indexOf('requireOrganizationOwnerOrAdmin(Astro.cookies, AI_SETTINGS_REFUSAL)');
    expect(guard).toBeGreaterThan(0);
    expect(page.indexOf('if (!guard.ok) return guard.response;')).toBeGreaterThan(guard);
    // Nothing is read before the guard has let the person in.
    expect(page.indexOf('aiUsageReport(guard.value.orgId')).toBeGreaterThan(page.indexOf('if (!guard.ok) return guard.response;'));
    expect(page).toContain("Astro.response.headers.set('Cache-Control', 'no-store')");
    // Rendered on the server: the report is not hydrated into the page.
    expect(page).not.toMatch(/client:/);
    expect(read('../../pages/app/settings/ai-assistant.astro')).toContain('href={AI_USAGE_PATH}');
  });

  it('has the address the settings link to', async () => {
    const { AI_USAGE_PATH } = await import('../../lib/ai/usage-ledger');
    expect(AI_USAGE_PATH).toBe('/app/settings/ai-assistant/usage');
    expect(fs.existsSync(fileURLToPath(new URL(`../../pages${AI_USAGE_PATH}.astro`, import.meta.url)))).toBe(true);
  });
});
