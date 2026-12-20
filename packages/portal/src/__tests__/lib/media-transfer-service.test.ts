import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHmac } from 'node:crypto';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { getStore } from '../../lib/datastore';
import { connectionPath, sealCredentials } from '../../lib/publishing/connections';
import { customerTransferService, transferServiceStatus } from '../../lib/media/transfer-service';
import { ProviderError } from '../../lib/publishing/providers.mjs';
import { readCloudflarePermissionIssue, recordWorkersScriptsDenied } from '../../lib/publishing/cloudflare-permission-issue';
const api = vi.hoisted(() => vi.fn());
vi.mock('../../lib/publishing/cloudflare-oauth', () => ({ cloudflareClient: vi.fn(async () => api) }));
const account = 'a'.repeat(32);
let metadata: any;
beforeEach(async () => {
  makeTmpFixtures(); await resetDatastore();
  vi.stubEnv('INTEGRATIONS_SECRET_KEY', 'synthetic-secret-key-used-only-for-tests');
  vi.stubEnv('PORTAL_PUBLIC_URL', 'https://staging.example.com');
  await connect();
  api.mockReset().mockImplementation(async (path, options) => {
    expect(path).toMatch(new RegExp(`^/accounts/${account}/`));
    if (path.endsWith('/lifecycle')) {
      if (options?.method === 'PUT') expect(options.body.rules).toEqual(expect.arrayContaining([{ id: 'existing-retention' }, expect.objectContaining({ conditions: { prefix: 'transfer-staging/' } })]));
      return { rules: [{ id: 'existing-retention' }] };
    }
    if (path.endsWith('/settings')) return null;
    if (options?.body instanceof FormData) { metadata = JSON.parse(options.body.get('metadata')); return {}; }
    if (path.endsWith('/workers/subdomain')) return { subdomain: 'synthetic-customer' };
    return {};
  });
  vi.stubGlobal('fetch', vi.fn(async (url, options) => {
    expect(String(url)).toMatch(/^https:\/\/typeroll-media-[a-f0-9]{16}\.synthetic-customer\.workers\.dev\/health$/);
    const input = JSON.parse(options.body), secret = metadata.bindings.find((binding: any) => binding.name === 'TRANSFER_SECRET').text;
    const body = JSON.stringify({ protocol: 1, id: input.id, worker_sha: metadata.bindings.find((binding: any) => binding.name === 'WORKER_SHA').text });
    return new Response(body, { headers: { 'x-typeroll-signature': createHmac('sha256', secret).update(body).digest('hex') } });
  }));
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
async function connect(credentials: object = { api_token: 'synthetic-token' }, authMethod?: 'api_token' | 'oauth') {
  await getStore().setDoc(connectionPath('org', 'cloudflare'), { revision: 'connected', status: 'connected', media_ready: true, ...(authMethod ? { auth_method: authMethod, connected_at: '2026-12-01T10:00:00.000Z' } : {}),
    cloudflare: { account_id: account, bucket: 'private-originals', public_bucket: 'public-media' }, encrypted_credentials: sealCredentials('org', 'cloudflare', credentials) });
}
it('provisions only the organization account, preserves retention, reuses readiness, and isolates portal environments', async () => {
  const first = await customerTransferService('org');
  expect(await transferServiceStatus('org')).toMatchObject({ state: 'ready' });
  const calls = api.mock.calls.length;
  expect(await customerTransferService('org')).toEqual(first);
  expect(api).toHaveBeenCalledTimes(calls);
  vi.stubEnv('PORTAL_PUBLIC_URL', 'https://production.example.com');
  const second = await customerTransferService('org');
  expect(second.url).not.toBe(first.url);
  expect(second.secret).not.toBe(first.secret);
});
it('reports the missing Worker permission without replacing R2 keys or creating provider resources', async () => {
  await connect({ access_key_id: 'synthetic-r2', secret_access_key: 'synthetic-r2-secret', oauth: { scope: 'r2.write' } });
  await expect(customerTransferService('org')).rejects.toMatchObject({ code: 'media_transfer_approval_required' });
  expect(await transferServiceStatus('org')).toMatchObject({ state: 'error', code: 'media_transfer_approval_required' });
  expect(api).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
});
it('rejects a disconnected organization without creating a Worker', async () => {
  await getStore().updateDoc(connectionPath('org', 'cloudflare'), { status: 'disconnected' });
  await expect(customerTransferService('org')).rejects.toMatchObject({ code: 'media_storage_unavailable' });
  expect(api).not.toHaveBeenCalled();
});

it('automatically retries setup after the user updates Cloudflare approval', async () => {
  await connect({ oauth: { scope: 'r2.write' } });
  await expect(customerTransferService('org')).rejects.toMatchObject({ code: 'media_transfer_approval_required' });
  await connect({ oauth: { scope: 'workers-scripts.read workers-scripts.write' } });
  await getStore().updateDoc(connectionPath('org', 'cloudflare'), { revision: 'new-approval' });
  expect(await transferServiceStatus('org')).toMatchObject({ state: 'automatic' });
  await customerTransferService('org');
  expect(await transferServiceStatus('org')).toMatchObject({ state: 'ready' });
});

it('redeploys a Worker from an older script on its next use, keeps its secret and checks the new script answers', async () => {
  const first = await customerTransferService('org');
  const path = 'organizations/org/publishing_private/media_transfer';
  const current = (await getStore().getDoc<{ source_hash: string }>(path))!.source_hash;
  // A Worker deployed by an earlier Typeroll release records that release's script hash.
  await getStore().updateDoc(path, { source_hash: 'b'.repeat(64) });
  expect(await transferServiceStatus('org')).toMatchObject({ state: 'automatic' });
  const uploads = () => api.mock.calls.filter(([, options]) => options?.body instanceof FormData).length;
  const before = uploads();
  expect(await customerTransferService('org')).toEqual(first);
  expect(uploads()).toBe(before + 1);
  expect(metadata.bindings).toEqual(expect.arrayContaining([{ type: 'plain_text', name: 'WORKER_SHA', text: current }]));
  expect(await getStore().getDoc(path)).toMatchObject({ state: 'ready', source_hash: current });
  // Ready with the current script: later copies do not touch Cloudflare.
  await customerTransferService('org');
  expect(uploads()).toBe(before + 1);
});

describe('a connection without Workers Scripts: Edit', () => {
  const denyWorkerUpload = () => {
    const allowed = api.getMockImplementation()!;
    api.mockImplementation(async (path, options) => {
      if (options?.body instanceof FormData) throw new ProviderError('Cloudflare', 403, [10000]);
      return allowed(path, options);
    });
  };

  it('says an API token lacks Workers Scripts: Edit, points to rotating keys and records it on the connection', async () => {
    await connect({ api_token: 'synthetic-token' }, 'api_token');
    denyWorkerUpload();
    const refusal = await customerTransferService('org').catch(error => error);
    expect(refusal).toMatchObject({ code: 'media_transfer_permission_required' });
    expect(refusal.message).toContain('lacks Workers Scripts: Edit');
    expect(refusal.message).toContain('Rotate API and R2 keys');
    expect(refusal.message).not.toContain('Approve in Cloudflare');
    expect(await transferServiceStatus('org')).toMatchObject({ state: 'error', code: 'media_transfer_permission_required' });
    expect(await readCloudflarePermissionIssue('org')).toMatchObject({ missing_permissions: ['workers_scripts_write'], source: 'media_transfer', http_status: 403, action: { kind: 'rotate_api_token' } });
  });

  it('approves an API token connection with one Cloudflare sign-in where the installation offers it', async () => {
    vi.stubEnv('TYPEROLL_PUBLISH_CLOUDFLARE_CLIENT_ID', 'synthetic-client');
    vi.stubEnv('TYPEROLL_PUBLISH_CLOUDFLARE_CLIENT_SECRET', 'synthetic-secret');
    await connect({ api_token: 'synthetic-token' }, 'api_token');
    denyWorkerUpload();
    const refusal = await customerTransferService('org').catch(error => error);
    expect(refusal).toMatchObject({ code: 'media_transfer_approval_required' });
    expect(refusal.message).toContain('Approve in Cloudflare');
    const issue = await readCloudflarePermissionIssue('org');
    expect(issue).toMatchObject({ auth_method: 'api_token', action: { kind: 'approve_permissions', label: 'Approve in Cloudflare' } });
    expect(issue!.message).not.toContain('Rotate API');
  });

  it('keeps the Cloudflare approval wording for an OAuth connection', async () => {
    await connect({ oauth: { scope: 'workers-scripts.read workers-scripts.write' } }, 'oauth');
    denyWorkerUpload();
    const refusal = await customerTransferService('org').catch(error => error);
    expect(refusal).toMatchObject({ code: 'media_transfer_approval_required' });
    expect(refusal.message).toContain('Approve in Cloudflare');
    expect(await readCloudflarePermissionIssue('org')).toMatchObject({ auth_method: 'oauth', action: { kind: 'approve_permissions' } });
  });

  it('records an OAuth grant without the Workers Scripts scopes before calling Cloudflare', async () => {
    await connect({ oauth: { scope: 'r2.write' } }, 'oauth');
    await expect(customerTransferService('org')).rejects.toMatchObject({ code: 'media_transfer_approval_required' });
    expect(await readCloudflarePermissionIssue('org')).toMatchObject({ http_status: null, action: { kind: 'approve_permissions' } });
  });

  it('does not blame Workers Scripts for an R2 refusal', async () => {
    await connect({ api_token: 'synthetic-token' }, 'api_token');
    const allowed = api.getMockImplementation()!;
    api.mockImplementation(async (path, options) => path.endsWith('/lifecycle') && options?.method === 'PUT' ? Promise.reject(new ProviderError('Cloudflare', 403, [10000])) : allowed(path, options));
    const refusal = await customerTransferService('org').catch(error => error);
    expect(refusal.message).toContain('Workers R2 Storage: Edit');
    expect(await readCloudflarePermissionIssue('org')).toBeNull();
  });

  it('clears the recorded issue when a later setup writes Workers Scripts', async () => {
    await connect({ api_token: 'synthetic-token' }, 'api_token');
    await recordWorkersScriptsDenied('org', 'build_engine', 403);
    await customerTransferService('org', true);
    expect(await readCloudflarePermissionIssue('org')).toBeNull();
  });
});
