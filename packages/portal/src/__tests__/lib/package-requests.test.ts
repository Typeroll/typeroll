// Package request bodies are refused with package_too_large before they are
// buffered: by Content-Length when declared, otherwise as soon as more bytes
// arrive than a package may have. Offline.

import { describe, expect, it } from 'vitest';
import { PACKAGE_LIMITS } from '@typeroll/shared';
import {
  decodeBase64, fetchPackageSource, MAX_INLINE_PACKAGE_BODY_BYTES, MAX_INLINE_PACKAGE_BYTES, memoryStaging, packageFromJson, packageUpload,
} from '../../lib/packages/package-requests';
import type { PackageInput } from '../../lib/packages/package-zip';

const staging = memoryStaging();
const bytesOf = async (input: PackageInput) => input instanceof Uint8Array ? input : input.read(0, input.size);

const MB = 1024 * 1024;

/** A body that streams `chunks` chunks of 1 MB and records how many were read. */
function streamedBody(chunks: number) {
  let pulled = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (pulled >= chunks) { controller.close(); return; }
      pulled++;
      controller.enqueue(new Uint8Array(MB));
    },
  });
  return { body, pulled: () => pulled };
}

function post(body: BodyInit | ReadableStream<Uint8Array>, headers: Record<string, string>) {
  return new Request('https://portal.example/api/upload', { method: 'POST', body, headers, duplex: 'half' } as RequestInit);
}

describe('package request bodies', () => {
  it('keeps the inline limit below the package file limit', () => {
    expect(MAX_INLINE_PACKAGE_BYTES).toBeLessThanOrEqual(PACKAGE_LIMITS.zip_bytes);
  });

  it('refuses an upload whose Content-Length is over the limit without reading it', async () => {
    const stream = streamedBody(100);
    const request = post(stream.body, { 'content-type': 'multipart/form-data; boundary=x', 'content-length': String(PACKAGE_LIMITS.zip_bytes + 2 * MB) });
    await expect(packageUpload(request, staging)).rejects.toMatchObject({ status: 413, code: 'package_too_large' });
    expect(stream.pulled()).toBeLessThanOrEqual(1);
  });

  it('stops reading an upload without Content-Length once it passes the limit', async () => {
    // A well-formed multipart body whose file never ends: the file is written as it arrives and refused at the limit.
    const head = new TextEncoder().encode('--x\r\nContent-Disposition: form-data; name="file"; filename="big.typeroll"\r\n\r\n');
    let pulled = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (pulled > PACKAGE_LIMITS.zip_bytes / MB + 20) { controller.close(); return; }
        controller.enqueue(pulled++ === 0 ? head : new Uint8Array(MB));
      },
    });
    let received = 0, aborted = false;
    const counting = async ({ maxBytes, tooLarge }: { maxBytes: number; tooLarge: () => Error }) => ({
      get bytes() { return received; },
      async write(chunk: Uint8Array) { if (received + chunk.byteLength > maxBytes) throw tooLarge(); received += chunk.byteLength; },
      async abort() { aborted = true; },
      async close() { throw new Error('not reached'); },
    });
    await expect(packageUpload(post(body, { 'content-type': 'multipart/form-data; boundary=x' }), counting))
      .rejects.toMatchObject({ status: 413, code: 'package_too_large', message: expect.stringContaining(`${PACKAGE_LIMITS.zip_bytes / MB} MB`) });
    expect(pulled).toBeLessThan(PACKAGE_LIMITS.zip_bytes / MB + 4);
    expect(received).toBeLessThanOrEqual(PACKAGE_LIMITS.zip_bytes);
    expect(aborted).toBe(true);
  });

  it('still reads an upload within the limit and refuses a malformed one as invalid', async () => {
    const form = new FormData();
    form.set('file', new File([new Uint8Array([1, 2, 3])], 'pack.typeroll'));
    form.set('options', '{"design":"full"}');
    const upload = await packageUpload(new Request('https://portal.example/api/upload', { method: 'POST', body: form }), staging);
    expect([...await bytesOf(upload.source)]).toEqual([1, 2, 3]);
    expect(upload.options).toEqual({ design: 'full' });
    await expect(packageUpload(post('not multipart', { 'content-type': 'text/plain' }), staging)).rejects.toMatchObject({ status: 400, code: 'package_invalid' });
  });

  it('stops reading a JSON body once it passes the inline limit', async () => {
    const stream = streamedBody(100);
    await expect(packageFromJson(post(stream.body, { 'content-type': 'application/json' }), staging))
      .rejects.toMatchObject({ status: 413, code: 'package_too_large', message: expect.stringContaining('send a larger one as source_url') });
    expect(stream.pulled()).toBeLessThan(MAX_INLINE_PACKAGE_BODY_BYTES / MB + 4);
    await expect(packageFromJson(post('{}', { 'content-type': 'application/json', 'content-length': String(MAX_INLINE_PACKAGE_BODY_BYTES + 1) }), staging))
      .rejects.toMatchObject({ status: 413, code: 'package_too_large' });
  });

  it('decodes an inline package to its bytes', async () => {
    const { source } = await packageFromJson(post(JSON.stringify({ data_base64: Buffer.from('package').toString('base64') }), { 'content-type': 'application/json' }), staging);
    expect(Buffer.from(await bytesOf(source)).toString()).toBe('package');
    expect(decodeBase64('AQID')).toEqual(new Uint8Array([1, 2, 3]));
  });

  it('writes a source to staging as it downloads and stops at the limit without a declared length', async () => {
    const small = (async () => new Response(new Blob([new Uint8Array([4, 5, 6])]).stream())) as typeof fetch;
    const fetched = await fetchPackageSource('https://packages.example/pack.typeroll', staging, small);
    expect([...await bytesOf(fetched.source)]).toEqual([4, 5, 6]);
    const stream = streamedBody(PACKAGE_LIMITS.zip_bytes / MB + 20);
    let received = 0, aborted = false;
    const counting = async ({ maxBytes, tooLarge }: { maxBytes: number; tooLarge: () => Error }) => ({
      get bytes() { return received; },
      async write(chunk: Uint8Array) { if (received + chunk.byteLength > maxBytes) throw tooLarge(); received += chunk.byteLength; },
      async abort() { aborted = true; },
      async close() { throw new Error('not reached'); },
    });
    const endless = (async () => new Response(stream.body)) as typeof fetch;
    await expect(fetchPackageSource('https://packages.example/pack.typeroll', counting, endless)).rejects.toMatchObject({ status: 413, code: 'package_too_large' });
    expect(stream.pulled()).toBeLessThan(PACKAGE_LIMITS.zip_bytes / MB + 4);
    expect(aborted).toBe(true);
  });

  it('refuses a source whose declared length is over the limit before downloading it', async () => {
    const stream = streamedBody(100);
    const fetchImpl = (async () => new Response(stream.body, { headers: { 'content-length': String(PACKAGE_LIMITS.zip_bytes + 1) } })) as typeof fetch;
    await expect(fetchPackageSource('https://packages.example/pack.typeroll', staging, fetchImpl)).rejects.toMatchObject({ status: 413, code: 'package_too_large' });
    expect(stream.pulled()).toBeLessThanOrEqual(1);
  });
});
