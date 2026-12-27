import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import crypto from 'node:crypto';
import { paths } from '@typeroll/shared';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { getStore } from '../../lib/datastore';
import { rememberOrganization } from '../../lib/organization-session';
import { signClientId, issueToken, verifyToken } from '../../lib/mcp-tokens';
import { createPersonalConnection } from '../../lib/api-keys';
import { getPortalAuth, _resetPortalAuthForTests } from '../../lib/identity/portal-auth';

// The person approving: signed in recently unless a test says otherwise.
const session = vi.hoisted(() => ({ value: { userId: 'person', email: 'person@example.test', orgId: 'org', authSource: 'account', signedInAtMs: Date.now() } as Record<string, unknown> }));
vi.mock('../../lib/auth', () => ({ getSession: async () => ({ ...session.value }) }));

const { POST: complete } = await import('../../pages/api/mcp/oauth/complete');
const { POST: tokenRoute } = await import('../../pages/api/mcp/oauth/token');
const { GET: authorize } = await import('../../pages/api/mcp/oauth/authorize');
const { GET: metadata } = await import('../../pages/.well-known/oauth-authorization-server');
const { POST: hostedMcp } = await import('../../pages/api/mcp/index');
const { POST: registerRoute } = await import('../../pages/api/build-agents/index');
const { GET: buildsApi } = await import('../../pages/api/v1/publishing/builds');

const origin = 'https://portal.test';
const callback = 'http://127.0.0.1:53111/callback';
const verifier = 'synthetic-build-agent-verifier-with-at-least-43-characters';
const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');

function consent(fields: Record<string, string>) {
  return complete({ request: new Request(`${origin}/api/mcp/oauth/complete`, { method: 'POST', headers: { Origin: origin },
    body: new URLSearchParams({ decision: 'allow', redirect_uri: callback, code_challenge: challenge, code_challenge_method: 'S256', scope: 'build_agent', ...fields }) }) } as never) as Promise<Response>;
}
function exchange(code: string, clientId: string, extra: Record<string, string> = {}) {
  return tokenRoute({ request: new Request(`${origin}/api/mcp/oauth/token`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: callback, client_id: clientId, ...extra }) }) } as never) as Promise<Response>;
}
async function approve(target = 'org:org') {
  const clientId = signClientId([callback]);
  const response = await consent({ client_id: clientId, build_agent_target: target });
  expect(response.status).toBe(302);
  const code = new URL(response.headers.get('location')!).searchParams.get('code')!;
  return { clientId, code };
}
const register = (token: string, body: Record<string, unknown> = { name: 'Studio Mac', platform: 'darwin', arch: 'arm64', app_version: '0.1.0' }) =>
  registerRoute({ request: new Request(`${origin}/api/build-agents`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) }) } as never) as Promise<Response>;
const mcp = (token: string) => hostedMcp({ request: new Request(`${origin}/api/mcp`, { method: 'POST',
  headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
  body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }) }) } as never) as Promise<Response>;

afterEach(() => { vi.unstubAllEnvs(); _resetPortalAuthForTests(); });

beforeEach(async () => {
  makeTmpFixtures(); await resetDatastore();
  process.env.PORTAL_PUBLIC_URL = origin;
  process.env.MCP_OAUTH_SIGNING_KEY = 'synthetic-build-agent-signing-key-32-characters!!';
  session.value = { userId: 'person', email: 'person@example.test', orgId: 'org', authSource: 'account', signedInAtMs: Date.now() };
  const store = getStore();
  await store.setDoc(paths.org('org'), { name: 'Example Organization', roles_enforced: true });
  await store.setDoc(`${paths.members('org')}/person`, { role: 'owner' });
  await store.setDoc(paths.site('org', 'site'), { name: 'Main Site' });
  await rememberOrganization('person', 'org');
});

describe('build_agent OAuth scope', () => {
  it('is advertised and accepted only with a loopback callback', async () => {
    expect((await (await metadata({ request: new Request(`${origin}/.well-known/oauth-authorization-server`) } as never) as Response).json()).scopes_supported).toEqual(['mcp', 'build_agent', 'mobile']);
    const ask = (redirect: string, extra: Record<string, string> = {}) => authorize({ url: new URL(`${origin}/api/mcp/oauth/authorize?${new URLSearchParams({ response_type: 'code',
      client_id: signClientId([redirect]), redirect_uri: redirect, code_challenge: challenge, code_challenge_method: 'S256', scope: 'build_agent', ...extra })}`),
      request: new Request(`${origin}/api/mcp/oauth/authorize`) } as never) as Promise<Response>;
    expect((await ask(callback)).status).toBe(302);
    expect((await ask('https://client.test/callback')).status).toBe(400);
    expect((await ask('http://127.0.0.1/callback')).status).toBe(400);
    expect((await ask(callback, { resource: `${origin}/api/mcp` })).status).toBe(400);
    expect((await ask(callback, { resource: `${origin}/api/build-agents` })).status).toBe(302);
    expect((await ask(callback, { scope: 'mcp build_agent' })).status).toBe(400);
  });

  it('issues one access token for the approved target, accepted only by the registration endpoint', async () => {
    const { clientId, code } = await approve();
    const response = await exchange(code, clientId);
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toMatchObject({ token_type: 'Bearer', scope: 'build_agent', org_id: 'org', site_id: null });
    expect(body).not.toHaveProperty('refresh_token');
    expect(verifyToken(body.access_token, `${origin}/api/build-agents`)).toMatchObject({ scope: 'build_agent', target: { org_id: 'org', site_id: null } });
    // Not an MCP credential, not an API key.
    expect((await mcp(body.access_token)).status).toBe(401);
    expect((await buildsApi({ request: new Request(`${origin}/api/v1/publishing/builds`, { headers: { authorization: `Bearer ${body.access_token}`, 'Typeroll-Organization': 'org' } }) } as never) as Response).status).toBe(401);
    // Even re-addressed to the MCP audience, a build_agent scope is refused by MCP.
    const forged = issueToken({ apiKey: verifyToken(body.access_token)!.apiKey, audience: `${origin}/api/mcp`, kind: 'access', clientId, scope: 'build_agent', target: { org_id: 'org', site_id: null } });
    expect((await mcp(forged.token)).status).toBe(401);
    const registered = await register(body.access_token);
    expect(registered.status).toBe(201);
    expect(await registered.json()).toMatchObject({ org_id: 'org', scope: { type: 'organization', site_id: null } });
    expect((await register(body.access_token)).status).toBe(409);
  });

  it('refuses MCP tokens, API keys and missing credentials at the registration endpoint', async () => {
    const { token } = await createPersonalConnection('person', 'MCP: client');
    const mcpToken = issueToken({ apiKey: token, audience: `${origin}/api/mcp`, kind: 'access', clientId: 'client' });
    expect((await mcp(mcpToken.token)).status).not.toBe(401);
    expect((await register(mcpToken.token)).status).toBe(401);
    // An MCP-scoped token for the build-agent audience is still not a build_agent grant.
    expect((await register(issueToken({ apiKey: token, audience: `${origin}/api/build-agents`, kind: 'access', clientId: 'client' }).token)).status).toBe(401);
    expect((await register(token)).status).toBe(401);
    expect((await registerRoute({ request: new Request(`${origin}/api/build-agents`, { method: 'POST', body: '{}' }) } as never) as Response).status).toBe(401);
  });

  it('a build_agent code cannot be exchanged as an MCP grant or refreshed', async () => {
    const { clientId, code } = await approve();
    expect((await exchange(code, clientId, { resource: `${origin}/api/mcp` })).status).toBe(400);
    const second = await approve();
    const body = await (await exchange(second.code, second.clientId)).json();
    const refresh = await tokenRoute({ request: new Request(`${origin}/api/mcp/oauth/token`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: body.access_token, client_id: second.clientId }) }) } as never) as Response;
    expect(refresh.status).toBe(400);
  });

  it('requires an owner or admin for an Organization and a Site administrator for a Site', async () => {
    await getStore().setDoc(`${paths.members('org')}/person`, { role: 'editor' });
    const clientId = signClientId([callback]);
    expect((await consent({ client_id: clientId, build_agent_target: 'org:org' })).status).toBe(403);
    expect((await consent({ client_id: clientId, build_agent_target: 'site:org:site' })).status).toBe(403);
    expect((await consent({ client_id: clientId, build_agent_target: 'org:elsewhere' })).status).toBe(403);
    expect((await consent({ client_id: clientId, build_agent_target: 'nonsense' })).status).toBe(400);
    // Without role enforcement every member is treated as a Site admin elsewhere, but never for a build agent.
    await getStore().updateDoc(paths.org('org'), { roles_enforced: false });
    expect((await consent({ client_id: clientId, build_agent_target: 'site:org:site' })).status).toBe(403);
    await getStore().setDoc(`${paths.members('org')}/person`, { role: 'admin' });
    const site = await consent({ client_id: clientId, build_agent_target: 'site:org:site' });
    expect(site.status).toBe(302);
    const body = await (await exchange(new URL(site.headers.get('location')!).searchParams.get('code')!, clientId)).json();
    expect(body).toMatchObject({ org_id: 'org', site_id: 'site' });
    expect(await (await register(body.access_token)).json()).toMatchObject({ scope: { type: 'site', site_id: 'site' }, site_name: 'Main Site' });
  });

  it('asks for the password after an older sign-in, and limits the grant to the Organization', async () => {
    session.value = { ...session.value, signedInAtMs: Date.now() - 60 * 60_000 };
    vi.stubEnv('AUTH_SECRET', 'test-auth-secret-0123456789abcdef-0123456789');
    const context = await getPortalAuth()!.$context;
    await context.internalAdapter.linkAccount({ userId: 'person', providerId: 'credential', accountId: 'person', password: await context.password.hash('correct horse battery') });
    const clientId = signClientId([callback]);
    const stale = await consent({ client_id: clientId, build_agent_target: 'org:org' });
    expect(stale.status).toBe(303);
    expect(stale.headers.get('location')).toContain('/mcp/consent?');
    expect(stale.headers.get('location')).toContain('confirm=password_required');
    expect(await getStore().listDocs('personal_connections/person/connections')).toEqual([]);
    const confirmed = await consent({ client_id: clientId, build_agent_target: 'org:org', password: 'correct horse battery' });
    expect(new URL(confirmed.headers.get('location')!).searchParams.get('code')).toBeTruthy();
    const connections = await getStore().listDocs<{ name: string; allowed_org_ids?: string[]; read_only?: boolean }>('personal_connections/person/connections');
    expect(connections).toEqual([expect.objectContaining({ name: 'Build agent: 127.0.0.1:53111', allowed_org_ids: ['org'], read_only: true })]);
  });
});
