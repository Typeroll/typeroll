import zlib from 'node:zlib';
import type { FontCodecs } from '@typeroll/shared';

// node:zlib has Brotli and inflate in Node and in Workers (nodejs_compat).
// Kept free of other imports: the frozen publication runner copies it.

/**
 * Output bound when the reader passes none (an older copy of the font reader):
 * the same value as MAX_FONT_DECODED_BYTES in @typeroll/shared.
 */
const DEFAULT_MAX_OUTPUT_BYTES = 40 * 1024 * 1024;

/**
 * zlib's own ceiling for a caller's bound. workerd grows its output buffer in
 * steps and refuses with "Memory limit exceeded" when a step passes
 * `maxOutputLength`, even though the data itself fits; that happens for most
 * font sizes when the bound is the exact declared size. Twice the bound plus
 * 128 KiB leaves room for the step in every size up to the decoded limit, and
 * the font reader still refuses output longer than the file declares.
 */
export function zlibOutputCeiling(maxOutputLength: number): number {
  return Math.min(DEFAULT_MAX_OUTPUT_BYTES + 128 * 1024, maxOutputLength * 2 + 128 * 1024);
}

function bounded(out: Uint8Array, maxOutputLength: number): Uint8Array {
  if (out.byteLength > maxOutputLength) throw new RangeError('Decompressed data is larger than allowed');
  return new Uint8Array(out);
}

/**
 * Decompression for reading WOFF and WOFF2 files. Output is bounded: zlib
 * stops near `maxOutputLength`, and anything past it is refused here.
 */
export const FONT_CODECS: FontCodecs = {
  brotliDecompress: (data, maxOutputLength = DEFAULT_MAX_OUTPUT_BYTES) => bounded(zlib.brotliDecompressSync(data, { maxOutputLength: zlibOutputCeiling(maxOutputLength) }), maxOutputLength),
  inflate: (data, maxOutputLength = DEFAULT_MAX_OUTPUT_BYTES) => bounded(zlib.inflateSync(data, { maxOutputLength: zlibOutputCeiling(maxOutputLength) }), maxOutputLength),
};

/** Brotli at the quality WOFF2 encoders use, for converting uploads. */
export function brotliCompress(data: Uint8Array): Uint8Array {
  return new Uint8Array(zlib.brotliCompressSync(data, {
    params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11, [zlib.constants.BROTLI_PARAM_MODE]: zlib.constants.BROTLI_MODE_FONT, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: data.byteLength },
  }));
}
