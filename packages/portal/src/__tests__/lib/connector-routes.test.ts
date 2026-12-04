// Who may see, connect and install tools, over the portal routes and the API.
// The cookie-less dev session is `dev-user` in organization `default`.

import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { APIRoute } from 'astro';
import { MAIN_VERSION_ID, paths } from '@typeroll/shared';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';

const ORG = 'default'; const SITE = 'mysite';
const KEY = 'abcdef0123456789'.repeat(2) + '-us21';
const cookies = { get: () => undefined, set: () => {}, delete: () => {} } as never;
const store = async () => (await import('../../lib/datastore')).getStore();
const tool = { schema: 1, id: 'probe_chat', name: 'Probe chat', group: 'support', connection: [{ key: 'site', label: 'Site', pattern: '^[a-z]{2,9}$' }],
  tag: { consent: 'functional', placement: 'body_end', html: '<script src="https://chat.example.com/{{site}}.js"></script>' } };

async function call(route: APIRoute, method: string, init: { body?: unknown; token?: string; params?: Record<string, string> } = {}) {
  const request = new Request('https://portal.test/x', { method, headers: { ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}), ...(init.token ? { authorization: `Bearer ${init.token}` } : {}) },
    body: init.body === undefined ? undefined : JSON.stringify(init.body) });
  const response = await route({ request, cookies, params: init.params ?? {}, locals: {} } as never) as Response;
  const text = await response.text();
  return { status: response.status, text, json: (text ? JSON.parse(text) : {}) as any };
}
async function role(value: string, enforced = true) {
  await (await store()).setDoc(paths.org(ORG), { name: 'Default', roles_enforced: enforced });
  await (await store()).setDoc(`${paths.members(ORG)}/dev-user`, { role: value });
}
async function token(siteId: string | null, permission?: 'read' | 'write' | 'admin', orgId = ORG) {
  const { createApiKey } = await import('../../lib/api-keys');
  return (await createApiKey({ orgId, siteId, name: 'seed', createdBy: 'seed@example.test', ...(permission ? { permission } : {}) } as never)).token;
}
const portal = async () => ({
  list: await import('../../pages/api/sites/[siteId]/integrations/index'), one: await import('../../pages/api/sites/[siteId]/integrations/[toolId]'),
  install: await import('../../pages/api/orgs/integrations/index'), remove: await import('../../pages/api/orgs/integrations/[toolId]'),
});
const v1 = async () => ({
  list: await import('../../pages/api/v1/sites/[siteId]/integrations/index'), one: await import('../../pages/api/v1/sites/[siteId]/integrations/[toolId]'),
  install: await import('../../pages/api/v1/organization/integrations/index'), remove: await import('../../pages/api/v1/organization/integrations/[toolId]'),
});
const site = { siteId: SITE };

beforeEach(async () => {
  makeTmpFixtures(); await resetDatastore();
  vi.stubEnv('INTEGRATIONS_SECRET_KEY', 'synthetic-encryption-key-for-tests-only-32chars');
  await (await store()).setDoc(paths.site(ORG, SITE), { name: SITE, created_at: '2026-01-01' });
  await (await store()).setDoc(paths.version(ORG, SITE, MAIN_VERSION_ID), { name: 'Main', kind: 'main', created_at: '2026-01-01' });
  await role('owner');
});
afterEach(() => vi.unstubAllEnvs());

it('lets an owner connect, read and disconnect a tool without returning the key', async () => {
  const { list, one } = await portal();
  const params = { ...site, toolId: 'mailchimp' };
  const saved = await call(one.PUT, 'PUT', { params, body: { values: { api_key: KEY } } });
  expect(saved).toMatchObject({ status: 200, json: { integration: { id: 'mailchimp', in_forms: true } } });
  const read = await call(list.GET, 'GET', { params: site });
  expect(read).toMatchObject({ status: 200, json: { enabled: true, can_install: true } });
  expect(saved.text + read.text).not.toContain(KEY);
  expect((await call(one.PUT, 'PUT', { params, body: { values: { api_key: 'wrong' } } })).status).toBe(400);
  expect((await call(one.PUT, 'PUT', { params, body: {} })).status).toBe(400);
  expect((await call(one.PUT, 'PUT', { params: { ...site, toolId: 'nope' }, body: { values: {} } })).status).toBe(404);
  expect((await call(one.DELETE, 'DELETE', { params })).json.integration).toMatchObject({ configured: false, in_forms: false });
});

it('refuses everyone who is not an owner or admin', async () => {
  const { list, one, install, remove } = await portal();
  for (const who of ['editor', 'viewer', 'builder']) {
    await role(who);
    expect((await call(list.GET, 'GET', { params: site })).status, who).toBe(403);
    expect((await call(one.PUT, 'PUT', { params: { ...site, toolId: 'mailchimp' }, body: { values: { api_key: KEY } } })).status, who).toBe(403);
    expect((await call(install.POST, 'POST', { body: { description: tool } })).status, who).toBe(403);
    expect((await call(remove.DELETE, 'DELETE', { params: { toolId: 'probe_chat' } })).status, who).toBe(403);
  }
  // Without enforced roles every member counts as site admin, but not for installing.
  await role('editor', false);
  expect((await call(install.POST, 'POST', { body: { description: tool } })).status).toBe(403);
});

it('installs, lists and removes a tool for the organization', async () => {
  const { list, install, remove } = await portal();
  expect((await call(install.POST, 'POST', { body: { description: { ...tool, id: 'mailchimp' } } })).status).toBe(409);
  expect((await call(install.POST, 'POST', { body: { description: { ...tool, tag: { ...tool.tag, html: '<b>' } } } })).status).toBe(400);
  expect((await call(install.POST, 'POST', { body: { description: tool } })).status).toBe(200);
  expect((await call(list.GET, 'GET', { params: site })).json.integrations.find((t: any) => t.id === 'probe_chat')).toMatchObject({ source: 'organization' });
  expect((await call(remove.DELETE, 'DELETE', { params: { toolId: 'probe_chat' } })).status).toBe(200);
  expect((await call(remove.DELETE, 'DELETE', { params: { toolId: 'probe_chat' } })).status).toBe(404);
});

it('gives the API the same rules: organization keys install, site keys do not', async () => {
  const { list, one, install, remove } = await v1();
  const orgKey = await token(null); const siteKey = await token(SITE); const otherOrg = await token(null, undefined, 'other-org');
  expect(await call(install.POST, 'POST', { token: orgKey, body: { description: tool, dry_run: true } })).toMatchObject({ status: 200, json: { dry_run: true } });
  expect((await call(list.GET, 'GET', { token: orgKey, params: site })).text).not.toContain('probe_chat');
  expect((await call(install.POST, 'POST', { token: siteKey, body: { description: tool } })).status).toBe(403);
  expect((await call(install.POST, 'POST', { body: { description: tool } })).status).toBe(401);
  expect((await call(install.POST, 'POST', { token: orgKey, body: { description: tool } })).status).toBe(200);
  expect((await call(one.PUT, 'PUT', { token: orgKey, params: { ...site, toolId: 'probe_chat' }, body: { values: { site: 'abc' } } })).json).toMatchObject({ integration: { on_site: true }, affects_build: true });
  expect((await call(list.GET, 'GET', { token: otherOrg, params: site })).status).toBeGreaterThanOrEqual(403);
  expect((await call(remove.DELETE, 'DELETE', { token: otherOrg, params: { toolId: 'probe_chat' } })).status).toBe(404);
  expect((await call(remove.DELETE, 'DELETE', { token: orgKey, params: { toolId: 'probe_chat' } })).status).toBe(200);
});
