/**
 * The S3 subset Typeroll uses against R2 (and S3-compatible storage), on
 * fetch and `aws4fetch` instead of the AWS SDK: put, get, copy and delete one
 * object, list a prefix (ListObjectsV2), delete up to 1000 objects in one
 * request (DeleteObjects), multipart uploads whose parts the uploader sends
 * to storage itself (create, complete, abort, and a presigned PUT per part),
 * and presigned GET/PUT URLs. The SDK pulled in hundreds of files
 * whose Node and browser variants Workers could not mix, and its XML parser
 * needed a browser global Workers lacks; this has no such variants.
 *
 * The call shapes follow the SDK (`client.send(new PutObjectCommand({...}))`,
 * `getSignedUrl(client, command, { expiresIn })`, errors with `name` and
 * `$metadata.httpStatusCode`), so callers and their tests read the same.
 */
import { AwsClient } from 'aws4fetch';
import { createHash } from 'node:crypto';

export interface S3ClientConfig {
  region?: string;
  /** Defaults to Amazon S3 in `region`. */
  endpoint?: string;
  credentials: { accessKeyId: string; secretAccessKey: string };
  /** `bucket` in the path instead of the host name. Buckets with dots always use it. */
  forcePathStyle?: boolean;
  /** Accepted for compatibility with SDK configuration objects; this client never adds checksums. */
  requestChecksumCalculation?: string;
  responseChecksumValidation?: string;
  /** Attempts per request for transient storage errors (default 3; 1 turns retries off). */
  maxAttempts?: number;
  /** First retry delay in ms, doubled per attempt with jitter (default 250). */
  retryBaseMs?: number;
}

/** Storage answers that mean "try again": R2 returns these during short internal outages. */
const TRANSIENT_STATUS = new Set([500, 502, 503, 504]);
const TRANSIENT_CODES = new Set(['InternalError', 'ServiceUnavailable', 'SlowDown', 'RequestTimeout']);

interface ObjectInput { Bucket: string; Key: string }
export interface PutObjectInput extends ObjectInput {
  Body?: string | Uint8Array | ArrayBuffer | Blob | ReadableStream;
  ContentType?: string;
  CacheControl?: string;
  ContentDisposition?: string;
  ContentLength?: number;
  Metadata?: Record<string, string>;
  IfNoneMatch?: string;
  IfMatch?: string;
}
export interface GetObjectInput extends ObjectInput {
  ResponseCacheControl?: string;
  ResponseContentType?: string;
  ResponseContentDisposition?: string;
  /** An HTTP byte range (`bytes=0-1023`); the answer is 206 with only those bytes. */
  Range?: string;
  /** Read only this version (ETag); another version answers 412 PreconditionFailed. */
  IfMatch?: string;
}
export interface CopyObjectInput extends ObjectInput {
  CopySource: string;
  CopySourceIfMatch?: string;
  MetadataDirective?: 'COPY' | 'REPLACE';
  ContentType?: string;
  CacheControl?: string;
  ContentDisposition?: string;
  Metadata?: Record<string, string>;
}
export type DeleteObjectInput = ObjectInput;
export interface DeleteObjectsInput {
  Bucket: string;
  /** At most DELETE_OBJECTS_MAX_KEYS keys. `Quiet` answers with the failures only. */
  Delete: { Objects: Array<{ Key: string }>; Quiet?: boolean };
}
export interface ListObjectsV2Input {
  Bucket: string;
  Prefix?: string;
  ContinuationToken?: string;
  StartAfter?: string;
  /** At most 1000 (the default). */
  MaxKeys?: number;
}

export interface CreateMultipartUploadInput extends ObjectInput {
  ContentType?: string;
  CacheControl?: string;
  ContentDisposition?: string;
  Metadata?: Record<string, string>;
}
interface MultipartInput extends ObjectInput { UploadId: string }
export interface UploadPartInput extends MultipartInput {
  /** 1 to 10000. */
  PartNumber: number;
  /** Bound to a presigned URL when `content-length` is among its signable headers. */
  ContentLength?: number;
}
export interface CompleteMultipartUploadInput extends MultipartInput {
  /** Every part of the object in ascending order, each with the ETag storage answered its upload with. */
  MultipartUpload: { Parts: Array<{ PartNumber: number; ETag: string }> };
}
export type AbortMultipartUploadInput = MultipartInput;

/** S3 and R2 refuse a DeleteObjects request with more keys than this. */
export const DELETE_OBJECTS_MAX_KEYS = 1000;

export class PutObjectCommand { readonly kind = 'put'; constructor(readonly input: PutObjectInput) {} }
export class GetObjectCommand { readonly kind = 'get'; constructor(readonly input: GetObjectInput) {} }
export class HeadObjectCommand { readonly kind = 'head'; constructor(readonly input: ObjectInput) {} }
export class CopyObjectCommand { readonly kind = 'copy'; constructor(readonly input: CopyObjectInput) {} }
export class DeleteObjectCommand { readonly kind = 'delete'; constructor(readonly input: DeleteObjectInput) {} }
export class DeleteObjectsCommand { readonly kind = 'delete_objects'; constructor(readonly input: DeleteObjectsInput) {} }
export class ListObjectsV2Command { readonly kind = 'list'; constructor(readonly input: ListObjectsV2Input) {} }
export class CreateMultipartUploadCommand { readonly kind = 'create_multipart'; constructor(readonly input: CreateMultipartUploadInput) {} }
/** Only presigned: the uploader sends the part to storage itself, so its bytes never pass through this process. */
export class UploadPartCommand { readonly kind = 'upload_part'; constructor(readonly input: UploadPartInput) {} }
export class CompleteMultipartUploadCommand { readonly kind = 'complete_multipart'; constructor(readonly input: CompleteMultipartUploadInput) {} }
export class AbortMultipartUploadCommand { readonly kind = 'abort_multipart'; constructor(readonly input: AbortMultipartUploadInput) {} }
type ObjectCommand = PutObjectCommand | GetObjectCommand | HeadObjectCommand | CopyObjectCommand | DeleteObjectCommand;
type MultipartCommand = CreateMultipartUploadCommand | CompleteMultipartUploadCommand | AbortMultipartUploadCommand;
type Command = ObjectCommand | DeleteObjectsCommand | ListObjectsV2Command | MultipartCommand;
type PresignedCommand = GetObjectCommand | PutObjectCommand | UploadPartCommand;

/** A response body with the SDK's helpers; it is also async-iterable. */
export type ObjectBody = ReadableStream<Uint8Array> & AsyncIterable<Uint8Array> & {
  transformToByteArray(): Promise<Uint8Array>;
  transformToString(encoding?: string): Promise<string>;
};
export interface GetObjectOutput { Body?: ObjectBody; ContentLength?: number; ContentType?: string; ETag?: string; CacheControl?: string; ContentDisposition?: string; LastModified?: Date;
  /** The object's own metadata (`x-amz-meta-*`), names in lower case; absent when it has none. */
  Metadata?: Record<string, string> }
export interface PutObjectOutput { ETag?: string }
export interface CopyObjectOutput { CopyObjectResult?: { ETag?: string; LastModified?: Date } }
export type DeleteObjectOutput = Record<string, never>;
export interface DeleteObjectsOutput {
  /** Keys the answer names as deleted (none with `Quiet`). */
  Deleted?: Array<{ Key: string }>;
  /** Keys storage did not delete, each with its S3 error code. */
  Errors?: Array<{ Key: string; Code: string; Message: string }>;
}
export interface CreateMultipartUploadOutput { UploadId: string }
export interface CompleteMultipartUploadOutput { ETag?: string }
export interface ListObjectsV2Output {
  Contents?: Array<{ Key: string; Size?: number }>;
  IsTruncated?: boolean;
  NextContinuationToken?: string;
  KeyCount?: number;
}

type Output<C> = C extends GetObjectCommand | HeadObjectCommand ? GetObjectOutput : C extends PutObjectCommand ? PutObjectOutput
  : C extends CopyObjectCommand ? CopyObjectOutput : C extends DeleteObjectsCommand ? DeleteObjectsOutput
  : C extends ListObjectsV2Command ? ListObjectsV2Output : C extends CreateMultipartUploadCommand ? CreateMultipartUploadOutput
  : C extends CompleteMultipartUploadCommand ? CompleteMultipartUploadOutput : DeleteObjectOutput;

/** An S3 error response: `name` is the S3 error code (`NoSuchKey`, `PreconditionFailed`, …). */
export class S3ServiceError extends Error {
  readonly $metadata: { httpStatusCode: number };
  readonly Code: string;
  constructor(code: string, message: string, status: number) {
    super(message || code);
    this.name = code;
    this.Code = code;
    this.$metadata = { httpStatusCode: status };
  }
}

const tag = (xml: string, name: string) => xml.match(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`))?.[1]
  ?.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

const xmlEscape = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
/**
 * Keys a DeleteObjects body names exactly: no control character XML 1.0
 * cannot carry, and no carriage return, which XML parsers turn into a line
 * feed (so the request would name another key). Others are deleted singly.
 */
// eslint-disable-next-line no-control-regex
export const xmlSafeKey = (key: string) => !/[\u0000-\u0008\u000B-\u001F\uFFFE\uFFFF]/.test(key);

/** The DeleteObjects request body (`Quiet` answers with the failures only). */
export function deleteObjectsBody(keys: string[], quiet: boolean): string {
  return `<?xml version="1.0" encoding="UTF-8"?><Delete xmlns="http://s3.amazonaws.com/doc/2006-03-01/">${quiet ? '<Quiet>true</Quiet>' : ''}${keys.map(key => `<Object><Key>${xmlEscape(key)}</Key></Object>`).join('')}</Delete>`;
}

/** The CompleteMultipartUpload request body. */
export function completeMultipartBody(parts: Array<{ PartNumber: number; ETag: string }>): string {
  return `<?xml version="1.0" encoding="UTF-8"?><CompleteMultipartUpload xmlns="http://s3.amazonaws.com/doc/2006-03-01/">${parts.map(part => `<Part><PartNumber>${part.PartNumber}</PartNumber><ETag>${xmlEscape(part.ETag)}</ETag></Part>`).join('')}</CompleteMultipartUpload>`;
}

/** A multipart upload has 1 to 10000 parts. */
const partNumber = (value: number) => {
  if (!Number.isInteger(value) || value < 1 || value > 10_000) throw new RangeError('A part number is 1 to 10000');
  return String(value);
};

const escape = (value: string) => encodeURIComponent(value).replace(/[!'()*]/g, c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
const encodeKey = (key: string) => key.split('/').map(escape).join('/');

function withHelpers(stream: ReadableStream<Uint8Array>): ObjectBody {
  const body = stream as ObjectBody;
  body.transformToByteArray = async () => new Uint8Array(await new Response(stream).arrayBuffer());
  body.transformToString = async () => new Response(stream).text();
  if (!(Symbol.asyncIterator in body)) {
    (body as unknown as { [Symbol.asyncIterator]: () => AsyncIterator<Uint8Array> })[Symbol.asyncIterator] = async function* () {
      const reader = stream.getReader();
      try {
        for (;;) { const { done, value } = await reader.read(); if (done) return; yield value; }
      } finally { reader.releaseLock(); }
    };
  }
  return body;
}

interface SendOptions { abortSignal?: AbortSignal }

/**
 * The Workers runtime sends a stream made in JavaScript in chunks and drops its Content-Length header, which storage
 * refuses (411 MissingContentLength). A FixedLengthStream carries the length; other runtimes keep the header.
 */
function withLength(body: unknown, length: string | undefined): unknown {
  const Fixed = (globalThis as { FixedLengthStream?: new (length: number) => ReadableWritablePair<Uint8Array, Uint8Array> }).FixedLengthStream;
  return Fixed && length !== undefined && body instanceof ReadableStream ? body.pipeThrough(new Fixed(Number(length))) : body;
}

export class S3Client {
  private readonly aws: AwsClient;
  private readonly endpoint: URL;
  constructor(readonly config: S3ClientConfig) {
    this.aws = new AwsClient({
      accessKeyId: config.credentials.accessKeyId,
      secretAccessKey: config.credentials.secretAccessKey,
      service: 's3',
      region: !config.region || config.region === 'auto' ? 'auto' : config.region,
      retries: 0,
    });
    this.endpoint = new URL(config.endpoint ?? `https://s3.${config.region ?? 'us-east-1'}.amazonaws.com`);
  }

  /** The object's URL, virtual-hosted unless path style is asked for or the bucket name has dots. */
  url(bucket: string, key: string): URL {
    const url = new URL(this.endpoint.toString());
    if (this.config.forcePathStyle || bucket.includes('.')) url.pathname = `/${encodeURIComponent(bucket)}/${encodeKey(key)}`;
    else { url.hostname = `${bucket}.${url.hostname}`; url.pathname = `/${encodeKey(key)}`; }
    return url;
  }

  /** The bucket's own URL (no key), for bucket-level requests such as list and multi-object delete. */
  bucketUrl(bucket: string): URL {
    const url = this.url(bucket, '');
    url.pathname = url.pathname.replace(/\/+$/, '') || '/';
    return url;
  }

  /** The unsigned request a command describes. */
  request(command: Command | UploadPartCommand): { method: string; url: URL; headers: Record<string, string>; body?: PutObjectInput['Body'] } {
    if (command instanceof UploadPartCommand) {
      const url = this.url(command.input.Bucket, command.input.Key);
      url.searchParams.set('partNumber', partNumber(command.input.PartNumber));
      url.searchParams.set('uploadId', command.input.UploadId);
      return { method: 'PUT', url, headers: command.input.ContentLength !== undefined ? { 'content-length': String(command.input.ContentLength) } : {} };
    }
    if (command instanceof CreateMultipartUploadCommand) {
      const url = this.url(command.input.Bucket, command.input.Key);
      url.search = '?uploads';
      const headers: Record<string, string> = {};
      for (const [name, value] of [['content-type', command.input.ContentType], ['cache-control', command.input.CacheControl], ['content-disposition', command.input.ContentDisposition]] as const) if (value !== undefined) headers[name] = value;
      for (const [name, value] of Object.entries(command.input.Metadata ?? {})) headers[`x-amz-meta-${name.toLowerCase()}`] = value;
      return { method: 'POST', url, headers };
    }
    if (command instanceof CompleteMultipartUploadCommand) {
      const parts = command.input.MultipartUpload.Parts;
      if (!parts.length || parts.length > 10_000) throw new RangeError('CompleteMultipartUpload takes 1 to 10000 parts');
      for (const part of parts) partNumber(part.PartNumber);
      const url = this.url(command.input.Bucket, command.input.Key);
      url.searchParams.set('uploadId', command.input.UploadId);
      return { method: 'POST', url, headers: { 'content-type': 'application/xml' }, body: completeMultipartBody(parts) };
    }
    if (command instanceof AbortMultipartUploadCommand) {
      const url = this.url(command.input.Bucket, command.input.Key);
      url.searchParams.set('uploadId', command.input.UploadId);
      return { method: 'DELETE', url, headers: {} };
    }
    if (command instanceof DeleteObjectsCommand) {
      const keys = command.input.Delete.Objects.map(object => object.Key);
      if (!keys.length || keys.length > DELETE_OBJECTS_MAX_KEYS) throw new RangeError(`DeleteObjects takes 1 to ${DELETE_OBJECTS_MAX_KEYS} keys`);
      const url = this.bucketUrl(command.input.Bucket);
      url.search = '?delete';
      const body = deleteObjectsBody(keys, command.input.Delete.Quiet === true);
      // S3 requires an integrity header on DeleteObjects; Content-MD5 is the one every S3-compatible store accepts.
      return { method: 'POST', url, headers: { 'content-type': 'application/xml', 'content-md5': createHash('md5').update(body).digest('base64') }, body };
    }
    if (command instanceof ListObjectsV2Command) {
      const url = this.bucketUrl(command.input.Bucket);
      url.searchParams.set('list-type', '2');
      if (command.input.Prefix !== undefined) url.searchParams.set('prefix', command.input.Prefix);
      if (command.input.ContinuationToken) url.searchParams.set('continuation-token', command.input.ContinuationToken);
      if (command.input.StartAfter) url.searchParams.set('start-after', command.input.StartAfter);
      if (command.input.MaxKeys !== undefined) url.searchParams.set('max-keys', String(command.input.MaxKeys));
      return { method: 'GET', url, headers: {} };
    }
    const { Bucket, Key } = command.input;
    const url = this.url(Bucket, Key);
    const headers: Record<string, string> = {};
    const set = (name: string, value: string | undefined) => { if (value !== undefined) headers[name] = value; };
    if (command instanceof GetObjectCommand) {
      const query: Array<[string, string | undefined]> = [['response-cache-control', command.input.ResponseCacheControl],
        ['response-content-type', command.input.ResponseContentType], ['response-content-disposition', command.input.ResponseContentDisposition]];
      for (const [name, value] of query) if (value !== undefined) url.searchParams.set(name, value);
      set('range', command.input.Range);
      set('if-match', command.input.IfMatch);
      return { method: 'GET', url, headers };
    }
    if (command instanceof HeadObjectCommand) return { method: 'HEAD', url, headers };
    if (command instanceof DeleteObjectCommand) return { method: 'DELETE', url, headers };
    set('content-type', command.input.ContentType);
    set('cache-control', command.input.CacheControl);
    set('content-disposition', command.input.ContentDisposition);
    for (const [name, value] of Object.entries(command.input.Metadata ?? {})) headers[`x-amz-meta-${name.toLowerCase()}`] = value;
    if (command instanceof PutObjectCommand) {
      if (command.input.ContentLength !== undefined) headers['content-length'] = String(command.input.ContentLength);
      set('if-none-match', command.input.IfNoneMatch);
      set('if-match', command.input.IfMatch);
      return { method: 'PUT', url, headers, body: command.input.Body };
    }
    const [sourceBucket, ...sourceKey] = command.input.CopySource.replace(/^\//, '').split('/');
    headers['x-amz-copy-source'] = `/${encodeURIComponent(sourceBucket!)}/${encodeKey(sourceKey.join('/'))}`;
    set('x-amz-metadata-directive', command.input.MetadataDirective);
    set('x-amz-copy-source-if-match', command.input.CopySourceIfMatch);
    return { method: 'PUT', url, headers };
  }

  send(command: GetObjectCommand, options?: SendOptions): Promise<GetObjectOutput>;
  send(command: HeadObjectCommand, options?: SendOptions): Promise<GetObjectOutput>;
  send(command: PutObjectCommand, options?: SendOptions): Promise<PutObjectOutput>;
  send(command: CopyObjectCommand, options?: SendOptions): Promise<CopyObjectOutput>;
  send(command: DeleteObjectCommand, options?: SendOptions): Promise<DeleteObjectOutput>;
  send(command: DeleteObjectsCommand, options?: SendOptions): Promise<DeleteObjectsOutput>;
  send(command: ListObjectsV2Command, options?: SendOptions): Promise<ListObjectsV2Output>;
  send(command: CreateMultipartUploadCommand, options?: SendOptions): Promise<CreateMultipartUploadOutput>;
  send(command: CompleteMultipartUploadCommand, options?: SendOptions): Promise<CompleteMultipartUploadOutput>;
  send(command: AbortMultipartUploadCommand, options?: SendOptions): Promise<DeleteObjectOutput>;
  // Callers and test doubles see the SDK's loose shape.
  send(command: Command, options?: SendOptions): Promise<any>;
  async send<C extends Command>(command: C, options: SendOptions = {}): Promise<Output<C>> {
    // A transient R2 error (for example "We encountered an internal connectivity issue") is retried
    // here, so a publication does not fail on it. Only requests that are safe to repeat: a streamed
    // body cannot be sent twice, and a conditional write could succeed and then report a conflict.
    const input = command.input as Partial<PutObjectInput & CopyObjectInput>;
    const conditional = input.IfNoneMatch !== undefined || input.IfMatch !== undefined || input.CopySourceIfMatch !== undefined;
    // Creating a multipart upload twice would leave one nobody knows of; completing one twice finds it gone.
    const once = command instanceof CreateMultipartUploadCommand || command instanceof CompleteMultipartUploadCommand;
    const replayable = !conditional && !once && !(typeof ReadableStream !== 'undefined' && input.Body instanceof ReadableStream);
    const attempts = replayable ? Math.max(1, this.config.maxAttempts ?? 3) : 1;
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.sendOnce(command, options);
      } catch (error) {
        const transient = error instanceof S3ServiceError
          ? TRANSIENT_STATUS.has(error.$metadata.httpStatusCode) || TRANSIENT_CODES.has(error.name)
          : error instanceof TypeError;
        if (!transient || attempt >= attempts || options.abortSignal?.aborted) throw error;
        const base = this.config.retryBaseMs ?? 250;
        if (base > 0) await new Promise(resolve => setTimeout(resolve, base * 2 ** (attempt - 1) * (0.5 + Math.random())));
      }
    }
  }

  private async sendOnce<C extends Command>(command: C, options: SendOptions): Promise<Output<C>> {
    const { method, url, headers, body } = this.request(command);
    const response = await this.aws.fetch(url.toString(), { method, headers, body: withLength(body, headers['content-length']) as BodyInit | undefined, signal: options.abortSignal });
    if (!response.ok) {
      const text = method === 'HEAD' ? '' : await response.text().catch(() => '');
      throw new S3ServiceError(tag(text, 'Code') ?? (response.status === 404 ? 'NotFound' : `Http${response.status}`), tag(text, 'Message') ?? '', response.status);
    }
    const etag = response.headers.get('etag') ?? undefined;
    if (command instanceof GetObjectCommand || command instanceof HeadObjectCommand) {
      const length = response.headers.get('content-length');
      const modified = response.headers.get('last-modified');
      const metadata: Record<string, string> = {};
      response.headers.forEach((value, name) => { if (name.toLowerCase().startsWith('x-amz-meta-')) metadata[name.toLowerCase().slice('x-amz-meta-'.length)] = value; });
      return {
        ...(response.body ? { Body: withHelpers(response.body) } : {}),
        ...(length !== null ? { ContentLength: Number(length) } : {}),
        ContentType: response.headers.get('content-type') ?? undefined,
        CacheControl: response.headers.get('cache-control') ?? undefined,
        ...(response.headers.get('content-disposition') ? { ContentDisposition: response.headers.get('content-disposition')! } : {}),
        ...(modified ? { LastModified: new Date(modified) } : {}),
        ...(Object.keys(metadata).length ? { Metadata: metadata } : {}),
        ETag: etag,
      } as Output<C>;
    }
    if (command instanceof DeleteObjectsCommand) {
      const text = await response.text();
      // Failures of single keys are part of a 200 answer inside a DeleteResult.
      // Anything else (a whole-request error, an empty or foreign body) says
      // nothing about the keys, so none of them counts as deleted.
      if (!/<DeleteResult[\s>/]/.test(text)) {
        if (/<Error>/.test(text)) throw new S3ServiceError(tag(text, 'Code') ?? 'InternalError', tag(text, 'Message') ?? '', 500);
        throw new S3ServiceError('InvalidDeleteResult', 'Storage answered DeleteObjects without a DeleteResult, so it is not known which keys were deleted.', 502);
      }
      const Deleted = [...text.matchAll(/<Deleted>([\s\S]*?)<\/Deleted>/g)].map(match => ({ Key: tag(match[1]!, 'Key') ?? '' }));
      const Errors = [...text.matchAll(/<Error>([\s\S]*?)<\/Error>/g)].map(match => ({ Key: tag(match[1]!, 'Key') ?? '', Code: tag(match[1]!, 'Code') ?? 'InternalError', Message: tag(match[1]!, 'Message') ?? '' }));
      return { Deleted, Errors } as Output<C>;
    }
    if (command instanceof ListObjectsV2Command) {
      const text = await response.text();
      const Contents = [...text.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)].map(match => {
        const size = tag(match[1]!, 'Size');
        return { Key: tag(match[1]!, 'Key') ?? '', ...(size !== undefined ? { Size: Number(size) } : {}) };
      });
      const token = tag(text, 'NextContinuationToken');
      const count = tag(text, 'KeyCount');
      return { Contents, IsTruncated: tag(text, 'IsTruncated') === 'true', ...(token ? { NextContinuationToken: token } : {}), ...(count !== undefined ? { KeyCount: Number(count) } : {}) } as Output<C>;
    }
    if (command instanceof CreateMultipartUploadCommand) {
      const id = tag(await response.text(), 'UploadId');
      if (!id) throw new S3ServiceError('InvalidMultipartUpload', 'Storage answered CreateMultipartUpload without an upload id.', 502);
      return { UploadId: id } as Output<C>;
    }
    if (command instanceof CompleteMultipartUploadCommand) {
      // Joining the parts can fail after the 200 status line; the error is then the body.
      const text = await response.text();
      if (/<Error>/.test(text)) throw new S3ServiceError(tag(text, 'Code') ?? 'InternalError', tag(text, 'Message') ?? '', 500);
      const joined = tag(text, 'ETag');
      return (joined ? { ETag: joined } : {}) as Output<C>;
    }
    if (command instanceof CopyObjectCommand) {
      // A copy can fail after the 200 status line; the error is then the body.
      const text = await response.text();
      if (/<Error>/.test(text)) throw new S3ServiceError(tag(text, 'Code') ?? 'InternalError', tag(text, 'Message') ?? '', 500);
      const modified = tag(text, 'LastModified');
      return { CopyObjectResult: { ETag: tag(text, 'ETag'), ...(modified ? { LastModified: new Date(modified) } : {}) } } as Output<C>;
    }
    await response.body?.cancel().catch(() => {});
    return (command instanceof PutObjectCommand ? { ETag: etag } : {}) as Output<C>;
  }

  /**
   * One page of ListObjectsV2 beneath `prefix`: keys with their sizes, and the
   * token of the next page (null on the last one).
   */
  async listObjects(bucket: string, prefix: string, options: { continuationToken?: string | null; maxKeys?: number } = {}): Promise<{ objects: Array<{ key: string; size: number; etag?: string }>; next: string | null }> {
    const url = this.url(bucket, '');
    url.pathname = url.pathname.replace(/\/+$/, '') || '/';
    url.searchParams.set('list-type', '2');
    url.searchParams.set('prefix', prefix);
    url.searchParams.set('max-keys', String(Math.max(1, Math.min(1000, options.maxKeys ?? 1000))));
    if (options.continuationToken) url.searchParams.set('continuation-token', options.continuationToken);
    const response = await this.aws.fetch(url.toString(), { method: 'GET' });
    const text = await response.text();
    if (!response.ok) throw new S3ServiceError(tag(text, 'Code') ?? `Http${response.status}`, tag(text, 'Message') ?? '', response.status);
    const objects = [...text.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)].map(match => ({ key: tag(match[1]!, 'Key') ?? '', size: Number(tag(match[1]!, 'Size') ?? 0), ...(tag(match[1]!, 'ETag') ? { etag: tag(match[1]!, 'ETag')! } : {}) }))
      .filter(item => item.key);
    const truncated = /<IsTruncated>true<\/IsTruncated>/.test(text);
    return { objects, next: truncated ? tag(text, 'NextContinuationToken') ?? null : null };
  }

  /** Nothing to release: every request is one fetch. Kept so SDK-shaped callers need no change. */
  destroy(): void {}

  /**
   * A presigned URL for a GET, a PUT or the PUT of one part of a multipart upload, the URL the AWS SDK presigner makes:
   * only `host` is signed (a PUT's content type and cache control are not
   * bound to it), the payload is unsigned, and `x-id` names the operation.
   */
  async presign(command: PresignedCommand, expiresIn: number, options: { signableHeaders?: Set<string>; datetime?: string } = {}): Promise<string> {
    const { method, url, headers } = this.request(command);
    const { datetime } = options;
    // Headers the caller binds to the URL (the uploader must send them exactly); host always.
    const signed = Object.fromEntries(Object.entries(headers).filter(([name]) => options.signableHeaders?.has(name)));
    url.searchParams.set('X-Amz-Content-Sha256', 'UNSIGNED-PAYLOAD');
    url.searchParams.set('X-Amz-Expires', String(Math.max(1, Math.min(604_800, Math.floor(expiresIn)))));
    url.searchParams.set('x-id', command instanceof UploadPartCommand ? 'UploadPart' : command instanceof PutObjectCommand ? 'PutObject' : 'GetObject');
    const request = await this.aws.sign(url.toString(), { method, headers: signed, aws: { signQuery: true, allHeaders: true, ...(datetime ? { datetime } : {}) } });
    // The SDK's form of the same signed URL: parameters sorted, RFC 3986 escaping.
    const result = new URL(request.url);
    const query = [...result.searchParams].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([name, value]) => `${escape(name)}=${escape(value)}`).join('&');
    return `${result.origin}${result.pathname}?${query}`;
  }
}

export function getSignedUrl(client: S3Client, command: PresignedCommand, options: { expiresIn: number; signableHeaders?: Set<string> }): Promise<string> {
  return client.presign(command, options.expiresIn, { signableHeaders: options.signableHeaders });
}
