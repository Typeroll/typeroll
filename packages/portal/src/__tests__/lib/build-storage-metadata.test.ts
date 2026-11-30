import { beforeEach, expect, it, vi } from 'vitest';
import { headRenderCache, buildStorage } from '../../lib/builds/storage';
const mocks = vi.hoisted(() => ({ connection: vi.fn(), open: vi.fn(), send: vi.fn(), destroy: vi.fn(), provider: vi.fn(), privacy: vi.fn() }));
vi.mock('../../lib/publishing/connections', async original => ({ ...await original<any>(), getConnection: mocks.connection, openCredentials: mocks.open }));
vi.mock('../../lib/publishing/cloudflare-oauth', () => ({ cloudflareClient: mocks.provider }));
vi.mock('../../lib/publishing/cloudflare-connection', () => ({ assertPrivateOriginalBucket: mocks.privacy }));
vi.mock('../../lib/net/s3', () => ({
  S3Client: class { send = mocks.send; destroy = mocks.destroy; },
  HeadObjectCommand: class { kind = 'head'; constructor(readonly input: unknown) {} },
  GetObjectCommand: class {}, PutObjectCommand: class {}, getSignedUrl: vi.fn(),
}));
const pointer = { account: 'account', key: 'a'.repeat(64), lease: '11111111-1111-4111-8111-111111111111' };
const connection = () => ({ status: 'connected', media_ready: true, encrypted_credentials: 'sealed', cloudflare: { account_id: 'account', bucket: 'private', public_bucket: 'public' } });
beforeEach(() => {
  vi.clearAllMocks(); mocks.connection.mockResolvedValue(connection());
  mocks.open.mockReturnValue({ access_key_id: 'fixture', secret_access_key: 'fixture' });
  mocks.send.mockResolvedValue({ ContentLength: 123 }); mocks.provider.mockResolvedValue('provider');
});
it('reads only exact cache metadata without OAuth, control-plane checks, bytes or grants', async () => {
  const signal = new AbortController().signal;
  expect(await headRenderCache('org', pointer, signal)).toEqual({ bytes: 123 });
  expect(mocks.connection).toHaveBeenCalledWith('org', 'cloudflare');
  expect(mocks.send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ kind: 'head', input: { Bucket: 'private', Key: `builds/org/tasks/${pointer.key}/${pointer.lease}/render-cache.json` } }), { abortSignal: signal });
  expect(mocks.provider).not.toHaveBeenCalled(); expect(mocks.privacy).not.toHaveBeenCalled(); expect(mocks.destroy).toHaveBeenCalledOnce();
});
it('keeps the provider privacy gate on actual build operations', async () => {
  await buildStorage('org', async () => {});
  expect(mocks.provider).toHaveBeenCalledWith('org');
  expect(mocks.privacy).toHaveBeenCalledWith('provider', 'account', 'private');
});
it('refuses changed accounts and invalid object scopes before storage access', async () => {
  const signal = new AbortController().signal;
  expect(await headRenderCache('org', { ...pointer, account: 'other' }, signal)).toBeNull();
  await expect(headRenderCache('../org', pointer, signal)).rejects.toThrow('scope');
  await expect(headRenderCache('org', { ...pointer, key: '../other' }, signal)).rejects.toThrow('scope');
  expect(mocks.send).not.toHaveBeenCalled(); expect(mocks.open).not.toHaveBeenCalled();
});
it.each(['disconnected', 'unprepared', 'public_bucket'])('requires active private storage: %s', async kind => {
  const value = connection();
  if (kind === 'disconnected') value.status = 'disconnected';
  if (kind === 'unprepared') value.media_ready = false;
  if (kind === 'public_bucket') value.cloudflare.bucket = 'public';
  mocks.connection.mockResolvedValue(value);
  await expect(headRenderCache('org', pointer, new AbortController().signal)).rejects.toThrow();
  expect(mocks.send).not.toHaveBeenCalled();
});
it('propagates missing objects, rejects missing sizes and cancels at the caller deadline', async () => {
  const signal = new AbortController().signal;
  mocks.send.mockRejectedValueOnce({ $metadata: { httpStatusCode: 404 } });
  await expect(headRenderCache('org', pointer, signal)).rejects.toMatchObject({ $metadata: { httpStatusCode: 404 } });
  mocks.send.mockResolvedValueOnce({});
  await expect(headRenderCache('org', pointer, signal)).rejects.toThrow('object size');
  const controller = new AbortController(); controller.abort(); mocks.send.mockClear();
  await expect(headRenderCache('org', pointer, controller.signal)).rejects.toThrow();
  expect(mocks.send).not.toHaveBeenCalled();
});
