// Request parsing and error bodies shared by the package routes (session and v1).
//
// A package file can be larger than the memory of one request, so an
// uploaded file (multipart) and a `source_url` download are written to
// private storage as they arrive (package-storage.ts) and read from there
// by range. Only `data_base64`, which arrives inside a JSON body, is decoded
// in memory, so it has its own, smaller limit. Every body is refused with
// package_too_large by its Content-Length, or as soon as more bytes arrive
// than it may have.

import { ignoreError } from '../runtime/error-log';
import { PACKAGE_LIMITS, type SharePermission } from '@typeroll/shared';
import { ConnectionError } from '../publishing/connections';
import { FontLibraryError } from '../fonts/font-library';
import { createSafeFetch, OutboundRequestError } from '../net/safe-fetch';
import { isRecord } from './package-common';
import { MultipartError, multipartBoundary, readMultipart } from './multipart-stream';
import { startPackageUpload, type PackageUploadWriter, type StagedPackage } from './package-storage';
import { PackageError, packageFileTooLarge, type PackageInput } from './package-zip';
import { memorySource } from './zip-io';

/**
 * A JSON body with data_base64 holds at most this much; larger packages come by source_url or upload. The body text,
 * its parsed string and the decoded bytes are held together while it is read, so it stays well below the memory of a request.
 */
export const MAX_INLINE_PACKAGE_BYTES = 16 * 1024 * 1024;

/** A multipart upload may carry this much beyond the package file: boundaries, headers and the text fields. */
const MULTIPART_OVERHEAD_BYTES = 1024 * 1024;

/** The largest JSON body that can hold an inline package of MAX_INLINE_PACKAGE_BYTES, with room for the other fields. */
export const MAX_INLINE_PACKAGE_BODY_BYTES = Math.ceil(MAX_INLINE_PACKAGE_BYTES / 3) * 4 + 1024 * 1024;

export const inlinePackageTooLarge = () => new PackageError(`A package sent as data_base64 may be at most ${MAX_INLINE_PACKAGE_BYTES / 1024 / 1024} MB; send a larger one as source_url`, 413, 'package_too_large');

/**
 * Where a received package file is written: an organization id (its private
 * storage, package-storage.ts), or a writer factory (tests).
 */
export type PackageStaging = string | ((options: { maxBytes: number; tooLarge: () => Error }) => Promise<PackageUploadWriter>);

const startStaging = (staging: PackageStaging): Promise<PackageUploadWriter> => {
  const options = { maxBytes: PACKAGE_LIMITS.zip_bytes, tooLarge: () => packageFileTooLarge() };
  return typeof staging === 'string' ? startPackageUpload(staging, options) : staging(options);
};

/** A received package: the file to read, and what to call when the request is done with it. */
export interface ReceivedPackage {
  source: PackageInput;
  /** Remove a staged file. Call it when the request has finished with the package (in `finally`). */
  discard(): Promise<void>;
}

const inMemory = (bytes: Uint8Array): ReceivedPackage => ({ source: bytes, discard: async () => {} });
const staged = (file: StagedPackage): ReceivedPackage => ({ source: file.source, discard: () => file.discard() });

/** Remove the packages a request received. Never throws. */
export async function discardPackages(...packages: Array<ReceivedPackage | null | undefined>): Promise<void> {
  for (const received of packages) await received?.discard().catch(ignoreError('package-requests/discardPackages/discard'));
}

/**
 * The request body, refused as soon as more than maxBytes arrive. Content-Length is checked first, but it is only a
 * declaration: a chunked request has none, and json() would otherwise buffer whatever the client sends.
 * `read` parses the bounded body; when the limit is passed it throws `tooLarge()` instead of the parse error.
 */
export async function readBoundedRequest<T>(request: Request, maxBytes: number, tooLarge: () => Error, read: (body: Response) => Promise<T>): Promise<T> {
  const declared = Number(request.headers.get('content-length') ?? '');
  if (Number.isFinite(declared) && declared > maxBytes) throw tooLarge();
  let size = 0;
  const limited = request.body?.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      size += chunk.byteLength;
      if (size > maxBytes) controller.error(tooLarge());
      else controller.enqueue(chunk);
    },
  })) ?? null;
  try {
    return await read(new Response(limited, { headers: { 'content-type': request.headers.get('content-type') ?? '' } }));
  } catch (error) {
    if (size > maxBytes) throw tooLarge();
    throw error;
  }
}

/** A refused request as `{ status, body: { error, code, details? } }`, or null for an unexpected error. */
export function packageFailureBody(error: unknown): { status: number; body: { error: string; code?: string; details?: Record<string, unknown> } } | null {
  if (error instanceof PackageError || error instanceof FontLibraryError) {
    return { status: error.status, body: { error: error.message, code: error.code, ...(error.details ? { details: error.details } : {}) } };
  }
  if (error instanceof ConnectionError) return { status: error.status, body: { error: error.message, code: error.code ?? 'package_storage_unavailable' } };
  return null;
}

const options = (raw: unknown): unknown => {
  if (raw === undefined || raw === null || raw === '') return undefined;
  if (typeof raw !== 'string') return raw;
  try { return JSON.parse(raw); } catch { throw new PackageError('options must be JSON', 400, 'package_options_invalid'); }
};

/**
 * A multipart request that may carry a package file in `field`: the text
 * fields named in `textFields` (others are dropped), and the file written to
 * private storage as it arrives. A second file in `field`, a file over the
 * package limit, a body over the limit or with too many parts is refused, and
 * what was written is removed.
 */
export async function packageMultipart(request: Request, staging: PackageStaging, field: string, textFields: readonly string[]): Promise<{ fields: Record<string, string>; package: ReceivedPackage | null }> {
  const invalid = () => new PackageError(`Send the package as multipart/form-data with the field "${field}"`, 400, 'package_invalid');
  const maxBody = PACKAGE_LIMITS.zip_bytes + MULTIPART_OVERHEAD_BYTES;
  const declared = Number(request.headers.get('content-length') ?? '');
  if (Number.isFinite(declared) && declared > maxBody) {
    await request.body?.cancel().catch(() => undefined);
    throw packageFileTooLarge();
  }
  const boundary = multipartBoundary(request.headers.get('content-type'));
  if (!boundary || !request.body) throw invalid();
  let writer: PackageUploadWriter | null = null;
  let file: StagedPackage | null = null;
  let size = 0;
  const body = request.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      size += chunk.byteLength;
      if (size > maxBody) controller.error(packageFileTooLarge());
      else controller.enqueue(chunk);
    },
  }));
  try {
    const fields = await readMultipart(body, boundary, {
      fields: textFields,
      maxTextBytes: MULTIPART_OVERHEAD_BYTES,
      tooLarge: () => packageFileTooLarge(),
      async file(name) {
        if (name !== field) return null;
        if (writer || file) throw new PackageError(`Send one file in the field "${field}"`, 400, 'package_invalid');
        writer = await startStaging(staging);
        const current = writer;
        return {
          write: chunk => current.write(chunk),
          async close() { file = await current.close(); writer = null; },
        };
      },
    });
    return { fields, package: file ? staged(file) : null };
  } catch (error) {
    await (writer as PackageUploadWriter | null)?.abort().catch(() => undefined);
    await (file as StagedPackage | null)?.discard().catch(ignoreError('package-requests/packageMultipart/discard'));
    if (error instanceof PackageError) throw error;
    if (size > maxBody) throw packageFileTooLarge();
    if (error instanceof MultipartError || error instanceof TypeError) throw invalid();
    throw error;
  }
}

/** The `file` (or `field`) and `options` (JSON) fields of a multipart upload. */
export async function packageUpload(request: Request, staging: PackageStaging, field = 'file'): Promise<ReceivedPackage & { options: unknown }> {
  const { fields, package: received } = await packageMultipart(request, staging, field, ['options']);
  if (!received) throw new PackageError(`Send the package as the multipart field "${field}"`, 400, 'package_invalid');
  try {
    return { ...received, options: options(fields.options) };
  } catch (error) {
    await received.discard();
    throw error;
  }
}

/** Fetch a package from a public https address into private storage, within the package size limit. */
export async function fetchPackageSource(sourceUrl: unknown, staging: PackageStaging, fetchImpl?: typeof fetch): Promise<ReceivedPackage> {
  let url: URL;
  try { url = new URL(String(sourceUrl)); } catch { throw new PackageError('source_url must be an https:// URL', 400, 'package_source_unavailable'); }
  if (url.protocol !== 'https:' || typeof sourceUrl !== 'string' || sourceUrl.length > 4096) throw new PackageError('source_url must be an https:// URL', 400, 'package_source_unavailable');
  const guarded = fetchImpl ?? createSafeFetch({ label: 'Package URL', maxRedirects: 3, timeoutMs: 120_000, maxBytes: PACKAGE_LIMITS.zip_bytes });
  let writer: PackageUploadWriter | null = null;
  try {
    const response = await guarded(url, { headers: { accept: 'application/vnd.typeroll.package+zip,application/zip;q=0.9,*/*;q=0.1' } });
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw new PackageError(`The package URL answered ${response.status}`, 422, 'package_source_unavailable');
    }
    const declared = Number(response.headers.get('content-length') ?? '');
    if (Number.isFinite(declared) && declared > PACKAGE_LIMITS.zip_bytes) {
      await response.body?.cancel().catch(() => undefined);
      throw packageFileTooLarge(declared);
    }
    writer = await startStaging(staging);
    const reader = response.body?.getReader();
    if (reader) {
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          await writer.write(value);
        }
      } catch (error) {
        await reader.cancel().catch(() => undefined);
        throw error;
      }
    }
    const file = await writer.close();
    writer = null;
    return staged(file);
  } catch (error) {
    await writer?.abort().catch(() => undefined);
    if (error instanceof PackageError || error instanceof ConnectionError) throw error;
    if (error instanceof OutboundRequestError && error.code === 'response_too_large') throw packageFileTooLarge();
    throw new PackageError(`The package URL could not be read (${error instanceof Error ? error.message : 'unreachable'})`, 422, 'package_source_unavailable');
  }
}

/** The package and options of a v1 JSON body: { data_base64 | source_url, options? }. */
export async function packageFromJson(request: Request, staging: PackageStaging, fetchImpl?: typeof fetch): Promise<ReceivedPackage & { options: unknown }> {
  const body = await readBoundedRequest(request, MAX_INLINE_PACKAGE_BODY_BYTES, inlinePackageTooLarge, response => response.json())
    .catch(error => { if (error instanceof PackageError) throw error; return null; });
  if (!isRecord(body)) throw new PackageError('Send a JSON object with data_base64 or source_url', 400, 'package_invalid');
  const unknown = Object.keys(body).filter(key => !['data_base64', 'source_url', 'options'].includes(key));
  if (unknown.length) throw new PackageError(`Unknown body keys: ${unknown.join(', ')}. Accepted keys: data_base64, source_url, options.`, 400, 'package_invalid');
  if ((body.data_base64 === undefined) === (body.source_url === undefined)) throw new PackageError('Send exactly one of data_base64 or source_url', 400, 'package_invalid');
  if (body.source_url !== undefined) return { ...await fetchPackageSource(body.source_url, staging, fetchImpl), options: body.options };
  const value = body.data_base64;
  if (typeof value !== 'string' || !value) throw new PackageError('data_base64 must be the package file, base64-encoded', 400, 'package_invalid');
  const raw = (value.startsWith('data:') ? value.slice(value.indexOf(',') + 1) : value).replace(/\s+/g, '');
  if (raw.length > Math.ceil(MAX_INLINE_PACKAGE_BYTES / 3) * 4 + 4) throw inlinePackageTooLarge();
  if (!/^[A-Za-z0-9+/_-]*={0,2}$/.test(raw)) throw new PackageError('data_base64 is not valid base64', 400, 'package_invalid');
  return { ...inMemory(decodeBase64(raw)), options: body.options };
}

/** Decoded base64 as a plain Uint8Array view of the decoded bytes, without a second copy. */
export function decodeBase64(raw: string): Uint8Array {
  const decoded = Buffer.from(raw, 'base64');
  return new Uint8Array(decoded.buffer, decoded.byteOffset, decoded.byteLength);
}

/** A package received in memory (data_base64). */
export const inlinePackage = inMemory;

/** Refusal of a package over MAX_INLINE_PACKAGE_BYTES from a caller who may only read the site. */
export const readOnlyPackageTooLarge = () => new PackageError(
  `With read permission a package may be at most ${MAX_INLINE_PACKAGE_BYTES / 1024 / 1024} MB to inspect; inspecting a larger one needs write permission`,
  413, 'package_too_large',
);

/**
 * Where an inspected package is held. Only a caller who may write to the site
 * stages files in the organization's private storage, as import does; a
 * read-only caller's package is kept in memory, at most
 * MAX_INLINE_PACKAGE_BYTES (the data_base64 limit), and nothing is persisted.
 */
export function inspectStaging(orgId: string, permission: SharePermission): PackageStaging {
  if (permission !== 'read') return orgId;
  const memory = memoryStaging();
  return ({ maxBytes }) => memory({ maxBytes: Math.min(maxBytes, MAX_INLINE_PACKAGE_BYTES), tooLarge: readOnlyPackageTooLarge });
}

/** Stage writers that keep the file in memory: for tests, which have no private storage, and read-only inspection (inspectStaging). */
export function memoryStaging(): PackageStaging & ((options: { maxBytes: number; tooLarge: () => Error }) => Promise<PackageUploadWriter>) {
  return async ({ maxBytes, tooLarge }) => {
    const chunks: Uint8Array[] = [];
    let total = 0;
    return {
      get bytes() { return total; },
      async write(chunk) {
        if (total + chunk.byteLength > maxBytes) throw tooLarge();
        total += chunk.byteLength;
        chunks.push(chunk.slice());
      },
      async abort() { chunks.length = 0; },
      async close() {
        const bytes = new Uint8Array(total);
        let offset = 0;
        for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
        const { createHash } = await import('node:crypto');
        return { source: memorySource(bytes), bytes: total, sha256: createHash('sha256').update(bytes).digest('hex'), discard: async () => {} };
      },
    };
  };
}
