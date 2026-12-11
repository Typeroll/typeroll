// Packages larger than the memory of one request, offline. An upload is
// written to private storage as it arrives (R2 is an in-memory fake that
// honours byte ranges; the datastore stands in for a self-hosted portal
// without R2), read back by range, and held one file at a time: the test
// forces garbage collection and measures the array buffers alive while the
// package is verified and its files are used. A zip bomb, a package over the
// limit and a changed file are refused while they are read; whatever an
// ended upload left behind is removed by the next one.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import v8 from 'node:v8';
import vm from 'node:vm';
import { PACKAGE_LIMITS, paths, type SitePackage } from '@typeroll/shared';
import { DeleteObjectCommand, DeleteObjectsCommand, GetObjectCommand, PutObjectCommand, S3Client } from '../../lib/net/s3';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { getStore } from '../../lib/datastore';
import { packageUpload } from '../../lib/packages/package-requests';
import { readSitePackageZip, streamSitePackageZip, type ByteSource, type PackageFileSource } from '../../lib/packages/package-zip';
import {
  DATASTORE_CHUNK_BYTES, R2_CHUNK_BYTES, READ_AHEAD_BYTES, STAGED_PACKAGE_TTL_MS, startPackageUpload, stagePackageStream,
} from '../../lib/packages/package-storage';
import { openStoredPackageDownload, storePackageDownload } from '../../lib/packages/package-download';
import { ZipWriter } from '../../lib/packages/zip-io';

const ORG = 'streamorg';
const MB = 1024 * 1024;
const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

v8.setFlagsFromString('--expose-gc');
const gc = vm.runInNewContext('gc') as () => void;
const liveBuffers = () => { gc(); return process.memoryUsage().arrayBuffers; };

// ── Storage fake ──────────────────────────────────────────────────────────

const objects = new Map<string, Uint8Array>();
const r2 = { gets: 0, largestGet: 0, largestPut: 0 };

// A plain replacement, not a spy: a spy keeps every answer (and its bytes) alive for its call log.
const realSend = S3Client.prototype.send;
function fakeR2() {
  S3Client.prototype.send = (async (command: unknown) => {
    const input = (command as { input: Record<string, unknown> }).input;
    const id = `${input.Bucket}/${input.Key}`;
    if (command instanceof PutObjectCommand) {
      const body = new Uint8Array(input.Body as Uint8Array);
      r2.largestPut = Math.max(r2.largestPut, body.byteLength);
      objects.set(id, body);
      return { ETag: '"put"' };
    }
    if (command instanceof DeleteObjectCommand) { objects.delete(id); return {}; }
    if (command instanceof DeleteObjectsCommand) { for (const { Key } of command.input.Delete.Objects) objects.delete(`${command.input.Bucket}/${Key}`); return { Errors: [] }; }
    if (command instanceof GetObjectCommand) {
      const stored = objects.get(id);
      if (!stored) throw new Error(`no object ${id}`);
      const range = /^bytes=(\d+)-(\d+)$/.exec(String(input.Range ?? ''));
      const bytes = range ? stored.slice(Number(range[1]), Number(range[2]) + 1) : stored.slice();
      r2.gets++;
      r2.largestGet = Math.max(r2.largestGet, bytes.byteLength);
      return { Body: { transformToByteArray: async () => bytes }, ContentLength: bytes.byteLength };
    }
    throw new Error(`unexpected ${(command as object).constructor.name}`);
  }) as typeof S3Client.prototype.send;
}

const storedBytes = () => [...objects.values()].reduce((sum, bytes) => sum + bytes.byteLength, 0);

// ── A deterministic synthetic package ─────────────────────────────────────

/** Incompressible bytes from a seed (xorshift32): the same every run, never committed. */
function noise(seed: number, size: number): Uint8Array {
  const words = new Uint32Array(Math.ceil(size / 4));
  let x = (seed * 2654435761) >>> 0 || 1;
  for (let index = 0; index < words.length; index++) { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; words[index] = x; }
  return new Uint8Array(words.buffer, 0, size);
}

/** A package of `count` media files of `size` bytes whose files are generated when they are read. */
function syntheticPackage(count: number, size: number): { manifest: SitePackage; files: PackageFileSource } {
  const media = Array.from({ length: count }, (_, index) => {
    const digest = sha(noise(index + 1, size));
    return { id: `m${index}`, path: `media/${digest}.png`, sha256: digest, bytes: size, content_type: 'image/png', filename: `photo-${index}.png` };
  });
  const byPath = new Map(media.map((entry, index) => [entry.path, index]));
  const manifest: SitePackage = {
    format: 'typeroll-package', format_version: 1, kind: 'collection', id: 'large', name: 'Large', version: '1.0.0', created_at: '2026-12-01T00:00:00Z',
    contents: { block_templates: [{ id: 'gallery', name: 'Gallery', blocks: media.map(entry => ({ id: entry.id, type: 'core/image', data: { src: `typeroll-media:${entry.id}` } })) }] },
    media,
    integrity: { algorithm: 'sha256', files: Object.fromEntries(media.map(entry => [entry.path, entry.sha256])) },
  };
  return {
    manifest,
    files: {
      paths: () => [...byPath.keys()],
      has: path => byPath.has(path),
      read: async path => noise(byPath.get(path)! + 1, size),
    },
  };
}

/** A multipart request whose package file is generated while it is sent: the test never holds the zip. */
function uploadRequest(manifest: SitePackage, files: PackageFileSource): Request {
  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
  const writer = writable.getWriter();
  const encode = (text: string) => new TextEncoder().encode(text);
  (async () => {
    await writer.write(encode('--b0undary\r\nContent-Disposition: form-data; name="options"\r\n\r\n{"design":"content"}\r\n'));
    await writer.write(encode('--b0undary\r\nContent-Disposition: form-data; name="file"; filename="large.typeroll"\r\nContent-Type: application/zip\r\n\r\n'));
    await streamSitePackageZip(manifest, files, { write: chunk => writer.write(chunk.slice()) });
    await writer.write(encode('\r\n--b0undary--\r\n'));
    await writer.close();
  })().catch(error => writer.abort(error));
  return new Request('https://portal.example/api/upload', {
    method: 'POST', body: readable, headers: { 'content-type': 'multipart/form-data; boundary=b0undary' }, duplex: 'half',
  } as RequestInit);
}

/** A source that measures the array buffers alive (after garbage collection) each time it is read. */
function measured(source: ByteSource, baseline: number) {
  const stats = { peak: 0, reads: 0 };
  return {
    stats,
    source: {
      size: source.size,
      async read(offset: number, length: number) {
        stats.reads++;
        stats.peak = Math.max(stats.peak, liveBuffers() - baseline);
        return source.read(offset, length);
      },
    } satisfies ByteSource,
  };
}

beforeEach(async () => {
  makeTmpFixtures();
  await resetDatastore();
  objects.clear();
  Object.assign(r2, { gets: 0, largestGet: 0, largestPut: 0 });
  vi.stubEnv('R2_ACCOUNT_ID', 'b'.repeat(32));
  vi.stubEnv('R2_BUCKET', 'legacy-public');
  vi.stubEnv('R2_PRIVATE_BUCKET', 'private-drafts');
  vi.stubEnv('R2_ACCESS_KEY_ID', 'synthetic-draft-key');
  vi.stubEnv('R2_SECRET_ACCESS_KEY', 'synthetic-draft-secret');
  vi.stubEnv('PREVIEW_HMAC_SECRET', 'synthetic-preview-secret-for-tests-only-0123456789');
  fakeR2();
});
afterEach(() => { S3Client.prototype.send = realSend; vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe('streamed packages', () => {
  it('stages an upload larger than a request may hold and reads it one file at a time', { timeout: 120_000 }, async () => {
    // 20 files of 4 MB: more than the 24 MB zip and 32 MB unpacked an in-memory read could allow.
    const { manifest, files } = syntheticPackage(20, 4 * MB);
    const upload = await packageUpload(uploadRequest(manifest, files), ORG);
    try {
      expect(upload.options).toEqual({ design: 'content' });
      const source = upload.source as ByteSource;
      expect(source.size).toBeGreaterThan(80 * MB);
      // Written in chunks as it arrived, never as one object.
      expect(storedBytes()).toBe(source.size);
      expect(r2.largestPut).toBe(R2_CHUNK_BYTES);
      expect(objects.size).toBe(Math.ceil(source.size / R2_CHUNK_BYTES));

      // Verifying reads every file once; only the manifest and one file are alive at a time.
      const baseline = liveBuffers();
      const verify = measured(source, baseline);
      const read = await readSitePackageZip(verify.source);
      expect(read.manifest.media).toHaveLength(20);
      // Besides the bounded file copies/window, parsing retains the manifest,
      // directory and ZIP32 end-record/comment. They are small but not zero.
      const metadata = new TextEncoder().encode(JSON.stringify(manifest)).byteLength
        + (manifest.media.length + 1) * (46 + 128) + 22 + 0xffff + 8192;
      const memoryBudget = 3 * 4 * MB + READ_AHEAD_BYTES + metadata;
      expect(verify.stats.peak).toBeLessThan(memoryBudget);
      expect(r2.largestGet).toBeLessThanOrEqual(READ_AHEAD_BYTES);

      // An import reads the files again one at a time, each checked against its sha256.
      let peak = 0;
      for (const path of read.files.paths()) {
        const bytes = await read.files.read(path);
        expect(sha(bytes)).toBe(manifest.integrity.files[path]);
        peak = Math.max(peak, liveBuffers() - baseline);
      }
      expect(peak).toBeLessThan(memoryBudget);
    } finally {
      await upload.discard();
    }
    expect(objects.size).toBe(0);
    expect(await getStore().listDocs(`organizations/${ORG}/package_uploads`)).toEqual([]);
  });

  it('refuses a zip bomb while it inflates, without expanding it', { timeout: 60_000 }, async () => {
    // 64 MB of zeros compress to about 64 KB; the directory claims 1 MB.
    const huge = new Uint8Array(64 * MB);
    const chunks: Uint8Array[] = [];
    const zip = new ZipWriter({ async write(chunk) { chunks.push(chunk.slice()); } });
    const path = `media/${'0'.repeat(64)}.png`;
    const media = [{ id: 'bomb', path, sha256: '0'.repeat(64), bytes: MB, content_type: 'image/png', filename: 'bomb.png' }];
    await zip.add('typeroll.json', new TextEncoder().encode(JSON.stringify({
      format: 'typeroll-package', format_version: 1, kind: 'collection', id: 'bomb', name: 'Bomb', version: '1', created_at: '2026-12-01T00:00:00Z',
      contents: {}, media, integrity: { algorithm: 'sha256', files: { [path]: '0'.repeat(64) } },
    })), { compress: true });
    await zip.add(path, huge, { compress: true });
    await zip.finish();
    const bytes = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0));
    chunks.reduce((offset, chunk) => { bytes.set(chunk, offset); return offset + chunk.byteLength; }, 0);
    expect(bytes.byteLength).toBeLessThan(2 * MB);
    // Patch the central directory: the entry declares 1 MB.
    const view = new DataView(bytes.buffer);
    for (let offset = 0; offset + 46 <= bytes.byteLength; offset++) {
      if (view.getUint32(offset, true) === 0x02014b50 && new TextDecoder().decode(bytes.subarray(offset + 46, offset + 46 + view.getUint16(offset + 28, true))) === path) view.setUint32(offset + 24, MB, true);
    }
    // Count what the inflater produces.
    let inflated = 0;
    const Native = globalThis.DecompressionStream;
    vi.stubGlobal('DecompressionStream', class {
      readonly writable: WritableStream<BufferSource>;
      readonly readable: ReadableStream<Uint8Array>;
      constructor(format: CompressionFormat) {
        const inner = new Native(format);
        this.writable = inner.writable;
        this.readable = inner.readable.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({ transform(chunk, controller) { inflated += chunk.byteLength; controller.enqueue(chunk); } }));
      }
    });
    const staged = await stagePackageStream(ORG, new Blob([bytes]).stream(), { maxBytes: PACKAGE_LIMITS.zip_bytes, tooLarge: () => new Error('too large') });
    try {
      await expect(readSitePackageZip(staged.source)).rejects.toMatchObject({ status: 400, code: 'package_invalid', message: expect.stringContaining('more data than the 1048576 bytes its directory declares') });
    } finally { await staged.discard(); }
    expect(inflated).toBeGreaterThan(MB);
    expect(inflated).toBeLessThan(8 * MB);
  });

  it('refuses an upload over its limit while it arrives and removes what was written', async () => {
    const writer = await startPackageUpload(ORG, { maxBytes: 20 * MB, tooLarge: () => Object.assign(new Error('too large'), { code: 'package_too_large' }) });
    let refused: unknown;
    let sent = 0;
    try {
      for (let index = 0; index < 30; index++) { await writer.write(noise(index, MB)); sent += MB; }
    } catch (error) { refused = error; await writer.abort(); }
    expect(refused).toMatchObject({ code: 'package_too_large' });
    expect(sent).toBe(20 * MB);
    expect(objects.size).toBe(0);
    expect(await getStore().listDocs(`organizations/${ORG}/package_uploads`)).toEqual([]);
  });

  it('refuses a file that was changed in storage, when it is verified and when it is used', async () => {
    const { manifest, files } = syntheticPackage(3, MB);
    const stage = async () => {
      const writer = await startPackageUpload(ORG, { maxBytes: PACKAGE_LIMITS.zip_bytes, tooLarge: () => new Error('too large') });
      await streamSitePackageZip(manifest, files, writer);
      return writer.close();
    };
    // Flip one byte near the end of the first chunk: inside the stored (uncompressed) media data.
    const tamper = () => { const [key, bytes] = [...objects].find(([name]) => name.endsWith('/0000'))!; bytes[bytes.byteLength - 1024] ^= 0xff; objects.set(key, bytes); };

    const changed = await stage();
    tamper();
    await expect(readSitePackageZip(changed.source)).rejects.toMatchObject({ status: 422, code: 'package_integrity_failed' });
    await changed.discard();

    // Storage that changes after the package was verified (staged files never do; the check is there anyway).
    const later = await stage();
    let corrupt = false;
    const target = later.bytes - 1024;
    const changing: ByteSource = {
      size: later.source.size,
      async read(offset, length) {
        const bytes = await later.source.read(offset, length);
        if (!corrupt || target < offset || target >= offset + length) return bytes;
        const copy = bytes.slice();
        copy[target - offset] ^= 0xff;
        return copy;
      },
    };
    const read = await readSitePackageZip(changing);
    corrupt = true;
    const results = await Promise.allSettled(read.files.paths().map(path => read.files.read(path)));
    expect(results.filter(result => result.status === 'rejected').map(result => (result as PromiseRejectedResult).reason)).toEqual([expect.objectContaining({ code: 'package_integrity_failed' })]);
    await later.discard();
  });

  it('removes what an ended upload left behind when the organization uploads again', async () => {
    const abandoned = await startPackageUpload(ORG, { maxBytes: PACKAGE_LIMITS.zip_bytes, tooLarge: () => new Error('too large') });
    await abandoned.write(noise(1, R2_CHUNK_BYTES + 10));
    expect(objects.size).toBe(1);
    const [record] = await getStore().listDocs<{ chunks: number }>(`organizations/${ORG}/package_uploads`);
    expect(record!.chunks).toBe(1);
    // Still in its hour: kept.
    await (await startPackageUpload(ORG, { maxBytes: 1, tooLarge: () => new Error('too large') })).abort();
    expect(objects.size).toBe(1);
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + STAGED_PACKAGE_TTL_MS + 1000);
    try {
      await (await startPackageUpload(ORG, { maxBytes: 1, tooLarge: () => new Error('too large') })).abort();
    } finally { vi.useRealTimers(); }
    expect(objects.size).toBe(0);
    expect(await getStore().listDocs(`organizations/${ORG}/package_uploads`)).toEqual([]);
  });

  it('keeps staged packages and downloads in the datastore on a portal without R2', { timeout: 60_000 }, async () => {
    vi.stubEnv('R2_PRIVATE_BUCKET', '');
    const { manifest, files } = syntheticPackage(3, 2 * MB);
    const writer = await startPackageUpload(ORG, { maxBytes: PACKAGE_LIMITS.zip_bytes, tooLarge: () => new Error('too large') });
    await streamSitePackageZip(manifest, files, writer);
    const staged = await writer.close();
    expect(objects.size).toBe(0);
    const [record] = await getStore().listDocs<{ id: string; storage: { provider: string } }>(`organizations/${ORG}/package_uploads`);
    expect(record!.storage.provider).toBe('datastore');
    expect((await getStore().listDocs(`organizations/${ORG}/package_uploads/${record!.id}/bytes`)).length).toBe(Math.ceil(staged.bytes / DATASTORE_CHUNK_BYTES));
    const read = await readSitePackageZip(staged.source);
    for (const path of read.files.paths()) expect(sha(await read.files.read(path))).toBe(manifest.integrity.files[path]);
    await staged.discard();
    expect(await getStore().listDocs(`organizations/${ORG}/package_uploads`)).toEqual([]);

    // An export goes the same way: written as it is generated, read back as a stream, removed after it is read.
    await getStore().setDoc(paths.site(ORG, 'shop'), { name: 'Shop', media_id: 'shopmedia1' });
    const stored = await storePackageDownload(ORG, 'shop', { filename: 'large-1.0.0.typeroll', write: sink => streamSitePackageZip(manifest, files, sink) }, { sign: false });
    const download = await openStoredPackageDownload(ORG, 'shop', stored.id, { removeAfter: true });
    const bytes = new Uint8Array(await new Response(download!.body).arrayBuffer());
    expect(bytes.byteLength).toBe(stored.bytes);
    expect(sha(bytes)).toBe(stored.sha256);
    expect((await readSitePackageZip(bytes)).manifest.id).toBe('large');
    expect(await openStoredPackageDownload(ORG, 'shop', stored.id)).toBeNull();
  });
});
