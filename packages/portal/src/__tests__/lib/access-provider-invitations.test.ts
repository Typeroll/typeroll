// Inviting people from the portal while an external access provider decides
// access (lib/access-provider/invitations.ts and its session routes): owners
// only, asked again for every change, through a browser session; the same
// request id on a retry; the provider's refusals as plain text; no address in
// any log; and the Sites a shared access group opens.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { paths } from '@typeroll/shared';

const mocks = vi.hoisted(() => ({ session: vi.fn() }));
vi.mock('astro:middleware', () => ({ defineMiddleware: (handler: unknown) => handler }));
vi.mock('../../lib/data-schema', () => ({ requireCurrentDataSchema: vi.fn() }));
vi.mock('../../lib/auth', async (importOriginal) => ({ ...await importOriginal<typeof import('../../lib/auth')>(), getSession: mocks.session }));

import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { accessProviderDescription, setAccessProviderRuntime } from '../../lib/access-provider';
import { _resetExternalAccessForTests } from '../../lib/access-provider/external';
import { invitationReach, invitationRoles, roleInLanguage } from '../../lib/access-provider/invitations';
import {
  ACCESS_PROVIDER_API, ACCESS_PROVIDER_VERSION, type AccessGroup, type AccessInvitation, type AccessInvitationsQuery, type AccessInvite, type AccessOrganization,
  type AccessProviderDescription, type AccessProviderMethods, type AccessResult, type PersonAccess,
} from '../../lib/access-provider/contract';
import { createPersonalConnection } from '../../lib/api-keys';
import { getStore } from '../../lib/datastore';
import { onRequest } from '../../middleware';
import { GET as list, POST as invite } from '../../pages/api/orgs/[orgId]/access-invitations/index';
import { POST as revoke } from '../../pages/api/orgs/[orgId]/access-invitations/revoke';
import { POST as apiInvite } from '../../pages/api/v1/organization/invites';

type Handler = (context: never) => Promise<Response> | Response;
const ORIGIN = 'https://portal.example.test';
const INVITED = 'new.person@client.example.test';
const REQUEST = '3b1f8a52-6c0e-4f43-9a55-0d6f2c1b7e10';
const ADMIN = ['typeroll.site.read', 'typeroll.site.write', 'typeroll.site.admin'] as AccessGroup['capabilities'];
const ROLES = [
  { id: 'admin', name: 'Administrator', internal: true },
  { id: 'editor', name: 'Editor', description: 'Edits every Site.', internal: true },
  { id: 'client_editor', name: 'Client editor', internal: false },
];

let role: AccessOrganization['role'];
let invitations: AccessInvitation[];
let refusal: string | null;
let supported: boolean;
let mails: number;
let byRequest: Map<string, AccessInvitation>;
let logs: string[];
let service: AccessProviderMethods & { access: ReturnType<typeof vi.fn>; invite: ReturnType<typeof vi.fn>; invitations: ReturnType<typeof vi.fn>; revokeInvitation: ReturnType<typeof vi.fn> };

const invitation = (over: Partial<AccessInvitation> = {}): AccessInvitation => ({
  id: 'inv_1', email: INVITED, role_id: 'client_editor', group_id: 'client', state: 'pending',
  created_at: '2026-12-18T10:00:00.000Z', expires_at: '2026-12-25T10:00:00.000Z', revision: 1, email_status: 'sent', ...over,
});
const answer = <T,>(value: T): AccessResult<T> => refusal
  ? { ok: false, error: { code: refusal, status: 400, message: `Refused for ${INVITED}` } } as AccessResult<T> : { ok: true, value };

async function call(handler: Handler, pathname: string, init: { body?: unknown; headers?: Record<string, string>; params?: Record<string, string> } = {}): Promise<Response> {
  const url = new URL(pathname, ORIGIN);
  const request = new Request(url, {
    method: init.body === undefined ? 'GET' : 'POST',
    headers: { Origin: ORIGIN, ...(init.body === undefined ? {} : { 'Content-Type': 'application/json' }), ...init.headers },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  });
  const context = { url, request, params: init.params ?? { orgId: 'acme' }, locals: {}, cookies: { get: () => undefined, set: vi.fn(), delete: vi.fn() }, redirect: () => new Response(null, { status: 302 }) };
  return await onRequest(context as never, (async () => handler(context as never)) as never) as Response;
}
const BASE = '/api/orgs/acme/access-invitations';
const form = (over: Record<string, unknown> = {}) => ({ email: INVITED, role_id: 'client_editor', request_id: REQUEST, site_id: 'shop', group_id: 'client', ...over });
const sendInvite = (over: Record<string, unknown> = {}) => call(invite as Handler, BASE, { body: form(over) });
const sendRevoke = (body: Record<string, unknown> = { invitation_id: 'inv_1', revision: 1 }) => call(revoke as Handler, `${BASE}/revoke`, { body });
const outcome = async (response: Response) => ({ status: response.status, ...(await response.json() as { code?: string; error?: string }) });

beforeEach(async () => {
  vi.stubEnv('PORTAL_PUBLIC_URL', ORIGIN);
  makeTmpFixtures();
  await resetDatastore();
  role = 'owner'; refusal = null; supported = true; mails = 0; byRequest = new Map(); invitations = [invitation()];
  logs = [];
  for (const level of ['log', 'info', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation((...args: unknown[]) => { logs.push(args.map(String).join(' ')); });
  const groups: AccessGroup[] = [
    { id: 'team', name: 'Team', default: true, internal: true, capabilities: ADMIN },
    { id: 'client', name: 'Client', default: false, internal: true, capabilities: ADMIN },
  ];
  service = {
    describe: vi.fn(async (): Promise<AccessResult<AccessProviderDescription>> => ({ ok: true, value: {
      api: ACCESS_PROVIDER_API, version: ACCESS_PROVIDER_VERSION, name: 'Example Accounts', manage_url: 'https://accounts.example.test/people',
      ...(supported ? { invitations: { roles: ROLES } } : {}),
    } })),
    signedIn: vi.fn(), forget: vi.fn(),
    members: vi.fn(async () => ({ ok: true as const, value: { members: [] } })),
    access: vi.fn(async (): Promise<AccessResult<PersonAccess>> => ({ ok: true, value: { organizations: [{ id: 'acme', name: 'Acme', role, groups }] } })),
    invitations: vi.fn(async (_query: AccessInvitationsQuery) => answer({ invitations })),
    // As the contract asks: one invitation and one mail per request id.
    invite: vi.fn(async (input: AccessInvite) => {
      if (refusal) return answer(invitation());
      if (!byRequest.has(input.request_id)) { mails += 1; byRequest.set(input.request_id, invitation({ id: `inv_${mails + 1}`, email: input.email, role_id: input.role_id, group_id: input.group_id ?? 'team' })); }
      return answer(byRequest.get(input.request_id)!);
    }),
    revokeInvitation: vi.fn(async () => answer(invitation({ state: 'revoked', revision: 2 }))),
  } as unknown as typeof service;
  const store = getStore();
  await store.setDoc(paths.org('acme'), { id: 'acme', name: 'Acme', slug: 'acme', plan: 'free' });
  await store.setDoc(paths.site('acme', 'main'), { name: 'Main', slug: 'main' });
  await store.setDoc(paths.site('acme', 'campaign'), { name: 'Campaign', slug: 'campaign', access_group: 'team' });
  await store.setDoc(paths.site('acme', 'shop'), { name: 'Shop', slug: 'shop', access_group: 'client' });
  await store.setDoc(paths.site('acme', 'blog'), { name: 'Blog', slug: 'blog', access_group: 'client' });
  mocks.session.mockResolvedValue({ userId: 'olga', email: 'olga@example.test', orgId: 'acme' });
  _resetExternalAccessForTests();
  setAccessProviderRuntime(() => service);
});
afterEach(() => {
  setAccessProviderRuntime(null);
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('who may invite', () => {
  it('lets an owner list, invite and revoke', async () => {
    const listed = await call(list as Handler, `${BASE}?site_id=shop`);
    expect(listed.headers.get('cache-control')).toBe('no-store');
    expect(await listed.json()).toEqual({ invitations: [invitation()], truncated: false });
    expect(service.invitations).toHaveBeenCalledWith({ organization_id: 'acme', group_id: 'client', acting_user_id: 'olga' });
    expect(await (await sendInvite()).json()).toMatchObject({ invitation: { email: INVITED, role_id: 'client_editor', state: 'pending' } });
    expect(service.invite).toHaveBeenCalledWith({ organization_id: 'acme', group_id: 'client', acting_user_id: 'olga', email: INVITED, role_id: 'client_editor', request_id: REQUEST });
    expect(await (await sendRevoke()).json()).toMatchObject({ invitation: { id: 'inv_1', state: 'revoked' } });
    expect(service.revokeInvitation).toHaveBeenCalledWith({ organization_id: 'acme', invitation_id: 'inv_1', revision: 1, acting_user_id: 'olga' });
  });

  it('refuses everyone else before the provider is asked', async () => {
    for (const other of ['admin', 'builder', 'editor', null] as const) {
      role = other;
      _resetExternalAccessForTests();
      for (const response of [await call(list as Handler, BASE), await sendInvite(), await sendRevoke()]) {
        expect(await outcome(response), String(other)).toMatchObject({ status: 403, code: 'forbidden' });
      }
    }
    for (const method of [service.invitations, service.invite, service.revokeInvitation]) expect(method).not.toHaveBeenCalled();
  });

  it('asks for the role again for a change, so a former owner with a kept answer is refused', async () => {
    expect((await call(list as Handler, BASE)).status).toBe(200);
    role = 'admin';
    expect((await call(list as Handler, BASE)).status).toBe(200);
    expect((await sendRevoke()).status).toBe(403);
    role = 'owner';
    _resetExternalAccessForTests();
    expect((await call(list as Handler, BASE)).status).toBe(200);
    role = 'admin';
    expect((await sendInvite()).status).toBe(403);
    expect(service.invite).not.toHaveBeenCalled();
    expect(service.revokeInvitation).not.toHaveBeenCalled();
  });

  it('takes a browser session only: no API key or personal connection, another origin or another Organization', async () => {
    const { token } = await createPersonalConnection('olga', 'agent');
    mocks.session.mockResolvedValue(null);
    const headers = { Authorization: `Bearer ${token}`, 'Typeroll-Organization': 'acme' };
    expect((await call(list as Handler, BASE, { headers })).status).toBe(401);
    for (const [handler, path] of [[invite, BASE], [revoke, `${BASE}/revoke`]] as Array<[Handler, string]>) {
      expect([401, 403]).toContain((await call(handler, path, { headers, body: form() })).status);
    }
    // The REST API, and with it MCP, keeps pointing to the provider.
    expect(await outcome(await call(apiInvite as Handler, '/api/v1/organization/invites', { headers, body: { email: INVITED }, params: {} }))).toMatchObject({ status: 409, code: 'access_managed_externally' });
    mocks.session.mockResolvedValue({ userId: 'olga', email: 'olga@example.test', orgId: 'acme' });
    expect((await call(invite as Handler, BASE, { body: form(), headers: { Origin: 'https://elsewhere.example.test' } })).status).toBe(403);
    expect((await call(list as Handler, '/api/orgs/globex/access-invitations', { params: { orgId: 'globex' } })).status).toBe(404);
    for (const method of [service.invitations, service.invite, service.revokeInvitation]) expect(method).not.toHaveBeenCalled();
  });
});

describe('inviting', () => {
  it('answers the same invitation for a retry with the same request id and mails once', async () => {
    const first = await (await sendInvite()).json() as { invitation: AccessInvitation };
    const retry = await (await sendInvite()).json() as { invitation: AccessInvitation };
    expect(retry.invitation.id).toBe(first.invitation.id);
    expect(service.invite.mock.calls.map(([input]) => (input as AccessInvite).request_id)).toEqual([REQUEST, REQUEST]);
    expect(mails).toBe(1);
  });

  it('checks the address, the role and the request id before it asks', async () => {
    for (const over of [{ email: 'nobody' }, { email: undefined }, { role_id: 'owner' }, { request_id: 'again' }]) {
      expect((await outcome(await sendInvite(over))).status, JSON.stringify(over)).toBe(400);
    }
    expect((await outcome(await sendInvite({ site_id: 'missing' }))).status).toBe(404);
    await getStore().updateDoc(paths.site('acme', 'shop'), { lifecycle: { status: 'archived' } });
    expect(await outcome(await sendInvite())).toMatchObject({ status: 409, error: expect.stringContaining('archived') });
    expect(service.invite).not.toHaveBeenCalled();
  });

  it('invites to the default group without a Site, and for a Site that names the default group', async () => {
    expect((await sendInvite({ site_id: undefined, group_id: null, role_id: 'editor' })).status).toBe(200);
    expect((await sendInvite({ site_id: 'campaign', group_id: null, role_id: 'editor' })).status).toBe(200);
    for (const [input] of service.invite.mock.calls) expect(input).not.toHaveProperty('group_id');
  });

  it('sends nothing when the Site has moved to another group since the form named its Sites', async () => {
    await getStore().updateDoc(paths.site('acme', 'shop'), { access_group: 'team' });
    expect(await outcome(await sendInvite())).toMatchObject({ status: 409, code: 'conflict', error: expect.stringContaining('moved to another access group') });
    expect(service.invite).not.toHaveBeenCalled();
  });

  it('names every Site of a shared group, and counts those the owner cannot open', async () => {
    expect(await invitationReach('olga', 'acme', { access_group: 'client' })).toEqual({
      target: { orgId: 'acme', group: 'client' }, reach: { sites: [{ id: 'blog', name: 'Blog' }, { id: 'shop', name: 'Shop' }], others: 0 },
    });
    // The default group: Sites without a group and Sites that name it.
    expect(await invitationReach('olga', 'acme', null)).toEqual({
      target: { orgId: 'acme', group: null }, reach: { sites: [{ id: 'campaign', name: 'Campaign' }, { id: 'main', name: 'Main' }], others: 0 },
    });
    await getStore().setDoc(paths.site('acme', 'hidden'), { name: 'Hidden', slug: 'hidden', access_group: 'partner' });
    expect((await invitationReach('olga', 'acme', { access_group: 'partner' })).reach).toEqual({ sites: [], others: 1 });
  });
});

describe('a provider that refuses or cannot answer', () => {
  it('says what each refusal means, in Typeroll’s own words', async () => {
    const expected: Record<string, [number, string, RegExp]> = {
      forbidden: [403, 'forbidden', /owner/], invalid_request: [400, 'invalid_request', /email address and the role/], conflict: [409, 'conflict', /already has access/],
      limit_reached: [429, 'limit_reached', /No more invitations/], not_found: [404, 'not_found', /not found/], sign_in_required: [401, 'access_sign_in_required', /sign in again/],
      provider_unavailable: [503, 'access_provider_unavailable', /never sent twice/], something_new: [503, 'access_provider_unavailable', /never sent twice/],
    };
    for (const [code, [status, shown, text]] of Object.entries(expected)) {
      refusal = code;
      const refused = await outcome(await sendInvite());
      expect(refused, code).toMatchObject({ status, code: shown, error: expect.stringMatching(text) });
      expect(refused.error, code).not.toContain(INVITED);
    }
    refusal = 'conflict';
    expect((await outcome(await sendRevoke())).error).toBe('The invitation changed in the meantime.');
  });

  it('treats a thrown error or an answer it cannot read as unavailable', async () => {
    service.invite.mockRejectedValueOnce(new Error(`Network failed for ${INVITED}`));
    expect(await outcome(await sendInvite())).toMatchObject({ status: 503, code: 'access_provider_unavailable' });
    for (const value of [null, {}, invitation({ state: 'other' as never }), invitation({ group_id: 'team' })]) {
      service.invite.mockResolvedValueOnce({ ok: true, value });
      expect((await sendInvite()).status).toBe(503);
    }
    service.invitations.mockResolvedValueOnce({ ok: true, value: {} });
    expect((await call(list as Handler, BASE)).status).toBe(503);
  });

  it('never logs an address', async () => {
    service.invite.mockRejectedValueOnce(new Error(`Network failed for ${INVITED}`));
    await sendInvite();
    for (const code of ['conflict', 'provider_unavailable']) { refusal = code; await sendInvite(); await sendRevoke(); await call(list as Handler, BASE); }
    expect(logs.length).toBeGreaterThan(0);
    expect(logs.join('\n')).not.toContain(INVITED);
    expect(logs.join('\n')).not.toContain('client.example.test');
  });
});

describe('a provider without invitations', () => {
  it('answers that people cannot be invited here, and calls nothing', async () => {
    supported = false;
    expect(await invitationRoles()).toBeNull();
    for (const response of [await call(list as Handler, BASE), await sendInvite(), await sendRevoke()]) {
      expect(await outcome(response)).toMatchObject({ status: 409, code: 'invitations_not_supported' });
    }
    for (const method of [service.invitations, service.invite, service.revokeInvitation]) expect(method).not.toHaveBeenCalled();
  });

  it('reads only well-formed roles', async () => {
    vi.mocked(service.describe).mockResolvedValue({ ok: true, value: {
      api: ACCESS_PROVIDER_API, version: ACCESS_PROVIDER_VERSION, name: 'Example Accounts', manage_url: null,
      invitations: { roles: [null, { id: 'no name', name: 'X', internal: true }, { id: 'editor', name: ' Editor ', internal: true, secret: 'x' }, { id: 'editor', name: 'Twice', internal: true }, { id: 'viewer', name: 'Viewer' }] },
    } } as never);
    expect((await accessProviderDescription())?.invitations).toEqual({ roles: [{ id: 'editor', name: 'Editor', internal: true }] });
  });

  it('has no such routes without a provider', async () => {
    setAccessProviderRuntime(null);
    expect((await call(list as Handler, BASE)).status).toBe(404);
    expect((await sendInvite()).status).toBe(404);
  });
});

describe('roleInLanguage', () => {
  const role = { id: 'client_editor', name: 'Client editor', description: 'Changes content. Cannot publish.', internal: false,
    translations: { sv: { name: 'Kundredaktör', description: 'Ändrar innehåll. Kan inte publicera.' }, de: { name: 'Kundenredakteur' }, fr: { name: ' ' } } };
  it('shows the provider’s words for the person’s language and falls back per field', () => {
    expect(roleInLanguage(role, 'sv')).toMatchObject({ id: 'client_editor', name: 'Kundredaktör', description: 'Ändrar innehåll. Kan inte publicera.' });
    expect(roleInLanguage(role, 'de')).toMatchObject({ name: 'Kundenredakteur', description: 'Changes content. Cannot publish.' });
    expect(roleInLanguage(role, 'fr')).toMatchObject({ name: 'Client editor' });
    expect(roleInLanguage(role, 'nl')).toBe(role);
    expect(roleInLanguage({ id: 'x', name: 'X', internal: true }, 'sv')).toEqual({ id: 'x', name: 'X', internal: true });
  });
});
