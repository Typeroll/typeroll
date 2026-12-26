// Organization AI settings routes and gating.
//   Portal: /api/orgs/ai, /api/orgs/ai/key, /api/orgs/ai/site-access, /api/orgs/ai/review,
//           /api/orgs/ai/models
//   API:    /api/v1/organization/ai, .../key, .../site-access, .../review, .../models
//   Chat:   /api/sites/{siteId}/chat/conversations answers 403 ai_not_enabled without access
// MCP and the public API never depend on the setting.
//
// The cookie-less dev session is `dev-user` in organization `default`.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { APIRoute } from 'astro';
import { MAIN_VERSION_ID, paths } from '@typeroll/shared';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';

const ORG = 'default';
const OWNER_ORG = 'owner-org';
const SITE = 'mysite';
const OTHER_SITE = 'second';
const SHARED_SITE = 'shared-in';
const FAKE_KEY = 'sk-ant-api03-FAKE-route-test-key-0000LAST';
const origin = 'https://portal.test';
const cookies = { get: () => undefined, set: () => {}, delete: () => {} } as never;

async function store() { return (await import('../../lib/datastore')).getStore(); }

function anthropic(status = 200) {
  const mock = vi.fn(async () => new Response('{}', { status }));
  vi.stubGlobal('fetch', mock);
  return mock;
}

async function call(route: APIRoute, method: string, path: string, init: { body?: unknown; token?: string; headers?: Record<string, string>; params?: Record<string, string> } = {}) {
  const request = new Request(`${origin}${path}`, {
    method,
    headers: {
      ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(init.token ? { authorization: `Bearer ${init.token}` } : {}),
      ...(init.headers ?? {}),
    },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  const response = await route({ request, cookies, params: init.params ?? {}, locals: {} } as never) as Response;
  const text = await response.text();
  return { status: response.status, text, json: (text ? JSON.parse(text) : {}) as any, headers: response.headers };
}

async function setRole(role: string, enforced = false) {
  const s = await store();
  await s.setDoc(paths.org(ORG), { name: 'Default', roles_enforced: enforced });
  await s.setDoc(`${paths.members(ORG)}/dev-user`, { role });
}

beforeEach(async () => {
  makeTmpFixtures();
  await resetDatastore();
  vi.stubEnv('INTEGRATIONS_SECRET_KEY', 'synthetic-encryption-key-for-tests-only-32chars');
  vi.stubEnv('PORTAL_PUBLIC_URL', origin);
  vi.stubEnv('ANTHROPIC_BASE_URL', '');
  const s = await store();
  for (const [org, site] of [[ORG, SITE], [ORG, OTHER_SITE], [OWNER_ORG, SHARED_SITE]]) {
    await s.setDoc(paths.site(org, site), { name: site, created_at: '2026-01-01' });
    await s.setDoc(paths.version(org, site, MAIN_VERSION_ID), { name: 'Main', kind: 'main', created_at: '2026-01-01' });
  }
  await setRole('owner');
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

async function portalRoutes() {
  return {
    index: await import('../../pages/api/orgs/ai/index'),
    key: await import('../../pages/api/orgs/ai/key'),
    access: await import('../../pages/api/orgs/ai/site-access'),
    review: await import('../../pages/api/orgs/ai/review'),
    models: await import('../../pages/api/orgs/ai/models'),
  };
}

describe('portal organization AI routes', () => {
  it('lets an owner add, scope and remove the key without ever returning it', async () => {
    const { index, key, access } = await portalRoutes();
    const verify = anthropic(200);
    const put = await call(key.PUT, 'PUT', '/api/orgs/ai/key', { body: { api_key: FAKE_KEY } });
    expect(put.status).toBe(200);
    expect(put.headers.get('cache-control')).toBe('no-store');
    expect(verify).toHaveBeenCalledTimes(1);
    expect(put.json).toMatchObject({ configured: true, key: { last4: 'LAST', set_by: 'dev-user' }, site_access: { mode: 'selected', site_ids: [] } });
    expect(put.text).not.toContain(FAKE_KEY);

    const scoped = await call(access.PUT, 'PUT', '/api/orgs/ai/site-access', { body: { mode: 'selected', site_ids: [SITE] } });
    expect(scoped.status).toBe(200);
    expect(scoped.json.sites).toEqual(expect.arrayContaining([
      { id: SITE, name: SITE, ai_enabled: true }, { id: OTHER_SITE, name: OTHER_SITE, ai_enabled: false },
    ]));
    // Only the organization's own Sites, never a shared-in one.
    expect(scoped.json.sites.map((site: { id: string }) => site.id)).not.toContain(SHARED_SITE);

    const read = await call(index.GET, 'GET', '/api/orgs/ai');
    expect(read.status).toBe(200);
    expect(read.text).not.toContain(FAKE_KEY);
    expect(read.text).not.toContain('v1.');

    const removed = await call(key.DELETE, 'DELETE', '/api/orgs/ai/key');
    expect(removed.json).toMatchObject({ configured: false, key: null });
  });

  it('lets an owner switch the second check off and on, and only with a key', async () => {
    const { index, key, review } = await portalRoutes();
    const early = await call(review.PUT, 'PUT', '/api/orgs/ai/review', { body: { review_changes: false } });
    expect(early.status).toBe(409);
    expect(early.json.code).toBe('ai_key_required');
    anthropic(200);
    expect((await call(key.PUT, 'PUT', '/api/orgs/ai/key', { body: { api_key: FAKE_KEY } })).json.review_changes).toBe(true);

    const off = await call(review.PUT, 'PUT', '/api/orgs/ai/review', { body: { review_changes: false } });
    expect(off.status).toBe(200);
    expect(off.headers.get('cache-control')).toBe('no-store');
    expect(off.json.review_changes).toBe(false);
    expect(off.text).not.toContain(FAKE_KEY);
    expect((await call(index.GET, 'GET', '/api/orgs/ai')).json.review_changes).toBe(false);
    expect((await store().then((s) => s.getDoc<{ review_changes?: boolean }>(paths.organizationAiSettings(ORG))))!.review_changes).toBe(false);

    for (const body of [{ review_changes: 'false' }, {}, { review_changes: true, mode: 'all' }]) {
      const bad = await call(review.PUT, 'PUT', '/api/orgs/ai/review', { body });
      expect(bad.status).toBe(400);
      expect(bad.json.code).toBe('invalid_review_changes');
    }
    expect((await call(index.GET, 'GET', '/api/orgs/ai')).json.review_changes).toBe(false);
    expect((await call(review.PUT, 'PUT', '/api/orgs/ai/review', { body: { review_changes: true } })).json.review_changes).toBe(true);
  });

  it('lets an owner choose the model families, and only with a key', async () => {
    const { index, key, models } = await portalRoutes();
    const path = '/api/orgs/ai/models';
    const early = await call(models.PUT, 'PUT', path, { body: { assistant: 'claude-opus' } });
    expect(early.status).toBe(409);
    expect(early.json.code).toBe('ai_key_required');
    anthropic(200);
    const first = await call(key.PUT, 'PUT', '/api/orgs/ai/key', { body: { api_key: FAKE_KEY } });
    expect(first.json.models).toMatchObject({ assistant: { family: 'claude-sonnet' }, review: { family: 'claude-haiku' } });
    expect(first.json.models.families.map((family: { id: string }) => family.id)).toEqual(expect.arrayContaining(['claude-opus', 'claude-sonnet', 'claude-haiku', 'gpt-sol']));

    const set = await call(models.PUT, 'PUT', path, { body: { assistant: 'claude-opus' } });
    expect(set.status).toBe(200);
    expect(set.headers.get('cache-control')).toBe('no-store');
    expect(set.json.models).toMatchObject({ assistant: { family: 'claude-opus' }, review: { family: 'claude-haiku' } });
    expect(set.json.models.assistant.model).toBe(set.json.models.families.find((family: { id: string }) => family.id === 'claude-opus').model);
    expect(set.text).not.toContain(FAKE_KEY);
    expect((await call(models.PUT, 'PUT', path, { body: { review: 'claude-sonnet' } })).json.models).toMatchObject({ assistant: { family: 'claude-opus' }, review: { family: 'claude-sonnet' } });

    for (const body of [{}, { assistant: 'gpt' }, { assistant: 'claude-opus', review: 'x' }, { assistant: 'claude-haiku', version: '5' }, { review: true }]) {
      const bad = await call(models.PUT, 'PUT', path, { body });
      expect(bad.status).toBe(400);
      expect(bad.json.code).toBe('invalid_model_family');
    }
    expect((await call(index.GET, 'GET', '/api/orgs/ai')).json.models).toMatchObject({ assistant: { family: 'claude-opus' }, review: { family: 'claude-sonnet' } });
    expect(await (await store()).getDoc(paths.organizationAiSettings(ORG))).toMatchObject({ assistant_model_family: 'claude-opus', review_model_family: 'claude-sonnet' });
  });

  it('reports a rejected key without echoing it', async () => {
    const { key } = await portalRoutes();
    anthropic(401);
    const put = await call(key.PUT, 'PUT', '/api/orgs/ai/key', { body: { api_key: FAKE_KEY } });
    expect(put.status).toBe(422);
    expect(put.json.code).toBe('ai_key_rejected');
    expect(put.text).not.toContain(FAKE_KEY);
  });

  it('lets an admin manage the key', async () => {
    await setRole('admin', true);
    const { index } = await portalRoutes();
    expect((await call(index.GET, 'GET', '/api/orgs/ai')).status).toBe(200);
  });

  it.each([['editor', false], ['editor', true], ['missing', false]])('refuses %s (roles enforced: %s)', async (role, enforced) => {
    if (role === 'missing') {
      await (await store()).deleteDoc(`${paths.members(ORG)}/dev-user`);
    } else await setRole(role, enforced);
    const verify = anthropic(200);
    const { index, key, access, review, models } = await portalRoutes();
    expect((await call(models.PUT, 'PUT', '/api/orgs/ai/models', { body: { assistant: 'claude-opus' } })).status).toBe(403);
    expect((await call(review.PUT, 'PUT', '/api/orgs/ai/review', { body: { review_changes: false } })).status).toBe(403);
    expect((await call(index.GET, 'GET', '/api/orgs/ai')).status).toBe(403);
    expect((await call(key.PUT, 'PUT', '/api/orgs/ai/key', { body: { api_key: FAKE_KEY } })).status).toBe(403);
    expect((await call(key.DELETE, 'DELETE', '/api/orgs/ai/key')).status).toBe(403);
    expect((await call(access.PUT, 'PUT', '/api/orgs/ai/site-access', { body: { mode: 'all' } })).status).toBe(403);
    expect(verify).not.toHaveBeenCalled();
  });
});

describe('public API organization AI routes', () => {
  async function apiRoutes() {
    return {
      index: await import('../../pages/api/v1/organization/ai/index'),
      key: await import('../../pages/api/v1/organization/ai/key'),
      access: await import('../../pages/api/v1/organization/ai/site-access'),
      review: await import('../../pages/api/v1/organization/ai/review'),
      models: await import('../../pages/api/v1/organization/ai/models'),
    };
  }
  async function token(orgId: string, siteId: string | null) {
    const { createApiKey } = await import('../../lib/api-keys');
    return (await createApiKey({ orgId, siteId, name: 'seed', createdBy: 'seed@example.test' })).token;
  }

  it('lets an organization key read, set and scope the key, auditing without the key', async () => {
    const { index, key, access } = await apiRoutes();
    const orgKey = await token(ORG, null);
    anthropic(200);
    const put = await call(key.PUT, 'PUT', '/api/v1/organization/ai/key', { token: orgKey, body: { api_key: FAKE_KEY } });
    expect(put.status).toBe(200);
    expect(put.json.key.set_by).toMatch(/^api-key:[a-f0-9]{12}$/);
    expect(put.text).not.toContain(FAKE_KEY);
    const scoped = await call(access.PUT, 'PUT', '/api/v1/organization/ai/site-access', { token: orgKey, body: { mode: 'all' } });
    expect(scoped.json.site_access).toEqual({ mode: 'all', site_ids: [] });
    const read = await call(index.GET, 'GET', '/api/v1/organization/ai', { token: orgKey });
    expect(read.status).toBe(200);
    expect(read.headers.get('cache-control')).toBe('no-store');
    expect(read.json.sites.every((site: { ai_enabled: boolean }) => site.ai_enabled)).toBe(true);
    expect(read.text).not.toContain(FAKE_KEY);

    // Give the fire-and-forget audit writes a moment, then check them.
    await new Promise((resolve) => setTimeout(resolve, 50));
    const audit = JSON.stringify(await (await store()).listDocs(paths.apiAudit(ORG, '')).catch(() => []));
    expect(audit).not.toContain(FAKE_KEY);
    expect((await call(key.DELETE, 'DELETE', '/api/v1/organization/ai/key', { token: orgKey })).json.configured).toBe(false);
  });

  it('lets an organization key switch the second check, and refuses it without a key', async () => {
    const { index, key, review } = await apiRoutes();
    const orgKey = await token(ORG, null);
    const path = '/api/v1/organization/ai/review';
    const early = await call(review.PUT, 'PUT', path, { token: orgKey, body: { review_changes: false } });
    expect(early.status).toBe(409);
    expect(early.json.code).toBe('ai_key_required');
    anthropic(200);
    await call(key.PUT, 'PUT', '/api/v1/organization/ai/key', { token: orgKey, body: { api_key: FAKE_KEY } });
    expect((await call(index.GET, 'GET', '/api/v1/organization/ai', { token: orgKey })).json.review_changes).toBe(true);
    const off = await call(review.PUT, 'PUT', path, { token: orgKey, body: { review_changes: false } });
    expect(off.status).toBe(200);
    expect(off.headers.get('cache-control')).toBe('no-store');
    expect(off.json.review_changes).toBe(false);
    const bad = await call(review.PUT, 'PUT', path, { token: orgKey, body: { review_changes: 0 } });
    expect(bad.status).toBe(400);
    expect(bad.json.code).toBe('invalid_review_changes');
    expect((await call(review.PUT, 'PUT', path, { token: orgKey, body: { review_changes: true } })).json.review_changes).toBe(true);
    // A site-scoped key and another organization's key never reach this one.
    expect((await call(review.PUT, 'PUT', path, { token: await token(ORG, SITE), body: { review_changes: false } })).status).toBe(403);
    expect((await call(review.PUT, 'PUT', path, { token: await token(OWNER_ORG, null), body: { review_changes: false } })).status).toBe(409);
    expect((await call(index.GET, 'GET', '/api/v1/organization/ai', { token: orgKey })).json.review_changes).toBe(true);
    expect((await call(review.PUT, 'PUT', path, { body: { review_changes: false } })).status).toBe(401);
  });

  it('lets an organization key choose the model families, and refuses it without a key', async () => {
    const { index, key, models } = await apiRoutes();
    const orgKey = await token(ORG, null);
    const path = '/api/v1/organization/ai/models';
    const early = await call(models.PUT, 'PUT', path, { token: orgKey, body: { review: 'claude-sonnet' } });
    expect(early.status).toBe(409);
    expect(early.json.code).toBe('ai_key_required');
    anthropic(200);
    await call(key.PUT, 'PUT', '/api/v1/organization/ai/key', { token: orgKey, body: { api_key: FAKE_KEY } });
    const set = await call(models.PUT, 'PUT', path, { token: orgKey, body: { assistant: 'claude-haiku', review: 'claude-sonnet' } });
    expect(set.status).toBe(200);
    expect(set.headers.get('cache-control')).toBe('no-store');
    expect(set.json.models).toMatchObject({ assistant: { family: 'claude-haiku' }, review: { family: 'claude-sonnet' } });
    const bad = await call(models.PUT, 'PUT', path, { token: orgKey, body: { assistant: 'claude-sonnet-5-5' } });
    expect(bad.status).toBe(400);
    expect(bad.json.code).toBe('invalid_model_family');
    // A site-scoped key and another organization's key never reach this one.
    expect((await call(models.PUT, 'PUT', path, { token: await token(ORG, SITE), body: { assistant: 'claude-opus' } })).status).toBe(403);
    expect((await call(models.PUT, 'PUT', path, { token: await token(OWNER_ORG, null), body: { assistant: 'claude-opus' } })).status).toBe(409);
    expect((await call(models.PUT, 'PUT', path, { body: { assistant: 'claude-opus' } })).status).toBe(401);
    expect((await call(index.GET, 'GET', '/api/v1/organization/ai', { token: orgKey })).json.models).toMatchObject({ assistant: { family: 'claude-haiku' }, review: { family: 'claude-sonnet' } });
  });

  it('refuses site-scoped keys and keeps organizations apart', async () => {
    const { index, key } = await apiRoutes();
    anthropic(200);
    const siteKey = await token(ORG, SITE);
    expect((await call(index.GET, 'GET', '/api/v1/organization/ai', { token: siteKey })).status).toBe(403);
    expect((await call(key.PUT, 'PUT', '/api/v1/organization/ai/key', { token: siteKey, body: { api_key: FAKE_KEY } })).status).toBe(403);

    await call(key.PUT, 'PUT', '/api/v1/organization/ai/key', { token: await token(ORG, null), body: { api_key: FAKE_KEY } });
    const other = await call(index.GET, 'GET', '/api/v1/organization/ai', { token: await token(OWNER_ORG, null) });
    expect(other.json).toMatchObject({ configured: false, key: null });
    expect(other.json.sites.map((site: { id: string }) => site.id)).toEqual([SHARED_SITE]);
  });

  it('requires a personal connection to select an organization where the person is owner or admin', async () => {
    const { createPersonalConnection } = await import('../../lib/api-keys');
    const { index } = await apiRoutes();
    const s = await store();
    await s.setDoc(paths.org(ORG), { name: 'Default', roles_enforced: true });
    await s.setDoc(`${paths.members(ORG)}/person`, { role: 'editor' });
    const personal = (await createPersonalConnection('person', 'Connector')).token;
    const headers = { 'Typeroll-Organization': ORG };
    expect((await call(index.GET, 'GET', '/api/v1/organization/ai', { token: personal, headers })).status).toBe(403);
    await s.setDoc(`${paths.members(ORG)}/person`, { role: 'owner' });
    expect((await call(index.GET, 'GET', '/api/v1/organization/ai', { token: personal, headers })).status).toBe(200);
  });
});

describe('AI chat gating', () => {
  const stored = async (orgId: string, siteId: string) => (await store()).listDocs<{ id: string; user_id: string }>(paths.chatConversations(orgId, siteId, MAIN_VERSION_ID));
  async function chat(siteId: string) {
    const route = await import('../../pages/api/sites/[siteId]/chat/conversations/index');
    return call(route.POST, 'POST', `/api/sites/${siteId}/chat/conversations`, { body: {}, params: { siteId } });
  }
  async function enable(orgId: string, access: { mode: string; site_ids?: string[] }) {
    const { setAiKey, setAiSiteAccess } = await import('../../lib/ai/organization-ai');
    await setAiKey(orgId, { userId: 'owner' }, FAKE_KEY, (async () => new Response('{}', { status: 200 })) as never);
    await setAiSiteAccess(orgId, { userId: 'owner' }, access);
  }
  // Creating a conversation only writes its record; the object is not called.
  async function runtime() {
    const unused = async () => { throw new Error('The conversation object is not expected to be called.'); };
    (await import('../../lib/chat/runtime')).setChatRuntime(() => ({
      conversation: () => ({ send: unused, snapshot: unused, stop: unused, events: unused, destroy: unused }),
    }));
  }
  afterEach(async () => { (await import('../../lib/chat/runtime')).setChatRuntime(null); });

  it('answers 403 ai_not_enabled and stores nothing without access', async () => {
    await runtime();
    const { AI_NOT_ENABLED_MESSAGE } = await import('../../lib/ai/organization-ai');
    const res = await chat(SITE);
    expect(res.status).toBe(403);
    expect(res.json.code).toBe('ai_not_enabled');
    expect(res.json.error).toBe(AI_NOT_ENABLED_MESSAGE);
    expect(res.json.error).toContain('Organization settings → AI assistant');
    expect(await stored(ORG, SITE)).toEqual([]);
  });

  it('creates and stores a conversation with access', async () => {
    await runtime();
    await enable(ORG, { mode: 'selected', site_ids: [SITE] });
    const res = await chat(SITE);
    expect(res.status).toBe(201);
    expect(res.json.conversation).toMatchObject({ status: 'idle', title: '' });
    expect(await stored(ORG, SITE)).toEqual([expect.objectContaining({ id: res.json.conversation.id, user_id: 'dev-user' })]);
  });

  it('answers 503 assistant_unavailable and stores nothing on a server without a conversation runtime', async () => {
    await enable(ORG, { mode: 'all' });
    const res = await chat(SITE);
    expect(res.status).toBe(503);
    expect(res.json.code).toBe('assistant_unavailable');
    expect(await stored(ORG, SITE)).toEqual([]);
  });

  it('allows only the selected Site, and an editor there', async () => {
    await runtime();
    await enable(ORG, { mode: 'selected', site_ids: [SITE] });
    await setRole('editor', true);
    expect((await chat(SITE)).status).toBe(201);
    expect((await chat(OTHER_SITE)).json.code).toBe('ai_not_enabled');
    expect(await stored(ORG, OTHER_SITE)).toEqual([]);
  });

  it('never gives read-only viewers the chat', async () => {
    await runtime();
    await enable(ORG, { mode: 'all' });
    await (await store()).setDoc(paths.org(ORG), { name: 'Default', roles_enforced: true });
    await (await store()).deleteDoc(`${paths.members(ORG)}/dev-user`);
    expect((await chat(SITE)).status).toBe(403);
    expect(await stored(ORG, SITE)).toEqual([]);
    const { canUseAiChat } = await import('../../lib/ai/organization-ai');
    expect(await canUseAiChat({ orgId: ORG, siteId: SITE }, 'read')).toBe(false);
    expect(await canUseAiChat({ orgId: ORG, siteId: SITE }, 'write')).toBe(true);
  });

  it('uses the OWNER organization’s key and allowlist on a shared-in Site', async () => {
    await runtime();
    const s = await store();
    const share = { site_id: SHARED_SITE, owner_org_id: OWNER_ORG, shared_with_org_id: ORG, permission: 'write', created_at: Date.now(), created_by: 'seed' };
    await s.setDoc(paths.share(OWNER_ORG, SHARED_SITE, 'share-1'), share);
    await s.setDoc(paths.sharesWithOrgEntry(ORG, 'share-1'), share);
    // The recipient's own key, even for all of its Sites, does not apply.
    await enable(ORG, { mode: 'all' });
    expect((await chat(SHARED_SITE)).json.code).toBe('ai_not_enabled');
    await enable(OWNER_ORG, { mode: 'selected', site_ids: [SHARED_SITE] });
    expect((await chat(SHARED_SITE)).status).toBe(201);
    // The record belongs to the Site, so it lives with the owner organization.
    expect(await stored(OWNER_ORG, SHARED_SITE)).toHaveLength(1);
  });
});

describe('MCP and the API without AI access', () => {
  it('an editor’s personal connection still writes through the API', async () => {
    const { createPersonalConnection } = await import('../../lib/api-keys');
    const { isAiEnabledForSite } = await import('../../lib/ai/organization-ai');
    const s = await store();
    await s.setDoc(paths.org(ORG), { name: 'Default', roles_enforced: true });
    await s.setDoc(`${paths.members(ORG)}/person`, { role: 'editor' });
    const personal = (await createPersonalConnection('person', 'Connector')).token;
    expect(await isAiEnabledForSite({ orgId: ORG, siteId: SITE })).toBe(false);
    const pages = await import('../../pages/api/v1/sites/[siteId]/pages/index');
    const created = await call(pages.POST, 'POST', `/api/v1/sites/${SITE}/pages`, {
      token: personal, headers: { 'Typeroll-Organization': ORG }, params: { siteId: SITE },
      body: { title: 'Written by my own agent', body_html: '<p>Hello</p>' },
    });
    expect(created.status).toBe(201);
    expect(created.json.page.title).toBe('Written by my own agent');
  });

  it('an organization key writes through the hosted MCP endpoint', async () => {
    const { createApiKey } = await import('../../lib/api-keys');
    const token = (await createApiKey({ orgId: ORG, siteId: null, name: 'agent', createdBy: 'seed' })).token;
    const pages = await import('../../pages/api/v1/sites/[siteId]/pages/index');
    // The hosted MCP server calls the public API over HTTP; serve it in-process.
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const request = new Request(input as string, init);
      const match = new URL(request.url).pathname.match(/^\/api\/v1\/sites\/([^/]+)\/pages$/);
      if (!match || request.method !== 'POST') return new Response('{"error":"unexpected"}', { status: 404 });
      return pages.POST({ request, params: { siteId: match[1] }, cookies, locals: {} } as never) as Promise<Response>;
    }));
    const { POST: hosted } = await import('../../pages/api/mcp/index');
    const response = await hosted({ request: new Request(`${origin}/api/mcp?tools=full`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'create_page', arguments: { site_id: SITE, title: 'MCP page', body_html: '<p>Hi</p>' } } }),
    }) } as never) as Response;
    const body = await response.json();
    expect(body.result.isError).toBeFalsy();
    const { vstore } = await import('../../lib/version-store');
    expect((await vstore.pages(ORG, SITE, MAIN_VERSION_ID)).map((page) => page.title)).toContain('MCP page');
  });
});
