// Sign-in for the Typeroll app (lib/mobile-app.ts): the built-in client, its
// tokens on the REST API, the device record and sign-out.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import crypto from 'node:crypto';
import { paths } from '@typeroll/shared';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { getStore } from '../../lib/datastore';
import { rememberOrganization } from '../../lib/organization-session';
import { issueAuthorizationCode, issueToken, parseClientId, signClientId, verifyToken } from '../../lib/mcp-tokens';
import { activateMobileDevice, createMobileDevice, createPersonalConnection, listMobileDevices, listPersonalConnections, revokePersonalConnection, verifyApiToken } from '../../lib/api-keys';
import { requireAnyApiKey, requireApiKey } from '../../lib/api-auth';
import { apiCaller } from '../../lib/chat/callers';
import { enforceCsrf } from '../../lib/csrf';
import { MAX_ACTIVE_DEVICES, MOBILE_CLIENT_ID, MOBILE_REDIRECT_URI, STREAM_CREDENTIAL_CHECK_MS, deviceHash, deviceName, endStreamAt, mobileAppDiscovery, mobileAppLinks, mobileRedirectUris } from '../../lib/mobile-app';
import { validRedirectUri } from '../../lib/mcp-consent';

const session = vi.hoisted(() => ({
  value: { userId: 'person', email: 'person@example.test', orgId: 'org', authSource: 'account', signedInAtMs: Date.now() } as Record<string, unknown> | null,
}));
const providerSession = vi.hoisted(() => ({ sid: null as string | null }));
vi.mock('../../lib/auth', () => ({ getSession: async () => session.value && { ...session.value }, currentProviderSessionId: async () => providerSession.sid }));

const { POST: complete } = await import('../../pages/api/mcp/oauth/complete');
const { POST: tokenRoute } = await import('../../pages/api/mcp/oauth/token');
const { POST: revokeRoute } = await import('../../pages/api/mcp/oauth/revoke');
const { GET: authorize } = await import('../../pages/api/mcp/oauth/authorize');
const { POST: registerClient } = await import('../../pages/api/mcp/oauth/register');
const { GET: metadata } = await import('../../pages/.well-known/oauth-authorization-server');
const { POST: hostedMcp } = await import('../../pages/api/mcp/index');
const { GET: version } = await import('../../pages/api/version');
const { GET: devicesRoute } = await import('../../pages/api/v1/account/devices/index');
const { GET: appleAssociation } = await import('../../pages/.well-known/apple-app-site-association');
const { GET: assetLinks } = await import('../../pages/.well-known/assetlinks.json');
const { GET: appLinkPage } = await import('../../pages/mobile-app/oauth');
const { GET: organizations } = await import('../../pages/api/v1/organizations');
const { GET: mediaContent } = await import('../../pages/api/sites/[siteId]/media/[mediaId]/content');
const { POST: revokeInPortal } = await import('../../pages/api/account/ai-connections');

const origin = 'https://portal.test';
const audience = `${origin}/api/v1`;
const verifier = 'synthetic-mobile-app-verifier-with-at-least-43-characters';
const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
const DEVICE = 'device-0123456789abcdef';
const request = { client_id: MOBILE_CLIENT_ID, redirect_uri: MOBILE_REDIRECT_URI, scope: 'mobile', code_challenge: challenge, code_challenge_method: 'S256',
  device_id: DEVICE, device_name: 'Pascal’s iPhone', device_platform: 'ios' };

const form = (path: string, fields: Record<string, string>, headers: Record<string, string> = {}) =>
  new Request(`${origin}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...headers }, body: new URLSearchParams(fields) });
const ask = (fields: Record<string, string | undefined> = {}) => {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries({ response_type: 'code', ...request, ...fields })) if (value !== undefined) params.set(key, value);
  const url = new URL(`${origin}/api/mcp/oauth/authorize?${params}`);
  return authorize({ url, request: new Request(url) } as never) as Promise<Response>;
};
const consent = (fields: Record<string, string> = {}) =>
  complete({ request: form('/api/mcp/oauth/complete', { decision: 'allow', ...request, ...fields }, { Origin: origin }), cookies: {} } as never) as Promise<Response>;
const exchange = (code: string, fields: Record<string, string> = {}) =>
  tokenRoute({ request: form('/api/mcp/oauth/token', { grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: MOBILE_REDIRECT_URI, client_id: MOBILE_CLIENT_ID, ...fields }) } as never) as Promise<Response>;
const refresh = (refreshToken: string, clientId = MOBILE_CLIENT_ID) =>
  tokenRoute({ request: form('/api/mcp/oauth/token', { grant_type: 'refresh_token', refresh_token: refreshToken, client_id: clientId }) } as never) as Promise<Response>;
const revoke = (token: string, clientId = MOBILE_CLIENT_ID) => revokeRoute({ request: form('/api/mcp/oauth/revoke', { token, client_id: clientId }) } as never) as Promise<Response>;
const api = (path: string, token: string, org?: string, method = 'GET') => new Request(`${origin}${path}`, { method, headers: { authorization: `Bearer ${token}`, ...(org ? { 'Typeroll-Organization': org } : {}) } });
const mcp = (token: string) => hostedMcp({ request: new Request(`${origin}/api/mcp`, { method: 'POST',
  headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
  body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }) }) } as never) as Promise<Response>;

interface Tokens { access_token: string; refresh_token: string; expires_in: number; scope: string; device?: { id: string; name: string } }
async function approve(fields: Record<string, string> = {}): Promise<string> {
  const response = await consent(fields);
  expect(response.status).toBe(302);
  const location = response.headers.get('location')!;
  expect(location.startsWith(`${MOBILE_REDIRECT_URI}?`)).toBe(true);
  return new URL(location).searchParams.get('code')!;
}
async function signIn(fields: Record<string, string> = {}): Promise<Tokens> {
  const response = await exchange(await approve(fields));
  expect(response.status).toBe(200);
  return await response.json() as Tokens;
}
const reads = async (token: string) => (await requireAnyApiKey(api('/api/v1/organizations', token))).ok;

afterEach(() => { vi.unstubAllEnvs(); vi.useRealTimers(); providerSession.sid = null; });

beforeEach(async () => {
  makeTmpFixtures(); await resetDatastore();
  vi.stubEnv('PORTAL_PUBLIC_URL', origin);
  vi.stubEnv('MCP_OAUTH_SIGNING_KEY', 'synthetic-mobile-app-signing-key-32-characters!!');
  session.value = { userId: 'person', email: 'person@example.test', orgId: 'org', authSource: 'account', signedInAtMs: Date.now() };
  const store = getStore();
  await store.setDoc(paths.org('org'), { name: 'Example Organization', roles_enforced: true });
  await store.setDoc(`${paths.members('org')}/person`, { role: 'editor' });
  await store.setDoc(paths.site('org', 'site'), { name: 'Main Site' });
  await rememberOrganization('person', 'org');
});

describe('the built-in client', () => {
  it('is authorized only with its exact callback, scope, S256 PKCE and device parameters', async () => {
    const ok = await ask();
    expect(ok.status).toBe(302);
    expect(ok.headers.get('location')).toContain('/mcp/consent?');
    expect((await ask({ resource: audience })).status).toBe(302);
    for (const refused of [
      { redirect_uri: 'typerollmobile://oauth/' }, { redirect_uri: 'typerollmobile://oauth?x=1' }, { redirect_uri: 'typerollmobile://other' },
      { redirect_uri: 'https://evil.example/cb' }, { redirect_uri: 'TYPEROLLMOBILE://oauth' },
      { scope: 'mcp' }, { scope: undefined }, { scope: 'mobile mcp' }, { scope: 'build_agent' },
      { code_challenge_method: 'plain' }, { code_challenge: undefined }, { code_challenge: 'short' },
      { resource: `${origin}/api/mcp` }, { response_type: 'token' },
      { device_id: undefined }, { device_id: 'short' }, { device_id: 'has spaces in it 0123456789' },
      { device_name: undefined }, { device_name: 'x'.repeat(65) }, { device_name: '<b>phone</b>' }, { device_name: '   ' },
      { device_platform: 'windows' }, { state: 'x'.repeat(2049) },
    ]) expect((await ask(refused)).status, JSON.stringify(refused)).toBe(400);
    expect((await ask({ device_platform: undefined })).status).toBe(302);
  });

  it('gives no other client its scope or callback, and cannot be registered', async () => {
    const registered = signClientId(['https://client.test/callback']);
    expect((await ask({ client_id: registered, redirect_uri: 'https://client.test/callback' })).status).toBe(400);
    expect((await ask({ client_id: registered })).status).toBe(400);
    // A hand-signed client id that claims the callback is refused too: the scheme is reserved.
    expect((await ask({ client_id: signClientId([MOBILE_REDIRECT_URI]), scope: 'mcp' })).status).toBe(400);
    expect(validRedirectUri(MOBILE_REDIRECT_URI)).toBe(false);
    expect(validRedirectUri('typerollmobile://anything')).toBe(false);
    expect(parseClientId(MOBILE_CLIENT_ID)).toBeNull();
    const register = (body: unknown) => registerClient({ request: new Request(`${origin}/api/mcp/oauth/register`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }) } as never) as Promise<Response>;
    for (const body of [
      { redirect_uris: [MOBILE_REDIRECT_URI] }, { redirect_uris: ['https://client.test/callback', 'typerollmobile://x'] }, { redirect_uris: ['TyperollMobile://oauth'] },
      { client_id: MOBILE_CLIENT_ID, redirect_uris: ['https://client.test/callback'] },
    ]) expect((await register(body)).status, JSON.stringify(body)).toBe(400);
    const other = await register({ redirect_uris: ['https://client.test/callback'] });
    expect(other.status).toBe(201);
    expect((await other.json()).client_id).not.toBe(MOBILE_CLIENT_ID);
  });

  it('is advertised with the revocation address', async () => {
    const body = await (await metadata({ request: new Request(`${origin}/.well-known/oauth-authorization-server`) } as never) as Response).json();
    expect(body.scopes_supported).toEqual(['mcp', 'build_agent', 'mobile']);
    expect(body.revocation_endpoint).toBe(`${origin}/api/mcp/oauth/revoke`);
  });

  it('needs a signed-in person, and Cancel returns access_denied without a device', async () => {
    session.value = null;
    expect((await consent()).status).toBe(401);
    session.value = { userId: 'person', email: 'person@example.test', orgId: 'org', authSource: 'account', signedInAtMs: Date.now() };
    const denied = await consent({ decision: 'deny' });
    expect(new URL(denied.headers.get('location')!).searchParams.get('error')).toBe('access_denied');
    expect(await listPersonalConnections('person')).toEqual([]);
    // The form is posted from the portal's own page only.
    const foreign = await complete({ request: form('/api/mcp/oauth/complete', { decision: 'allow', ...request }, { Origin: 'https://evil.example' }), cookies: {} } as never) as Response;
    expect(foreign.status).toBe(403);
  });

  it('signs in a person who has no Organization or Site yet', async () => {
    session.value = { userId: 'newcomer', email: 'new@example.test', orgId: undefined, authSource: 'account', signedInAtMs: Date.now() };
    const tokens = await signIn();
    const listed = await organizations({ request: api('/api/v1/organizations', tokens.access_token) } as never) as Response;
    expect(listed.status).toBe(200);
    expect((await listed.json()).organizations).toEqual([]);
  });

  it('asks for the password after an older sign-in and keeps the device parameters', async () => {
    const { getPortalAuth, _resetPortalAuthForTests } = await import('../../lib/identity/portal-auth');
    session.value = { ...session.value, signedInAtMs: Date.now() - 60 * 60_000 };
    vi.stubEnv('AUTH_SECRET', 'test-auth-secret-0123456789abcdef-0123456789');
    try {
      const context = await getPortalAuth()!.$context;
      await context.internalAdapter.linkAccount({ userId: 'person', providerId: 'credential', accountId: 'person', password: await context.password.hash('correct horse battery') });
      const stale = await consent();
      expect(stale.status).toBe(303);
      const back = new URL(stale.headers.get('location')!, origin);
      expect(back.pathname).toBe('/mcp/consent');
      expect(back.searchParams.get('confirm')).toBe('password_required');
      expect(back.searchParams.get('device_id')).toBe(DEVICE);
      expect(back.searchParams.get('device_name')).toBe('Pascal’s iPhone');
      expect(await listPersonalConnections('person')).toEqual([]);
      expect((await consent({ password: 'wrong horse battery' })).status).toBe(303);
      expect(new URL((await consent({ password: 'correct horse battery' })).headers.get('location')!).searchParams.get('code')).toBeTruthy();
    } finally { _resetPortalAuthForTests(); }
  });
});

describe('the code exchange', () => {
  it('issues an hour-long access token and a refresh token for the REST API', async () => {
    const tokens = await signIn({ state: 'opaque-state' });
    expect(tokens).toMatchObject({ scope: 'mobile', expires_in: 3600, device: { name: 'Pascal’s iPhone' } });
    expect(verifyToken(tokens.access_token, audience)).toMatchObject({ kind: 'access', scope: 'mobile', clientId: MOBILE_CLIENT_ID });
    expect(verifyToken(tokens.refresh_token, audience)).toMatchObject({ kind: 'refresh', scope: 'mobile', clientId: MOBILE_CLIENT_ID });
    expect(verifyToken(tokens.access_token, `${origin}/api/mcp`)).toBeNull();
    const [device] = await listMobileDevices('person');
    expect(device).toMatchObject({ id: tokens.device!.id, name: 'Pascal’s iPhone', kind: 'mobile_app', platform: 'ios', device_hash: deviceHash('person', DEVICE) });
    expect(device!.pending_until ?? null).toBeNull();
    expect(JSON.stringify(await getStore().listDocs('personal_connections/person/connections'))).not.toContain(DEVICE);
  });

  it('returns the state with the code', async () => {
    const response = await consent({ state: 'opaque-state' });
    expect(new URL(response.headers.get('location')!).searchParams.get('state')).toBe('opaque-state');
  });

  it('refuses a missing or wrong verifier, another callback or client, a reused code and an MCP resource', async () => {
    expect((await exchange(await approve(), { code_verifier: 'another-verifier-that-is-also-at-least-43-characters' })).status).toBe(400);
    expect((await exchange(await approve(), { code_verifier: '' })).status).toBe(400);
    expect((await exchange(await approve(), { redirect_uri: 'typerollmobile://other' })).status).toBe(400);
    expect((await exchange(await approve(), { client_id: signClientId(['https://client.test/callback']) })).status).toBe(400);
    expect((await exchange(await approve(), { resource: `${origin}/api/mcp` })).status).toBe(400);
    const code = await approve();
    expect((await exchange(code)).status).toBe(200);
    const reused = await exchange(code);
    expect(reused.status).toBe(400);
    expect((await reused.json()).error).toBe('invalid_grant');
  });

  it('does not turn an MCP grant into app tokens, nor an app grant into MCP tokens', async () => {
    // A grant some other flow minted for the app's client id but the MCP scope is refused.
    const { token: key } = await createPersonalConnection('person', 'MCP: client');
    const { token: code } = await issueAuthorizationCode({ apiKey: key, audience, pkce: challenge, redirectUri: MOBILE_REDIRECT_URI, clientId: MOBILE_CLIENT_ID });
    expect((await exchange(code)).status).toBe(400);
    // The app's own grant, exchanged for a connection that is no device, is refused and revoked.
    const { token: plain } = await createPersonalConnection('person', 'MCP: other');
    const { token: forged } = await issueAuthorizationCode({ apiKey: plain, audience, pkce: challenge, redirectUri: MOBILE_REDIRECT_URI, clientId: MOBILE_CLIENT_ID, scope: 'mobile' });
    expect((await exchange(forged)).status).toBe(400);
    expect(await verifyApiToken(plain)).toBeNull();
  });

  it('signs in exactly one device when two codes for the same device are exchanged at the same moment', async () => {
    for (let round = 0; round < 3; round++) {
      const codes = [await approve(), await approve(), await approve()];
      const responses = await Promise.all(codes.map(code => exchange(code)));
      const answered = await Promise.all(responses.map(async response => ({ status: response.status, body: await response.json() as Partial<Tokens> & { error?: string } })));
      const devices = await listMobileDevices('person');
      expect(devices, `round ${round}`).toHaveLength(1);
      // Whoever was answered 200 holds tokens that work, and they are the listed device's; the others were refused.
      const working = [];
      for (const answer of answered) {
        if (answer.status !== 200) { expect(answer.body.error).toBe('invalid_grant'); continue; }
        if (await reads(answer.body.access_token!)) working.push(answer.body);
        else expect(answer.body.device!.id, 'a 200 whose tokens are dead').toBe('never');
      }
      expect(working.map(tokens => tokens.device!.id)).toEqual([devices[0]!.id]);
      expect((await refresh(working[0]!.refresh_token!)).status).toBe(200);
      expect((await listPersonalConnections('person')).filter(entry => entry.kind === 'mobile_app' && !entry.revoked_at)).toHaveLength(1);
    }
  });

  it('an exchange that lost the device to a later one does not sign that one out', async () => {
    const hash = deviceHash('person', DEVICE);
    const first = await createMobileDevice('person', { hash, name: 'Phone' }, 600_000);
    const second = await createMobileDevice('person', { hash, name: 'Phone' }, 600_000);
    // The second exchange runs from start to end while the first is between its own activation and its sweep.
    const store = getStore();
    const listDocs = store.listDocs.bind(store);
    let overtaken: Awaited<ReturnType<typeof activateMobileDevice>> | undefined;
    const spy = vi.spyOn(store, 'listDocs').mockImplementation(async (...args: Parameters<typeof listDocs>) => {
      if (overtaken === undefined) {
        overtaken = null;
        overtaken = await activateMobileDevice('person', second.prefix, MAX_ACTIVE_DEVICES);
      }
      return listDocs(...args);
    });
    const lost = await activateMobileDevice('person', first.prefix, MAX_ACTIVE_DEVICES);
    spy.mockRestore();
    expect(lost).toBeNull();
    expect(overtaken).toMatchObject({ id: second.prefix });
    expect(await verifyApiToken(second.token)).not.toBeNull();
    expect((await listMobileDevices('person')).map(entry => entry.id)).toEqual([second.prefix]);
  });

  it('a later sign-in of the same device still replaces the earlier one', async () => {
    const first = await signIn();
    const second = await signIn();
    expect(await reads(first.access_token)).toBe(false);
    expect(await reads(second.access_token)).toBe(true);
    expect((await listMobileDevices('person')).map(device => device.id)).toEqual([second.device!.id]);
    // A code cannot be activated twice, and a signed-out device cannot be activated again.
    expect(await activateMobileDevice('person', second.device!.id, MAX_ACTIVE_DEVICES)).toBeNull();
    expect(await activateMobileDevice('person', first.device!.id, MAX_ACTIVE_DEVICES)).toBeNull();
    expect(await reads(second.access_token)).toBe(true);
  });

  it('an approval whose code was never exchanged is no credential once the code has expired', async () => {
    const pending = await createMobileDevice('person', { hash: deviceHash('person', DEVICE), name: 'Phone' }, 600_000);
    expect(await getStore().getDoc(paths.apiKeyLookupEntry(pending.prefix))).toMatchObject({ pending_until: expect.any(String) });
    expect(await verifyApiToken(pending.token)).not.toBeNull();
    vi.useFakeTimers({ now: Date.now() + 10 * 60_000 + 1000, toFake: ['Date'] });
    expect(await verifyApiToken(pending.token)).toBeNull();
    // Also inside a token someone managed to wrap it in, and it cannot be activated any more.
    expect(await reads(issueToken({ apiKey: pending.token, audience, kind: 'access', clientId: MOBILE_CLIENT_ID, scope: 'mobile' }).token)).toBe(false);
    vi.useRealTimers();
    const active = await signIn();
    expect(await getStore().getDoc(paths.apiKeyLookupEntry(active.device!.id))).toMatchObject({ pending_until: null });
    vi.useFakeTimers({ now: Date.now() + 60 * 60_000, toFake: ['Date'] });
    expect((await refresh(active.refresh_token)).status).toBe(200);
  });

  it('leaves no device behind for an approval that was never completed', async () => {
    await approve();
    expect(await listMobileDevices('person')).toEqual([]);
    const pending = (await listPersonalConnections('person')).filter(entry => !entry.revoked_at);
    expect(pending).toHaveLength(1);
    vi.useFakeTimers({ now: Date.now() + 11 * 60_000, toFake: ['Date'] });
    session.value = { ...session.value, signedInAtMs: Date.now() };
    await signIn({ device_id: 'another-device-0123456789' });
    const active = (await listPersonalConnections('person')).filter(entry => !entry.revoked_at);
    expect(active).toHaveLength(1);
    expect(active[0]!.id).not.toBe(pending[0]!.id);
  });
});

describe('the access token on the REST API', () => {
  it('works wherever a personal token works, with the person’s own role', async () => {
    const tokens = await signIn();
    const root = await requireAnyApiKey(api('/api/v1/organizations', tokens.access_token));
    expect(root.ok && root.value).toMatchObject({ personalUserId: 'person', mobileApp: true, keyPrefix: tokens.device!.id });
    const site = await requireApiKey(api('/api/v1/sites/site', tokens.access_token, 'org'), 'site');
    expect(site.ok && site.value).toMatchObject({ personalUserId: 'person', orgId: 'org', siteId: 'site', permission: 'write', mobileApp: true, keyPrefix: tokens.device!.id });
    expect(site.ok && site.value.credentialExpiresAtMs).toBeGreaterThan(Date.now());
    expect((await requireApiKey(api('/api/v1/sites/site/pages', tokens.access_token, 'org', 'POST'), 'site')).ok).toBe(true);
    // An editor does not administer the Organization, as in the portal.
    const admin = await requireAnyApiKey(api('/api/v1/organization/members', tokens.access_token, 'org'));
    expect(admin.ok).toBe(false);
    if (!admin.ok) expect(admin.response.status).toBe(403);
    // A Site of an Organization the person does not belong to stays out of reach.
    await getStore().setDoc(paths.org('other'), { name: 'Other', roles_enforced: true });
    await getStore().setDoc(paths.site('other', 'theirs'), { name: 'Theirs' });
    const foreign = await requireApiKey(api('/api/v1/sites/theirs', tokens.access_token, 'other'), 'theirs');
    expect(foreign.ok).toBe(false);
    // Chat routes take a personal caller.
    expect((await apiCaller(api('/api/v1/sites/site/chat/conversations', tokens.access_token, 'org'), 'site')).ok).toBe(true);
    // The media content route of an unpublished Site authenticates the bearer token (it then asks storage).
    const media = await mediaContent({ request: api('/api/sites/site/media/m1/content', tokens.access_token, 'org'), params: { siteId: 'site', mediaId: 'm1' }, cookies: {}, locals: {} } as never) as Response;
    expect([401, 403]).not.toContain(media.status);
    const anonymous = await mediaContent({ request: api('/api/sites/site/media/m1/content', 'trm1_nonsense', 'org'), params: { siteId: 'site', mediaId: 'm1' }, cookies: {}, locals: {} } as never) as Response;
    expect(anonymous.status).toBe(401);
  });

  it('passes the CSRF check on the REST API only', () => {
    const post = (path: string) => enforceCsrf({ request: new Request(`${origin}${path}`, { method: 'POST', headers: { authorization: 'Bearer trm1_abc' } }), url: new URL(`${origin}${path}`) });
    expect(post('/api/v1/sites/site/pages')).toBeNull();
    expect(post('/api/v1/organizations')).toBeNull();
    expect(post('/api/orgs/create')?.status).toBe(403);
    expect(post('/api/account/api-tokens')?.status).toBe(403);
  });

  it('is refused with the wrong audience, scope, kind or client', async () => {
    const tokens = await signIn();
    const key = verifyToken(tokens.access_token)!.apiKey;
    expect(await reads(tokens.access_token)).toBe(true);
    // The refresh token is no access token.
    expect(await reads(tokens.refresh_token)).toBe(false);
    for (const forged of [
      issueToken({ apiKey: key, audience: `${origin}/api/mcp`, kind: 'access', clientId: MOBILE_CLIENT_ID, scope: 'mobile' }),
      issueToken({ apiKey: key, audience, kind: 'access', clientId: MOBILE_CLIENT_ID }),
      issueToken({ apiKey: key, audience, kind: 'access', clientId: signClientId(['https://client.test/callback']), scope: 'mobile' }),
      issueToken({ apiKey: key, audience: 'https://other.test/api/v1', kind: 'access', clientId: MOBILE_CLIENT_ID, scope: 'mobile' }),
    ]) expect(await reads(forged.token)).toBe(false);
    // The device's own key is never accepted as an API key, on the REST API or the MCP endpoint.
    expect(await reads(key)).toBe(false);
    expect((await requireApiKey(api('/api/v1/sites/site', key, 'org'), 'site')).ok).toBe(false);
    expect((await mcp(key)).status).toBe(401);
  });

  it('is not accepted by the MCP endpoint, and an MCP token is not accepted by the REST API', async () => {
    const tokens = await signIn();
    expect((await mcp(tokens.access_token)).status).toBe(401);
    // Even re-addressed to the MCP audience, a device is no MCP connection.
    const key = verifyToken(tokens.access_token)!.apiKey;
    expect((await mcp(issueToken({ apiKey: key, audience: `${origin}/api/mcp`, kind: 'access', clientId: MOBILE_CLIENT_ID }).token)).status).toBe(401);
    const { token: connection } = await createPersonalConnection('person', 'MCP: client');
    const mcpToken = issueToken({ apiKey: connection, audience: `${origin}/api/mcp`, kind: 'access', clientId: 'client' });
    expect((await mcp(mcpToken.token)).status).not.toBe(401);
    expect(await reads(mcpToken.token)).toBe(false);
    expect((await requireApiKey(api('/api/v1/sites/site', mcpToken.token, 'org'), 'site')).ok).toBe(false);
    // An MCP connection's key inside a token shaped like the app's is still no device.
    expect(await reads(issueToken({ apiKey: connection, audience, kind: 'access', clientId: MOBILE_CLIENT_ID, scope: 'mobile' }).token)).toBe(false);
  });

  it('stops at once when the device is revoked in the portal', async () => {
    const tokens = await signIn();
    expect(await reads(tokens.access_token)).toBe(true);
    const response = await revokeInPortal({ request: form('/api/account/ai-connections', { connection_id: tokens.device!.id, from: 'account' }, { Origin: origin }), cookies: {} } as never) as Response;
    expect(response.headers.get('location')).toBe('/app/settings/account?device_signed_out=1');
    expect(await reads(tokens.access_token)).toBe(false);
    expect((await refresh(tokens.refresh_token)).status).toBe(400);
    expect(await listMobileDevices('person')).toEqual([]);
  });

  it('stops for a disabled account, an unconfirmed address and after a password change', async () => {
    const tokens = await signIn();
    const user = 'auth_user/person';
    vi.stubEnv('AUTH_SECRET', 'test-auth-secret-0123456789abcdef-0123456789');
    await getStore().setDoc(user, { email: 'person@example.test', emailVerified: true });
    expect(await reads(tokens.access_token)).toBe(true);
    await getStore().setDoc(user, { email: 'person@example.test', emailVerified: true, disabled: true });
    expect(await reads(tokens.access_token)).toBe(false);
    expect((await refresh(tokens.refresh_token)).status).toBe(400);
    await getStore().setDoc(user, { email: 'person@example.test', emailVerified: false });
    expect(await reads(tokens.access_token)).toBe(false);
    await getStore().setDoc(user, { email: 'person@example.test', emailVerified: true, credentialsValidAfter: new Date(Date.now() + 1000).toISOString() });
    expect(await reads(tokens.access_token)).toBe(false);
    await getStore().deleteDoc(user);
    expect(await reads(tokens.access_token)).toBe(false);
  });

  it('expires after an hour and is renewed with the refresh token', async () => {
    const tokens = await signIn();
    vi.useFakeTimers({ now: Date.now() + 61 * 60_000, toFake: ['Date'] });
    expect(await reads(tokens.access_token)).toBe(false);
    const renewed = await refresh(tokens.refresh_token);
    expect(renewed.status).toBe(200);
    const next = await renewed.json() as Tokens;
    expect(next.scope).toBe('mobile');
    expect(await reads(next.access_token)).toBe(true);
    // A refresh token works years later: the device stays signed in until it is revoked.
    vi.setSystemTime(Date.now() + 3 * 365 * 86_400_000);
    expect((await refresh(next.refresh_token)).status).toBe(200);
  });

  it('leaves read-only and limited personal tokens as they were', async () => {
    const limited = await createPersonalConnection('person', 'Script', 'api_token', { read_only: true, allowed_org_ids: ['org'] });
    const read = await requireApiKey(api('/api/v1/sites/site', limited.token, 'org'), 'site');
    expect(read.ok && read.value).toMatchObject({ permission: 'read' });
    expect(read.ok && read.value.mobileApp).toBeUndefined();
    const write = await requireApiKey(api('/api/v1/sites/site/pages', limited.token, 'org', 'POST'), 'site');
    expect(write.ok).toBe(false);
    const elsewhere = await requireAnyApiKey(api('/api/v1/access', limited.token, 'other'));
    expect(!elsewhere.ok && elsewhere.response.status).toBe(403);
  });
});

describe('the provider session that approved a device', () => {
  it('is recorded on the device and never shown', async () => {
    providerSession.sid = 'op-session-1';
    const first = await signIn();
    providerSession.sid = null;
    const second = await signIn({ device_id: 'another-device-0123456789' });
    const records = await listPersonalConnections('person') as Array<{ id: string; oidc_sid?: string }>;
    expect(records.find(record => record.id === first.device!.id)?.oidc_sid).toBe('op-session-1');
    expect(records.find(record => record.id === second.device!.id)).not.toHaveProperty('oidc_sid');
    const listed = await (devicesRoute as (context: never) => Promise<Response>)({ request: api('/api/v1/account/devices', first.access_token) } as never);
    expect(JSON.stringify(await listed.json())).not.toContain('op-session-1');
  });
});

describe('refresh tokens', () => {
  it('are limited per device, so people behind one address do not use up each other’s budget', async () => {
    const phone = await signIn();
    const tablet = await signIn({ device_id: 'another-device-0123456789' });
    // Guesses and unsigned tokens from the same address use up the budget of everything else.
    let guesses = 0;
    for (;;) {
      const guess = await refresh(`trm1_${'x'.repeat(40)}.${guesses}`);
      if (guess.status === 429) break;
      expect(guess.status).toBe(400);
      expect(++guesses).toBeLessThanOrEqual(120);
    }
    // 120 a minute for the address, of which the two sign-ins above took two.
    expect(guesses).toBe(118);
    expect((await exchange('no-such-code')).status).toBe(429);
    // A device with its own refresh token is not affected. Repeating one refresh is answered ten times a minute.
    for (let attempt = 1; attempt <= 10; attempt += 1) expect((await refresh(phone.refresh_token)).status, `attempt ${attempt}`).toBe(200);
    const stopped = await refresh(phone.refresh_token);
    expect(stopped.status).toBe(429);
    expect(Number(stopped.headers.get('retry-after'))).toBeGreaterThan(0);
    // Its successor is the same connection, so the same budget; the other device has its own.
    expect((await refresh(tablet.refresh_token)).status).toBe(200);
    expect(await reads(phone.access_token)).toBe(true);
    // The limit signed nobody out: after the minute the device refreshes again.
    vi.useFakeTimers({ now: Date.now() + 61_000, toFake: ['Date'] });
    expect((await exchange('no-such-code')).status).toBe(400);
  });

  it('rotate, and a reused one signs the device out', async () => {
    const tokens = await signIn();
    const first = await refresh(tokens.refresh_token);
    expect(first.status).toBe(200);
    const rotated = await first.json() as Tokens;
    expect(rotated.refresh_token).not.toBe(tokens.refresh_token);
    // The token just rotated is accepted again for a minute and names the same successor.
    const retried = await refresh(tokens.refresh_token);
    expect(retried.status).toBe(200);
    expect(verifyToken((await retried.json() as Tokens).refresh_token)!.jti).toBe(verifyToken(rotated.refresh_token)!.jti);
    vi.useFakeTimers({ now: Date.now() + 2 * 60_000, toFake: ['Date'] });
    const replayed = await refresh(tokens.refresh_token);
    expect(replayed.status).toBe(400);
    expect((await replayed.json()).error).toBe('invalid_grant');
    expect(await reads(rotated.access_token)).toBe(false);
    expect((await refresh(rotated.refresh_token)).status).toBe(400);
    expect(await listMobileDevices('person')).toEqual([]);
  });

  it('are bound to the app’s client and never cross to MCP', async () => {
    const tokens = await signIn();
    const other = signClientId(['https://client.test/callback']);
    expect((await refresh(tokens.refresh_token, other)).status).toBe(400);
    expect((await refresh(tokens.access_token)).status).toBe(400);
    // An MCP refresh token is not renewed as the app, and a device's key is not renewed as MCP.
    const { token: connection } = await createPersonalConnection('person', 'MCP: client');
    const mcpRefresh = issueToken({ apiKey: connection, audience: `${origin}/api/mcp`, kind: 'refresh', clientId: other });
    expect((await refresh(mcpRefresh.token)).status).toBe(400);
    expect((await refresh(mcpRefresh.token, other)).status).toBe(200);
    const key = verifyToken(tokens.refresh_token)!.apiKey;
    expect((await refresh(issueToken({ apiKey: key, audience: `${origin}/api/mcp`, kind: 'refresh', clientId: other }).token, other)).status).toBe(400);
    // None of the refused attempts signed the device out.
    expect(await reads(tokens.access_token)).toBe(true);
  });
});

describe('devices', () => {
  it('replaces the earlier sign-in from the same device', async () => {
    const first = await signIn();
    const second = await signIn({ device_name: 'Work phone' });
    expect(await reads(first.access_token)).toBe(false);
    expect((await refresh(first.refresh_token)).status).toBe(400);
    expect(await reads(second.access_token)).toBe(true);
    expect((await listMobileDevices('person')).map(device => device.name)).toEqual(['Work phone']);
  });

  it('also ends sign-ins of the same device that no slot remembers, and counts them out of the limit', async () => {
    // Devices activated before the slot existed: active entries with the device's hash and no slot document.
    const first = await signIn();
    await getStore().deleteDoc(`personal_connections/person/devices/${deviceHash('person', DEVICE)}`);
    const second = await signIn();
    await getStore().deleteDoc(`personal_connections/person/devices/${deviceHash('person', DEVICE)}`);
    const other = await signIn({ device_id: 'another-device-0123456789' });
    expect(await reads(first.access_token)).toBe(false);
    expect(await reads(second.access_token)).toBe(true);
    const third = await signIn({ device_name: 'Work phone' });
    expect(await reads(first.access_token)).toBe(false);
    expect(await reads(second.access_token)).toBe(false);
    expect((await refresh(second.refresh_token)).status).toBe(400);
    expect(await reads(third.access_token)).toBe(true);
    // Another device of the same person stays.
    expect(await reads(other.access_token)).toBe(true);
    expect((await listMobileDevices('person')).map(device => device.name).sort()).toEqual(['Pascal’s iPhone', 'Work phone'].sort());
  });

  it('keeps another person’s device with the same id', async () => {
    const mine = await signIn();
    session.value = { userId: 'colleague', email: 'colleague@example.test', orgId: 'org', authSource: 'account', signedInAtMs: Date.now() };
    const theirs = await signIn();
    expect(await reads(mine.access_token)).toBe(true);
    expect(await reads(theirs.access_token)).toBe(true);
    expect(deviceHash('person', DEVICE)).not.toBe(deviceHash('colleague', DEVICE));
    expect(await listMobileDevices('person')).toHaveLength(1);
    expect(await listMobileDevices('colleague')).toHaveLength(1);
    // Neither can revoke the other's device in the portal.
    expect(await revokePersonalConnection('person', theirs.device!.id)).toBe(false);
    expect(await reads(theirs.access_token)).toBe(true);
  });

  it('are not blocked by API tokens, and beyond the limit the one used longest ago is signed out', async () => {
    for (let index = 0; index < 20; index++) await createPersonalConnection('person', `Token ${index}`, 'api_token');
    const oldest = await signIn({ device_id: 'device-number-000000' });
    await getStore().updateDoc(`personal_connections/person/connections/${oldest.device!.id}`, { last_used_at: '2020-01-01T00:00:00.000Z' });
    for (let index = 1; index < MAX_ACTIVE_DEVICES; index++) {
      const key = await import('../../lib/api-keys').then(keys => keys.createMobileDevice('person', { hash: deviceHash('person', `device-number-${String(index).padStart(6, '0')}`), name: `Device ${index}` }, 600_000));
      await import('../../lib/api-keys').then(keys => keys.activateMobileDevice('person', key.prefix, MAX_ACTIVE_DEVICES));
    }
    expect(await listMobileDevices('person')).toHaveLength(MAX_ACTIVE_DEVICES);
    expect(await reads(oldest.access_token)).toBe(true);
    const newest = await signIn({ device_id: 'device-number-999999' });
    expect(await listMobileDevices('person')).toHaveLength(MAX_ACTIVE_DEVICES);
    expect(await reads(oldest.access_token)).toBe(false);
    expect(await reads(newest.access_token)).toBe(true);
    expect((await listPersonalConnections('person')).filter(entry => entry.kind === 'api_token' && !entry.revoked_at)).toHaveLength(20);
  });

  it('accepts a plain one-line name only', () => {
    expect(deviceName('  Pascal’s   iPhone ')).toBe('Pascal’s iPhone');
    expect(deviceName('a\u0000b')).toBeNull();
    expect(deviceName('<img>')).toBeNull();
    expect(deviceName(7)).toBeNull();
  });
});

describe('sign-out in the app', () => {
  it('revokes that device only, with either token', async () => {
    const phone = await signIn();
    const tablet = await signIn({ device_id: 'tablet-0123456789abcdef', device_name: 'Tablet' });
    const { token: connection } = await createPersonalConnection('person', 'MCP: client');
    const response = await revoke(phone.refresh_token);
    expect(response.status).toBe(200);
    expect(await reads(phone.access_token)).toBe(false);
    expect((await refresh(phone.refresh_token)).status).toBe(400);
    expect(await reads(tablet.access_token)).toBe(true);
    expect(await verifyApiToken(connection)).not.toBeNull();
    expect((await revoke(tablet.access_token)).status).toBe(200);
    expect(await reads(tablet.access_token)).toBe(false);
    expect(await listMobileDevices('person')).toEqual([]);
  });

  it('answers 200 for a token it does not know, and does nothing for another client', async () => {
    const tokens = await signIn();
    expect((await revoke('trm1_nonsense')).status).toBe(200);
    expect((await revoke(tokens.refresh_token, signClientId(['https://client.test/callback']))).status).toBe(200);
    expect(await reads(tokens.access_token)).toBe(true);
    expect((await revokeRoute({ request: form('/api/mcp/oauth/revoke', { token: tokens.refresh_token }) } as never) as Response).status).toBe(400);
    expect(await reads(tokens.access_token)).toBe(true);
  });

  it('ends an MCP connection for the client it was issued to', async () => {
    const client = signClientId(['https://client.test/callback']);
    const { token: connection } = await createPersonalConnection('person', 'MCP: client');
    const mcpRefresh = issueToken({ apiKey: connection, audience: `${origin}/api/mcp`, kind: 'refresh', clientId: client });
    expect((await revoke(mcpRefresh.token)).status).toBe(200);
    expect(await verifyApiToken(connection)).not.toBeNull();
    expect((await revoke(mcpRefresh.token, client)).status).toBe(200);
    expect(await verifyApiToken(connection)).toBeNull();
  });
});

describe('discovery in GET /api/version', () => {
  const read = async () => (await (await version({ request: new Request(`${origin}/api/version`) } as never) as Response).json()).mobile_app;

  it('names the client, the addresses and the device parameters, and nothing secret', async () => {
    const body = await read();
    expect(body).toEqual({
      client_id: 'typeroll-mobile', redirect_uri: 'typerollmobile://oauth', redirect_uris: ['typerollmobile://oauth'], scope: 'mobile', resource: audience,
      authorization_endpoint: `${origin}/api/mcp/oauth/authorize`, token_endpoint: `${origin}/api/mcp/oauth/token`, revocation_endpoint: `${origin}/api/mcp/oauth/revoke`,
      code_challenge_method: 'S256', device_id_parameter: 'device_id', device_name_parameter: 'device_name', device_platform_parameter: 'device_platform',
      device_platforms: ['ios', 'android'], account_deletion_url: `${origin}/account/delete`,
    });
    expect(JSON.stringify(body)).not.toContain('synthetic-mobile-app-signing-key');
  });

  it('is null without a signing key', async () => {
    vi.stubEnv('MCP_OAUTH_SIGNING_KEY', '');
    expect(await read()).toBeNull();
  });

  it('names the provider’s account deletion page only when one is configured', () => {
    const ask = new Request(`${origin}/api/version`);
    const env = { MCP_OAUTH_SIGNING_KEY: 'x'.repeat(32), PORTAL_PUBLIC_URL: origin };
    expect(mobileAppDiscovery(ask, 'provider_only', env)).not.toHaveProperty('account_deletion_url');
    expect(mobileAppDiscovery(ask, 'provider_only', { ...env, OIDC_SIGNIN_ACCOUNT_DELETION_URL: 'https://id.example.test/account/delete' })).toMatchObject({ account_deletion_url: 'https://id.example.test/account/delete' });
    expect(mobileAppDiscovery(ask, 'provider_only', { ...env, OIDC_SIGNIN_ACCOUNT_DELETION_URL: 'http://id.example.test/delete' })).not.toHaveProperty('account_deletion_url');
    expect(mobileAppDiscovery(ask, 'provider_only', { ...env, OIDC_SIGNIN_ACCOUNT_DELETION_URL: 'javascript:alert(1)' })).not.toHaveProperty('account_deletion_url');
    expect(mobileAppDiscovery(ask, 'unavailable', env)).toBeNull();
  });
});

describe('an event stream opened with an access token', () => {
  const stream = () => new Response(new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(new TextEncoder().encode('event: change\ndata: {}\n\n')); } }),
    { headers: { 'Content-Type': 'text/event-stream; charset=utf-8' } });

  it('ends when the token does', async () => {
    const response = endStreamAt(stream(), Date.now() + 40);
    expect(response.headers.get('content-type')).toContain('text/event-stream');
    const reader = response.body!.getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).toContain('event: change');
    const started = Date.now();
    expect((await reader.read()).done).toBe(true);
    expect(Date.now() - started).toBeLessThan(2000);
  });

  /** Let the store's real file reads behind a check finish while timers are faked. */
  const settle = async () => { for (let turn = 0; turn < 50; turn++) await new Promise(resolve => setImmediate(resolve)); };

  it('ends within a check interval once the device is signed out, the account disabled or the password changed', async () => {
    for (const ending of ['signed out', 'disabled', 'password changed'] as const) {
      vi.useRealTimers();
      vi.stubEnv('AUTH_SECRET', 'test-auth-secret-0123456789abcdef-0123456789');
      await getStore().setDoc('auth_user/person', { email: 'person@example.test', emailVerified: true });
      const tokens = await signIn({ device_id: `device-for-${ending.replace(' ', '-')}-0123` });
      const guard = await requireApiKey(api('/api/v1/sites/site', tokens.access_token, 'org'), 'site');
      if (!guard.ok) throw new Error('the device reads the Site');
      expect(guard.value.credentialStillValid).toEqual(expect.any(Function));
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
      let push!: (text: string) => void;
      const source = new Response(new ReadableStream<Uint8Array>({ start(controller) { push = text => controller.enqueue(new TextEncoder().encode(text)); } }));
      const reader = endStreamAt(source, guard.value.credentialExpiresAtMs, { stillValid: guard.value.credentialStillValid }).body!.getReader();
      push('event: change\ndata: {"n":1}\n\n');
      expect(new TextDecoder().decode((await reader.read()).value)).toContain('"n":1');
      // A check that finds the device signed in keeps the stream open.
      await vi.advanceTimersByTimeAsync(STREAM_CREDENTIAL_CHECK_MS + 1000);
      await settle();
      push('event: change\ndata: {"n":2}\n\n');
      expect(new TextDecoder().decode((await reader.read()).value)).toContain('"n":2');
      if (ending === 'signed out') await revokePersonalConnection('person', tokens.device!.id);
      else if (ending === 'disabled') await getStore().updateDoc('auth_user/person', { disabled: true });
      else await getStore().updateDoc('auth_user/person', { credentialsValidAfter: new Date(Date.now() + 1000).toISOString() });
      await vi.advanceTimersByTimeAsync(STREAM_CREDENTIAL_CHECK_MS + 1000);
      // The check reads real files, so the end is awaited instead of counted in turns of the loop.
      const next = await reader.read();
      expect(next.done, ending).toBe(true);
      expect(next.value).toBeUndefined();
      // The source was cancelled with the stream: nothing more can be sent through it.
      expect(() => push('event: change\ndata: {"secret":"after"}\n\n')).toThrow();
    }
  });

  it('ends when the credential cannot be checked', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const source = new Response(new ReadableStream<Uint8Array>({ start() { /* stays open */ } }));
    const reader = endStreamAt(source, undefined, { stillValid: async () => { throw new Error('store unavailable'); } }).body!.getReader();
    await vi.advanceTimersByTimeAsync(STREAM_CREDENTIAL_CHECK_MS + 1000);
    expect((await reader.read()).done).toBe(true);
  });

  it('is left alone for a credential without an expiry, and ends with its source', async () => {
    const untouched = stream();
    expect(endStreamAt(untouched, undefined)).toBe(untouched);
    const finite = endStreamAt(new Response('event: change\ndata: {}\n\n'), Date.now() + 60_000);
    expect(await finite.text()).toContain('event: change');
  });
});

describe('the https callback (app link)', () => {
  const APP_LINK = `${origin}/mobile-app/oauth`;
  const IOS = 'ABCDE12345.com.example.app';
  const FINGERPRINT = Array.from({ length: 32 }, (_, index) => index.toString(16).padStart(2, '0').toUpperCase()).join(':');
  const configure = (extra: Record<string, string> = {}) => {
    vi.stubEnv('MOBILE_APP_IOS_APP_IDS', IOS);
    vi.stubEnv('MOBILE_APP_ANDROID_PACKAGE', 'com.example.app');
    vi.stubEnv('MOBILE_APP_ANDROID_CERT_FINGERPRINTS', FINGERPRINT.toLowerCase());
    for (const [name, value] of Object.entries(extra)) vi.stubEnv(name, value);
  };
  const discovered = async () => (await (await (version as (context: never) => Promise<Response>)({ request: new Request(`${origin}/api/version`) } as never)).json() as { mobile_app: { redirect_uri: string; redirect_uris: string[] } | null }).mobile_app;
  const get = (route: unknown) => (route as (context: never) => Response)({ request: new Request(origin) } as never);
  const consentVia = (redirect: string) => consent({ redirect_uri: redirect });

  it('is off until the app’s identities are configured: only the custom scheme, no association files, no page', async () => {
    expect(await discovered()).toMatchObject({ redirect_uri: MOBILE_REDIRECT_URI, redirect_uris: [MOBILE_REDIRECT_URI] });
    expect((await ask({ redirect_uri: APP_LINK })).status).toBe(400);
    expect((await consentVia(APP_LINK)).status).toBe(400);
    for (const route of [appleAssociation, assetLinks, appLinkPage]) expect(get(route).status).toBe(404);
  });

  it('is advertised first and accepted beside the custom scheme, exactly, with the code bound to the one used', async () => {
    configure();
    expect(await discovered()).toMatchObject({ redirect_uri: APP_LINK, redirect_uris: [APP_LINK, MOBILE_REDIRECT_URI] });
    for (const refused of [`${APP_LINK}/`, `${APP_LINK}?x=1`, `${APP_LINK}#x`, `${origin}/mobile-app/other`, 'https://evil.example/mobile-app/oauth', `http://portal.test/mobile-app/oauth`, `${origin}/MOBILE-APP/oauth`, `https://portal.test:8443/mobile-app/oauth`]) {
      expect((await ask({ redirect_uri: refused })).status, refused).toBe(400);
    }
    // The approval checks the same (a person approves ten times in ten minutes, so only two are tried here).
    for (const refused of [`${APP_LINK}/`, 'https://evil.example/mobile-app/oauth']) expect((await consentVia(refused)).status, refused).toBe(400);
    expect((await ask({ redirect_uri: APP_LINK })).status).toBe(302);
    const approved = await consentVia(APP_LINK);
    expect(approved.status).toBe(302);
    const location = new URL(approved.headers.get('location')!);
    expect(`${location.origin}${location.pathname}`).toBe(APP_LINK);
    expect(approved.headers.get('referrer-policy')).toBe('no-referrer');
    const code = location.searchParams.get('code')!;
    // The code was issued for the https callback: an exchange that names the custom scheme is refused.
    expect((await exchange(code)).status).toBe(400);
    const tokens = await exchange(code, { redirect_uri: APP_LINK });
    expect(tokens.status).toBe(200);
    expect(await reads(((await tokens.json()) as Tokens).access_token)).toBe(true);
    // And a code issued for the custom scheme is not exchanged as the https callback.
    expect((await exchange(await approve({ device_id: 'scheme-build-0123456789' }), { redirect_uri: APP_LINK })).status).toBe(400);
    // An older build keeps using the custom scheme.
    expect((await signIn({ device_id: 'older-build-0123456789' })).access_token).toBeTruthy();
  });

  it('can be the only callback: with MOBILE_APP_REQUIRE_APP_LINK the custom scheme is refused', async () => {
    configure({ MOBILE_APP_REQUIRE_APP_LINK: 'on' });
    expect(await discovered()).toMatchObject({ redirect_uri: APP_LINK, redirect_uris: [APP_LINK] });
    expect((await ask()).status).toBe(400);
    expect((await consent()).status).toBe(400);
    expect((await consentVia(APP_LINK)).status).toBe(302);
  });

  it('serves the association files from the configured identities, for that path only', async () => {
    configure();
    const apple = get(appleAssociation);
    expect(apple.status).toBe(200);
    expect(apple.headers.get('content-type')).toBe('application/json');
    expect(apple.headers.get('location')).toBeNull();
    expect(await apple.json()).toEqual({ applinks: { details: [{ appIDs: [IOS], components: [{ '/': '/mobile-app/oauth', comment: 'Typeroll app sign-in' }] }] } });
    const android = get(assetLinks);
    expect(android.status).toBe(200);
    expect(android.headers.get('content-type')).toBe('application/json');
    expect(await android.json()).toEqual([{ relation: ['delegate_permission/common.handle_all_urls'], target: { namespace: 'android_app', package_name: 'com.example.app', sha256_cert_fingerprints: [FINGERPRINT] } }]);
    // One platform alone serves only its own file.
    vi.stubEnv('MOBILE_APP_ANDROID_PACKAGE', '');
    vi.stubEnv('MOBILE_APP_ANDROID_CERT_FINGERPRINTS', '');
    expect(get(assetLinks).status).toBe(404);
    expect(get(appleAssociation).status).toBe(200);
    expect(mobileRedirectUris(new Request(origin))).toEqual([APP_LINK, MOBILE_REDIRECT_URI]);
  });

  it('shows a page that gives the code to nobody when a browser opens the callback', async () => {
    configure();
    const page = (appLinkPage as (context: never) => Response)({ request: new Request(`${APP_LINK}?code=secret-code&state=s`), url: new URL(`${APP_LINK}?code=secret-code&state=s`) } as never);
    expect(page.status).toBe(200);
    expect(page.headers.get('cache-control')).toBe('no-store');
    expect(page.headers.get('referrer-policy')).toBe('no-referrer');
    expect(page.headers.get('content-security-policy')).toContain("default-src 'none'");
    expect(page.headers.get('location')).toBeNull();
    const html = await page.text();
    expect(html).toContain('Open the Typeroll app');
    for (const leak of ['secret-code', 'typerollmobile', '<script', '<a ', 'src=', 'href=', 'http']) expect(html, leak).not.toContain(leak);
  });

  it('keeps the path from every other client', async () => {
    const register = (body: unknown) => (registerClient as (context: never) => Promise<Response>)({ request: new Request(`${origin}/api/mcp/oauth/register`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }) } as never);
    for (const uri of [APP_LINK, `${APP_LINK}/`, `${APP_LINK}/x`, `${APP_LINK}?x=1`, `${origin}/Mobile-App/OAuth`, `${origin}//mobile-app/oauth`, `${origin}/mobile-app/%6fauth`, `${origin}/mobile-app/oauth/%zz`]) {
      const refused = await register({ redirect_uris: [uri] });
      expect(refused.status, uri).toBe(400);
      expect(validRedirectUri(uri, origin), uri).toBe(false);
    }
    // Only on this portal: the same path on another host, on a local port or under a client's own scheme is
    // that client's own address, as it was before the app had a callback here. So is one with an escape that cannot be read.
    for (const uri of ['https://other.example/mobile-app/oauth', 'https://other.example/mobile-app/oauth/done', 'http://localhost:3000/mobile-app/oauth', 'http://127.0.0.1:8123/mobile-app/oauth', 'com.vendor.client://mobile-app/oauth', 'vendor.client:/mobile-app/oauth', 'https://other.example/mobile-app/%zz']) {
      expect(validRedirectUri(uri, origin), uri).toBe(true);
      expect(validRedirectUri(uri), uri).toBe(true);
      const registered = await register({ redirect_uris: [uri] });
      expect(registered.status, uri).toBe(201);
    }
    // What the usual validation refuses stays refused.
    for (const uri of ['not a url', 'http://other.example/mobile-app/oauth', 'cursor://mobile-app/oauth', MOBILE_REDIRECT_URI]) expect(validRedirectUri(uri, origin), uri).toBe(false);
    expect((await register({ redirect_uris: ['https://client.test/mobile-app-other/oauth'] })).status).toBe(201);
    // A client id that was signed with the path anyway is not accepted at approval.
    const forged = signClientId([APP_LINK]);
    const refused = await consent({ client_id: forged, redirect_uri: APP_LINK, scope: 'mcp' });
    expect(refused.status).toBe(400);
  });

  it('reads the identities strictly, and signs no app in when they are wrong', async () => {
    const good = { MOBILE_APP_IOS_APP_IDS: `${IOS}, ZYXWV98765.org.example.other`, MOBILE_APP_ANDROID_PACKAGE: 'com.example.app', MOBILE_APP_ANDROID_CERT_FINGERPRINTS: FINGERPRINT };
    expect(mobileAppLinks({})).toBeNull();
    expect(mobileAppLinks(good)).toEqual({ iosAppIds: [IOS, 'ZYXWV98765.org.example.other'], android: { packageName: 'com.example.app', fingerprints: [FINGERPRINT] }, required: false });
    expect(mobileAppLinks({ ...good, MOBILE_APP_REQUIRE_APP_LINK: 'on' })!.required).toBe(true);
    for (const bad of [
      { MOBILE_APP_IOS_APP_IDS: 'com.example.app' }, { MOBILE_APP_IOS_APP_IDS: 'abcde12345.com.example.app' }, { MOBILE_APP_IOS_APP_IDS: 'ABCDE12345.*' },
      { MOBILE_APP_IOS_APP_IDS: 'ABCDE12345.com.example.app"}' }, { MOBILE_APP_IOS_APP_IDS: 'ABCDE1234.com.example.app' },
      { MOBILE_APP_ANDROID_PACKAGE: 'com.example.app' }, { MOBILE_APP_ANDROID_CERT_FINGERPRINTS: FINGERPRINT },
      { MOBILE_APP_ANDROID_PACKAGE: 'example', MOBILE_APP_ANDROID_CERT_FINGERPRINTS: FINGERPRINT },
      { MOBILE_APP_ANDROID_PACKAGE: 'com.example.app', MOBILE_APP_ANDROID_CERT_FINGERPRINTS: FINGERPRINT.slice(3) },
      { MOBILE_APP_ANDROID_PACKAGE: 'com.example.app', MOBILE_APP_ANDROID_CERT_FINGERPRINTS: FINGERPRINT.replaceAll(':', '') },
      { MOBILE_APP_REQUIRE_APP_LINK: 'on' }, { ...good, MOBILE_APP_REQUIRE_APP_LINK: 'yes' },
    ]) expect(() => mobileAppLinks(bad), JSON.stringify(bad)).toThrow(/MOBILE_APP_/);
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.stubEnv('MOBILE_APP_IOS_APP_IDS', 'not-an-app-id');
    expect(await discovered()).toBeNull();
    expect((await ask()).status).toBe(400);
    expect(get(appleAssociation).status).toBe(404);
    expect(get(appLinkPage).status).toBe(404);
    expect(logged).toHaveBeenCalled();
    logged.mockRestore();
    // No https callback on a portal that is not https.
    vi.stubEnv('MOBILE_APP_IOS_APP_IDS', IOS);
    vi.stubEnv('PORTAL_PUBLIC_URL', 'http://localhost:4321');
    expect(mobileRedirectUris(new Request('http://localhost:4321'))).toEqual([MOBILE_REDIRECT_URI]);
  });
});
