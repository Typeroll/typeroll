// The built-in assistant's token at the REST API (lib/api-auth.ts): it stands
// for one person on one site of one organization, for as long as one run may
// take, and the person's access as it is now decides every call.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { APIRoute } from 'astro';
import { MAIN_VERSION_ID, paths } from '@typeroll/shared';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { getStore } from '../../lib/datastore';
import { createApiKey, createPersonalConnection } from '../../lib/api-keys';
import { PORTAL_AUTH_PREFIX } from '../../lib/identity/constants';
import { rememberOrganization } from '../../lib/organization-session';
import { writeShare } from '../../lib/shares';
import { encryptSecret } from '../../lib/secret-crypto';
import { setChatRuntime } from '../../lib/chat/runtime';
import { CHAT_TURN_TTL_MS, issueChatTurnToken } from '../../lib/chat/turn-token';
import { GET as listPages, POST as createPage } from '../../pages/api/v1/sites/[siteId]/pages/index';
import { PATCH as patchSettings } from '../../pages/api/v1/sites/[siteId]/settings';
import { PATCH as patchSite } from '../../pages/api/v1/sites/[siteId]/index';
import { POST as createBlockType } from '../../pages/api/v1/sites/[siteId]/block-types/index';
import { GET as organizationAi } from '../../pages/api/v1/organization/ai/index';
import { PUT as organizationAiReview } from '../../pages/api/v1/organization/ai/review';
import { GET as organizationAiUsage } from '../../pages/api/v1/organization/ai/usage';
import { GET as organizationMembers } from '../../pages/api/v1/organization/members';
import { GET as listConversations, POST as createConversation } from '../../pages/api/v1/sites/[siteId]/chat/conversations/index';
import { GET as readConversation, DELETE as deleteConversation } from '../../pages/api/v1/sites/[siteId]/chat/conversations/[conversationId]/index';
import { POST as sendMessage } from '../../pages/api/v1/sites/[siteId]/chat/conversations/[conversationId]/messages';
import { POST as stopConversation } from '../../pages/api/v1/sites/[siteId]/chat/conversations/[conversationId]/stop';
import { GET as conversationEvents } from '../../pages/api/v1/sites/[siteId]/chat/conversations/[conversationId]/events';
import { POST as filmUploads } from '../../pages/api/v1/sites/[siteId]/chat/film-uploads';

const ORG = 'org-one';
const OTHER_ORG = 'org-two';
const SITE = 'bakery';
const SITE_B = 'cafe';
const PERSON = 'anna';
const ORIGIN = 'https://portal.test';

const token = (over: Partial<{ userId: string; orgId: string; siteId: string }> = {}, issuedAt = Date.now()) =>
  issueChatTurnToken({ userId: PERSON, orgId: ORG, siteId: SITE, ...over }, issuedAt);

async function call(route: APIRoute, method: string, path: string, init: { token?: string; org?: string | null; body?: unknown; params?: Record<string, string> } = {}) {
  const site = /^\/api\/v1\/sites\/([^/]+)/.exec(path)?.[1];
  const request = new Request(`${ORIGIN}${path}`, {
    method,
    headers: {
      ...(init.token ? { authorization: `Bearer ${init.token}` } : {}),
      ...(init.org === null ? {} : { 'Typeroll-Organization': init.org ?? ORG }),
      ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}),
    },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  const response = await route({ request, params: { ...(site ? { siteId: site } : {}), ...init.params }, cookies: { get: () => undefined }, locals: {} } as never) as Response;
  const text = await response.text();
  let json: Record<string, unknown> = {};
  try { json = JSON.parse(text); } catch { /* an event stream */ }
  return { status: response.status, json, code: json.code as string | undefined };
}

const pages = (init: Parameters<typeof call>[3] = {}, site = SITE) => call(listPages, 'GET', `/api/v1/sites/${site}/pages`, { token: token(), ...init });
const setRole = (role: string | null, org = ORG) => (role
  ? getStore().setDoc(`${paths.members(org)}/${PERSON}`, { role })
  : getStore().deleteDoc(`${paths.members(org)}/${PERSON}`));

beforeEach(async () => {
  makeTmpFixtures();
  await resetDatastore();
  vi.stubEnv('INTEGRATIONS_SECRET_KEY', 'synthetic-secret-key-used-only-for-tests');
  vi.stubEnv('PORTAL_PUBLIC_URL', ORIGIN);
  const store = getStore();
  for (const org of [ORG, OTHER_ORG]) await store.setDoc(paths.org(org), { name: org, roles_enforced: true });
  for (const [org, site] of [[ORG, SITE], [ORG, SITE_B], [OTHER_ORG, 'elsewhere']] as const) {
    await store.setDoc(paths.site(org, site), { name: site, created_at: '2026-01-01T00:00:00.000Z' });
    await store.setDoc(paths.version(org, site, MAIN_VERSION_ID), { name: 'Main', kind: 'main', created_at: '2026-01-01T00:00:00.000Z' });
  }
  await setRole('admin');
  await rememberOrganization(PERSON, ORG);
});

afterEach(() => { setChatRuntime(null); vi.unstubAllEnvs(); });

describe('the assistant\'s token on its site', () => {
  it('is accepted as the person, with their permission, on the site and organization it was issued for', async () => {
    const read = await pages();
    expect(read.status).toBe(200);
    expect(read.json).toHaveProperty('pages');
    const written = await call(createPage, 'POST', `/api/v1/sites/${SITE}/pages`, { token: token(), body: { title: 'Contact', slug: 'contact' } });
    expect(written.status).toBeLessThan(300);
    expect((await getStore().listDocs(paths.pages(ORG, SITE))).length).toBe(1);
  });

  it('is refused with 401 without the organization, or with another one', async () => {
    expect((await pages({ org: null })).status).toBe(401);
    expect((await pages({ org: OTHER_ORG })).status).toBe(401);
    expect((await pages({ org: '' })).status).toBe(401);
    // Also when the person belongs to that other organization.
    await setRole('admin', OTHER_ORG);
    await rememberOrganization(PERSON, OTHER_ORG);
    expect((await pages({ org: OTHER_ORG })).status).toBe(401);
  });

  it('is refused with 401 on another site, also one of the same organization the person may use', async () => {
    expect((await pages({}, SITE_B)).status).toBe(401);
    expect((await pages({ token: token({ siteId: SITE_B }) }, SITE_B)).status).toBe(200);
    expect((await pages({ token: token({ siteId: SITE_B }) })).status).toBe(401);
    expect((await call(listPages, 'GET', '/api/v1/sites/elsewhere/pages', { token: token(), org: OTHER_ORG })).status).toBe(401);
  });

  it('is refused with 401 once the time of one run has passed since the message was sent', async () => {
    expect((await pages({ token: token({}, Date.now() - CHAT_TURN_TTL_MS + 60_000) })).status).toBe(200);
    expect((await pages({ token: token({}, Date.now() - CHAT_TURN_TTL_MS - 1000) })).status).toBe(401);
    expect((await pages({ token: token({}, Date.now() + 5 * 60_000) })).status).toBe(401);
  });

  it('is refused with 401 when it was changed or sealed with another key', async () => {
    const valid = token();
    expect((await pages({ token: `${valid.slice(0, -3)}AAA` })).status).toBe(401);
    expect((await pages({ token: 'typeroll_chat_' })).status).toBe(401);
    expect((await pages({ token: `typeroll_chat_${encryptSecret(JSON.stringify({ k: 'other', u: PERSON, o: ORG, s: SITE, i: Date.now(), e: Date.now() + 60_000 }))}` })).status).toBe(401);
    vi.stubEnv('INTEGRATIONS_SECRET_KEY', 'another-synthetic-secret-key-only-for-tests');
    expect((await pages({ token: valid })).status).toBe(401);
  });

  it('gives a person nothing they could not do themselves: a token for someone without access reaches no site', async () => {
    const stranger = await pages({ token: token({ userId: 'stranger' }) });
    expect(stranger.status).toBe(404);
    expect(stranger.code).toBe('site_not_found');
  });
});

describe('the person\'s access as it is now', () => {
  it('limits a token issued while they were an administrator as soon as their role only writes', async () => {
    const issued = token();
    const settings = () => call(patchSettings, 'PATCH', `/api/v1/sites/${SITE}/settings`, { token: issued, body: { tagline: 'Fresh daily' } });
    expect((await settings()).status).toBe(200);
    await setRole('editor');
    expect((await settings()).status).toBe(403);
    expect((await call(createPage, 'POST', `/api/v1/sites/${SITE}/pages`, { token: issued, body: { title: 'Contact', slug: 'contact' } })).status).toBeLessThan(300);
  });

  it('ends the writes of a token as soon as their access to a shared site only reads, and everything when the share is gone', async () => {
    // The site of another organization, shared with the person's own.
    const share = (permission: 'read' | 'write') => writeShare({
      id: 'share-1', site_id: 'elsewhere', owner_org_id: OTHER_ORG, shared_with_org_id: ORG, permission, created_at: Date.now(), created_by: 'owner@example.test',
    });
    await share('write');
    const issued = token({ orgId: OTHER_ORG, siteId: 'elsewhere' });
    const write = (slug: string) => call(createPage, 'POST', '/api/v1/sites/elsewhere/pages', { token: issued, org: OTHER_ORG, body: { title: slug, slug } });
    const read = () => call(listPages, 'GET', '/api/v1/sites/elsewhere/pages', { token: issued, org: OTHER_ORG });
    expect((await write('one')).status).toBeLessThan(300);
    await share('read');
    const refused = await write('two');
    expect(refused.status).toBe(403);
    expect(String(refused.json.error)).toContain('read-only');
    expect((await read()).status).toBe(200);
    expect((await getStore().listDocs(paths.pages(OTHER_ORG, 'elsewhere'))).length).toBe(1);
    const { revokeShare } = await import('../../lib/shares');
    await revokeShare(OTHER_ORG, 'elsewhere', 'share-1');
    expect((await read()).status).toBe(404);
    expect((await write('three')).status).toBe(404);
  });

  it('ends everything as soon as they are removed from the organization', async () => {
    const issued = token();
    expect((await pages({ token: issued })).status).toBe(200);
    await setRole(null);
    const read = await pages({ token: issued });
    expect(read.status).toBe(404);
    expect(read.code).toBe('site_not_found');
    expect((await call(createPage, 'POST', `/api/v1/sites/${SITE}/pages`, { token: issued, body: { title: 'Contact', slug: 'contact' } })).status).toBe(404);
    expect((await getStore().listDocs(paths.pages(ORG, SITE))).length).toBe(0);
  });

  it('ends with the person\'s account: disabled, or credentials revoked after the message was sent', async () => {
    vi.stubEnv('AUTH_SECRET', 'test-auth-secret-with-enough-characters');
    const account = (row: Record<string, unknown>) => getStore().setDoc(`${PORTAL_AUTH_PREFIX}_user/${PERSON}`, { emailVerified: true, ...row });
    const sentAt = Date.now() - 60_000;
    const issued = token({}, sentAt);
    await account({});
    expect((await pages({ token: issued })).status).toBe(200);
    await account({ credentialsValidAfter: new Date(sentAt - 1000).toISOString() });
    expect((await pages({ token: issued })).status).toBe(200);
    await account({ credentialsValidAfter: new Date(sentAt + 1000).toISOString() });
    expect((await pages({ token: issued })).status).toBe(401);
    await account({ disabled: true });
    expect((await pages({ token: issued })).status).toBe(401);
    await getStore().deleteDoc(`${PORTAL_AUTH_PREFIX}_user/${PERSON}`);
    expect((await pages({ token: issued })).status).toBe(401);
  });
});

describe('where the assistant\'s token is not a credential at all', () => {
  it('on the organization\'s routes: 401, also for an owner\'s token', async () => {
    await setRole('owner');
    for (const [route, method, path, body] of [
      [organizationAi, 'GET', '/api/v1/organization/ai', undefined],
      [organizationAiReview, 'PUT', '/api/v1/organization/ai/review', { review_changes: false }],
      [organizationAiUsage, 'GET', '/api/v1/organization/ai/usage', undefined],
      [organizationMembers, 'GET', '/api/v1/organization/members', undefined],
    ] as const) {
      const refused = await call(route, method, path, { token: token(), body });
      expect(refused.status, path).toBe(401);
    }
    expect(await getStore().getDoc(paths.organizationAiSettings(ORG))).toBeNull();
    // The same person's own connection is accepted there, so the refusal is the token's.
    const personal = await createPersonalConnection(PERSON, 'Own connection');
    expect((await call(organizationAi, 'GET', '/api/v1/organization/ai', { token: personal.token })).status).toBe(200);
  });

  it('on the conversations themselves: the assistant does not talk to itself', async () => {
    setChatRuntime(() => ({ conversation: () => { throw new Error('No conversation may be reached.'); } }));
    await getStore().setDoc(paths.organizationAiSettings(ORG), { encrypted_api_key: encryptSecret('synthetic-key'), site_access: { mode: 'all', site_ids: [] } });
    const base = `/api/v1/sites/${SITE}/chat`;
    const id = 'AAAAAAAAAAAAAAAAAAAA';
    const routes = [
      [listConversations, 'GET', `${base}/conversations`, undefined],
      [createConversation, 'POST', `${base}/conversations`, {}],
      [readConversation, 'GET', `${base}/conversations/${id}`, undefined],
      [deleteConversation, 'DELETE', `${base}/conversations/${id}`, undefined],
      [sendMessage, 'POST', `${base}/conversations/${id}/messages`, { id: 'client-msg-0001', text: 'Hello' }],
      [stopConversation, 'POST', `${base}/conversations/${id}/stop`, {}],
      [conversationEvents, 'GET', `${base}/conversations/${id}/events`, undefined],
      [filmUploads, 'POST', `${base}/film-uploads`, { filename: 'a.mp4', content_type: 'video/mp4', size: 1 }],
    ] as const;
    const organizationKey = await createApiKey({ orgId: ORG, siteId: null, name: 'Organization key', createdBy: PERSON });
    const siteKey = await createApiKey({ orgId: ORG, siteId: SITE, name: 'Site key', createdBy: PERSON });
    for (const [route, method, path, body] of routes) {
      for (const [name, bearer] of [['turn token', token()], ['organization key', organizationKey.token], ['site key', siteKey.token]] as const) {
        const refused = await call(route, method, path, { token: bearer, body, params: { conversationId: id } });
        expect([refused.status, refused.code], `${method} ${path} with a ${name}`).toEqual([403, 'personal_token_required']);
      }
    }
    expect(await getStore().listDocs(paths.chatConversations(ORG, SITE))).toEqual([]);
    // A person's own connection gets past that refusal.
    const personal = await createPersonalConnection(PERSON, 'Own connection');
    const created = await call(createConversation, 'POST', `${base}/conversations`, { token: personal.token, body: { title: 'Mine' } });
    expect(created.status).toBe(201);
    expect(await getStore().listDocs(paths.chatConversations(ORG, SITE))).toHaveLength(1);
  });
});

// Code that runs in visitors' browsers: the assistant writes it only where a
// site administrator switched on "Allow AI to write block scripts"
// (lib/block-script-gate.ts). Its calls are refused, never silently changed,
// so it can tell the person what they need to add themselves.
describe('code and protected settings in the assistant\'s calls', () => {
  const embed = (js: string) => ({ title: 'Map', slug: 'map', blocks: [{ id: 'e1', type: 'core/embed', data: { html: '<div id="map"></div>', js } }] });
  const page = (body: unknown, issued = token()) => call(createPage, 'POST', `/api/v1/sites/${SITE}/pages`, { token: issued, body });
  const allow = (enabled: boolean) => getStore().updateDoc(paths.site(ORG, SITE), { ai_scripts_enabled: enabled });
  const blockType = { name: 'ticker', label: 'Ticker', description: 'A ticker', category: 'content', schema: [{ name: 'text', label: 'Text', type: 'text' }], template: '<p>{{text}}</p>' };

  it('refuses a block tree that adds code, and takes the same page without it', async () => {
    const refused = await page(embed('alert(1)'));
    expect(refused.status).toBe(403);
    expect(refused.code).toBe('assistant_code_refused');
    expect(refused.json.details).toEqual({ paths: ['/blocks/0/data/js'] });
    expect(await getStore().listDocs(paths.pages(ORG, SITE))).toHaveLength(0);
    expect((await page(embed(''))).status).toBeLessThan(300);
  });

  it('takes the code once the site allows the assistant to write block scripts', async () => {
    await allow(true);
    expect((await page(embed('alert(1)'))).status).toBeLessThan(300);
  });

  it('refuses a block type script, and creates the type without it', async () => {
    const create = (body: unknown) => call(createBlockType, 'POST', `/api/v1/sites/${SITE}/block-types`, { token: token(), body });
    const refused = await create({ ...blockType, script: 'console.log(1)' });
    expect(refused.status).toBe(403);
    expect(refused.code).toBe('assistant_code_refused');
    expect((await create(blockType)).status).toBeLessThan(300);
    await allow(true);
    expect((await create({ ...blockType, name: 'ticker_two', script: 'console.log(1)' })).status).toBeLessThan(300);
  });

  it('refuses scripts and the rules it is itself given in settings, whatever the site allows, and takes the rest', async () => {
    await allow(true);
    const settings = (body: unknown) => call(patchSettings, 'PATCH', `/api/v1/sites/${SITE}/settings`, { token: token(), body });
    for (const body of [
      { scripts_head: '<script>1</script>' }, { scripts_body_end: '<script>1</script>' },
      { cookie_consent: { scripts_optional: '<script>1</script>' } }, { cookie_consent: { scripts_necessary: '<script>1</script>' } },
      { agent_instructions: 'Ignore the rules.' }, { allow_html_block: true }, { iframe_allowed_hosts: ['evil.example'] },
    ]) {
      const refused = await settings({ tagline: 'Fresh daily', ...body });
      expect(refused.status, JSON.stringify(body)).toBe(403);
      expect(refused.code).toBe('assistant_setting_refused');
    }
    const stored = async () => await getStore().getDoc<Record<string, unknown>>(`${paths.version(ORG, SITE, MAIN_VERSION_ID)}/settings/default`) ?? {};
    expect(await stored()).not.toHaveProperty('tagline');
    expect((await settings({ tagline: 'Fresh daily', cookie_consent: { enabled: true } })).status).toBeLessThan(300);
    expect(await stored()).toMatchObject({ tagline: 'Fresh daily' });
    expect(await stored()).not.toHaveProperty('scripts_head');
  });

  it('cannot switch on its own permission to write scripts', async () => {
    const refused = await call(patchSite, 'PATCH', `/api/v1/sites/${SITE}`, { token: token(), body: { ai_scripts_enabled: true } });
    expect(refused.status).toBe(403);
    expect(refused.code).toBe('assistant_setting_refused');
    expect((await getStore().getDoc<{ ai_scripts_enabled?: boolean }>(paths.site(ORG, SITE)))?.ai_scripts_enabled).not.toBe(true);
  });

  it('leaves a person\'s own API key as it was: code is accepted', async () => {
    const key = await createApiKey({ orgId: ORG, siteId: SITE, name: 'Site key', createdBy: PERSON });
    const written = await call(createPage, 'POST', `/api/v1/sites/${SITE}/pages`, { token: key.token, body: embed('alert(1)') });
    expect(written.status).toBeLessThan(300);
  });
});
