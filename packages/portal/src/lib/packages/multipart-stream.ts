// A multipart/form-data body read as a stream.
//
// Request.formData() buffers the whole body, including a package file of up
// to the package limit. This parser hands the bytes of one file field to a
// sink as they arrive and keeps only the small text fields (the options JSON,
// a site name). It holds at most one network chunk plus the delimiter length
// at a time.

import type { ByteSink } from './zip-io';

export class MultipartError extends Error {
  constructor(message: string) { super(message); this.name = 'MultipartError'; }
}

/** The boundary of a multipart/form-data content type, or null. */
export function multipartBoundary(contentType: string | null): string | null {
  if (!contentType || !/^\s*multipart\/form-data\s*(;|$)/i.test(contentType)) return null;
  const match = /;\s*boundary=(?:"([^"]{1,70})"|([^\s;"]{1,70}))/i.exec(contentType);
  return match ? (match[1] ?? match[2]!) : null;
}

const CRLF = new Uint8Array([13, 10]);

function indexOf(haystack: Uint8Array, needle: Uint8Array, from = 0): number {
  return Buffer.from(haystack.buffer, haystack.byteOffset, haystack.byteLength).indexOf(Buffer.from(needle.buffer, needle.byteOffset, needle.byteLength), from);
}

function concat(a: Uint8Array, b: Uint8Array): Uint8Array {
  if (!a.byteLength) return b;
  const out = new Uint8Array(a.byteLength + b.byteLength);
  out.set(a, 0);
  out.set(b, a.byteLength);
  return out;
}

interface PartHeaders { name: string; filename?: string }

function parseHeaders(text: string): PartHeaders {
  const disposition = text.split('\r\n').find(line => /^content-disposition\s*:/i.test(line));
  if (!disposition || !/:\s*form-data\s*(;|$)/i.test(disposition)) throw new MultipartError('A part has no form-data Content-Disposition');
  const param = (key: string) => {
    const match = new RegExp(`;\\s*${key}="((?:[^"\\\\]|\\\\.)*)"|;\\s*${key}=([^;\\s]*)`, 'i').exec(disposition);
    return match ? (match[1] !== undefined ? match[1].replace(/\\(.)/g, '$1') : match[2]) : undefined;
  };
  const name = param('name');
  if (name === undefined) throw new MultipartError('A part has no name');
  const filename = param('filename');
  return { name, ...(filename !== undefined ? { filename } : {}) };
}

export interface MultipartOptions {
  /** Called for a part that carries a file: a sink for its bytes, or null to skip them. */
  file(name: string, filename: string): Promise<(ByteSink & { close(): Promise<void> }) | null>;
  /** The most bytes all text fields (and skipped files) may have together. */
  maxTextBytes: number;
  /** Refusal when text fields pass maxTextBytes. */
  tooLarge: () => Error;
}

/**
 * Read a multipart body. Text fields are returned; file parts go to the sinks
 * `options.file` gives. Throws MultipartError for a malformed body.
 */
export async function readMultipart(body: ReadableStream<Uint8Array>, boundary: string, options: MultipartOptions): Promise<Record<string, string>> {
  const delimiter = new TextEncoder().encode(`\r\n--${boundary}`);
  const fields: Record<string, string> = {};
  let textBytes = 0;
  const reader = body.getReader();
  // A leading CRLF makes the first delimiter look like every other one.
  let buffer: Uint8Array = CRLF;
  let ended = false;
  const more = async (): Promise<boolean> => {
    if (ended) return false;
    const { done, value } = await reader.read();
    if (done) { ended = true; return false; }
    buffer = concat(buffer, value);
    return true;
  };
  try {
    // Preamble up to the first delimiter.
    for (;;) {
      const at = indexOf(buffer, delimiter);
      if (at >= 0) { buffer = buffer.subarray(at + delimiter.byteLength); break; }
      if (buffer.byteLength > 64 * 1024) throw new MultipartError('The body does not start with its boundary');
      if (!await more()) throw new MultipartError('The body has no parts');
    }
    for (;;) {
      // After a delimiter: "--" ends the body, CRLF starts a part.
      while (buffer.byteLength < 2) if (!await more()) throw new MultipartError('The body ends inside a delimiter');
      if (buffer[0] === 45 && buffer[1] === 45) break;
      // Transport padding before the CRLF is allowed.
      let lineEnd: number;
      while ((lineEnd = indexOf(buffer, CRLF)) < 0) {
        if (buffer.byteLength > 1024) throw new MultipartError('Malformed delimiter');
        if (!await more()) throw new MultipartError('The body ends inside a delimiter');
      }
      if (buffer.subarray(0, lineEnd).some(byte => byte !== 32 && byte !== 9)) throw new MultipartError('Malformed delimiter');
      buffer = buffer.subarray(lineEnd + 2);
      // Part headers.
      let headerEnd: number;
      while ((headerEnd = indexOf(buffer, new Uint8Array([13, 10, 13, 10]))) < 0) {
        if (buffer.byteLength > 16 * 1024) throw new MultipartError('Part headers are too long');
        if (!await more()) throw new MultipartError('The body ends inside part headers');
      }
      const headers = parseHeaders(new TextDecoder().decode(buffer.subarray(0, headerEnd)));
      buffer = buffer.subarray(headerEnd + 4);
      const sink = headers.filename !== undefined ? await options.file(headers.name, headers.filename) : null;
      const text: Uint8Array[] = [];
      const emit = async (bytes: Uint8Array) => {
        if (!bytes.byteLength) return;
        if (sink) { await sink.write(bytes); return; }
        textBytes += bytes.byteLength;
        if (textBytes > options.maxTextBytes) throw options.tooLarge();
        if (headers.filename === undefined) text.push(bytes.slice());
      };
      // Part body, up to the next delimiter.
      for (;;) {
        const at = indexOf(buffer, delimiter);
        if (at >= 0) {
          await emit(buffer.subarray(0, at));
          buffer = buffer.subarray(at + delimiter.byteLength);
          break;
        }
        // Everything but a possible start of the delimiter can go.
        const safe = buffer.byteLength - (delimiter.byteLength - 1);
        if (safe > 0) { await emit(buffer.subarray(0, safe)); buffer = buffer.slice(safe); }
        if (!await more()) throw new MultipartError('The body ends inside a part');
      }
      if (sink) await sink.close();
      else if (headers.filename === undefined) {
        const joined = text.reduce((all, part) => concat(all, part), new Uint8Array(0));
        fields[headers.name] = new TextDecoder().decode(joined);
      }
    }
    // The epilogue (usually a CRLF) is read to the end rather than cancelled, so the body closes normally.
    for (let epilogue = 0; epilogue <= 64 * 1024;) {
      const { done, value } = await reader.read();
      if (done) return fields;
      epilogue += value.byteLength;
    }
    await reader.cancel().catch(() => undefined);
    return fields;
  } catch (error) {
    await reader.cancel().catch(() => undefined);
    throw error;
  }
}
