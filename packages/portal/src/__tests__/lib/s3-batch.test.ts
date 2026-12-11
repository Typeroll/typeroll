// Batch deletion is the platform's standard for storage cleanup: keys are
// deleted with S3 DeleteObjects, up to 1000 per request, never one request
// per file (a deleted site left 2959 objects after a purge that deleted them
// one by one and timed out). These pin the wire format R2 and S3 accept, the
// 1000-key chunking, that per-key failures are kept, the fallback for stores
// without DeleteObjects, and the guards of a prefix sweep.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { DeleteObjectCommand, DeleteObjectsCommand, ListObjectsV2Command, S3Client, S3ServiceError } from '../../lib/net/s3';
import { deleteKeys, listKeys, storageDeletesHeld, sweepPrefix, sweepPrefixRefusal, SweepRefused, type BatchDeleteClient } from '../../lib/net/s3-batch';
import { xmlSafeKey } from '../../lib/net/s3';

const credentials = { accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY' };
const client = (forcePathStyle = false) => new S3Client({ region: 'auto', endpoint: 'https://acct.r2.cloudflarestorage.com', credentials, forcePathStyle, retryBaseMs: 0 });

function storage(answer: (request: Request) => Response | Promise<Response>) {
  const requests: Request[] = [];
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    requests.push(request.clone());
    return answer(request);
  }));
  return requests;
}
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

const keysOf = (body: string) => [...body.matchAll(/<Key>([\s\S]*?)<\/Key>/g)].map(match => match[1]!.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'"));

/** A bucket in memory that answers the S3 commands the helpers send. */
function bucket(initial: string[], behaviour: { unsupported?: boolean; refuse?: Set<string>; requestError?: Error; outside?: string; strayError?: string; keep?: boolean } = {}) {
  const objects = new Set(initial);
  const log: Array<{ kind: 'delete_objects' | 'delete' | 'list'; keys?: string[] }> = [];
  const doubled: BatchDeleteClient = {
    async send(command) {
      if (command instanceof ListObjectsV2Command) {
        log.push({ kind: 'list' });
        const all = [...objects].filter(key => key.startsWith(command.input.Prefix ?? '')).sort();
        if (behaviour.outside) all.push(behaviour.outside);
        // Tokens name the last key listed, as S3's do: deleting listed keys does not shift the next page.
        const after = command.input.ContinuationToken;
        const start = after ? Math.max(0, all.findIndex(key => key > after)) : 0;
        const size = command.input.MaxKeys ?? 1000;
        const page = after && all.every(key => key <= after) ? [] : all.slice(start, start + size);
        const more = start + size < all.length;
        return { Contents: page.map(Key => ({ Key })), IsTruncated: more, ...(more ? { NextContinuationToken: page[page.length - 1] } : {}) };
      }
      if (command instanceof DeleteObjectsCommand) {
        const keys = command.input.Delete.Objects.map(object => object.Key);
        log.push({ kind: 'delete_objects', keys });
        if (behaviour.unsupported) throw new S3ServiceError('NotImplemented', 'A header you provided implies functionality that is not implemented', 501);
        if (behaviour.requestError) throw behaviour.requestError;
        const Errors = keys.filter(key => behaviour.refuse?.has(key)).map(Key => ({ Key, Code: 'AccessDenied', Message: 'Access Denied' }));
        if (behaviour.strayError) Errors.push({ Key: behaviour.strayError, Code: 'InternalError', Message: 'We encountered an internal error' });
        // `keep`: a store that answers every key as deleted and keeps them.
        if (!behaviour.keep) for (const key of keys) if (!behaviour.refuse?.has(key)) objects.delete(key);
        return { Errors };
      }
      if (command instanceof DeleteObjectCommand) {
        log.push({ kind: 'delete', keys: [command.input.Key] });
        if (behaviour.refuse?.has(command.input.Key)) throw new S3ServiceError('AccessDenied', 'Access Denied', 403);
        objects.delete(command.input.Key);
        return {};
      }
      throw new Error('unexpected command');
    },
  };
  return { client: doubled, objects, log };
}

const many = (count: number, prefix = 'media/abcdefghij/') => Array.from({ length: count }, (_, index) => `${prefix}${String(index).padStart(5, '0')}.webp`);

describe('DeleteObjects on the wire', () => {
  it('posts the keys as XML to ?delete with Content-MD5, escaping names, and reads per-key errors', async () => {
    const requests = storage(() => new Response('<?xml version="1.0" encoding="UTF-8"?><DeleteResult><Error><Key>media/a/b&amp;c.jpg</Key><Code>AccessDenied</Code><Message>Access Denied</Message></Error></DeleteResult>'));
    const result = await client(true).send(new DeleteObjectsCommand({ Bucket: 'media-bucket', Delete: { Objects: [{ Key: 'media/a/x.jpg' }, { Key: 'media/a/b&c.jpg' }, { Key: 'media/a/<q>.jpg' }], Quiet: true } }));
    expect(result).toEqual({ Deleted: [], Errors: [{ Key: 'media/a/b&c.jpg', Code: 'AccessDenied', Message: 'Access Denied' }] });
    const [request] = requests;
    expect(request!.method).toBe('POST');
    expect(request!.url).toBe('https://acct.r2.cloudflarestorage.com/media-bucket?delete');
    const body = await request!.text();
    expect(body).toContain('<Quiet>true</Quiet>');
    expect(body).toContain('<Key>media/a/b&amp;c.jpg</Key>');
    expect(keysOf(body)).toEqual(['media/a/x.jpg', 'media/a/b&c.jpg', 'media/a/<q>.jpg']);
    expect(request!.headers.get('content-md5')).toBe(createHash('md5').update(body).digest('base64'));
    expect(request!.headers.get('content-type')).toBe('application/xml');
    expect(request!.headers.get('authorization')).toMatch(/^AWS4-HMAC-SHA256 /);
  });

  it('uses the virtual-hosted bucket URL and refuses more than 1000 keys before sending anything', async () => {
    const requests = storage(() => new Response('<DeleteResult></DeleteResult>'));
    await client().send(new DeleteObjectsCommand({ Bucket: 'b', Delete: { Objects: [{ Key: 'k' }] } }));
    expect(requests[0]!.url).toBe('https://b.acct.r2.cloudflarestorage.com/?delete');
    await expect(client().send(new DeleteObjectsCommand({ Bucket: 'b', Delete: { Objects: many(1001).map(Key => ({ Key })) } }))).rejects.toThrow(RangeError);
    expect(requests).toHaveLength(1);
  });

  it('turns a 501 answer into NotImplemented and a whole-request error in a 200 into an error', async () => {
    storage(() => new Response('<Error><Code>NotImplemented</Code><Message>Not implemented</Message></Error>', { status: 501 }));
    await expect(client().send(new DeleteObjectsCommand({ Bucket: 'b', Delete: { Objects: [{ Key: 'k' }] } }))).rejects.toMatchObject({ name: 'NotImplemented', $metadata: { httpStatusCode: 501 } });
    vi.unstubAllGlobals();
    storage(() => new Response('<Error><Code>InternalError</Code><Message>try again</Message></Error>'));
    await expect(new S3Client({ region: 'auto', endpoint: 'https://acct.r2.cloudflarestorage.com', credentials, maxAttempts: 1 })
      .send(new DeleteObjectsCommand({ Bucket: 'b', Delete: { Objects: [{ Key: 'k' }] } }))).rejects.toMatchObject({ name: 'InternalError' });
  });

  it('counts nothing as deleted when a 2xx answer is not a DeleteResult', async () => {
    for (const body of ['', '<?xml version="1.0"?><Something/>', 'OK']) {
      vi.unstubAllGlobals();
      storage(() => new Response(body, { status: 200 }));
      await expect(new S3Client({ region: 'auto', endpoint: 'https://acct.r2.cloudflarestorage.com', credentials, maxAttempts: 1 })
        .send(new DeleteObjectsCommand({ Bucket: 'b', Delete: { Objects: [{ Key: 'k' }] } })), JSON.stringify(body)).rejects.toMatchObject({ name: 'InvalidDeleteResult' });
    }
    // An empty Quiet answer is a DeleteResult: everything was deleted.
    vi.unstubAllGlobals();
    storage(() => new Response('<?xml version="1.0" encoding="UTF-8"?><DeleteResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/"/>'));
    expect(await client().send(new DeleteObjectsCommand({ Bucket: 'b', Delete: { Objects: [{ Key: 'k' }] } }))).toEqual({ Deleted: [], Errors: [] });
  });
});

describe('ListObjectsV2 on the wire', () => {
  it('follows continuation tokens and decodes keys', async () => {
    const pages = [
      '<ListBucketResult><IsTruncated>true</IsTruncated><Contents><Key>media/a/x.jpg</Key><Size>3</Size></Contents><Contents><Key>media/a/x&amp;y.jpg</Key></Contents><NextContinuationToken>t&amp;2</NextContinuationToken></ListBucketResult>',
      '<ListBucketResult><IsTruncated>false</IsTruncated><Contents><Key>media/a/x.jpg.v2.original.0123456789abcdef.webp</Key></Contents></ListBucketResult>',
    ];
    const requests = storage(() => new Response(pages[requests.length - 1]!));
    expect(await listKeys(client(true), 'bucket', 'media/a/x')).toEqual(['media/a/x.jpg', 'media/a/x&y.jpg', 'media/a/x.jpg.v2.original.0123456789abcdef.webp']);
    expect(new URL(requests[0]!.url).pathname).toBe('/bucket');
    expect(new URL(requests[0]!.url).searchParams.get('list-type')).toBe('2');
    expect(new URL(requests[0]!.url).searchParams.get('prefix')).toBe('media/a/x');
    expect(new URL(requests[1]!.url).searchParams.get('continuation-token')).toBe('t&2');
  });

  it('reports a refused listing', async () => {
    storage(() => new Response('<Error><Code>AccessDenied</Code><Message>Access Denied</Message></Error>', { status: 403 }));
    await expect(listKeys(client(true), 'bucket', 'media/a/')).rejects.toMatchObject({ name: 'AccessDenied' });
  });
});

describe('deleteKeys', () => {
  it('sends at most 1000 keys per request: 1000 is one request, 1001 two, 2500 three', async () => {
    for (const [count, sizes] of [[1000, [1000]], [1001, [1000, 1]], [2500, [1000, 1000, 500]]] as const) {
      const store = bucket(many(count));
      const result = await deleteKeys(store.client, 'b', many(count));
      expect(store.log.map(entry => entry.keys!.length)).toEqual(sizes);
      expect(store.log.every(entry => entry.kind === 'delete_objects')).toBe(true);
      expect(result).toMatchObject({ method: 'batch', failed: [], requests: sizes.length });
      expect(result.deleted).toHaveLength(count);
      expect(store.objects.size).toBe(0);
    }
  });

  it('keeps every key storage refused, with its code, and counts the rest as deleted', async () => {
    const keys = many(1200);
    const store = bucket(keys, { refuse: new Set([keys[3]!, keys[1100]!]) });
    const result = await deleteKeys(store.client, 'b', [...keys, keys[0]!]);
    expect(result.failed).toEqual([{ key: keys[3], code: 'AccessDenied', reason: 'Access Denied' }, { key: keys[1100], code: 'AccessDenied', reason: 'Access Denied' }]);
    expect(result.deleted).toHaveLength(1198);
    expect(store.objects).toEqual(new Set([keys[3], keys[1100]]));
  });

  it('fails a whole request with its reason when storage refuses it, without falling back', async () => {
    const store = bucket(many(3), { requestError: new S3ServiceError('AccessDenied', 'Access Denied', 403) });
    const result = await deleteKeys(store.client, 'b', many(3));
    expect(result.deleted).toEqual([]);
    expect(result.failed).toHaveLength(3);
    expect(result.failed[0]).toMatchObject({ code: 'AccessDenied', reason: 'Access Denied' });
    expect(store.log.every(entry => entry.kind === 'delete_objects')).toBe(true);
  });

  it('falls back to single deletes when storage does not implement DeleteObjects, for every later chunk too', async () => {
    const keys = many(1500);
    const store = bucket(keys, { unsupported: true, refuse: new Set([keys[7]!]) });
    const result = await deleteKeys(store.client, 'b', keys);
    expect(result.method).toBe('single');
    // One refused batch request, then one request per key: the second chunk is not tried as a batch.
    expect(store.log.filter(entry => entry.kind === 'delete_objects')).toHaveLength(1);
    expect(store.log.filter(entry => entry.kind === 'delete')).toHaveLength(1500);
    expect(result.deleted).toHaveLength(1499);
    expect(result.failed).toEqual([{ key: keys[7], code: 'AccessDenied', reason: 'Access Denied' }]);
  });

  it('fails the whole request when storage reports an error for a key the request did not name', async () => {
    const store = bucket(many(3), { strayError: 'media/abcdefghij/not-sent.webp' });
    const result = await deleteKeys(store.client, 'b', many(3));
    expect(result.deleted).toEqual([]);
    expect(result.failed.map(failure => failure.key)).toEqual(many(3));
    expect(result.failed[0]).toMatchObject({ code: 'InternalError', reason: expect.stringMatching(/did not name/) });
  });

  it('deletes a key with a carriage return on its own: XML would read it as a line feed', async () => {
    expect(xmlSafeKey('media/abcdefghij/a\rb.jpg')).toBe(false);
    expect(xmlSafeKey('media/abcdefghij/a\nb.jpg')).toBe(true);
    const odd = 'media/abcdefghij/a\rb.jpg';
    const store = bucket([odd, ...many(1)]);
    await deleteKeys(store.client, 'b', [odd, ...many(1)]);
    expect(store.log).toEqual([{ kind: 'delete_objects', keys: many(1) }, { kind: 'delete', keys: [odd] }]);
  });

  it('deletes nothing in an installation that holds scheduled work (a replacement being restored)', async () => {
    vi.stubEnv('TYPEROLL_SCHEDULED_WORK', 'hold');
    const store = bucket(many(3));
    const result = await deleteKeys(store.client, 'b', many(3));
    expect(result).toMatchObject({ deleted: [], requests: 0 });
    expect(result.failed.map(failure => failure.code)).toEqual(['StorageDeletesHeld', 'StorageDeletesHeld', 'StorageDeletesHeld']);
    await expect(sweepPrefix(store.client, 'b', 'media/abcdefghij/')).rejects.toBeInstanceOf(SweepRefused);
    expect(store.log).toEqual([]);
    expect(store.objects.size).toBe(3);
    vi.stubEnv('TYPEROLL_SCHEDULED_WORK', 'run');
    expect(storageDeletesHeld()).toBeNull();
  });

  it('deletes a key XML cannot carry on its own', async () => {
    const odd = 'media/abcdefghij/bad\u0001name.jpg';
    const store = bucket([odd, ...many(2)]);
    const result = await deleteKeys(store.client, 'b', [odd, ...many(2)]);
    expect(store.log).toEqual([{ kind: 'delete_objects', keys: many(2) }, { kind: 'delete', keys: [odd] }]);
    expect(result.deleted).toHaveLength(3);
  });

  it('sends nothing for no keys', async () => {
    const store = bucket([]);
    expect(await deleteKeys(store.client, 'b', [])).toEqual({ deleted: [], failed: [], requests: 0, method: 'none' });
    expect(store.log).toEqual([]);
  });
});

describe('sweepPrefix', () => {
  it('refuses an empty, one-segment, unterminated or dotted prefix before touching storage', async () => {
    const store = bucket(many(3));
    for (const prefix of ['', 'media/', 'media', 'media/abcdefghij', '/media/abcdefghij/', 'media//', 'media/../', 'media/./x/']) {
      expect(sweepPrefixRefusal(prefix), prefix).not.toBeNull();
      await expect(sweepPrefix(store.client, 'b', prefix), prefix).rejects.toBeInstanceOf(SweepRefused);
    }
    expect(store.log).toEqual([]);
    expect(store.objects.size).toBe(3);
    expect(sweepPrefixRefusal('media/abcdefghij/')).toBeNull();
  });

  it('deletes nothing of a listing that names a key outside the prefix', async () => {
    const store = bucket(many(3), { outside: 'media/abcdefghijk/x.jpg' });
    await expect(sweepPrefix(store.client, 'b', 'media/abcdefghij/')).rejects.toThrow(/outside|listed "media\/abcdefghijk\/x.jpg"/);
    expect(store.log.filter(entry => entry.kind !== 'list')).toEqual([]);
    expect(store.objects.size).toBe(3);
  });

  it('lists and batch-deletes everything under the prefix, leaving neighbours, at most maxKeys per call', async () => {
    const own = many(2500);
    const neighbours = ['media/abcdefghijk/x.jpg', 'media/other00000/x.jpg', 'private/media/abcdefghij/x.jpg'];
    const store = bucket([...own, ...neighbours]);
    const first = await sweepPrefix(store.client, 'b', 'media/abcdefghij/', { maxKeys: 2000 });
    expect(first).toMatchObject({ listed: 2000, truncated: true, failed: [] });
    expect(store.log.map(entry => entry.kind)).toEqual(['list', 'delete_objects', 'list', 'delete_objects']);
    expect(first.empty).toBe(false);
    const second = await sweepPrefix(store.client, 'b', 'media/abcdefghij/', { maxKeys: 2000 });
    expect(second).toMatchObject({ listed: 500, truncated: false, failed: [], empty: true });
    // The last page, its delete, and the listing that confirms the prefix is empty.
    expect(store.log.slice(4).map(entry => entry.kind)).toEqual(['list', 'delete_objects', 'list']);
    expect([...store.objects].sort()).toEqual(neighbours.sort());
  });

  it('reports a prefix empty only when a final listing finds nothing, not because the deletes said so', async () => {
    const store = bucket(many(5), { keep: true });
    const result = await sweepPrefix(store.client, 'b', 'media/abcdefghij/');
    expect(result).toMatchObject({ listed: 5, truncated: false, failed: [], empty: false });
    expect(result.deleted).toHaveLength(5);
    expect(store.objects.size).toBe(5);
    expect((await sweepPrefix(bucket([]).client, 'b', 'media/abcdefghij/')).empty).toBe(true);
  });
});
