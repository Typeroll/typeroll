import { beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ ctx: { orgId: 'org', siteId: 'site', keyPrefix: 'synthetic', permission: 'admin' } as any,
  installation: { id: 'install', status: 'enabled', extension_id: 'example.app', granted_scopes: [] } as any,
  approved: true, signed: vi.fn(() => ({ token: 'synthetic-delegation' })), request: vi.fn(async (..._args: any[]) => ({ status: 200, data: { saved: true } })) }));
vi.mock('../../lib/api-auth', () => ({ requireApiKey: async () => ({ ok: true, value: mocks.ctx }),
  apiError: (error: string, status: number) => Response.json({ error }, { status }), apiResponse: (_: unknown, data: unknown, status: number) => Response.json(data, { status }) }));
vi.mock('../../lib/datastore', () => ({ getStore: () => ({ getDoc: async () => mocks.installation }) }));
vi.mock('../../lib/extensions/native-admin', () => ({ approvedNativeAdmin: async () => mocks.approved }));
vi.mock('../../lib/extensions/resolution', () => ({ resolveExtensionVersion: async () => ({ version: { version: '2.0.0', manifest: { admin: { pages: [{ id: 'settings', native: { api_base_url: 'https://apps.example.org/v1' } }] } } } }) }));
vi.mock('../../lib/extensions/auth', async importOriginal => ({ ...await importOriginal<object>(), signDelegatedExtensionToken: mocks.signed, extensionIssuer: () => 'https://cms.example.org' }));
vi.mock('../../lib/extensions/admin-request', async importOriginal => ({ ...await importOriginal<object>(), requestApprovedAdmin: mocks.request }));
import { createHash } from 'node:crypto';
import { adminDestination, adminRequestBody } from '../../lib/extensions/admin-request';
import { POST } from '../../pages/api/v1/sites/[siteId]/extensions/[installationId]/admin-request';
const call = (input: object = {}) => POST({ params: { siteId: 'site', installationId: 'install' }, request: new Request('https://cms.example.org/api', { method: 'POST', body: JSON.stringify({ page_id: 'settings', path: '/admin/preferences', method: 'GET', ...input }) }) } as never);
describe('approved app administration through API', () => {
  beforeEach(() => { mocks.ctx = { orgId: 'org', siteId: 'site', keyPrefix: 'synthetic', permission: 'admin' }; mocks.approved = true; mocks.installation.status = 'enabled'; vi.clearAllMocks(); });
  it('uses the approved base and server identity without exposing the delegation', async () => {
    const response = await call({ query: { page_id: 'profile-1' } });
    expect(response.status).toBe(200); expect(await response.json()).toEqual({ saved: true });
    expect(response.headers.get('cache-control')).toContain('no-store');
    expect(mocks.request.mock.calls[0]?.[0]?.toString()).toBe('https://apps.example.org/v1/admin/preferences?page_id=profile-1');
    expect(mocks.signed).toHaveBeenCalledWith(expect.objectContaining({ sub: 'api-key:synthetic', installation_id: 'install', permission: 'admin' }));
  });
  it('binds a GET proof to its method, path with query and the empty body', async () => {
    expect((await call({ query: { page_id: 'profile-1', q: 'a b' } })).status).toBe(200);
    expect(mocks.signed).toHaveBeenCalledTimes(1);
    expect(mocks.signed).toHaveBeenCalledWith(expect.objectContaining({ token_use: 'portal_admin', method: 'GET',
      path: '/v1/admin/preferences?page_id=profile-1&q=a+b',
      body_sha256: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855' }));
    expect(mocks.request.mock.calls[0]?.[0]?.toString()).toBe('https://apps.example.org/v1/admin/preferences?page_id=profile-1&q=a+b');
  });
  it('binds a POST proof to the SHA-256 of the exact body bytes it forwards', async () => {
    expect((await call({ method: 'POST', body: { b: 1, a: 'å' } })).status).toBe(200);
    const forwarded = mocks.request.mock.calls[0]?.[1];
    expect(forwarded.bodyJson).toBe('{"b":1,"a":"å"}');
    expect(adminRequestBody(forwarded)).toBe(forwarded.bodyJson);
    expect(mocks.signed).toHaveBeenCalledWith(expect.objectContaining({ method: 'POST', path: '/v1/admin/preferences',
      body_sha256: createHash('sha256').update(Buffer.from('{"b":1,"a":"å"}', 'utf8')).digest('hex') }));
  });
  it('denies nonadmins, installation delegation, disabled apps and unapproved releases', async () => {
    mocks.ctx.permission = 'write'; expect((await call()).status).toBe(403);
    mocks.ctx.permission = 'admin'; mocks.ctx.extensionIdentity = {}; expect((await call()).status).toBe(403);
    delete mocks.ctx.extensionIdentity; mocks.installation.status = 'disabled'; expect((await call()).status).toBe(404);
    mocks.installation.status = 'enabled'; mocks.approved = false; expect((await call()).status).toBe(403);
    expect(mocks.request).not.toHaveBeenCalled();
  });
  it.each(['//evil.org', '/a/../secret', '/%2e%2e/secret', '/ok?token=x', '/ok#secret', 'https://evil.org', '/a\\b'])('rejects path escape %s', async path => {
    expect((await call({ path })).status).toBe(400); expect(mocks.signed).not.toHaveBeenCalled();
  });
  it('rejects credential parameters and nonpublic destinations', () => {
    expect(() => adminDestination('https://apps.example.org', { page_id: 'settings', method: 'GET', path: '/admin', query: { token: 'secret' } })).toThrow();
    expect(() => adminDestination('https://localhost', { page_id: 'settings', method: 'GET', path: '/admin' })).toThrow();
  });
});
