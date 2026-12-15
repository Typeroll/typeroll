// The organization's media transfer Worker deleted in Cloudflare out of band:
// finalize (and prepare_transfer) recreate it once and continue; when that is
// impossible they refuse with media_transfer_worker_missing and name the
// action to run. An upload whose finalize failed is not listed as media, and
// finalize can still be retried on the same id.
vi.mock('../../lib/publishing/media-migration-queue', () => ({ enqueueMediaMigration: vi.fn(async () => {}) }));
const api = vi.hoisted(() => vi.fn());
vi.mock('../../lib/publishing/cloudflare-oauth', () => ({ cloudflareClient: vi.fn(async () => api) }));
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createHash, createHmac } from 'node:crypto';
import type { APIRoute } from 'astro';
import { paths, type Media } from '@typeroll/shared';
import { S3Client, CopyObjectCommand, DeleteObjectsCommand } from '../../lib/net/s3';
import { getStore } from '../../lib/datastore';
import { createApiKey } from '../../lib/api-keys';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { connectionPath, sealCredentials } from '../../lib/publishing/connections';
import { ProviderError } from '../../lib/publishing/providers.mjs';
import { customerTransferService } from '../../lib/media/transfer-service';
import { listedMedia, mediaReadiness } from '../../lib/media/readiness';
import { ABANDONED_UPLOAD_GRACE_MS } from '../../lib/media/abandoned-uploads';

/** Keys removed from storage, by DeleteObjects. */
let deletedKeys: string[] = [];

const account = 'a'.repeat(32);
const bytes = Buffer.from('abc'), sha256 = createHash('sha256').update(bytes).digest('hex');
/** Whether the Worker script exists in the synthetic Cloudflare account. */
let deployed = false;
/** What the Worker answers to a transfer request; null for a valid receipt. */
let transferAnswer: (() => Response) | null = null;
/** Cloudflare refuses to create Workers (a missing permission). */
let deployForbidden = false;
let metadata: any;
const scriptUploads = () => api.mock.calls.filter(([, options]) => options?.body instanceof FormData).length;
const secret = () => metadata.bindings.find((binding: any) => binding.name === 'TRANSFER_SECRET').text;
const signed = (body: string) => new Response(body, { headers: { 'Content-Type': 'application/json', 'x-typeroll-signature': createHmac('sha256', secret()).update(body).digest('hex') } });

beforeEach(async () => {
  makeTmpFixtures(); await resetDatastore();
  vi.stubEnv('INTEGRATIONS_SECRET_KEY', 'synthetic-encryption-key-for-tests-only-32chars');
  vi.stubEnv('PORTAL_PUBLIC_URL', 'https://cms.example.com');
  vi.spyOn(console, 'info').mockImplementation(() => {});
  deployed = false; transferAnswer = null; deployForbidden = false; deletedKeys = [];
  await getStore().setDoc(paths.site('owner', 'site'), { name: 'Site', media_id: 'abcdefghij', publishing_mode: 'customer_git' });
  await getStore().setDoc(connectionPath('owner', 'cloudflare'), {
    revision: 'connected', status: 'connected', media_ready: true,
    cloudflare: { account_id: account, bucket: 'owner-private', public_bucket: 'owner-public' },
    encrypted_credentials: sealCredentials('owner', 'cloudflare', { api_token: 'synthetic-token', access_key_id: 'synthetic-owner-key', secret_access_key: 'synthetic-owner-secret' }),
  });
  api.mockReset().mockImplementation(async (path: string, options?: any) => {
    if (path.endsWith('/lifecycle')) return { rules: [] };
    if (path.endsWith('/settings')) return deployed ? { tags: [metadata.tags[0]] } : null;
    if (options?.body instanceof FormData) {
      if (deployForbidden) throw new ProviderError('Cloudflare', 403, [10000]);
      metadata = JSON.parse(options.body.get('metadata')); deployed = true; return {};
    }
    if (path.endsWith('/workers/subdomain')) return { subdomain: 'synthetic-customer' };
    return {};
  });
  vi.stubGlobal('fetch', vi.fn(async (url: string, options: any) => {
    const address = new URL(String(url));
    expect(address.hostname).toMatch(/^typeroll-media-[a-f0-9]{16}\.synthetic-customer\.workers\.dev$/);
    // workers.dev without a Worker: Cloudflare's own page, not a Worker answer.
    if (!deployed) return new Response('<!DOCTYPE html><title>There is nothing here yet</title>', { status: 404, headers: { 'Content-Type': 'text/html' } });
    const job = JSON.parse(options.body);
    if (address.pathname === '/health') return signed(JSON.stringify({ protocol: 1, id: job.id, worker_sha: metadata.bindings.find((binding: any) => binding.name === 'WORKER_SHA').text }));
    if (transferAnswer) return transferAnswer();
    return signed(JSON.stringify({ protocol: 1, id: job.id, sha256, size: bytes.length, etag: '"uploaded"' }));
  }));
  vi.spyOn(S3Client.prototype, 'send').mockImplementation(async command => {
    if (command instanceof CopyObjectCommand) return {};
    if (command instanceof DeleteObjectsCommand) {
      const keys = (command.input as any).Delete.Objects.map((object: { Key: string }) => object.Key);
      deletedKeys.push(...keys);
      return { Deleted: keys.map((Key: string) => ({ Key })) };
    }
    throw new Error(`unexpected storage command ${command.constructor.name}`);
  });
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

const context = (request: Request, params: Record<string, string>) => ({ request, params, cookies: {}, locals: {} } as unknown as Parameters<APIRoute>[0]);
async function siteKey() { return (await createApiKey({ orgId: 'owner', siteId: 'site', name: 'test', createdBy: 'test' })).token; }
async function mint(token: string): Promise<string> {
  const { POST } = await import('../../pages/api/v1/sites/[siteId]/media/upload-url');
  const response = await POST(context(new Request('https://cms.example.com/api/v1/sites/site/media/upload-url', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ filename: 'letter.pdf', content_type: 'application/pdf', size: bytes.length }),
  }), { siteId: 'site' })) as Response;
  expect(response.status).toBe(200);
  return (await response.json()).media_id;
}
async function finalize(token: string, mediaId: string) {
  const { POST } = await import('../../pages/api/v1/sites/[siteId]/media/[mediaId]/finalize');
  const response = await POST(context(new Request(`https://cms.example.com/api/v1/sites/site/media/${mediaId}/finalize`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify({ expected_sha256: sha256 }),
  }), { siteId: 'site', mediaId })) as Response;
  return { status: response.status, body: await response.json() };
}
async function listed(token: string): Promise<string[]> {
  const { GET } = await import('../../pages/api/v1/sites/[siteId]/media/index');
  const response = await GET(context(new Request('https://cms.example.com/api/v1/sites/site/media', { headers: { Authorization: `Bearer ${token}` } }), { siteId: 'site' })) as Response;
  expect(response.status).toBe(200);
  return (await response.json()).media.map((media: Media) => media.id);
}
const record = (mediaId: string) => getStore().getDoc<Media>(`${paths.media('owner', 'site')}/${mediaId}`);
/** The Worker was set up, then deleted in Cloudflare outside Typeroll. */
async function deletedOutOfBand() {
  await customerTransferService('owner');
  expect(deployed).toBe(true);
  deployed = false;
}

it('recreates a Worker deleted in Cloudflare during finalize, once, and finalizes the same upload', async () => {
  const token = await siteKey();
  await deletedOutOfBand();
  const uploads = scriptUploads();
  const mediaId = await mint(token);
  const result = await finalize(token, mediaId);
  expect(result).toMatchObject({ status: 200, body: { ok: true, result: { sha256 } } });
  expect(scriptUploads()).toBe(uploads + 1);
  expect((await record(mediaId))?.storage?.state).toBe('ready');
  expect(await listed(token)).toEqual([mediaId]);
  const logs = vi.mocked(console.info).mock.calls.map(([line]) => JSON.parse(String(line)));
  expect(logs.filter(log => log.event === 'media_transfer_repair')).toEqual([expect.objectContaining({ reason: 'http_404:worker_missing', upstream_status: 404 })]);
});

it('refuses with media_transfer_worker_missing naming prepare_transfer recheck when the Worker cannot be recreated, keeps the upload unlisted and retryable', async () => {
  const token = await siteKey();
  await deletedOutOfBand();
  deployForbidden = true;
  const mediaId = await mint(token);
  const failed = await finalize(token, mediaId);
  expect(failed.status).toBe(409);
  expect(failed.body).toMatchObject({ code: 'media_transfer_worker_missing', details: {
    upstream_status: 404, worker_code: null, repair_code: 'media_transfer_permission_required',
    action: { method: 'POST', path: '/api/v1/publishing/media-migration', body: { action: 'prepare_transfer', recheck: true },
      mcp_tool: 'retry_organization_media_migration', mcp_arguments: { prepare_transfer: true } },
  } });
  expect(failed.body.error).toContain('prepare_transfer with recheck: true');
  expect(failed.body.error).toContain('retry_organization_media_migration');
  // Not an item of the library, but finalize can be retried on the same id.
  expect(await listed(token)).toEqual([]);
  expect(mediaReadiness((await record(mediaId))!)).toMatchObject({ selectable: false });
  deployForbidden = false;
  const { POST } = await import('../../pages/api/v1/publishing/media-migration');
  const orgToken = (await createApiKey({ orgId: 'owner', siteId: null, name: 'org', createdBy: 'test' })).token;
  const prepared = await POST(context(new Request('https://cms.example.com/api/v1/publishing/media-migration', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${orgToken}` }, body: JSON.stringify({ action: 'prepare_transfer', recheck: true }),
  }), {})) as Response;
  expect(prepared.status).toBe(200);
  expect(await finalize(token, mediaId)).toMatchObject({ status: 200, body: { ok: true } });
  expect(await listed(token)).toEqual([mediaId]);
});

it('does not recreate the Worker more than once for one request when its address still answers 404', async () => {
  const token = await siteKey();
  await deletedOutOfBand();
  const mediaId = await mint(token);
  // The recreated Worker passes its health check, but transfers still find nothing there.
  transferAnswer = () => new Response('Not found', { status: 404 });
  const uploads = scriptUploads();
  const failed = await finalize(token, mediaId);
  expect(failed).toMatchObject({ status: 503, body: { code: 'media_transfer_worker_missing', details: { action: { body: { action: 'prepare_transfer', recheck: true } } } } });
  expect(scriptUploads()).toBe(uploads + 1);
});

it.each([
  ['a missing upload object (422 from the Worker)', 422],
  ['a Worker-coded 404', 404],
])('does not recreate the Worker for %s', async (_label, status) => {
  const token = await siteKey();
  await customerTransferService('owner');
  const uploads = scriptUploads();
  transferAnswer = () => signed(JSON.stringify({ error: 'media_source_unavailable' }));
  const answer = transferAnswer;
  transferAnswer = () => { const response = answer(); return new Response(response.body, { status, headers: response.headers }); };
  const mediaId = await mint(token);
  const failed = await finalize(token, mediaId);
  expect(failed).toMatchObject({ status: 422, body: { code: 'media_source_unavailable' } });
  expect(scriptUploads()).toBe(uploads);
  expect(await listed(token)).toEqual([]);
});

it('prepare_transfer without recheck finds a deleted Worker and recreates it', async () => {
  await deletedOutOfBand();
  const uploads = scriptUploads();
  const { POST } = await import('../../pages/api/v1/publishing/media-migration');
  const orgToken = (await createApiKey({ orgId: 'owner', siteId: null, name: 'org', createdBy: 'test' })).token;
  const response = await POST(context(new Request('https://cms.example.com/api/v1/publishing/media-migration', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${orgToken}` }, body: JSON.stringify({ action: 'prepare_transfer' }),
  }), {})) as Response;
  expect(response.status).toBe(200);
  expect((await response.json()).transfer).toMatchObject({ state: 'ready' });
  expect(scriptUploads()).toBe(uploads + 1);
  expect(deployed).toBe(true);
});

it('leaves an earlier upload whose finalize failed out of media lists, but keeps imports in progress listed', async () => {
  const storage = { provider: 'organization_r2', account_id: account, bucket: 'owner-private', generation: 'connected', key: 'private/media/abcdefghij/uploads/x/a.png', state: 'uploading', grant_expires_at: '2026-01-01T00:00:00.000Z' };
  const items = [
    { id: 'orphan', filename: 'a.png', storage },
    { id: 'importing', filename: 'b.png', storage, source_url: 'https://old.example.com/b.png', import_pending: true },
    { id: 'ready', filename: 'c.png', storage: { ...storage, state: 'ready' } },
    { id: 'legacy', filename: 'd.png', r2_key: 'media/abcdefghij/d.png' },
  ] as unknown as Media[];
  expect(listedMedia(items).map(item => item.id)).toEqual(['importing', 'ready', 'legacy']);
  const token = await siteKey();
  for (const item of items) await getStore().setDoc(`${paths.media('owner', 'site')}/${item.id}`, item);
  expect((await listed(token)).sort()).toEqual(['importing', 'legacy', 'ready']);
});

it('removes an upload that was never finalized with its object once its finalize window ended, when the next upload starts', async () => {
  const token = await siteKey();
  await deletedOutOfBand();
  deployForbidden = true;
  const orphan = await mint(token);
  expect((await finalize(token, orphan)).body.code).toBe('media_transfer_worker_missing');
  const orphanKey = (await record(orphan))!.storage!.key;
  // Still inside the window: the next upload keeps it, so finalize can still be retried.
  const kept = await mint(token);
  expect(await record(orphan)).not.toBeNull();
  expect(deletedKeys).toEqual([]);
  // A day after its upload URL expired it is an orphan: the next upload on the Site removes it, object first.
  const expired = Date.parse((await record(orphan))!.storage!.grant_expires_at);
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(expired + ABANDONED_UPLOAD_GRACE_MS + 60 * 60 * 1000 + 1000);
  try {
    const next = await mint(token);
    expect(await record(orphan)).toBeNull();
    expect(deletedKeys).toContain(orphanKey);
    // The upload minted inside the window expired too, and goes with it; the new one stays.
    expect(await record(kept)).toBeNull();
    expect(await record(next)).not.toBeNull();
  } finally { vi.useRealTimers(); }
});
