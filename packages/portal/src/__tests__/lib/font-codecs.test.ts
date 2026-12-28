import zlib from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { FONT_CODECS, zlibOutputCeiling } from '../../lib/fonts/codecs';

function sample(length: number): Uint8Array {
  const out = new Uint8Array(length);
  for (let i = 0; i < length; i += 1) out[i] = (i * 2654435761) >>> 24;
  return out;
}

describe('font codecs', () => {
  it('gives zlib room above the bound so a buffer step never refuses data that fits', () => {
    // workerd refused 118 181 bytes under a bound of 118 181 and accepted it at 122 880.
    expect(zlibOutputCeiling(118_181)).toBeGreaterThanOrEqual(118_181 * 2);
    expect(zlibOutputCeiling(1)).toBeGreaterThanOrEqual(128 * 1024);
    expect(zlibOutputCeiling(40 * 1024 * 1024)).toBeLessThanOrEqual(40 * 1024 * 1024 + 128 * 1024);
  });

  it('reads data that is exactly as long as the bound', () => {
    const data = sample(118_181);
    expect(FONT_CODECS.brotliDecompress!(new Uint8Array(zlib.brotliCompressSync(data)), data.byteLength)).toEqual(data);
    expect(FONT_CODECS.inflate!(new Uint8Array(zlib.deflateSync(data)), data.byteLength)).toEqual(data);
  });

  it('refuses data longer than the bound, also inside the room given to zlib', () => {
    const data = sample(60_000);
    expect(() => FONT_CODECS.brotliDecompress!(new Uint8Array(zlib.brotliCompressSync(data)), 59_999)).toThrow();
    expect(() => FONT_CODECS.inflate!(new Uint8Array(zlib.deflateSync(data)), 30_000)).toThrow();
    expect(() => FONT_CODECS.inflate!(new Uint8Array(zlib.deflateSync(new Uint8Array(4_000_000))), 1_000)).toThrow();
  });
});
