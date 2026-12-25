import { afterEach, describe, expect, it, vi } from 'vitest';
import { CopyObjectCommand, DeleteObjectCommand, GetObjectCommand, PutObjectCommand, S3Client, S3ServiceError, getSignedUrl } from '../../lib/net/s3';

const credentials = { accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY' };
const client = (forcePathStyle = false, retry: { maxAttempts?: number } = {}) => new S3Client({ region: 'auto', endpoint: 'https://acct.r2.cloudflarestorage.com', credentials, forcePathStyle, retryBaseMs: 0, ...retry });

// Presigned URLs the AWS SDK (client-s3 + s3-request-presigner 3.1123) made for
// the same input at 2026-11-08T10:00:00Z. Build engines that are already
// deployed consume these URLs, so they must not change shape or signature.
const SDK_PRESIGNED = [
  {"path": false, "cmd": {"Bucket": "media-bucket", "Key": "org/site/a b/å.jpg"}, "put": false, "url": "https://media-bucket.acct.r2.cloudflarestorage.com/org/site/a%20b/%C3%A5.jpg?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Content-Sha256=UNSIGNED-PAYLOAD&X-Amz-Credential=AKIDEXAMPLE%2F20261108%2Fauto%2Fs3%2Faws4_request&X-Amz-Date=20261108T100000Z&X-Amz-Expires=900&X-Amz-Signature=6154db3d56fe1662e39ae96367f2bae724961f8b0f99aefdba8be20757543969&X-Amz-SignedHeaders=host&x-id=GetObject"},
  {"path": true, "cmd": {"Bucket": "media-bucket", "Key": "x/y.png", "ResponseCacheControl": "private, no-store", "ResponseContentType": "image/png"}, "put": false, "url": "https://acct.r2.cloudflarestorage.com/media-bucket/x/y.png?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Content-Sha256=UNSIGNED-PAYLOAD&X-Amz-Credential=AKIDEXAMPLE%2F20261108%2Fauto%2Fs3%2Faws4_request&X-Amz-Date=20261108T100000Z&X-Amz-Expires=900&X-Amz-Signature=e7f2640d2156f42cb03e6b87b866254df94fdaad319d596ff8f2e4ee360d8c10&X-Amz-SignedHeaders=host&response-cache-control=private%2C%20no-store&response-content-type=image%2Fpng&x-id=GetObject"},
  {"path": false, "cmd": {"Bucket": "media-bucket", "Key": "uploads/1/f.png", "ContentType": "image/png", "CacheControl": "private, no-store"}, "put": true, "url": "https://media-bucket.acct.r2.cloudflarestorage.com/uploads/1/f.png?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Content-Sha256=UNSIGNED-PAYLOAD&X-Amz-Credential=AKIDEXAMPLE%2F20261108%2Fauto%2Fs3%2Faws4_request&X-Amz-Date=20261108T100000Z&X-Amz-Expires=900&X-Amz-Signature=c72dee44f636ae0ebe054349878ac16abfa1ffac35235370c7f4b201b624b7d4&X-Amz-SignedHeaders=host&x-id=PutObject"},
  {"path": false, "cmd": {"Bucket": "orig", "Key": "private/p/prepared/1/abc/hero.webp", "ContentType": "image/webp", "CacheControl": "private, no-store", "IfNoneMatch": "*"}, "put": true, "signable": ["content-type", "cache-control", "if-none-match"], "url": "https://orig.acct.r2.cloudflarestorage.com/private/p/prepared/1/abc/hero.webp?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Content-Sha256=UNSIGNED-PAYLOAD&X-Amz-Credential=AKIDEXAMPLE%2F20261108%2Fauto%2Fs3%2Faws4_request&X-Amz-Date=20261108T100000Z&X-Amz-Expires=900&X-Amz-Signature=2b9cb6e96c5b150e475df34748c350e31e716da8730317415e4c68909f91204c&X-Amz-SignedHeaders=cache-control%3Bcontent-type%3Bhost%3Bif-none-match&x-id=PutObject"},
];

function storage(answer: (request: Request) => Response | Promise<Response>) {
  const requests: Request[] = [];
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    requests.push(request.clone());
    return answer(request);
  }));
  return requests;
}
afterEach(() => vi.unstubAllGlobals());

describe('presigned URLs', () => {
  it.each(SDK_PRESIGNED)('match the AWS SDK presigner byte for byte (%#)', async (golden) => {
    const command = golden.put ? new PutObjectCommand(golden.cmd as never) : new GetObjectCommand(golden.cmd as never);
    const url = await client(golden.path).presign(command, 900, { datetime: '20261108T100000Z', ...(golden.signable ? { signableHeaders: new Set(golden.signable as string[]) } : {}) });
    expect(url).toBe(golden.url);
  });

  it('are made through getSignedUrl with the SDK call shape', async () => {
    const url = new URL(await getSignedUrl(client(), new GetObjectCommand({ Bucket: 'b', Key: 'k' }), { expiresIn: 60 }));
    expect(url.host).toBe('b.acct.r2.cloudflarestorage.com');
    expect(url.searchParams.get('X-Amz-Expires')).toBe('60');
    expect(url.searchParams.get('X-Amz-SignedHeaders')).toBe('host');
  });
});

describe('requests', () => {
  it('puts an object with its headers and returns the ETag', async () => {
    const requests = storage(() => new Response(null, { status: 200, headers: { etag: '"abc"' } }));
    const result = await client().send(new PutObjectCommand({ Bucket: 'b', Key: 'a/b c.json', Body: '{}', ContentType: 'application/json', CacheControl: 'no-store', IfNoneMatch: '*', Metadata: { sha256: 'f00' } }));
    expect(result).toEqual({ ETag: '"abc"' });
    const [request] = requests;
    expect(request!.method).toBe('PUT');
    expect(request!.url).toBe('https://b.acct.r2.cloudflarestorage.com/a/b%20c.json');
    expect(Object.fromEntries(['content-type', 'cache-control', 'if-none-match', 'x-amz-meta-sha256'].map(name => [name, request!.headers.get(name)])))
      .toEqual({ 'content-type': 'application/json', 'cache-control': 'no-store', 'if-none-match': '*', 'x-amz-meta-sha256': 'f00' });
    expect(request!.headers.get('authorization')).toMatch(/^AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE\/\d{8}\/auto\/s3\/aws4_request/);
    expect(await request!.text()).toBe('{}');
  });

  it('gives a streamed upload its length where the runtime would otherwise send it in chunks', async () => {
    const requests = storage(() => new Response(null, { status: 200, headers: { etag: '"abc"' } }));
    const lengths: number[] = [];
    vi.stubGlobal('FixedLengthStream', class extends TransformStream { constructor(length: number) { super(); lengths.push(length); } });
    await client().send(new PutObjectCommand({ Bucket: 'b', Key: 'k', Body: new Response('hello').body!, ContentLength: 5 }));
    await client().send(new PutObjectCommand({ Bucket: 'b', Key: 'k', Body: 'hello', ContentLength: 5 }));
    expect(lengths).toEqual([5]);
    expect(await requests[0]!.text()).toBe('hello');
  });

  it('lists objects with the checksums storage answers, and reads how a file is to be shown', async () => {
    storage(request => request.url.includes('list-type') ? new Response('<ListBucketResult><IsTruncated>false</IsTruncated><Contents><Key>a.ics</Key><Size>5</Size><ETag>&quot;5d41&quot;</ETag></Contents></ListBucketResult>')
      : new Response('hello', { headers: { 'content-disposition': 'inline; filename="a.ics"' } }));
    expect(await client(true).listObjects('b', '')).toEqual({ objects: [{ key: 'a.ics', size: 5, etag: '"5d41"' }], next: null });
    expect(await client(true).send(new GetObjectCommand({ Bucket: 'b', Key: 'a.ics' }))).toMatchObject({ ContentDisposition: 'inline; filename="a.ics"' });
  });

  it('gets an object as a body with the SDK helpers and metadata', async () => {
    storage(() => new Response('hello', { headers: { 'content-type': 'text/plain', 'content-length': '5', etag: '"e"' } }));
    const result = await client(true).send(new GetObjectCommand({ Bucket: 'b', Key: 'k' }));
    expect(result).toMatchObject({ ContentLength: 5, ContentType: 'text/plain', ETag: '"e"' });
    expect(new TextDecoder().decode(await result.Body!.transformToByteArray())).toBe('hello');
  });

  it('streams a body as an async iterable', async () => {
    storage(() => new Response('chunked body'));
    const result = await client().send(new GetObjectCommand({ Bucket: 'b', Key: 'k' }));
    let text = '';
    for await (const chunk of result.Body!) text += new TextDecoder().decode(chunk);
    expect(text).toBe('chunked body');
  });

  it('copies with the source, directive and condition headers and reads the result', async () => {
    const requests = storage(() => new Response('<?xml version="1.0"?><CopyObjectResult><LastModified>2026-11-08T10:00:00.000Z</LastModified><ETag>&quot;c&quot;</ETag></CopyObjectResult>'));
    const result = await client().send(new CopyObjectCommand({ Bucket: 'b', Key: 'final/x.png', CopySource: 'b/uploads/a b.png', MetadataDirective: 'REPLACE', CacheControl: 'public, max-age=31536000, immutable', CopySourceIfMatch: '"e"' }));
    expect(result.CopyObjectResult?.ETag).toBe('"c"');
    expect(requests[0]!.headers.get('x-amz-copy-source')).toBe('/b/uploads/a%20b.png');
    expect(requests[0]!.headers.get('x-amz-metadata-directive')).toBe('REPLACE');
    expect(requests[0]!.headers.get('x-amz-copy-source-if-match')).toBe('"e"');
  });

  it('reports an error inside a 200 copy answer', async () => {
    storage(() => new Response('<Error><Code>InternalError</Code><Message>try again</Message></Error>'));
    await expect(client(false, { maxAttempts: 1 }).send(new CopyObjectCommand({ Bucket: 'b', Key: 'k', CopySource: 'b/s' }))).rejects.toMatchObject({ name: 'InternalError' });
  });

  it('turns an S3 error response into a named error with its status', async () => {
    storage(() => new Response('<?xml version="1.0"?><Error><Code>PreconditionFailed</Code><Message>At least one of the pre-conditions you specified did not hold</Message></Error>', { status: 412 }));
    const error = await client().send(new PutObjectCommand({ Bucket: 'b', Key: 'k', Body: 'x', IfNoneMatch: '*' })).catch(e => e);
    expect(error).toBeInstanceOf(S3ServiceError);
    expect(error).toMatchObject({ name: 'PreconditionFailed', $metadata: { httpStatusCode: 412 } });
  });

  it('names a missing object without an XML body', async () => {
    storage(() => new Response(null, { status: 404 }));
    await expect(client().send(new DeleteObjectCommand({ Bucket: 'b', Key: 'k' }))).rejects.toMatchObject({ name: 'NotFound', $metadata: { httpStatusCode: 404 } });
  });

  it('uses path style for a bucket with dots and Amazon S3 when no endpoint is given', () => {
    expect(client().url('my.bucket', 'k').toString()).toBe('https://acct.r2.cloudflarestorage.com/my.bucket/k');
    expect(new S3Client({ region: 'eu-north-1', credentials }).url('inbound', 'mail/1').toString()).toBe('https://inbound.s3.eu-north-1.amazonaws.com/mail/1');
  });
});

describe('transient storage errors', () => {
  const internal = () => new Response('<Error><Code>InternalError</Code><Message>We encountered an internal connectivity issue. Please try again.</Message></Error>', { status: 500 });

  it('retries a transient R2 error and returns the later answer', async () => {
    let calls = 0;
    const requests = storage(() => (++calls === 1 ? internal() : new Response(null, { headers: { etag: '"e"' } })));
    await expect(client().send(new PutObjectCommand({ Bucket: 'b', Key: 'k', Body: '{"a":1}' }))).resolves.toMatchObject({ ETag: '"e"' });
    expect(requests).toHaveLength(2);
    expect(await requests[1]!.text()).toBe('{"a":1}');
  });

  it('retries a network error and 503 SlowDown, then gives up after three attempts', async () => {
    let calls = 0;
    const requests = storage(() => {
      calls++;
      if (calls === 1) throw new TypeError('fetch failed');
      return new Response('<Error><Code>SlowDown</Code></Error>', { status: 503 });
    });
    await expect(client().send(new GetObjectCommand({ Bucket: 'b', Key: 'k' }))).rejects.toMatchObject({ name: 'SlowDown', $metadata: { httpStatusCode: 503 } });
    expect(requests).toHaveLength(3);
  });

  it('retries a copy whose 200 answer carries an InternalError', async () => {
    let calls = 0;
    storage(() => new Response(++calls === 1 ? '<Error><Code>InternalError</Code></Error>' : '<CopyObjectResult><ETag>"c"</ETag></CopyObjectResult>'));
    await expect(client().send(new CopyObjectCommand({ Bucket: 'b', Key: 'k', CopySource: 'b/s' }))).resolves.toMatchObject({ CopyObjectResult: { ETag: '"c"' } });
    expect(calls).toBe(2);
  });

  it('does not repeat conditional writes, streamed bodies, client errors or maxAttempts 1', async () => {
    const requests = storage(internal);
    await expect(client().send(new PutObjectCommand({ Bucket: 'b', Key: 'k', Body: 'x', IfNoneMatch: '*' }))).rejects.toMatchObject({ name: 'InternalError' });
    await expect(client().send(new PutObjectCommand({ Bucket: 'b', Key: 'k', Body: new Blob(['x']).stream() }))).rejects.toMatchObject({ name: 'InternalError' });
    await expect(client(false, { maxAttempts: 1 }).send(new DeleteObjectCommand({ Bucket: 'b', Key: 'k' }))).rejects.toMatchObject({ name: 'InternalError' });
    expect(requests).toHaveLength(3);
    const denied = storage(() => new Response('<Error><Code>AccessDenied</Code></Error>', { status: 403 }));
    await expect(client().send(new GetObjectCommand({ Bucket: 'b', Key: 'k' }))).rejects.toMatchObject({ name: 'AccessDenied' });
    expect(denied).toHaveLength(1);
  });
});

it('reads cache object metadata with HEAD without downloading its body', async () => {
  const { HeadObjectCommand } = await import('../../lib/net/s3');
  const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { headers: { 'content-length': '12345', etag: '"cache"' } }));
  try {
    const r2 = new S3Client({ endpoint: 'https://account.r2.cloudflarestorage.com', credentials: { accessKeyId: 'synthetic', secretAccessKey: 'synthetic' }, forcePathStyle: true });
    const result = await r2.send(new HeadObjectCommand({ Bucket: 'private', Key: 'cache.json' }));
    expect(result).toMatchObject({ ContentLength: 12345, ETag: '"cache"' });
    expect(result.Body).toBeUndefined();
    const input = fetch.mock.calls[0]![0];
    expect(input instanceof Request ? input.method : fetch.mock.calls[0]![1]?.method).toBe('HEAD');
  } finally { fetch.mockRestore(); }
});

it('returns an object\'s own metadata from HEAD', async () => {
  const { HeadObjectCommand } = await import('../../lib/net/s3');
  const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { headers: { 'content-length': '3', 'x-amz-meta-sha256': 'abc123', 'X-Amz-Meta-Origin': 'migration' } }));
  try {
    const r2 = new S3Client({ endpoint: 'https://account.r2.cloudflarestorage.com', credentials: { accessKeyId: 'synthetic', secretAccessKey: 'synthetic' }, forcePathStyle: true });
    expect((await r2.send(new HeadObjectCommand({ Bucket: 'private', Key: 'file.png' }))).Metadata).toEqual({ sha256: 'abc123', origin: 'migration' });
    fetch.mockResolvedValue(new Response(null, { headers: { 'content-length': '3' } }));
    expect((await r2.send(new HeadObjectCommand({ Bucket: 'private', Key: 'file.png' }))).Metadata).toBeUndefined();
  } finally { fetch.mockRestore(); }
});

describe('multipart uploads', () => {
  it('opens an upload with the object\'s headers and returns its id, once', async () => {
    const { CreateMultipartUploadCommand } = await import('../../lib/net/s3');
    const requests = storage(() => new Response('<InitiateMultipartUploadResult><Bucket>b</Bucket><Key>a/b c.mov</Key><UploadId>id&amp;1</UploadId></InitiateMultipartUploadResult>'));
    const result = await client().send(new CreateMultipartUploadCommand({ Bucket: 'b', Key: 'a/b c.mov', ContentType: 'video/quicktime', CacheControl: 'private, no-store' }));
    expect(result).toEqual({ UploadId: 'id&1' });
    const [request] = requests;
    expect(request!.method).toBe('POST');
    expect(request!.url).toBe('https://b.acct.r2.cloudflarestorage.com/a/b%20c.mov?uploads');
    expect(request!.headers.get('content-type')).toBe('video/quicktime');
    expect(request!.headers.get('cache-control')).toBe('private, no-store');
    expect(request!.headers.get('authorization')).toMatch(/^AWS4-HMAC-SHA256 /);
    // An answer without an id is a failure, and a failed creation is not repeated: a second upload nobody knows of could stay open.
    storage(() => new Response('<InitiateMultipartUploadResult/>'));
    await expect(client().send(new CreateMultipartUploadCommand({ Bucket: 'b', Key: 'k' }))).rejects.toMatchObject({ name: 'InvalidMultipartUpload' });
    const failing = storage(() => new Response('<Error><Code>InternalError</Code></Error>', { status: 500 }));
    await expect(client().send(new CreateMultipartUploadCommand({ Bucket: 'b', Key: 'k' }))).rejects.toMatchObject({ name: 'InternalError' });
    expect(failing).toHaveLength(1);
  });

  it('presigns one part: its number, its upload and its length are bound to the address', async () => {
    const { UploadPartCommand } = await import('../../lib/net/s3');
    const sign = (length?: number) => client(true).presign(new UploadPartCommand({ Bucket: 'b', Key: 'a/b.mov', UploadId: 'up/1', PartNumber: 3, ...(length === undefined ? {} : { ContentLength: length }) }), 900,
      { datetime: '20261108T100000Z', signableHeaders: new Set(['content-length']) });
    const url = new URL(await sign(64));
    expect(`${url.origin}${url.pathname}`).toBe('https://acct.r2.cloudflarestorage.com/b/a/b.mov');
    expect(Object.fromEntries(url.searchParams)).toMatchObject({ partNumber: '3', uploadId: 'up/1', 'x-id': 'UploadPart', 'X-Amz-Expires': '900', 'X-Amz-SignedHeaders': 'content-length;host', 'X-Amz-Content-Sha256': 'UNSIGNED-PAYLOAD' });
    // Another length is another signature, so the address takes no other part.
    expect(new URL(await sign(65)).searchParams.get('X-Amz-Signature')).not.toBe(url.searchParams.get('X-Amz-Signature'));
    expect(new URL(await sign()).searchParams.get('X-Amz-SignedHeaders')).toBe('host');
    for (const PartNumber of [0, 10_001, 1.5]) await expect(client().presign(new UploadPartCommand({ Bucket: 'b', Key: 'k', UploadId: 'u', PartNumber }), 60)).rejects.toThrow(RangeError);
  });

  it('joins the parts in one request and reads a failure that arrives with status 200', async () => {
    const { CompleteMultipartUploadCommand } = await import('../../lib/net/s3');
    const requests = storage(() => new Response('<CompleteMultipartUploadResult><Key>k</Key><ETag>&quot;abc-2&quot;</ETag></CompleteMultipartUploadResult>'));
    const complete = () => client().send(new CompleteMultipartUploadCommand({ Bucket: 'b', Key: 'k', UploadId: 'u1', MultipartUpload: { Parts: [{ PartNumber: 1, ETag: '"a"' }, { PartNumber: 2, ETag: '"b<"' }] } }));
    expect(await complete()).toEqual({ ETag: '"abc-2"' });
    expect(requests[0]!.method).toBe('POST');
    expect(requests[0]!.url).toBe('https://b.acct.r2.cloudflarestorage.com/k?uploadId=u1');
    expect(await requests[0]!.text()).toBe('<?xml version="1.0" encoding="UTF-8"?><CompleteMultipartUpload xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><Part><PartNumber>1</PartNumber><ETag>&quot;a&quot;</ETag></Part><Part><PartNumber>2</PartNumber><ETag>&quot;b&lt;&quot;</ETag></Part></CompleteMultipartUpload>');
    const late = storage(() => new Response('<Error><Code>InternalError</Code><Message>try again</Message></Error>'));
    await expect(complete()).rejects.toMatchObject({ name: 'InternalError' });
    expect(late).toHaveLength(1);
    storage(() => new Response('<Error><Code>InvalidPart</Code></Error>', { status: 400 }));
    await expect(complete()).rejects.toMatchObject({ name: 'InvalidPart', $metadata: { httpStatusCode: 400 } });
    await expect(client().send(new CompleteMultipartUploadCommand({ Bucket: 'b', Key: 'k', UploadId: 'u', MultipartUpload: { Parts: [] } }))).rejects.toThrow(RangeError);
  });

  it('aborts an upload', async () => {
    const { AbortMultipartUploadCommand } = await import('../../lib/net/s3');
    const requests = storage(() => new Response(null, { status: 204 }));
    expect(await client().send(new AbortMultipartUploadCommand({ Bucket: 'b', Key: 'k', UploadId: 'u 1' }))).toEqual({});
    expect(requests[0]!.method).toBe('DELETE');
    expect(requests[0]!.url).toBe('https://b.acct.r2.cloudflarestorage.com/k?uploadId=u+1');
    storage(() => new Response('<Error><Code>NoSuchUpload</Code></Error>', { status: 404 }));
    await expect(client().send(new AbortMultipartUploadCommand({ Bucket: 'b', Key: 'k', UploadId: 'gone' }))).rejects.toMatchObject({ name: 'NoSuchUpload' });
  });
});
