import { beforeEach, expect, it, vi } from 'vitest';
import { matchesRenderCacheStorage, buildStorage } from '../../lib/builds/storage';
const mocks = vi.hoisted(() => ({ connection: vi.fn(), open: vi.fn(), send: vi.fn(), destroy: vi.fn(), provider: vi.fn(), privacy: vi.fn() }));
vi.mock('../../lib/publishing/connections', async original => ({ ...await original<any>(), getConnection: mocks.connection, openCredentials: mocks.open }));
vi.mock('../../lib/publishing/cloudflare-oauth', () => ({ cloudflareClient: mocks.provider }));
vi.mock('../../lib/publishing/cloudflare-connection', () => ({ assertPrivateOriginalBucket: mocks.privacy }));
vi.mock('../../lib/net/s3', () => ({
  S3Client: class { send = mocks.send; destroy = mocks.destroy; },
  HeadObjectCommand: class { kind = 'head'; constructor(readonly input: unknown) {} },
  CopyObjectCommand: class { kind = 'copy'; constructor(readonly input: unknown) {} },
  GetObjectCommand: class {}, PutObjectCommand: class {}, getSignedUrl: vi.fn(),
}));
const pointer = { account: 'account', key: 'a'.repeat(64), lease: '11111111-1111-4111-8111-111111111111' };
const connection = () => ({ status: 'connected', media_ready: true, encrypted_credentials: 'sealed', cloudflare: { account_id: 'account', bucket: 'private', public_bucket: 'public' } });
beforeEach(() => {
  vi.clearAllMocks(); mocks.connection.mockResolvedValue(connection());
  mocks.open.mockReturnValue({ access_key_id: 'fixture', secret_access_key: 'fixture' });
  mocks.send.mockResolvedValue({ ContentLength: 123 }); mocks.provider.mockResolvedValue('provider');
});
it('reads only storage scope without OAuth, object requests, credentials or grants', async () => {
  const signal = new AbortController().signal;
  expect(await matchesRenderCacheStorage('org', pointer, signal)).toBe(true);
  expect(mocks.connection).toHaveBeenCalledWith('org', 'cloudflare');
  expect(mocks.send).not.toHaveBeenCalled(); expect(mocks.open).not.toHaveBeenCalled();
  expect(mocks.provider).not.toHaveBeenCalled(); expect(mocks.privacy).not.toHaveBeenCalled(); expect(mocks.destroy).not.toHaveBeenCalled();
});
it('keeps the provider privacy gate on actual build operations', async () => {
  await buildStorage('org', async () => {});
  expect(mocks.provider).toHaveBeenCalledWith('org');
  expect(mocks.privacy).toHaveBeenCalledWith('provider', 'account', 'private');
});
it('refuses changed accounts and invalid object scopes before storage access', async () => {
  const signal = new AbortController().signal;
  expect(await matchesRenderCacheStorage('org', { ...pointer, account: 'other' }, signal)).toBe(false);
  await expect(matchesRenderCacheStorage('../org', pointer, signal)).rejects.toThrow('scope');
  await expect(matchesRenderCacheStorage('org', { ...pointer, key: '../other' }, signal)).rejects.toThrow('scope');
  expect(mocks.send).not.toHaveBeenCalled(); expect(mocks.open).not.toHaveBeenCalled();
});
it('copies inside the private bucket, and only within the organization', async () => {
  await buildStorage('org', storage => storage.copy('builds/org/tasks/key/render-cache.json', 'builds/org/render-caches/scope/digest.json'));
  expect(mocks.send.mock.calls.map(([command]) => command)).toEqual([{ kind: 'copy', input: { Bucket: 'private', Key: 'builds/org/render-caches/scope/digest.json', CopySource: 'private/builds/org/tasks/key/render-cache.json' } }]);
  mocks.send.mockClear();
  for (const [from, to] of [['builds/other/tasks/key/render-cache.json', 'builds/org/render-caches/a.json'], ['builds/org/tasks/a.json', 'builds/other/render-caches/a.json']])
    await expect(buildStorage('org', storage => storage.copy(from!, to!))).rejects.toThrow('scope');
  expect(mocks.send).not.toHaveBeenCalled();
});
it.each(['disconnected', 'unprepared', 'public_bucket'])('requires active private storage: %s', async kind => {
  const value = connection();
  if (kind === 'disconnected') value.status = 'disconnected';
  if (kind === 'unprepared') value.media_ready = false;
  if (kind === 'public_bucket') value.cloudflare.bucket = 'public';
  mocks.connection.mockResolvedValue(value);
  await expect(matchesRenderCacheStorage('org', pointer, new AbortController().signal)).rejects.toThrow();
  expect(mocks.send).not.toHaveBeenCalled();
});
it('propagates connection metadata failures and stops an already-cancelled read', async () => {
  mocks.connection.mockRejectedValueOnce(new Error('Metadata unavailable'));
  await expect(matchesRenderCacheStorage('org', pointer, new AbortController().signal)).rejects.toThrow('Metadata unavailable');
  const controller = new AbortController(); controller.abort(); mocks.connection.mockClear();
  await expect(matchesRenderCacheStorage('org', pointer, controller.signal)).rejects.toThrow();
  expect(mocks.connection).not.toHaveBeenCalled(); expect(mocks.send).not.toHaveBeenCalled();
});
