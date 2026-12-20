import { S3Client, CopyObjectCommand, GetObjectCommand, HeadObjectCommand, PutObjectCommand, getSignedUrl } from '../net/s3';
import { getConnection, openCredentials, ConnectionError } from '../publishing/connections';
import { cloudflareClient } from '../publishing/cloudflare-oauth';
import { assertPrivateOriginalBucket } from '../publishing/cloudflare-connection';
import type { CloudflareCredentials } from '../publishing/cloudflare-connection';
import { MAX_ARTIFACT_BYTES, sha256 } from './contract.mjs';
import { deleteKeys, type BatchDeleteResult } from '../net/s3-batch';

async function privateStorageConnection(org: string) {
  const connection = await getConnection(org, 'cloudflare');
  if (connection.status !== 'connected' || !connection.media_ready || !connection.cloudflare?.bucket || !connection.encrypted_credentials)
    throw new ConnectionError('Prepare Media storage in Publishing before setting up shared builds.', 409, 'build_storage_required');
  if (connection.cloudflare.bucket === connection.cloudflare.public_bucket) throw new ConnectionError('Build storage must use the private originals bucket.', 409);
  return { ...connection, cloudflare: connection.cloudflare, encrypted_credentials: connection.encrypted_credentials };
}

/** Planning checks the active storage scope, never a provider object or OAuth. */
export async function matchesRenderCacheStorage(org: string, pointer: { account: string; key: string; lease: string }, signal: AbortSignal): Promise<boolean> {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(org) || !/^[a-f0-9]{64}$/.test(pointer.key) || !/^[a-f0-9-]{36}$/.test(pointer.lease))
    throw new ConnectionError('Invalid render cache scope.', 400);
  signal.throwIfAborted();
  const connection = await privateStorageConnection(org);
  signal.throwIfAborted();
  return connection.cloudflare!.account_id === pointer.account;
}

/** Private organization storage. Only exact object grants leave the coordinator. */
export async function buildStorage<T>(org: string, work: (storage: {
  account: string; put: (key: string, bytes: Buffer) => Promise<void>;
  read: (key: string, limit?: number) => Promise<Buffer>;
  head: (key: string) => Promise<{ bytes: number }>;
  /** The object as chunks, size-checked while reading; consume it inside `work`. */
  stream: (key: string, limit?: number) => AsyncIterable<Uint8Array>;
  grant: (key: string, write?: boolean, contentType?: 'application/json' | 'application/octet-stream') => Promise<string>;
  /**
   * Store a content-addressed object (its key names its digest): kept when an
   * object of the same size was stored within `maxAgeMs`, otherwise written
   * again, so the seven-day expiry of build sources counts from now.
   */
  refresh: (key: string, bytes: Buffer, maxAgeMs: number) => Promise<'written' | 'reused'>;
  /** Copy an object inside the private bucket, without its bytes passing through here. */
  copy: (from: string, to: string) => Promise<void>;
  /** Delete exact private objects in DeleteObjects batches; never throws for storage answers. */
  remove: (keys: string[]) => Promise<BatchDeleteResult>;
}) => Promise<T>): Promise<T> {
  const connection = await privateStorageConnection(org);
  const provider = await cloudflareClient(org);
  await assertPrivateOriginalBucket(provider, connection.cloudflare.account_id, connection.cloudflare.bucket);
  const credentials = openCredentials<CloudflareCredentials>(org, 'cloudflare', connection.encrypted_credentials);
  const account = connection.cloudflare.account_id, bucket = connection.cloudflare.bucket;
  const client = new S3Client({ region: 'auto', endpoint: `https://${account}.r2.cloudflarestorage.com`, forcePathStyle: true,
    credentials: { accessKeyId: credentials.access_key_id, secretAccessKey: credentials.secret_access_key } });
  const keyFor = (key: string) => {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(org) || !key.startsWith(`builds/${org}/`) || key.split('/').some(p => !/^[a-zA-Z0-9_.-]+$/.test(p) || p === '.' || p === '..')) throw new Error('Invalid private build object scope');
    return key;
  };
  async function* stream(key: string, limit = MAX_ARTIFACT_BYTES): AsyncGenerator<Uint8Array> {
    const result = await client.send(new GetObjectCommand({ Bucket: bucket, Key: keyFor(key) }));
    if (!result.Body || (result.ContentLength ?? 0) > limit) throw new ConnectionError('Build object exceeds its size limit.', 413);
    let size = 0, done = false;
    try {
      for await (const chunk of result.Body as AsyncIterable<Uint8Array>) {
        size += chunk.length;
        if (size > limit) throw new ConnectionError('Build object exceeds its size limit.', 413);
        yield chunk;
      }
      done = true;
    } finally {
      // Release the connection when the reader stops early (Node stream or web stream body).
      const body = result.Body as { destroy?: () => void; cancel?: () => Promise<void> };
      if (!done) { body.destroy?.(); await body.cancel?.().catch(() => {}); }
    }
  }
  const read = async (key: string, limit = MAX_ARTIFACT_BYTES) => {
    const chunks: Buffer[] = [];
    for await (const chunk of stream(key, limit)) chunks.push(Buffer.from(chunk));
    return Buffer.concat(chunks);
  };
  try { return await work({ account, read, stream,
    head: async key => {
      const result = await client.send(new HeadObjectCommand({ Bucket: bucket, Key: keyFor(key) }), { abortSignal: AbortSignal.timeout(10_000) });
      if (!Number.isSafeInteger(result.ContentLength) || result.ContentLength! < 0) throw new ConnectionError('Build storage returned no object size.', 503);
      return { bytes: result.ContentLength! };
    },
    put: async (key, bytes) => {
      if (bytes.length > MAX_ARTIFACT_BYTES) throw new ConnectionError('Build object exceeds its size limit.', 413);
      try { await client.send(new PutObjectCommand({ Bucket: bucket, Key: keyFor(key), Body: bytes, ContentType: 'application/json', CacheControl: 'private, no-store', IfNoneMatch: '*' })); }
      catch (error) { if ((error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode !== 412) throw error;
        if (sha256(await read(key)) !== sha256(bytes)) throw new ConnectionError('Frozen build object changed.', 409); }
    },
    copy: async (from, to) => {
      await client.send(new CopyObjectCommand({ Bucket: bucket, Key: keyFor(to), CopySource: `${bucket}/${keyFor(from)}` }), { abortSignal: AbortSignal.timeout(20_000) });
    },
    remove: keys => deleteKeys(client, bucket, keys.map(keyFor)),
    refresh: async (key, bytes, maxAgeMs) => {
      if (bytes.length > MAX_ARTIFACT_BYTES) throw new ConnectionError('Build object exceeds its size limit.', 413);
      try {
        const head = await client.send(new HeadObjectCommand({ Bucket: bucket, Key: keyFor(key) }), { abortSignal: AbortSignal.timeout(10_000) });
        if (head.ContentLength === bytes.length && head.LastModified && Date.now() - head.LastModified.getTime() < maxAgeMs) return 'reused';
      } catch (error) { if ((error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode !== 404) throw error; }
      await client.send(new PutObjectCommand({ Bucket: bucket, Key: keyFor(key), Body: bytes, ContentType: 'application/json', CacheControl: 'private, no-store' }));
      return 'written';
    },
    grant: (key, write = false, contentType = 'application/json') => getSignedUrl(client, write
      ? new PutObjectCommand({ Bucket: bucket, Key: keyFor(key), ContentType: contentType })
      : new GetObjectCommand({ Bucket: bucket, Key: keyFor(key) }), { expiresIn: 900 }),
  }); } finally { client.destroy(); }
}

/** Expire temporary inputs and artifacts while keeping verification manifests for later deletions and each site's latest render cache (render-cache.ts). */
export async function prepareBuildRetention(org: string) {
  const connection = await getConnection(org, 'cloudflare');
  if (!connection.cloudflare?.bucket || !connection.media_ready) throw new ConnectionError('Prepare Media storage first.', 409);
  const provider = await cloudflareClient(org);
  await assertPrivateOriginalBucket(provider, connection.cloudflare.account_id, connection.cloudflare.bucket);
  const endpoint = `/accounts/${connection.cloudflare.account_id}/r2/buckets/${connection.cloudflare.bucket}/lifecycle`;
  const existing = await provider(endpoint, { missing: true });
  const rules = ['sources', 'tasks'].map(kind => ({ id: `typeroll-build-${kind}`, enabled: true, conditions: { prefix: `builds/${org}/${kind}/` }, deleteObjectsTransition: { condition: { type: 'Age', maxAge: 604800 } } }));
  await provider(endpoint, { method: 'PUT', body: { rules: [...(existing?.rules ?? []).filter((rule: { id: string }) => !rules.some(ours => ours.id === rule.id)), ...rules] } });
  const saved = await provider(endpoint);
  if (rules.some(rule => !saved.rules?.some((value: any) => value.id === rule.id && value.enabled && value.conditions?.prefix === rule.conditions.prefix && value.deleteObjectsTransition?.condition?.maxAge === 604800))) throw new ConnectionError('Cloudflare did not confirm temporary build storage retention.', 502);
}
