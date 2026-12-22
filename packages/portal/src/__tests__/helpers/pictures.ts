// The smallest whole pictures: uploads refuse a file that is only a header.
// `seed` gives files that differ.

import { crc32 } from '../../lib/media/image-integrity';

const text = (value: string) => new TextEncoder().encode(value);
const join = (...parts: ArrayLike<number>[]) => { const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0)); let at = 0; for (const part of parts) { out.set(Array.from(part), at); at += part.length; } return out; };
const u32 = (value: number) => [value >>> 24, (value >>> 16) & 255, (value >>> 8) & 255, value & 255];

export function pngChunk(type: string, data: ArrayLike<number> = []): Uint8Array {
  const body = join(text(type), data);
  return join(u32(data.length), body, u32(crc32(body, 0, body.length)));
}
export const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
/** One black pixel, 8 bits grey. */
export const png = (seed = ''): Uint8Array => join(PNG_SIGNATURE, pngChunk('IHDR', [...u32(1), ...u32(1), 8, 0, 0, 0, 0]), ...(seed ? [pngChunk('tEXt', text(`Comment\0${seed}`))] : []),
  pngChunk('IDAT', [0x78, 0x9c, 0x63, 0x60, 0x00, 0x00, 0x00, 0x02, 0x00, 0x01]), pngChunk('IEND'));
/** The segments of a baseline JPEG with a little scan data. */
export const jpeg = (seed = 'x'): Uint8Array => join([0xff, 0xd8, 0xff, 0xe0, 0, 16], text('JFIF\0'), [1, 1, 0, 0, 1, 0, 1, 0, 0], [0xff, 0xfe, 0, seed.length + 2], text(seed),
  [0xff, 0xc0, 0, 11, 8, 0, 1, 0, 1, 1, 1, 0x11, 0], [0xff, 0xda, 0, 8, 1, 1, 0, 0, 63, 0], [0x3f, 0xff, 0x00, 0x2a], [0xff, 0xd9]);
