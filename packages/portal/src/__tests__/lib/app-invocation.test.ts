import { beforeEach, expect, it, vi } from 'vitest';
import { paths } from '@typeroll/shared';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { getStore } from '../../lib/datastore';
const mocks = vi.hoisted(() => ({ identity: { installationId: 'source', scopes: ['extensions:invoke'] } as any, call: vi.fn(), release: new Map<string, any>() }));
vi.mock('../../lib/extensions/contract-calls', () => ({ callContractApp: mocks.call }));
vi.mock('../../lib/extensions/resolution', () => ({ resolveExtensionVersion: async (installation: { id: string }) => ({ version: mocks.release.get(installation.id) ?? null }) }));
vi.mock('../../lib/api-auth', async load => ({ ...await load<object>(), requireApiKey: async (request: Request) => ({ ok: true, value: {
  orgId: 'org', siteId: 'site', permission: 'admin', extensionIdentity: mocks.identity, request, path: new URL(request.url).pathname,
} }) }));
import { invocationApi } from '../../lib/extensions/invocations';
const request = (body: unknown) => invocationApi(new Request('https://portal.example.test/api/v1/sites/site/extensions/invoke', {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
}), 'site');
const input = () => ({ installation_id: 'target', operation: 'trigger', event_id: 'stable-event', payload: { participant: 'person' } });
beforeEach(async () => {
  makeTmpFixtures(); await resetDatastore(); vi.clearAllMocks(); mocks.release.clear(); mocks.identity = { installationId: 'source', scopes: ['extensions:invoke'] };
  for (const [id, extension] of [['source', 'com.example.directory'], ['target', 'com.example.workflows']]) {
    await getStore().setDoc(paths.extensionInstallation('org', 'site', id!), { owner_org_id: 'org', site_id: 'site', developer_org_id: 'developer', extension_id: extension, status: 'enabled', granted_scopes: ['extensions:invoke'] });
    await getStore().setDoc(paths.extension('developer', extension!), { status: 'active', trusted_origins: ['https://app.example.test'] });
    mocks.release.set(id!, { version: '1.0.0', manifest: { name: extension, api: { base_url: 'https://app.example.test/v1' }, invocations: { path: '/invoke', operations: [{ id: 'trigger', label: 'Trigger' }] } } });
  }
  mocks.call.mockResolvedValue({ run_id: 'one' });
});
it('owns the caller identity and targets only a declared operation on the enabled same-Site peer', async () => {
  expect((await request(input())).status).toBe(200);
  expect(mocks.call).toHaveBeenCalledWith(expect.objectContaining({ id: 'target' }), expect.anything(), 'app_invocation', '/invoke', {
    protocol: 1, operation: 'trigger', event_id: 'stable-event', payload: { participant: 'person' },
    caller: { installation_id: 'source', extension_id: 'com.example.directory', version: '1.0.0', contract: null },
  }, expect.anything());
  expect((await request({ ...input(), caller: { installation_id: 'another' } })).status).toBe(400);
  expect((await request({ ...input(), operation: 'admin' })).status).toBe(403);
});
it('refuses manual keys, missing grants, revoked installations and cross-Site targets', async () => {
  mocks.identity = undefined; expect((await request(input())).status).toBe(403);
  mocks.identity = { installationId: 'source', scopes: [] }; expect((await request(input())).status).toBe(403);
  mocks.identity.scopes = ['extensions:invoke'];
  await getStore().updateDoc(paths.extensionInstallation('org', 'site', 'source'), { granted_scopes: [] });
  expect((await request(input())).status).toBe(403);
  await getStore().updateDoc(paths.extensionInstallation('org', 'site', 'source'), { granted_scopes: ['extensions:invoke'] });
  await getStore().updateDoc(paths.extensionInstallation('org', 'site', 'target'), { site_id: 'other' });
  expect((await request(input())).status).toBe(404); expect(mocks.call).not.toHaveBeenCalled();
});
it('bounds input and output ownership, refuses unapproved origins and returns no provider errors', async () => {
  expect((await request({ ...input(), payload: { value: 'x'.repeat(70_000) } })).status).toBe(413);
  await getStore().updateDoc(paths.extension('developer', 'com.example.workflows'), { trusted_origins: [] });
  expect((await request(input())).status).toBe(403);
  await getStore().updateDoc(paths.extension('developer', 'com.example.workflows'), { trusted_origins: ['https://app.example.test'] });
  mocks.call.mockRejectedValue(Error('Private message and secret destination'));
  const result = await request(input()); expect(result.status).toBe(502); expect(await result.text()).not.toContain('secret');
});
it('discovers only public peer identity and declared operations, without configuration or credentials', async () => {
  const response = await invocationApi(new Request('https://portal.example.test/api/v1/sites/site/extensions/peers'), 'site', true);
  expect(await response.json()).toEqual({ peers: [{ installation_id: 'target', extension_id: 'com.example.workflows', name: 'com.example.workflows', operations: [{ id: 'trigger', label: 'Trigger' }] }] });
});
