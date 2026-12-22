vi.mock('../../lib/media/remote-transfer', () => ({ remoteTransfersEnabled: vi.fn(async () => true), copyWithTransferService: vi.fn() }));
const guard = vi.hoisted(() => ({ orgId: 'org', siteId: 'site', permission: 'write' }));
vi.mock('../../lib/api-auth', () => ({
  requireApiKey: vi.fn(async () => ({ ok: true, value: guard })),
  apiError: (error: string, status = 400) => Response.json({ error }, { status }),
  apiResponse: (_ctx: unknown, data: unknown, status = 200) => Response.json(data, { status }),
}));
import { png } from '../helpers/pictures';
import { copyWithTransferService } from '../../lib/media/remote-transfer';
import { createHash } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { S3Client, GetObjectCommand, DeleteObjectCommand } from '../../lib/net/s3';
import { transferPath } from '../../lib/media/transfer';
import { paths, type Media } from '@typeroll/shared';
import { getStore } from '../../lib/datastore';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { ConnectionError, connectionPath, sealCredentials } from '../../lib/publishing/connections';
import { WPMediaTransfer } from '../../lib/wp/media';
import { runMigrationPreflight } from '../../lib/migration-preflight';

/** A whole picture: imports check that an image is image data and complete. */
const bytes = Buffer.from(png('synthetic'));
const url = 'https://wordpress.example.com/uploads/photo.png';
beforeEach(async () => {
  makeTmpFixtures(); await resetDatastore();
  // Drive retries explicitly in this fixture. In-process timers must not survive
  // into the next test's datastore and consume its injected one-shot failure.
  vi.stubEnv('DEPLOY_QUEUE', 'firestore');
  vi.mocked(copyWithTransferService).mockReset().mockResolvedValue({ protocol: 1, id: 'synthetic-request', sha256: createHash('sha256').update(bytes).digest('hex'), size: bytes.length, etag: '"synthetic-etag"' });
  vi.stubEnv('INTEGRATIONS_SECRET_KEY', 'synthetic-encryption-key-for-tests-only-32chars');
  vi.stubEnv('PORTAL_PUBLIC_URL', 'https://cms.example.com');
  vi.stubEnv('R2_ACCOUNT_ID', 'b'.repeat(32));
  vi.stubEnv('R2_PRIVATE_BUCKET', 'draft-private');
  vi.stubEnv('R2_BUCKET', 'legacy-public');
  vi.stubEnv('R2_ACCESS_KEY_ID', 'synthetic-draft-key');
  vi.stubEnv('R2_SECRET_ACCESS_KEY', 'synthetic-draft-secret');
  await getStore().setDoc(paths.site('org', 'site'), { name: 'Synthetic', media_id: 'abcdefghij', publishing_mode: 'customer_git' });
  await getStore().setDoc(paths.version('org', 'site', 'main'), { kind: 'main' });
  vi.spyOn(S3Client.prototype, 'send').mockImplementation(async command => command instanceof GetObjectCommand
    ? { Body: { transformToByteArray: async () => bytes }, ContentLength: bytes.length, ETag: 'synthetic-etag' } : {});
  vi.stubGlobal('fetch', vi.fn(async (_url, options) => options?.method === 'PUT'
    ? new Response(null, { status: 200 }) : new Response(bytes, { headers: { 'content-type': 'image/png' } })));
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
async function connect() {
  await getStore().setDoc(connectionPath('org', 'cloudflare'), {
    revision: 'connected', status: 'connected', media_ready: true,
    cloudflare: { account_id: 'a'.repeat(32), bucket: 'org-private', public_bucket: 'org-public' },
    encrypted_credentials: sealCredentials('org', 'cloudflare', { access_key_id: 'synthetic-owner-key', secret_access_key: 'synthetic-owner-secret' }),
  });
}

it.each(['url', 'item'] as const)('imports WordPress %s media directly to customer storage and reuses verified imports', async kind => {
  await connect();
  const transfer = () => new WPMediaTransfer('org', 'site', getStore());
  const execute = () => kind === 'url' ? transfer().ensureUrl(url, 'Photo') : transfer().transfer({ source_url: url, alt_text: 'Photo', mime_type: 'image/png', media_details: { width: 320, height: 240 } } as any);
  const result = await execute();
  expect(result.cdnUrl).toMatch(/^https:\/\/cms\.example\.com\/api\/sites\/site\/media\//);
  const record = await getStore().getDoc<Media>(`${paths.media('org', 'site')}/${result.mediaId}`);
  expect(record).toMatchObject({ storage: { provider: 'organization_r2', state: 'ready', bucket: 'org-private' }, source_aliases: [url], size_bytes: bytes.length });
  expect(copyWithTransferService).toHaveBeenCalledWith(expect.objectContaining({ orgId: 'org', bucket: 'org-private', sourceUrl: url }));
  expect(await execute()).toEqual(result);
  expect(await getStore().listDocs(paths.media('org', 'site'))).toHaveLength(1);
  expect(copyWithTransferService).toHaveBeenCalledTimes(1);
  expect(fetch).not.toHaveBeenCalled();
  // The worker hashed the file: the portal reads a small picture whole, pinned to the verified version.
  const reads = vi.mocked(S3Client.prototype.send).mock.calls.map(([command]) => command).filter(command => command instanceof GetObjectCommand) as GetObjectCommand[];
  expect(reads.map(read => [read.input.Range, read.input.IfMatch])).toEqual([[`bytes=0-${bytes.length - 1}`, '"synthetic-etag"']]);
});

it.each(['url', 'item'] as const)('blocks %s imports before connecting storage, even with configured draft storage', async kind => {
  const transfer = new WPMediaTransfer('org', 'site', getStore());
  await expect(kind === 'url' ? transfer.ensureUrl(url) : transfer.transfer({ source_url: url } as any)).rejects.toMatchObject({ status: 409, code: 'import_storage_required' });
  expect((await runMigrationPreflight('org', 'site', 'main')).ready).toBe(false);
  expect(fetch).not.toHaveBeenCalled();
  expect(copyWithTransferService).not.toHaveBeenCalled();
  expect(await getStore().listDocs(paths.media('org', 'site'))).toHaveLength(0);
});

it('checks readiness before reusing cached successful imports after a disconnect', async () => {
  await connect();
  const transfer = new WPMediaTransfer('org', 'site', getStore());
  await transfer.ensureUrl(url);
  await getStore().updateDoc(connectionPath('org', 'cloudflare'), { status: 'disconnected', encrypted_credentials: null });
  await expect(transfer.ensureUrl(url)).rejects.toMatchObject({ code: 'import_storage_required' });
  expect(copyWithTransferService).toHaveBeenCalledTimes(1);
});

it('retains pending identity after transfer failure and retries without duplicate media', async () => {
  await connect();
  vi.mocked(copyWithTransferService).mockRejectedValueOnce(new Error('Source unavailable'));
  const transfer = () => new WPMediaTransfer('org', 'site', getStore());
  await expect(transfer().ensureUrl(url)).rejects.toMatchObject({ status: 503, code: 'media_transfer_interrupted', original: expect.objectContaining({ message: 'Source unavailable' }) });
  const pending = await getStore().listDocs<Media>(paths.media('org', 'site'));
  expect(pending).toHaveLength(1);
  expect(pending[0]).toMatchObject({ import_pending: true, storage: { state: 'uploading' } });
  const result = await transfer().ensureUrl(url);
  expect(result.mediaId).toBe(pending[0].id);
  expect(await getStore().listDocs(paths.media('org', 'site'))).toHaveLength(1);
  expect(await getStore().getDoc(`${paths.media('org', 'site')}/${result.mediaId}`)).toMatchObject({ import_pending: false, storage: { state: 'ready' } });
});

it('queues the site media migration only after a transient import failure', async () => {
  await connect();
  const transfer = () => new WPMediaTransfer('org', 'site', getStore());
  const requestId = async () => (await getStore().listDocs<{ request_id?: string }>('publishing_media_migrations'))[0]?.request_id;
  await transfer().ensureUrl(url);
  const afterAdoption = await requestId();
  await transfer().ensureUrl('https://wordpress.example.com/uploads/second.png');
  expect(await requestId()).toBe(afterAdoption);
  vi.mocked(copyWithTransferService).mockRejectedValueOnce(new ConnectionError('Gone', 422, 'media_source_unavailable'));
  await expect(transfer().ensureUrl('https://wordpress.example.com/uploads/gone.png')).rejects.toThrow('Gone');
  expect(await requestId()).toBe(afterAdoption);
  vi.mocked(copyWithTransferService).mockRejectedValueOnce(new ConnectionError('Interrupted', 503, 'media_transfer_interrupted'));
  await expect(transfer().ensureUrl('https://wordpress.example.com/uploads/later.png')).rejects.toThrow('Interrupted');
  const afterFailure = await requestId();
  expect(afterFailure).not.toBe(afterAdoption);
  // The Site's own migration pass records the failure itself and never requeues its running job.
  vi.mocked(copyWithTransferService).mockRejectedValueOnce(new ConnectionError('Interrupted', 503, 'media_transfer_interrupted'));
  await expect(new WPMediaTransfer('org', 'site', getStore(), { queueMigrationOnFailure: false }).ensureUrl('https://wordpress.example.com/uploads/again.png')).rejects.toThrow('Interrupted');
  expect(await requestId()).toBe(afterFailure);
});

const importRequest = (body: Record<string, unknown>) => ({ request: new Request('https://cms.example.com/api/v1/sites/site/media/import', {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }), params: { siteId: 'site' } } as never);
const readMedia = async (mediaId: string) => {
  const { GET } = await import('../../pages/api/v1/sites/[siteId]/media/[mediaId]');
  return (await GET({ request: new Request(`https://cms.example.com/api/v1/sites/site/media/${mediaId}`), params: { siteId: 'site', mediaId } } as never)).json();
};

it('answers 202 with the pending media after a transient copy failure and queues the site migration', async () => {
  await connect();
  const { POST } = await import('../../pages/api/v1/sites/[siteId]/media/import');
  vi.mocked(copyWithTransferService).mockRejectedValueOnce(new ConnectionError('The source site did not deliver the file just now.', 503, 'media_source_temporarily_unavailable',
    { upstream_status: 503, worker_code: 'media_source_temporarily_unavailable' }));
  const before = Date.now();
  const response = await POST(importRequest({ source_url: url, alt_text: 'Photo' }));
  expect(response.status).toBe(202);
  const body = await response.json();
  const [record] = await getStore().listDocs<Media & Record<string, any>>(paths.media('org', 'site'));
  expect(body).toMatchObject({ media_id: record.id, cdn_url: null, filename: 'photo.png', content_type: 'image/png', finalize: null,
    import: { state: 'pending', error_code: 'media_source_temporarily_unavailable', retry: { automatic: true, failed_attempts: 1 },
      details: { upstream_status: 503, worker_code: 'media_source_temporarily_unavailable' } } });
  expect(body.import.message).toContain(`GET media/${record.id}`);
  expect(Date.parse(body.import.retry.next_attempt_at)).toBeGreaterThanOrEqual(before + 60_000);
  expect(record).toMatchObject({ import_pending: true, import_error_code: 'media_source_temporarily_unavailable', import_failures: 1, storage: { state: 'uploading' } });
  expect(await getStore().listDocs('publishing_media_migrations')).toHaveLength(1);
  // An agent polls the record instead of importing again.
  expect(await readMedia(record.id)).toMatchObject({ media: { id: record.id }, readiness: { state: 'pending', selectable: false }, import: { state: 'pending', error_code: 'media_source_temporarily_unavailable', retry: { automatic: true } } });
  // The same import retried later reuses the record and completes it.
  const retried = await POST(importRequest({ source_url: url, alt_text: 'Photo' }));
  expect(retried.status).toBe(200);
  expect(await retried.json()).toMatchObject({ media_id: record.id, import: { state: 'complete' } });
  expect(await readMedia(record.id)).toMatchObject({ readiness: { state: 'ready', selectable: true }, import: { state: 'complete', error_code: null } });
});

it('leaves no new media record after a permanent copy failure', async () => {
  await connect();
  const { POST } = await import('../../pages/api/v1/sites/[siteId]/media/import');
  vi.mocked(copyWithTransferService).mockRejectedValueOnce(new ConnectionError('The original file could not be downloaded.', 422, 'media_source_unavailable', { upstream_status: 422, worker_code: 'media_source_unavailable' }));
  const response = await POST(importRequest({ source_url: url }));
  expect(response.status).toBe(422);
  expect(await response.json()).toMatchObject({ code: 'media_source_unavailable' });
  expect(await getStore().listDocs(paths.media('org', 'site'))).toHaveLength(0);
  expect(vi.mocked(S3Client.prototype.send).mock.calls.some(([command]) => command instanceof DeleteObjectCommand)).toBe(true);
  expect(await getStore().listDocs('publishing_media_migrations')).toHaveLength(0);
});

it.each([
  ['media_not_an_image', 'photo.png', 'image/png', Buffer.from('<!doctype html><html><body>Not found</body></html>')],
  ['media_damaged', 'photo.png', 'image/png', Buffer.from(png('cut')).subarray(0, -20)],
  ['media_heic_renamed', 'IMG_2043.jpg', 'image/jpeg', Buffer.from('00000024667479706865696300000000' + '6d6966314d6950726d6961664d694842' + '686569630000' + '0c236d657461', 'hex')],
] as const)('refuses an imported picture that fails the content check with 422 %s and leaves no record', async (code, name, contentType, body) => {
  await connect();
  const sha = createHash('sha256').update(body).digest('hex');
  vi.mocked(copyWithTransferService).mockResolvedValueOnce({ protocol: 1, id: 'synthetic-request', sha256: sha, size: body.length, etag: '"imported"' } as never);
  const send = vi.mocked(S3Client.prototype.send);
  send.mockImplementation(async command => command instanceof GetObjectCommand
    ? { Body: { transformToByteArray: async () => body }, ContentLength: body.length, ETag: '"imported"' } : {});
  const { POST } = await import('../../pages/api/v1/sites/[siteId]/media/import');
  const response = await POST(importRequest({ source_url: `https://source.example.com/${name}`, content_type: contentType }));
  expect(response.status).toBe(422);
  expect(await response.json()).toMatchObject({ code });
  const reads = send.mock.calls.map(([command]) => command).filter(command => command instanceof GetObjectCommand) as GetObjectCommand[];
  expect(reads.map(read => [read.input.Range, read.input.IfMatch])).toEqual([[`bytes=0-${body.length - 1}`, '"imported"']]);
  expect(await getStore().listDocs(paths.media('org', 'site'))).toHaveLength(0);
  expect(send.mock.calls.some(([command]) => command instanceof DeleteObjectCommand)).toBe(true);
  expect(await getStore().listDocs('publishing_media_migrations')).toHaveLength(0);
});

it('keeps an existing identity but stops its retries after a permanent failure of a re-import', async () => {
  await connect();
  vi.mocked(copyWithTransferService).mockRejectedValueOnce(new ConnectionError('Interrupted', 503, 'media_transfer_interrupted'));
  await expect(new WPMediaTransfer('org', 'site', getStore()).importUrl(url)).rejects.toMatchObject({ code: 'media_transfer_interrupted' });
  const [pending] = await getStore().listDocs<Media>(paths.media('org', 'site'));
  vi.mocked(copyWithTransferService).mockRejectedValueOnce(new ConnectionError('Gone', 422, 'media_source_unavailable'));
  await expect(new WPMediaTransfer('org', 'site', getStore()).importUrl(url)).rejects.toMatchObject({ status: 422, code: 'media_source_unavailable' });
  const records = await getStore().listDocs(paths.media('org', 'site'));
  expect(records).toHaveLength(1);
  expect(records[0]).toMatchObject({ id: pending.id, import_retry_at: null, import_error_code: 'media_source_unavailable',
    migration_failed: true, migration_error: { code: 'media_source_unavailable', transient: false } });
  expect(await readMedia(pending.id)).toMatchObject({ readiness: { state: 'failed', selectable: false }, import: { state: 'failed', retry: { automatic: false, next_attempt_at: null } } });
});

it('clears a set-aside migration failure when a re-import copies the file', async () => {
  await connect();
  vi.mocked(copyWithTransferService).mockRejectedValueOnce(new ConnectionError('Interrupted', 503, 'media_transfer_interrupted'));
  await expect(new WPMediaTransfer('org', 'site', getStore()).importUrl(url)).rejects.toMatchObject({ code: 'media_transfer_interrupted' });
  const [pending] = await getStore().listDocs<Media>(paths.media('org', 'site'));
  const mediaPath = `${paths.media('org', 'site')}/${pending.id}`;
  // An earlier migration pass set the file aside after its retries.
  await getStore().updateDoc(mediaPath, { migration_failed: true, migration_error: { code: 'media_transfer_interrupted', message: 'Interrupted', at: new Date().toISOString() } });
  const recordPath = transferPath(paths.site('org', 'site'), `storage:${'a'.repeat(32)}:org-private:${pending.id}`);
  await getStore().setDoc(recordPath, { state: 'failed', attempts: 3, lease_until: 0, error_code: 'media_transfer_interrupted' });
  const result = await new WPMediaTransfer('org', 'site', getStore()).importUrl(url);
  expect(result.mediaId).toBe(pending.id);
  expect(await getStore().getDoc(mediaPath)).toMatchObject({ storage: { state: 'ready' }, import_pending: false, import_error: null, import_error_code: null,
    import_failures: 0, import_retry_at: null, migration_failed: false, migration_error: null });
  expect(await getStore().getDoc(recordPath)).toMatchObject({ state: 'queued', attempts: 0 });
});

it('lists readiness and import failures alongside media metadata', async () => {
  const path = `${paths.media('org', 'site')}/legacy-import`;
  await getStore().setDoc(path, { filename: 'old.jpg', cdn_url: 'https://cms.example.com/api/sites/site/media/legacy-import/content',
    created_at: '2026-01-01T00:00:00Z', source_url: url, import_pending: true, storage: { state: 'uploading' },
    migration_failed: true, migration_error: { code: 'media_source_unavailable', message: 'Source unavailable' } });
  const { GET } = await import('../../pages/api/v1/sites/[siteId]/media/index');
  const response = await GET({ request: new Request('https://cms.example.com/api/v1/sites/site/media'), params: { siteId: 'site' } } as never);
  expect(await response.json()).toMatchObject({ media: [{ id: 'legacy-import', readiness: { state: 'failed', selectable: false },
    import: { state: 'failed', retry: { automatic: false } } }] });
});
