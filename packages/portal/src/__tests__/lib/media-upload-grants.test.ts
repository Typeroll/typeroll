// Presigned direct-upload PUTs bind the declared Content-Type and byte length.
// Platform storage keys are public, so a legacy grant must not let the
// uploader store other content or a larger file than it declared, and
// finalize checks the stored size before reading the object.
vi.mock('../../lib/media/remote-transfer', () => ({ remoteTransfersEnabled: vi.fn(async () => false), copyWithTransferService: vi.fn(), verifyWithTransferService: vi.fn() }));
vi.mock('../../lib/publishing/media-migration-queue', () => ({ enqueueMediaMigration: vi.fn(async () => {}) }));
vi.mock('../../lib/access', async importOriginal => ({
  ...await importOriginal<typeof import('../../lib/access')>(),
  requireSiteAccess: vi.fn(async () => ({ ok: true, value: {
    session: { userId: 'editor', orgId: 'org' }, owner_org_id: 'org', permission: 'write',
    site: await getStore().getDoc(paths.site('org', 'site')),
  } })),
}));
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { APIRoute } from 'astro';
import { paths } from '@typeroll/shared';
import { S3Client, GetObjectCommand, CopyObjectCommand } from '../../lib/net/s3';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { getStore } from '../../lib/datastore';
import { createApiKey } from '../../lib/api-keys';
import { connectionPath, sealCredentials } from '../../lib/publishing/connections';
import { createMediaUpload } from '../../lib/publishing/media-storage';
import { finalizeMedia, MediaIntegrityError } from '../../lib/media-finalize';

const signedHeaders = (url: string) => new URL(url).searchParams.get('X-Amz-SignedHeaders')?.split(';');

beforeEach(async () => {
  makeTmpFixtures(); await resetDatastore();
  vi.stubEnv('INTEGRATIONS_SECRET_KEY', 'synthetic-encryption-key-for-tests-only-32chars');
  vi.stubEnv('PORTAL_PUBLIC_URL', 'https://cms.example.com');
  vi.stubEnv('R2_ACCOUNT_ID', 'b'.repeat(32));
  vi.stubEnv('R2_BUCKET', 'legacy-public');
  vi.stubEnv('R2_PRIVATE_BUCKET', 'private-drafts');
  vi.stubEnv('R2_PUBLIC_BASE_URL', 'https://cdn.example.com');
  vi.stubEnv('R2_ACCESS_KEY_ID', 'synthetic-key');
  vi.stubEnv('R2_SECRET_ACCESS_KEY', 'synthetic-secret');
  await getStore().setDoc(paths.site('org', 'site'), { name: 'Synthetic', media_id: 'abcdefghij', publishing_mode: 'hosted' });
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

describe('platform storage upload grants', () => {
  async function call(surface: 'cookie' | 'api', body: Record<string, unknown>) {
    const { token } = await createApiKey({ orgId: 'org', siteId: 'site', name: 'test', createdBy: 'test' });
    const route = surface === 'api' ? import('../../pages/api/v1/sites/[siteId]/media/upload-url') : import('../../pages/api/sites/[siteId]/media/upload-url');
    const { contentType, ...rest } = body;
    const payload = { ...rest, [surface === 'api' ? 'content_type' : 'contentType']: contentType };
    return (await route).POST({ request: new Request('https://cms.example.com/api', { method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify(payload) }),
      params: { siteId: 'site' }, cookies: { get: () => undefined }, locals: {} } as unknown as Parameters<APIRoute>[0]) as Promise<Response>;
  }

  it.each(['cookie', 'api'] as const)('binds content-type and content-length to the public PUT (%s)', async surface => {
    const response = await call(surface, { filename: 'photo.png', contentType: 'image/png', size: 1234 });
    expect(response.status).toBe(200);
    const data = await response.json();
    const url = data.upload_url ?? data.uploadUrl;
    expect(new URL(url).hostname.split('.')[0]).toBe('legacy-public');
    expect(signedHeaders(url)).toEqual(['content-length', 'content-type', 'host']);
  });

  it.each(['cookie', 'api'] as const)('binds the SVG staging PUT the same way (%s)', async surface => {
    const response = await call(surface, { filename: 'logo.svg', contentType: 'image/svg+xml', size: 50 });
    const data = await response.json();
    const url = data.upload_url ?? data.uploadUrl;
    expect(new URL(url).hostname.split('.')[0]).toBe('private-drafts');
    expect(signedHeaders(url)).toEqual(['content-length', 'content-type', 'host']);
  });

  it.each(['cookie', 'api'] as const)('requires a valid declared size and creates nothing without one (%s)', async surface => {
    for (const size of [undefined, 0, -1, 1.5, '12', 25 * 1024 * 1024 + 1]) {
      const response = await call(surface, { filename: 'photo.png', contentType: 'image/png', size });
      expect([400, 413], String(size)).toContain(response.status);
    }
    const missing = await call(surface, { filename: 'photo.png', contentType: 'image/png' });
    expect(missing.status).toBe(400);
    expect(await missing.json()).toMatchObject({ code: 'media_size_required' });
    expect(await getStore().listDocs(paths.media('org', 'site'))).toHaveLength(0);
  });
});

describe('organization storage upload grants', () => {
  beforeEach(async () => {
    await getStore().setDoc(connectionPath('org', 'cloudflare'), {
      revision: 'connected', status: 'connected', media_ready: true,
      cloudflare: { account_id: 'a'.repeat(32), bucket: 'customer-private', public_bucket: 'customer-public' },
      encrypted_credentials: sealCredentials('org', 'cloudflare', { access_key_id: 'synthetic-customer-key', secret_access_key: 'synthetic-customer-secret' }),
    });
  });

  it('binds content-type, and content-length when a size is declared', async () => {
    const sized = await createMediaUpload('org', 'site', { filename: 'photo.png', contentType: 'image/png', size: 3, actor: 'test' });
    expect(signedHeaders(sized.uploadUrl)).toEqual(['content-length', 'content-type', 'host']);
    const unsized = await createMediaUpload('org', 'site', { filename: 'letter.pdf', contentType: 'application/pdf', actor: 'test' });
    expect(signedHeaders(unsized.uploadUrl)).toEqual(['content-type', 'host']);
  });
});

describe('platform storage finalize', () => {
  const config = { accountId: 'b'.repeat(32), bucket: 'legacy-public', accessKeyId: 'k', secretAccessKey: 's', publicBase: 'https://cdn.example.com' };

  it('refuses an oversized stored object before reading it', async () => {
    await getStore().setDoc(`${paths.media('org', 'site')}/m1`, { filename: 'photo.png', mime_type: 'image/png', r2_key: 'media/abcdefghij/1-photo.png',
      cdn_url: 'https://cdn.example.com/media/abcdefghij/1-photo.png', size_bytes: 3, created_at: new Date().toISOString() });
    const read = vi.fn(async () => new Uint8Array(3));
    const cancel = vi.fn(async () => {});
    const send = vi.spyOn(S3Client.prototype, 'send').mockImplementation(async (command: any) => {
      if (command instanceof GetObjectCommand) return { Body: { transformToByteArray: read, cancel }, ContentLength: 25 * 1024 * 1024 + 1, ETag: '"e"' } as never;
      return {} as never;
    });
    await expect(finalizeMedia('org', 'site', 'm1', config)).rejects.toBeInstanceOf(MediaIntegrityError);
    expect(read).not.toHaveBeenCalled();
    expect(cancel).toHaveBeenCalled();
    expect(send.mock.calls.some(([command]) => command instanceof CopyObjectCommand)).toBe(false);
  });

  it('sets the recorded content type on the stored object', async () => {
    await getStore().setDoc(`${paths.media('org', 'site')}/m1`, { filename: 'photo.png', mime_type: 'image/png', r2_key: 'media/abcdefghij/1-photo.png',
      cdn_url: 'https://cdn.example.com/media/abcdefghij/1-photo.png', size_bytes: 3, created_at: new Date().toISOString() });
    const send = vi.spyOn(S3Client.prototype, 'send').mockImplementation(async (command: any) => {
      if (command instanceof GetObjectCommand) return { Body: { transformToByteArray: async () => new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) }, ContentLength: 8, ContentType: 'text/html', ETag: '"e"' } as never;
      return {} as never;
    });
    await finalizeMedia('org', 'site', 'm1', config);
    const copy = send.mock.calls.map(([command]) => command).find(command => command instanceof CopyObjectCommand) as CopyObjectCommand;
    expect(copy.input).toMatchObject({ MetadataDirective: 'REPLACE', ContentType: 'image/png' });
  });
});
