// Whether a picture's file is whole, read from its own structure.
//
// A header says what a file claims to be, not that the rest arrived. A few
// wrong characters in a base64 upload, or a copy that stopped half way, leave
// a file with a valid header that no browser and no image library can show in
// full, and the build engine then refuses the whole publication. These checks
// walk the format's own structure and refuse only what is certainly damaged:
//   PNG   the chunks up to IEND, with the checksum of those a picture needs;
//   JPEG  the segments up to the first scan, and an end marker after it;
//   GIF   every block up to the trailer, or a last block that is complete;
//   WebP  the length the file states, and its chunks within it.
// Bytes after the end are ignored, as browsers do (cameras and editors append
// data there). AVIF, HEIC, TIFF, BMP, ICO and JPEG XL are not checked.
//
// Decodes nothing and allocates nothing that depends on the picture's size.
// Browser-safe: no Node or framework imports.

import type { ImageFormat } from './image-content';

export type DamageReason = 'cut_off' | 'checksum' | 'structure';
/** What is wrong with a file, or null when nothing was found. */
export type ImageDamage = DamageReason | null;

/** Formats whose files can be checked. */
export const CHECKED_FORMATS: ReadonlySet<ImageFormat> = new Set(['png', 'jpeg', 'gif', 'webp']);

const u32 = (bytes: Uint8Array, at: number) => ((bytes[at]! << 24) | (bytes[at + 1]! << 16) | (bytes[at + 2]! << 8) | bytes[at + 3]!) >>> 0;
const u32le = (bytes: Uint8Array, at: number) => (bytes[at]! | (bytes[at + 1]! << 8) | (bytes[at + 2]! << 16) | (bytes[at + 3]! << 24)) >>> 0;
const tag = (bytes: Uint8Array, at: number) => String.fromCharCode(bytes[at]!, bytes[at + 1]!, bytes[at + 2]!, bytes[at + 3]!);

let table: Uint32Array | undefined;
/** CRC-32 of a range, as PNG stores it. */
export function crc32(bytes: Uint8Array, start: number, end: number): number {
  if (!table) {
    table = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let value = n;
      for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
      table[n] = value >>> 0;
    }
  }
  let crc = 0xffffffff;
  for (let index = start; index < end; index++) crc = table[(crc ^ bytes[index]!) & 0xff]! ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/** Chunks a decoder cannot do without. `acTL` decides whether the picture is animated, which a publication must know. Damaged text or colour chunks are skipped by every decoder. */
const NEEDED_CHUNKS = new Set(['IHDR', 'PLTE', 'IDAT', 'IEND', 'acTL']);
/** As many chunks as the build engine reads (rasterFrameCount in media-recipe.mjs). */
const MAX_CHUNKS = 100_000;

function pngDamage(bytes: Uint8Array): ImageDamage {
  let data = false;
  for (let at = 8, count = 0; ; count++) {
    if (at + 12 > bytes.length) return 'cut_off';
    if (count >= MAX_CHUNKS) return 'structure';
    const length = u32(bytes, at), type = tag(bytes, at + 4), end = at + 12 + length;
    if (length > 0x7fffffff || !/^[A-Za-z]{4}$/.test(type)) return 'structure';
    if (count === 0 && (type !== 'IHDR' || length !== 13)) return 'structure';
    if (end > bytes.length) return 'cut_off';
    if (NEEDED_CHUNKS.has(type) && crc32(bytes, at + 4, end - 4) !== u32(bytes, end - 4)) return 'checksum';
    if (type === 'IHDR' && (!u32(bytes, at + 8) || !u32(bytes, at + 12))) return 'structure';
    if (type === 'IDAT') data = true;
    if (type === 'IEND') return data ? null : 'structure';
    at = end;
  }
}

/** Where the first scan's data starts, or what is wrong before it. */
function jpegScan(bytes: Uint8Array): number | DamageReason {
  let frame = false;
  for (let at = 2; ;) {
    // Fill bytes and stray data before a marker are skipped, as decoders do.
    while (at < bytes.length && bytes[at] !== 0xff) at++;
    while (at < bytes.length && bytes[at] === 0xff) at++;
    if (at >= bytes.length) return 'cut_off';
    const marker = bytes[at++]!;
    if (marker === 0x00 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) continue;
    if (marker === 0xd9) return 'structure'; // The end before any picture.
    if (at + 2 > bytes.length) return 'cut_off';
    const length = (bytes[at]! << 8) | bytes[at + 1]!;
    if (length < 2) return 'structure';
    if (at + length > bytes.length) return 'cut_off';
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) frame = true;
    at += length;
    if (marker === 0xda) return frame ? at : 'structure';
  }
}

/** An end marker: scan data never holds one, because it writes 0xFF as FF 00. */
function hasJpegEnd(bytes: Uint8Array, from: number): boolean {
  for (let at = bytes.length - 2; at >= from; at--) if (bytes[at] === 0xff && bytes[at + 1] === 0xd9) return true;
  return false;
}

function jpegDamage(bytes: Uint8Array): ImageDamage {
  const scan = jpegScan(bytes);
  return typeof scan === 'string' ? scan : hasJpegEnd(bytes, scan) ? null : 'cut_off';
}

function gifDamage(bytes: Uint8Array): ImageDamage {
  if (bytes.length < 13) return 'cut_off';
  let at = 13 + (bytes[10]! & 0x80 ? 3 * 2 ** ((bytes[10]! & 7) + 1) : 0), pictures = 0;
  /** Past a chain of data blocks, or -1 when the file ends inside it. */
  const blocks = (from: number): number => {
    for (let cursor = from; cursor < bytes.length;) { const size = bytes[cursor]!; cursor += 1 + size; if (!size) return cursor; }
    return -1;
  };
  while (at < bytes.length) {
    const kind = bytes[at]!;
    if (kind === 0x3b) return pictures ? null : 'structure';
    let next: number;
    if (kind === 0x21) next = blocks(at + 2);
    else if (kind === 0x2c) {
      if (at + 10 > bytes.length) return pictures ? null : 'cut_off';
      const flags = bytes[at + 9]!;
      next = blocks(at + 11 + (flags & 0x80 ? 3 * 2 ** ((flags & 7) + 1) : 0));
      if (next > 0) pictures++;
    } else return pictures ? null : 'structure'; // Browsers show the pictures before stray bytes.
    if (next < 0) return 'cut_off';
    at = next;
  }
  // Many programs leave out the trailer. The last picture is complete.
  return pictures ? null : 'cut_off';
}

/** The length a WebP file states for itself, header included. */
const webpLength = (bytes: Uint8Array) => 8 + u32le(bytes, 4);

function webpDamage(bytes: Uint8Array): ImageDamage {
  if (bytes.length < 20) return 'cut_off';
  const stated = webpLength(bytes);
  if (stated < 20) return 'structure';
  if (stated > bytes.length) return 'cut_off';
  let picture = false;
  for (let at = 12; at + 8 <= stated;) {
    const type = tag(bytes, at), size = u32le(bytes, at + 4);
    if (at + 8 + size > bytes.length) return 'cut_off';
    if (['VP8 ', 'VP8L', 'ANMF'].includes(type)) picture ||= size > 0;
    at += 8 + size + (size & 1);
  }
  return picture ? null : 'structure';
}

/** What is wrong with a whole file. Null for a format that is not checked. */
export function imageDamage(format: ImageFormat | null, bytes: Uint8Array): ImageDamage {
  if (format === 'png') return pngDamage(bytes);
  if (format === 'jpeg') return jpegDamage(bytes);
  if (format === 'gif') return gifDamage(bytes);
  if (format === 'webp') return webpDamage(bytes);
  return null;
}

/**
 * The same question for a large file, from its first and last bytes only:
 * `whole` when they show that the end arrived, `damaged` when the file is
 * certainly cut off, `unclear` when only the whole file can tell (data after
 * the end hides it, or the end is missing). What is inside is not checked.
 */
export function imageEnds(format: ImageFormat | null, head: Uint8Array, tail: Uint8Array, size: number): 'whole' | 'damaged' | 'unclear' {
  if (format === 'webp') return head.length >= 12 ? webpLength(head) > size ? 'damaged' : 'whole' : 'unclear';
  if (format === 'jpeg') return hasJpegEnd(tail, 0) ? 'whole' : 'unclear';
  if (format === 'gif') { let at = tail.length - 1; while (at >= 0 && tail[at] === 0) at--; return tail[at] === 0x3b ? 'whole' : 'unclear'; }
  if (format === 'png') {
    for (let at = tail.length - 12; at >= 0; at--) if (tail[at + 4] === 0x49 && tag(tail, at + 4) === 'IEND' && u32(tail, at) === 0 && u32(tail, at + 8) === 0xae426082) return 'whole';
    return 'unclear';
  }
  return 'whole';
}

/** What is wrong, for the person who uploads it. */
export function damageText(reason: DamageReason): string {
  return reason === 'cut_off' ? 'the file ends before the picture does, so part of it is missing'
    : reason === 'checksum' ? 'its data was changed on the way, so it does not match the file’s own checksum' : 'its content does not follow the picture format';
}
