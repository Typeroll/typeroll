// A multipart/form-data body read as a stream.
//
// Request.formData() buffers the whole body, including a package file of up
// to the package limit. This parser hands the bytes of one file field to a
// sink as they arrive and keeps only the small text fields the caller names
// (the options JSON, a site name). It holds at most one network chunk plus
// the delimiter length at a time, besides those text fields.
//
// Bounds: part headers, text fields and skipped files all count toward
// `maxTextBytes`; a body may have at most `maxParts` parts. A text field the
// caller did not name is read, counted and dropped, so a client that sends an
// extra field (a submit button, a token) still works.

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
const HEADER_END = new Uint8Array([13, 10, 13, 10]);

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

/** The most parts a body may have unless the caller sets `maxParts`. */
export const DEFAULT_MAX_MULTIPART_PARTS = 32;

export interface MultipartOptions {
  /** Called for a part that carries a file: a sink for its bytes, or null to skip them. */
  file(name: string, filename: string): Promise<(ByteSink & { close(): Promise<void> }) | null>;
  /** The names of the text fields to return. Other text fields are read, counted toward maxTextBytes and dropped. */
  fields: readonly string[];
  /** The most bytes part headers, text fields and skipped files may have together. */
  maxTextBytes: number;
  /** Refusal when part headers and text fields pass maxTextBytes. */
  tooLarge: () => Error;
  /** The most parts the body may have (DEFAULT_MAX_MULTIPART_PARTS). */
  maxParts?: number;
}

/**
 * Read a multipart body. Text fields are returned; file parts go to the sinks
 * `options.file` gives. Throws MultipartError for a malformed body.
 */
export async function readMultipart(body: ReadableStream<Uint8Array>, boundary: string, options: MultipartOptions): Promise<Record<string, string>> {
  const delimiter = new TextEncoder().encode(`\r\n--${boundary}`);
  const fields: Record<string, string> = {};
  const wanted = new Set(options.fields);
  const maxParts = options.maxParts ?? DEFAULT_MAX_MULTIPART_PARTS;
  let parts = 0;
  let textBytes = 0;
  const count = (bytes: number) => {
    textBytes += bytes;
    if (textBytes > options.maxTextBytes) throw options.tooLarge();
  };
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
    // Preamble up to the first delimiter. Each search starts where the last
    // one could no longer match, so many small chunks are not scanned again.
    for (let from = 0; ;) {
      const at = indexOf(buffer, delimiter, from);
      if (at >= 0) { buffer = buffer.subarray(at + delimiter.byteLength); break; }
      if (buffer.byteLength > 64 * 1024) throw new MultipartError('The body does not start with its boundary');
      from = Math.max(0, buffer.byteLength - delimiter.byteLength + 1);
      if (!await more()) throw new MultipartError('The body has no parts');
    }
    for (;;) {
      // After a delimiter: "--" ends the body, CRLF starts a part.
      while (buffer.byteLength < 2) if (!await more()) throw new MultipartError('The body ends inside a delimiter');
      if (buffer[0] === 45 && buffer[1] === 45) break;
      if (++parts > maxParts) throw new MultipartError(`The body has more than ${maxParts} parts`);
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
      for (let from = 0; (headerEnd = indexOf(buffer, HEADER_END, from)) < 0;) {
        if (buffer.byteLength > 16 * 1024) throw new MultipartError('Part headers are too long');
        from = Math.max(0, buffer.byteLength - HEADER_END.byteLength + 1);
        if (!await more()) throw new MultipartError('The body ends inside part headers');
      }
      // Headers count with the text fields: many parts with long headers and no body are not free.
      count(headerEnd + HEADER_END.byteLength);
      const headers = parseHeaders(new TextDecoder().decode(buffer.subarray(0, headerEnd)));
      buffer = buffer.subarray(headerEnd + HEADER_END.byteLength);
      const sink = headers.filename !== undefined ? await options.file(headers.name, headers.filename) : null;
      const keep = headers.filename === undefined && wanted.has(headers.name);
      // Collected and joined once at the end of the part, not concatenated per chunk.
      const text: Uint8Array[] = [];
      const emit = async (bytes: Uint8Array) => {
        if (!bytes.byteLength) return;
        if (sink) { await sink.write(bytes); return; }
        count(bytes.byteLength);
        if (keep) text.push(bytes.slice());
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
      else if (keep) fields[headers.name] = new TextDecoder().decode(Buffer.concat(text));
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
