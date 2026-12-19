// One whole journey with an external access provider (enforce, provider-only
// sign-in): a client who is an external member, read and write only, of one
// access group that holds exactly one Site. They sign in, reach that Site and
// nothing else, connect an AI client through MCP OAuth and edit the Site, but
// cannot publish, change settings, or see other Sites or the Organization's
// people. Moving the Site into the group changes nothing it publishes.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AstroCookies } from 'astro';
import crypto from 'node:crypto';
import { paths, type Site } from '@typeroll/shared';

vi.mock('astro:middleware', () => ({ defineMiddleware: (handler: unknown) => handler }));
vi.mock('../../lib/data-schema', () => ({ requireCurrentDataSchema: vi.fn() }));

import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { Browser, ORIGIN } from '../helpers/identity';
import { OIDC_CLIENT, OIDC_ISSUER, fakeOidcProvider, type FakeOidcProvider } from '../helpers/oidc-provider';
import { getPortalAuth, _resetPortalAuthForTests } from '../../lib/identity/portal-auth';
import { getSession } from '../../lib/auth';
import { getStore } from '../../lib/datastore';
import { accessDecisions, setAccessProviderRuntime } from '../../lib/access-provider';
import { _resetExternalAccessForTests } from '../../lib/access-provider/external';
import { managedOrganizationMembers, managedSiteAccess, managedSitePeople } from '../../lib/access-provider/managed-people';
import {
  ACCESS_PROVIDER_API, ACCESS_PROVIDER_VERSION, type AccessGroup, type AccessInvitation, type AccessMember, type AccessOrganization,
  type AccessProviderDescription, type AccessProviderMethods, type AccessResult,
} from '../../lib/access-provider/contract';
import { loadSiteContext } from '../../lib/access';
import { portalDestination } from '../../lib/onboarding';
import { withAccessRequest } from '../../lib/organization-access';
import { personalSites } from '../../lib/personal-site-access';
import { listOrganizations } from '../../lib/organization-session';
import { hasSiteMemberships, listSiteMemberships } from '../../lib/site-member-access';
import { signClientId } from '../../lib/mcp-tokens';
import { onRequest } from '../../middleware';
import { POST as logout } from '../../pages/api/auth/logout';
import { GET as authorize } from '../../pages/api/mcp/oauth/authorize';
import { POST as approve } from '../../pages/api/mcp/oauth/complete';
import { POST as exchange } from '../../pages/api/mcp/oauth/token';
import { POST as mcp } from '../../pages/api/mcp/index';
import { POST as moveGroup } from '../../pages/api/sites/[siteId]/access-group';
import { POST as saveSettings } from '../../pages/api/sites/[siteId]/settings';
import { POST as deploy } from '../../pages/api/sites/[siteId]/deploy';
import { GET as siteMembers } from '../../pages/api/sites/[siteId]/members/index';
import { GET as orgMembers } from '../../pages/api/orgs/[orgId]/members/index';
import { GET as invitations, POST as invite } from '../../pages/api/orgs/[orgId]/access-invitations/index';
import { GET as contentAccess } from '../../pages/api/sites/[siteId]/content-access/index';
import { PUT as chooseTypes } from '../../pages/api/sites/[siteId]/content-access/[userId]';
import { PUT as workingCopy } from '../../pages/api/sites/[siteId]/working-copy/[...target]';

type Handler = (context: never) => Promise<Response> | Response;

const PROVIDER_ID = 'example-id';
const ALL = [
  'typeroll.site.read', 'typeroll.site.write', 'typeroll.site.design', 'typeroll.site.publish',
  'typeroll.site.dns', 'typeroll.site.forms', 'typeroll.site.admin', 'typeroll.site.create',
] as const;
const OWNER_EMAIL = 'owner@agency.example.test';
const CLIENT_EMAIL = 'client@florist.example.test';
const SITE = 'florist';
const OTHER = 'agency-site';

let oidc: FakeOidcProvider;
/** The provider's record of who holds what, by Core user id. */
let access: Map<string, AccessOrganization[]>;
let service: AccessProviderMethods;

const group = (id: string, capabilities: readonly string[], extra: Partial<AccessGroup> = {}): AccessGroup =>
  ({ id, name: id, default: false, internal: true, capabilities: [...capabilities] as AccessGroup['capabilities'], ...extra });
/** An external member, read and write only, of the client's group and nothing else. */
const asClient = (): AccessOrganization[] =>
  [{ id: 'agency', name: 'Agency', role: null, groups: [group('client-florist', ['typeroll.site.read', 'typeroll.site.write'], { internal: false })] }];
const asOwner = (): AccessOrganization[] =>
  [{ id: 'agency', name: 'Agency', role: 'owner', groups: [group('agency-team', ALL, { default: true }), group('client-florist', ALL)] }];

/** Astro's cookies for one request, backed by a browser's cookie jar. */
function requestCookies(jar: Map<string, string>) {
  return {
    get: (name: string, options?: { decode?: (v: string) => string }) => {
      const value = jar.get(name);
      return value === undefined ? undefined : { value: options?.decode ? options.decode(value) : decodeURIComponent(value) };
    },
    set: (name: string, value: string, options?: { encode?: (v: string) => string }) => { jar.set(name, options?.encode ? options.encode(value) : encodeURIComponent(value)); },
    delete: (name: string) => { jar.delete(name); },
    has: (name: string) => jar.has(name),
  } as unknown as AstroCookies;
}

async function signIn(email: string, organizations: () => AccessOrganization[]) {
  vi.mocked(service.signedIn).mockImplementation(async input => {
    access.set(input.user_id, organizations());
    return { ok: true, value: { stored: true } };
  });
  oidc.state.person = { sub: `sub-${email}`, email, email_verified: true, name: email.split('@')[0] };
  const browser = new Browser(getPortalAuth()!.handler);
  const started = await browser.post('/api/auth/sign-in/social', { provider: PROVIDER_ID, callbackURL: '/app' });
  const state = oidc.authorize((await started.json() as { url: string }).url).searchParams.get('state')!;
  const callback = await browser.request(`/api/auth/callback/${PROVIDER_ID}?code=synthetic-code&state=${encodeURIComponent(state)}`);
  expect(callback.headers.get('location')).toBe('/app');
  const cookies = requestCookies(browser.cookies);
  const session = await getSession(cookies);
  expect(session).toMatchObject({ email });
  return { cookies, session: session! };
}
type Person = Awaited<ReturnType<typeof signIn>>;

/** A page visit through the middleware: where it redirects, or null when the page opens. */
async function visit(person: Person, pathname: string): Promise<string | null> {
  const url = new URL(pathname, ORIGIN);
  let redirect: string | null = null;
  await onRequest({
    url, request: new Request(url), cookies: person.cookies, locals: {},
    redirect: (target: string) => { redirect = target; return new Response(null, { status: 302 }); },
  } as never, (async () => new Response('<p>ok</p>', { headers: { 'Content-Type': 'text/html' } })) as never);
  return redirect;
}

/** An API request through the middleware to its route. */
async function call(person: Person, handler: Handler, pathname: string, params: Record<string, string>, init: { method?: string; body?: unknown } = {}): Promise<Response> {
  const url = new URL(pathname, ORIGIN);
  const request = new Request(url, {
    method: init.method ?? 'GET',
    headers: { Origin: ORIGIN, ...(init.body !== undefined && !(init.body instanceof URLSearchParams) ? { 'Content-Type': 'application/json' } : {}) },
    ...(init.body !== undefined ? { body: init.body instanceof URLSearchParams ? init.body : JSON.stringify(init.body) } : {}),
  });
  const locals = { versionId: 'main' };
  const context = { url, request, cookies: person.cookies, params, locals, redirect: (to: string) => new Response(null, { status: 302, headers: { Location: to } }) };
  return await onRequest(context as never, (async () => handler(context as never)) as never) as Response;
}

const load = (person: Person, siteId: string, rest = '') =>
  withAccessRequest(new Request(`${ORIGIN}/app/sites/${siteId}${rest}`), () => loadSiteContext({ cookies: person.cookies, params: { siteId }, locals: { versionId: 'main' } as never }));

/** /authorize, the approval on the consent page and the token exchange, as an AI client does them. */
async function connectAiClient(person: Person): Promise<string> {
  const callback = 'https://ai-client.example.test/callback';
  const verifier = `verifier-${crypto.randomBytes(24).toString('hex')}`;
  const params = new URLSearchParams({
    response_type: 'code', client_id: signClientId([callback]), redirect_uri: callback, state: 'client-state', resource: `${ORIGIN}/api/mcp`,
    code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256',
  });
  const authorizeUrl = new URL(`${ORIGIN}/api/mcp/oauth/authorize?${params}`);
  const toConsent = await authorize({ url: authorizeUrl, request: new Request(authorizeUrl) } as never) as Response;
  expect(toConsent.headers.get('location')).toMatch(/^\/mcp\/consent\?/);
  const form = new URLSearchParams(params);
  form.delete('response_type');
  form.set('decision', 'allow');
  const approved = await approve({
    request: new Request(`${ORIGIN}/api/mcp/oauth/complete`, { method: 'POST', headers: { origin: ORIGIN }, body: form }), cookies: person.cookies,
  } as never) as Response;
  expect(approved.status).toBe(302);
  const code = new URL(approved.headers.get('location')!).searchParams.get('code');
  expect(code).toBeTruthy();
  const exchanged = await exchange({ request: new Request(`${ORIGIN}/api/mcp/oauth/token`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: callback, client_id: params.get('client_id') }),
  }) } as never) as Response;
  expect(exchanged.status).toBe(200);
  return (await exchanged.json() as { access_token: string }).access_token;
}

const V1_ROUTES = Object.entries(import.meta.glob<Record<string, Handler>>('../../pages/api/v1/**/*.ts')).map(([file, load]) => {
  const names: string[] = [];
  const route = file.slice(file.indexOf('/pages/') + '/pages'.length).replace(/(?:\/index)?\.ts$/, '');
  const pattern = route.replace(/[.+]/g, '\\$&').replace(/\[([^\]]+)\]/g, (_match, name: string) => { names.push(name); return '([^/]+)'; });
  return { pattern: new RegExp(`^${pattern}$`), names, load };
}).sort((a, b) => a.names.length - b.names.length);

/** The REST API behind the MCP server, through the middleware; anything else goes to the identity provider. */
const portalFetch: typeof fetch = async (input, init) => {
  const request = new Request(input, init);
  const url = new URL(request.url);
  if (url.origin !== ORIGIN) return oidc.fetch(input, init);
  for (const { pattern, names, load } of V1_ROUTES) {
    const match = pattern.exec(url.pathname);
    if (!match) continue;
    const handler = (await load())[request.method];
    if (!handler) return new Response(null, { status: 405 });
    const params = Object.fromEntries(names.map((name, index) => [name, decodeURIComponent(match[index + 1]!)]));
    const context = { url, request, params, locals: {}, cookies: requestCookies(new Map()) };
    return await onRequest(context as never, (async () => handler(context as never)) as never) as Response;
  }
  return new Response(null, { status: 404 });
};

async function tool(token: string, name: string, args: Record<string, unknown> = {}): Promise<{ isError: boolean; text: string }> {
  const response = await mcp({ request: new Request(`${ORIGIN}/api/mcp?tools=full`, {
    method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
  }) } as never) as Response;
  const { result } = await response.json() as { result: { isError?: boolean; content: Array<{ text: string }> } };
  return { isError: result.isError === true, text: result.content.map(part => part.text).join('\n') };
}

beforeEach(async () => {
  makeTmpFixtures();
  await resetDatastore();
  for (const [key, value] of Object.entries({
    AUTH_SECRET: 'test-auth-secret-0123456789abcdef-0123456789', PORTAL_PUBLIC_URL: ORIGIN,
    MCP_OAUTH_SIGNING_KEY: 'test-signing-key-at-least-32-characters-long!!',
    OIDC_SIGNIN_ISSUER: OIDC_ISSUER, OIDC_SIGNIN_CLIENT_ID: OIDC_CLIENT.clientId, OIDC_SIGNIN_CLIENT_SECRET: OIDC_CLIENT.clientSecret,
    OIDC_SIGNIN_PROVIDER_ID: PROVIDER_ID, OIDC_SIGNIN_SIGNUP: 'on', AUTH_PASSWORD_SIGNIN: 'off',
    DEPLOY_QUEUE: 'cloud_tasks', SERVICE_ROLE: 'portal',
  })) vi.stubEnv(key, value);
  _resetPortalAuthForTests();
  _resetExternalAccessForTests();
  oidc = fakeOidcProvider();
  access = new Map();
  service = {
    describe: vi.fn(async (): Promise<AccessResult<AccessProviderDescription>> => ({ ok: true, value: { api: ACCESS_PROVIDER_API, version: ACCESS_PROVIDER_VERSION, name: 'Example Accounts', manage_url: 'https://accounts.example.test/people' } })),
    signedIn: vi.fn(),
    access: vi.fn(async ({ user_id }) => ({ ok: true as const, value: { organizations: access.get(user_id) ?? [] } })),
    members: vi.fn(async () => ({ ok: true as const, value: { members: [] as AccessMember[] } })),
    forget: vi.fn(async () => ({ ok: true as const, value: { forgotten: true } })),
  };
  setAccessProviderRuntime(() => service);
  vi.stubGlobal('fetch', portalFetch);
  const store = getStore();
  await store.setDoc(paths.org('agency'), { id: 'agency', name: 'Agency', slug: 'agency', plan: 'free' });
  await store.setDoc(paths.site('agency', OTHER), { name: 'Agency site', slug: OTHER });
  await store.setDoc(paths.site('agency', SITE), {
    name: 'Florist', slug: SITE, access_group: 'client-florist', domain: 'florist.example.test',
    last_deployed_at: '2026-12-01T10:00:00.000Z',
  });
  for (const site of [SITE, OTHER]) {
    await store.setDoc(paths.page('agency', site, 'home', 'main'), { title: 'Home', slug: 'home', status: 'published', blocks: [] });
  }
});
afterEach(() => {
  setAccessProviderRuntime(null);
  _resetExternalAccessForTests();
  _resetPortalAuthForTests();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('an external member (read and write) of a group with one Site', () => {
  it('reaches that Site in the portal after sign-in, no other, and never stays on /onboarding', async () => {
    const client = await signIn(CLIENT_EMAIL, asClient);
    expect(client.session.orgId).toBeUndefined();
    expect(await listOrganizations(client.session)).toEqual([]);
    expect((await listSiteMemberships(client.session.userId)).map(entry => entry.siteId)).toEqual([SITE]);
    for (const page of ['/app', `/app/sites/${SITE}`, `/app/sites/${SITE}/pages/home`, '/app/settings/ai-connections']) {
      expect(await visit(client, page), page).toBeNull();
    }
    expect(await load(client, SITE)).toMatchObject({ access: 'site_member', permission: 'write', design: false, is_owner: false, site_member: { role: 'editor', capabilities: [] } });
    // Another Site, the portal's root and pages of an Organization pass through /onboarding, which sends them on to their Sites.
    expect(await load(client, OTHER)).toEqual({ redirect: '/onboarding' });
    const siteMember = await hasSiteMemberships(client.session.userId);
    for (const page of ['/', '/app/settings', '/app/settings/members', '/app/sites/new']) {
      const redirect = new URL((await visit(client, page))!, ORIGIN);
      expect(redirect.pathname, page).toBe('/onboarding');
      expect(portalDestination(client.session.orgId, siteMember, redirect.searchParams.get('next'), false, true), page).toMatch(/^\/(?:app)?$/);
    }
    expect(portalDestination(client.session.orgId, siteMember, null, false, true)).toBe('/app');
  });

  it('cannot publish, change settings or see other Sites and the Organization\'s people', async () => {
    const client = await signIn(CLIENT_EMAIL, asClient);
    const published = await call(client, deploy as Handler, `/api/sites/${SITE}/deploy`, { siteId: SITE }, { method: 'POST', body: {} });
    expect(published.status).toBe(403);
    expect(await published.json()).toMatchObject({ code: 'capability_required', capability: 'publish' });
    expect((await call(client, saveSettings as Handler, `/api/sites/${SITE}/settings`, { siteId: SITE }, { method: 'POST', body: new URLSearchParams({ site_name: 'Renamed' }) })).status).toBe(403);
    expect((await getStore().getDoc<Site>(paths.site('agency', SITE)))?.name).toBe('Florist');
    for (const page of ['settings/sharing', 'settings/api-keys', 'settings/integrations', 'settings/dns', 'ai', 'workflows']) {
      expect(await load(client, SITE, `/${page}`), page).toEqual({ redirect: `/app/sites/${SITE}` });
    }
    expect((await call(client, deploy as Handler, `/api/sites/${OTHER}/deploy`, { siteId: OTHER }, { method: 'POST', body: {} })).status).toBe(403);
    // People: the API points to the provider, and the people pages list nobody for them.
    for (const [handler, pathname, params] of [
      [siteMembers, `/api/sites/${SITE}/members`, { siteId: SITE }], [orgMembers, '/api/orgs/agency/members', { orgId: 'agency' }],
    ] as Array<[Handler, string, Record<string, string>]>) {
      const refused = await call(client, handler, pathname, params);
      expect(refused.status).toBe(409);
      expect(JSON.stringify(await refused.json())).not.toContain(OWNER_EMAIL);
    }
    const site = (await getStore().getDoc<Site>(paths.site('agency', SITE)))!;
    expect(await managedSitePeople('agency', site, client.session.userId)).toEqual({ state: 'not_allowed' });
    expect(await managedOrganizationMembers('agency', client.session.userId)).toEqual({ state: 'not_allowed' });
    expect(await managedSiteAccess('agency', client.session.userId)).toEqual({ state: 'not_allowed' });
    expect(service.members).not.toHaveBeenCalled();
  });

  it('connects an AI client through MCP OAuth and edits the Site with it, within the same limits', async () => {
    const client = await signIn(CLIENT_EMAIL, asClient);
    const token = await connectAiClient(client);
    expect((await personalSites(client.session.userId)).map(site => [site.siteId, site.permission])).toEqual([[SITE, 'write']]);
    const sites = await tool(token, 'list_sites');
    expect(sites.text).toContain(SITE);
    expect(sites.text).not.toContain(OTHER);
    expect((await tool(token, 'select_site', { organization_id: 'agency', site_id: OTHER, version: 'main' })).isError).toBe(true);
    const { site_context } = JSON.parse((await tool(token, 'select_site', { organization_id: 'agency', site_id: SITE, version: 'main' })).text) as { site_context: string };

    const edited = await tool(token, 'update_page', { site_context, page_id: 'home', patch: { title: 'Welcome to the florist' }, save: true });
    expect(edited.isError, edited.text).toBe(false);
    expect((await getStore().getDoc<{ title: string }>(paths.page('agency', SITE, 'home', 'main')))?.title).toBe('Welcome to the florist');

    for (const [name, args, reason] of [
      ['trigger_deploy', { site_context, confirm_live_domains: true }, /publish capability/],
      ['update_site_settings', { site_context, site_name: 'Renamed' }, /admin/],
      ['list_site_members', { site_context }, /requires admin permission/],
      ['list_organization_members', { organization_id: 'agency' }, /access_managed_externally/],
    ] as Array<[string, Record<string, unknown>, RegExp]>) {
      const refused = await tool(token, name, args);
      expect(refused.isError, `${name}: ${refused.text}`).toBe(true);
      expect(refused.text, name).toMatch(reason);
      expect(refused.text).not.toContain(OWNER_EMAIL);
    }
    expect((await getStore().getDoc<Site>(paths.site('agency', SITE)))?.name).toBe('Florist');
  });

  it('gets the Site when it moves into the group, without publishing it again or changing its address', async () => {
    const store = getStore();
    await store.updateDoc(paths.site('agency', SITE), { access_group: null });
    const before = (await store.getDoc<Site>(paths.site('agency', SITE)))!;
    const client = await signIn(CLIENT_EMAIL, asClient);
    expect(await hasSiteMemberships(client.session.userId)).toBe(false);
    const owner = await signIn(OWNER_EMAIL, asOwner);
    expect(owner.session.orgId).toBe('agency');

    const moved = await call(owner, moveGroup as Handler, `/api/sites/${SITE}/access-group`, { siteId: SITE }, { method: 'POST', body: { access_group: 'client-florist' } });
    expect(moved.status, await moved.clone().text()).toBe(200);

    const after = (await store.getDoc<Site>(paths.site('agency', SITE)))!;
    const changed = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(key => JSON.stringify(before[key as keyof Site]) !== JSON.stringify(after[key as keyof Site]));
    expect(changed.filter(key => !/^updated_/.test(key))).toEqual(['access_group']);
    expect(await store.listDocs(paths.deploys('agency', SITE))).toEqual([]);
    // The person's next page shows it; nobody signed in again.
    expect(await visit(client, `/app/sites/${SITE}`)).toBeNull();
    expect(await load(client, SITE)).toMatchObject({ access: 'site_member', permission: 'write' });
    expect(accessDecisions().managesMembership).toBe(false);
  });

  it('can sign out while the provider cannot answer', async () => {
    const client = await signIn(CLIENT_EMAIL, asClient);
    _resetExternalAccessForTests();
    vi.mocked(service.access).mockClear().mockRejectedValue(new Error('down'));
    const signedOut = await call(client, logout as Handler, '/api/auth/logout', {}, { method: 'POST' });
    expect([302, 303]).toContain(signedOut.status);
    expect(service.access).not.toHaveBeenCalled();
    expect(await getSession(client.cookies)).toBeNull();
  });
});

describe('an external member limited to some content types', () => {
  const limited = (...extra: string[]) => (): AccessOrganization[] => [{ id: 'agency', name: 'Agency', role: null,
    groups: [group('client-florist', ['typeroll.site.read', 'typeroll.site.content', ...extra], { internal: false })] }];
  const roles = [{ id: 'news', name: 'News editor', internal: false, content_limited: true }, { id: 'client', name: 'Client', internal: false }];
  let pending: AccessInvitation[];

  beforeEach(async () => {
    pending = [];
    vi.mocked(service.describe).mockImplementation(async () => ({ ok: true, value: { api: ACCESS_PROVIDER_API, version: ACCESS_PROVIDER_VERSION, name: 'Example Accounts', manage_url: 'https://accounts.example.test/people', invitations: { roles } } }));
    service.invitations = vi.fn(async () => ({ ok: true as const, value: { invitations: pending } }));
    service.revokeInvitation = vi.fn();
    service.invite = vi.fn(async input => {
      const invitation = { id: `inv-${pending.length}`, email: input.email, role_id: input.role_id, group_id: input.group_id!, state: 'pending', created_at: '2026-12-19T10:00:00.000Z', expires_at: '2027-01-19T10:00:00.000Z', revision: 1, email_status: 'sent' } as AccessInvitation;
      pending.push(invitation);
      return { ok: true as const, value: invitation };
    });
    const store = getStore();
    await store.setDoc(paths.contentType('agency', SITE, 'news', 'main'), { name: 'News', label_singular: 'News item', label_plural: 'News', fields: [], route_template: '/news/{slug}' });
    await store.setDoc(paths.page('agency', SITE, 'launch', 'main'), { title: 'Launch', slug: 'launch', status: 'published', content_type: 'news', blocks: [] });
  });

  const send = (owner: Person, body: object) => call(owner, invite as Handler, '/api/orgs/agency/access-invitations', { orgId: 'agency' }, { method: 'POST',
    body: { email: CLIENT_EMAIL, role_id: 'news', request_id: crypto.randomUUID(), site_id: SITE, group_id: 'client-florist', ...body } });
  const edit = async (person: Person, pageId: string) => (await call(person, workingCopy as Handler, `/api/sites/${SITE}/working-copy/page/${pageId}`,
    { siteId: SITE, target: `page/${pageId}` }, { method: 'PUT', body: { fields: { title: 'Changed' } } })).status;

  it('is invited with the types an owner chose, and changes those pages only', async () => {
    const owner = await signIn(OWNER_EMAIL, asOwner);
    for (const refused of [{}, { content_types: [] }, { content_types: ['nothing'] }, { content_types: ['news'], site_id: null, group_id: null }]) expect((await send(owner, refused)).status, JSON.stringify(refused)).toBeGreaterThanOrEqual(400);
    expect(service.invite).not.toHaveBeenCalled();
    expect((await send(owner, { content_types: ['news'] })).status).toBe(200);
    const listed = await (await call(owner, invitations as Handler, `/api/orgs/agency/access-invitations?site_id=${SITE}`, { orgId: 'agency' })).json() as { invitations: unknown[] };
    expect(listed.invitations).toEqual([expect.objectContaining({ email: CLIENT_EMAIL, content_types: ['news'] })]);

    const client = await signIn(CLIENT_EMAIL, limited());
    expect(await edit(client, 'launch')).toBe(200);
    expect(await edit(client, 'home')).toBe(403);
    expect(await load(client, SITE)).toMatchObject({ permission: 'read' });
    const token = await connectAiClient(client);
    const selected = await tool(token, 'select_site', { site_id: SITE, organization_id: 'agency' });
    expect(selected.isError, selected.text).toBe(false);
    expect(selected.text).toContain('news');
  });

  it('only reads until types are chosen; an owner changes them, which is recorded', async () => {
    const client = await signIn(CLIENT_EMAIL, limited());
    expect(await edit(client, 'launch')).toBe(403);
    const owner = await signIn(OWNER_EMAIL, asOwner);
    vi.mocked(service.members).mockImplementation(async () => ({ ok: true, value: { members: [
      { user_id: client.session.userId, subject: 'sub-client', name: 'Client', role: null, group: { internal: false, capabilities: ['typeroll.site.read', 'typeroll.site.content'] } },
      { user_id: owner.session.userId, subject: 'sub-owner', name: 'Owner', role: 'owner', group: { internal: true, capabilities: [...ALL] } },
    ] satisfies AccessMember[] } }));
    const choose = (person: Person, userId: string) => call(person, chooseTypes as Handler, `/api/sites/${SITE}/content-access/${userId}`, { siteId: SITE, userId }, { method: 'PUT', body: { content_types: ['news'] } });
    expect((await choose(client, client.session.userId)).status).toBe(403);
    expect((await choose(owner, owner.session.userId)).status).toBe(409);
    expect((await choose(owner, client.session.userId)).status).toBe(200);
    const view = await (await call(owner, contentAccess as Handler, `/api/sites/${SITE}/content-access`, { siteId: SITE })).json();
    expect(view).toMatchObject({ managed_by: 'provider', people: [{ user_id: client.session.userId, content_types: ['news'] }] });
    expect(await edit(client, 'launch')).toBe(200);
    expect(await edit(client, 'home')).toBe(403);
    const audit = await getStore().listDocs<{ action: string }>(paths.siteMemberAudit('agency', SITE));
    expect(audit).toEqual([expect.objectContaining({ action: 'content_types_changed', after: expect.objectContaining({ content_types: ['news'] }) })]);
  });

  it('is not limited when the provider also grants write', async () => {
    const client = await signIn(CLIENT_EMAIL, limited('typeroll.site.write'));
    expect(await edit(client, 'home')).toBe(200);
  });
});
