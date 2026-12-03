// The streaming multipart reader bounds what a client can make it hold:
// part headers count toward the text limit, a body has a bounded number of
// parts, only the text fields a caller names are kept, and a large text field
// sent in many small chunks is joined once. Offline.

import { describe, expect, it } from 'vitest';
import { DEFAULT_MAX_MULTIPART_PARTS, MultipartError, readMultipart, type MultipartOptions } from '../../lib/packages/multipart-stream';

const BOUNDARY = 'xBOUNDARYx';
const encoder = new TextEncoder();
class TooLarge extends Error {}

function textPart(name: string, value: string, extraHeaders = ''): string {
  return `--${BOUNDARY}\r\nContent-Disposition: form-data; name="${name}"\r\n${extraHeaders}\r\n${value}\r\n`;
}

/** A stream of `bytes` in chunks of `size` bytes. */
function chunked(bytes: Uint8Array, size: number): ReadableStream<Uint8Array> {
  let offset = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (offset >= bytes.byteLength) { controller.close(); return; }
      controller.enqueue(bytes.slice(offset, offset + size));
      offset += size;
    },
  });
}

const read = (body: string | Uint8Array, options: Partial<MultipartOptions> = {}, chunk = 64 * 1024) =>
  readMultipart(chunked(typeof body === 'string' ? encoder.encode(body) : body, chunk), BOUNDARY, {
    file: async () => null,
    fields: ['options', 'name'],
    maxTextBytes: 64 * 1024,
    tooLarge: () => new TooLarge('too large'),
    ...options,
  });

describe('readMultipart', () => {
  it('returns the named text fields', async () => {
    const body = textPart('options', '{"design":"content"}') + textPart('name', 'Acme') + `--${BOUNDARY}--\r\n`;
    await expect(read(body)).resolves.toEqual({ options: '{"design":"content"}', name: 'Acme' });
  });

  it('counts part header bytes toward maxTextBytes', async () => {
    // Each part has an empty value but a 4 KB header; together the headers pass the 16 KB limit.
    const padding = `X-Padding: ${'a'.repeat(4 * 1024)}\r\n`;
    const body = Array.from({ length: 8 }, () => textPart('ignored', '', padding)).join('') + `--${BOUNDARY}--\r\n`;
    await expect(read(body, { maxTextBytes: 16 * 1024 })).rejects.toBeInstanceOf(TooLarge);
  });

  it(`refuses a body with more than ${DEFAULT_MAX_MULTIPART_PARTS} parts`, async () => {
    const parts = (count: number) => Array.from({ length: count }, (_, i) => textPart(`f${i}`, '')).join('') + `--${BOUNDARY}--\r\n`;
    await expect(read(parts(DEFAULT_MAX_MULTIPART_PARTS))).resolves.toEqual({});
    await expect(read(parts(DEFAULT_MAX_MULTIPART_PARTS + 1))).rejects.toBeInstanceOf(MultipartError);
    await expect(read(parts(3), { maxParts: 2 })).rejects.toThrow(/more than 2 parts/);
  });

  it('drops text fields the caller did not name, but still counts their bytes', async () => {
    const body = textPart('options', '{}') + textPart('__proto__', '{"polluted":true}') + textPart('unexpected', 'x'.repeat(2048)) + `--${BOUNDARY}--\r\n`;
    const fields = await read(body);
    expect(fields).toEqual({ options: '{}' });
    expect(Object.keys(fields)).toEqual(['options']);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    await expect(read(body, { maxTextBytes: 1024 })).rejects.toBeInstanceOf(TooLarge);
  });

  it('assembles a large text field sent in many small chunks', async () => {
    // 512 KB in 1-byte chunks is 512k pieces: joined once it takes about a
    // second; concatenated piece by piece it copies about 137 GB.
    const value = Array.from({ length: 512 * 1024 }, (_, i) => String.fromCharCode(97 + (i % 26))).join('');
    const body = textPart('options', value) + `--${BOUNDARY}--\r\n`;
    const fields = await read(body, { maxTextBytes: 1024 * 1024 }, 1);
    expect(fields.options).toHaveLength(value.length);
    expect(fields.options).toBe(value);
  }, 5_000);
});
