/**
 * Font file reading and WOFF2 writing for uploaded fonts and self-hosted
 * webfonts.
 *
 * Pure functions over bytes, with the compression codecs passed in so the
 * module runs in browsers, Workers and Node alike (the portal passes
 * `node:zlib`). Reads TrueType/OpenType (sfnt), WOFF and WOFF2; writes WOFF2
 * with the null transform, which every WOFF2 decoder accepts, and decodes
 * WOFF2 back to sfnt for tools that read only that. Only the tables needed to
 * name a font and match its fallback metrics are parsed.
 */

export interface FontCodecs {
  /** Brotli decompression (WOFF2). Must stop with an error once the output passes `maxOutputLength`. */
  brotliDecompress?: (data: Uint8Array, maxOutputLength?: number) => Uint8Array;
  /** zlib inflate with header (WOFF). Must stop with an error once the output passes `maxOutputLength`. */
  inflate?: (data: Uint8Array, maxOutputLength?: number) => Uint8Array;
}

/**
 * Most table data a WOFF or WOFF2 file may decompress to. Four times the
 * upload limit of `MAX_FONT_UPLOAD_BYTES` (font-plan.ts): font tables compress
 * to roughly a third to a half, so a file within the upload limit stays under it.
 */
export const MAX_FONT_DECODED_BYTES = 40 * 1024 * 1024;

const decodedTooLarge = () => new FontFileError(`The font decompresses to more than ${MAX_FONT_DECODED_BYTES / 1024 / 1024} MB`);

/** Run a codec within its output bound; data that expands past what the file declares is damaged. */
function decompress(codec: (data: Uint8Array, maxOutputLength?: number) => Uint8Array, data: Uint8Array, declared: number, label: string): Uint8Array {
  let out: Uint8Array;
  try { out = codec(data, declared); } catch { throw new FontFileError(`The ${label} data is damaged or larger than the file declares`); }
  if (out.byteLength > declared) throw new FontFileError(`The ${label} data is larger than the file declares`);
  return out;
}

export type FontFileFormat = 'woff2' | 'woff' | 'ttf' | 'otf';

/** Vertical and width metrics in font units, as needed for a metric-matched fallback. */
export interface FontMetrics {
  units_per_em: number;
  ascent: number;
  /** Negative or zero, as in the font. */
  descent: number;
  line_gap: number;
  /** Average advance of lowercase Latin text and spaces, weighted by letter frequency. */
  x_width_avg: number;
  cap_height?: number;
  x_height?: number;
}

export interface FontFileInfo {
  format: FontFileFormat;
  outlines: 'truetype' | 'cff';
  family: string;
  subfamily: string;
  /** usWeightClass (1–1000), clamped to 100–900. */
  weight: number;
  /** usWidthClass (1 ultra-condensed … 5 normal … 9 ultra-expanded), when the file has a valid one. Below 5 is condensed. */
  width_class?: number;
  italic: boolean;
  /** Variation axes; `wght` is the weight range a variable file covers. */
  variable?: { axes: string[]; wght?: [number, number] };
  metrics: FontMetrics;
}

export class FontFileError extends Error {
  constructor(message: string, readonly code: 'font_unsupported' | 'font_invalid' | 'font_collection' = 'font_invalid') {
    super(message);
  }
}

const tagOf = (view: DataView, offset: number) => String.fromCharCode(view.getUint8(offset), view.getUint8(offset + 1), view.getUint8(offset + 2), view.getUint8(offset + 3));
const SFNT_TRUETYPE = 0x00010000;
const SFNT_CFF = 0x4f54544f; // 'OTTO'
const SFNT_APPLE = 0x74727565; // 'true'
const WOFF = 0x774f4646;
const WOFF2 = 0x774f4632;
const COLLECTION = 0x74746366; // 'ttcf'

/** The container a file uses, from its first four bytes; null when it is not a font. */
export function fontFileFormat(bytes: Uint8Array): FontFileFormat | null {
  if (bytes.byteLength < 12) return null;
  const signature = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(0);
  if (signature === WOFF2) return 'woff2';
  if (signature === WOFF) return 'woff';
  if (signature === SFNT_CFF) return 'otf';
  if (signature === SFNT_TRUETYPE || signature === SFNT_APPLE) return 'ttf';
  return null;
}

/** Tables of a font file by tag. A table WOFF2 stores transformed is absent. */
export interface FontTables { flavor: number; tables: Map<string, Uint8Array> }

/** Read the tables of a TrueType/OpenType, WOFF or WOFF2 file. */
export function readFontTables(bytes: Uint8Array, codecs: FontCodecs = {}): FontTables {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const format = fontFileFormat(bytes);
  if (!format) {
    if (bytes.byteLength >= 4 && view.getUint32(0) === COLLECTION) throw new FontFileError('Font collections (.ttc) are not supported; upload each font as its own file', 'font_collection');
    throw new FontFileError('The file is not a TrueType, OpenType, WOFF or WOFF2 font', 'font_unsupported');
  }
  try {
    if (format === 'woff2') return readWoff2(bytes, view, codecs);
    if (format === 'woff') return readWoff(bytes, view, codecs);
    return readSfnt(bytes, view);
  } catch (error) {
    if (error instanceof FontFileError) throw error;
    throw new FontFileError(`The font file is damaged (${error instanceof Error ? error.message : 'unreadable'})`);
  }
}

function readSfnt(bytes: Uint8Array, view: DataView): FontTables {
  const count = view.getUint16(4);
  if (12 + count * 16 > bytes.byteLength) throw new FontFileError('The font file is truncated');
  const tables = new Map<string, Uint8Array>();
  for (let i = 0; i < count; i++) {
    const record = 12 + i * 16;
    const offset = view.getUint32(record + 8), length = view.getUint32(record + 12);
    if (offset + length > bytes.byteLength) throw new FontFileError('The font file is truncated');
    tables.set(tagOf(view, record), bytes.subarray(offset, offset + length));
  }
  return { flavor: view.getUint32(0), tables };
}

function readWoff(bytes: Uint8Array, view: DataView, codecs: FontCodecs): FontTables {
  const count = view.getUint16(12);
  const tables = new Map<string, Uint8Array>();
  // The directory declares each table's decompressed size: refuse the total before inflating anything.
  let declared = 0;
  for (let i = 0; i < count; i++) {
    const record = 44 + i * 20;
    const compressed = view.getUint32(record + 8), original = view.getUint32(record + 12);
    if (compressed < original) declared += original;
    if (declared > MAX_FONT_DECODED_BYTES) throw decodedTooLarge();
  }
  for (let i = 0; i < count; i++) {
    const record = 44 + i * 20;
    const offset = view.getUint32(record + 4), compressed = view.getUint32(record + 8), original = view.getUint32(record + 12);
    if (offset + compressed > bytes.byteLength) throw new FontFileError('The WOFF file is truncated');
    const data = bytes.subarray(offset, offset + compressed);
    if (compressed < original) {
      if (!codecs.inflate) throw new FontFileError('WOFF decompression is not available here', 'font_unsupported');
      const inflated = decompress(codecs.inflate, data, original, 'WOFF table');
      if (inflated.byteLength !== original) throw new FontFileError('A WOFF table has the wrong size');
      tables.set(tagOf(view, record), inflated);
    } else tables.set(tagOf(view, record), data);
  }
  return { flavor: view.getUint32(4), tables };
}

/** Known table tags of WOFF2 (spec section 5.1), by index. */
export const WOFF2_KNOWN_TAGS = ['cmap', 'head', 'hhea', 'hmtx', 'maxp', 'name', 'OS/2', 'post', 'cvt ', 'fpgm', 'glyf', 'loca', 'prep', 'CFF ', 'VORG', 'EBDT', 'EBLC', 'gasp', 'hdmx', 'kern', 'LTSH', 'PCLT', 'VDMX', 'vhea', 'vmtx', 'BASE', 'GDEF', 'GPOS', 'GSUB', 'EBSC', 'JSTF', 'MATH', 'CBDT', 'CBLC', 'COLR', 'CPAL', 'SVG ', 'sbix', 'acnt', 'avar', 'bdat', 'bloc', 'bsln', 'cvar', 'fdsc', 'feat', 'fmtx', 'fvar', 'gvar', 'hsty', 'just', 'lcar', 'mort', 'morx', 'opbd', 'prop', 'trak', 'Zapf', 'Silf', 'Glat', 'Gloc', 'Feat', 'Sill'] as const;

function readBase128(view: DataView, cursor: { at: number }): number {
  let value = 0;
  for (let i = 0; i < 5; i++) {
    const byte = view.getUint8(cursor.at++);
    if (i === 0 && byte === 0x80) throw new FontFileError('Invalid WOFF2 number');
    if (value & 0xfe000000) throw new FontFileError('Invalid WOFF2 number');
    value = (value << 7) | (byte & 0x7f);
    if (!(byte & 0x80)) return value >>> 0;
  }
  throw new FontFileError('Invalid WOFF2 number');
}

/** Tables stored transformed are left out, and collected in `transformed` when the caller rebuilds them. */
function readWoff2(bytes: Uint8Array, view: DataView, codecs: FontCodecs, transformed?: Map<string, Uint8Array>): FontTables {
  const flavor = view.getUint32(4);
  if (flavor === COLLECTION) throw new FontFileError('Font collections are not supported; upload each font as its own file', 'font_collection');
  const count = view.getUint16(12);
  const compressedSize = view.getUint32(20);
  const cursor = { at: 48 };
  const entries: Array<{ tag: string; length: number; transformed: boolean }> = [];
  // The directory declares the length of every table in the decompressed stream.
  let declared = 0;
  for (let i = 0; i < count; i++) {
    const flags = view.getUint8(cursor.at++);
    const index = flags & 0x3f, version = flags >> 6;
    let tag: string;
    if (index === 63) { tag = tagOf(view, cursor.at); cursor.at += 4; } else tag = WOFF2_KNOWN_TAGS[index] ?? '';
    const original = readBase128(view, cursor);
    // glyf and loca: version 0 is the glyph transform, 3 the null transform. Other tables: 0 is null.
    const transformed = (tag === 'glyf' || tag === 'loca') ? version !== 3 : version !== 0;
    const length = transformed ? readBase128(view, cursor) : original;
    entries.push({ tag, length, transformed });
    declared += length;
    if (declared > MAX_FONT_DECODED_BYTES) throw decodedTooLarge();
  }
  if (!codecs.brotliDecompress) throw new FontFileError('WOFF2 decompression is not available here', 'font_unsupported');
  if (cursor.at + compressedSize > bytes.byteLength) throw new FontFileError('The WOFF2 file is truncated');
  const stream = decompress(codecs.brotliDecompress, bytes.subarray(cursor.at, cursor.at + compressedSize), declared, 'WOFF2');
  const tables = new Map<string, Uint8Array>();
  let offset = 0;
  for (const entry of entries) {
    if (offset + entry.length > stream.byteLength) throw new FontFileError('The WOFF2 data is truncated');
    (entry.transformed ? transformed : tables)?.set(entry.tag, stream.subarray(offset, offset + entry.length));
    offset += entry.length;
  }
  return { flavor, tables };
}

const view = (data: Uint8Array) => new DataView(data.buffer, data.byteOffset, data.byteLength);

function utf16(data: Uint8Array): string {
  let out = '';
  for (let i = 0; i + 1 < data.byteLength; i += 2) out += String.fromCharCode((data[i] << 8) | data[i + 1]);
  return out;
}

/** Name table strings by name ID, preferring Windows English, then any Windows, then Mac Roman. */
export function fontNames(name: Uint8Array): Map<number, string> {
  const v = view(name);
  const count = v.getUint16(2), storage = v.getUint16(4);
  const best = new Map<number, { rank: number; value: string }>();
  for (let i = 0; i < count; i++) {
    const record = 6 + i * 12;
    if (record + 12 > name.byteLength) break;
    const platform = v.getUint16(record), encoding = v.getUint16(record + 2), language = v.getUint16(record + 4);
    const id = v.getUint16(record + 6), length = v.getUint16(record + 8), offset = storage + v.getUint16(record + 10);
    if (offset + length > name.byteLength) continue;
    const raw = name.subarray(offset, offset + length);
    let rank: number, value: string;
    if (platform === 3 && (encoding === 1 || encoding === 10)) { rank = language === 0x409 ? 0 : 1; value = utf16(raw); }
    else if (platform === 0) { rank = 2; value = utf16(raw); }
    else if (platform === 1 && encoding === 0) { rank = 3; value = String.fromCharCode(...raw); }
    else continue;
    const current = best.get(id);
    if (!current || rank < current.rank) best.set(id, { rank, value: value.replace(/\0/g, '').trim() });
  }
  return new Map([...best].map(([id, entry]) => [id, entry.value]));
}

/** Letter frequencies of English text (per mille) with the space, for an average text width. */
const WIDTH_WEIGHTS: ReadonlyArray<[string, number]> = [
  [' ', 180], ['e', 104], ['t', 75], ['a', 67], ['o', 62], ['i', 57], ['n', 55], ['s', 52], ['h', 50], ['r', 49],
  ['d', 35], ['l', 33], ['c', 23], ['u', 23], ['m', 20], ['w', 20], ['f', 18], ['g', 16], ['y', 16], ['p', 16],
  ['b', 12], ['v', 8], ['k', 6], ['j', 1], ['x', 1], ['q', 1], ['z', 1],
];

function glyphIndex(cmap: Uint8Array): ((code: number) => number) | null {
  const v = view(cmap);
  const count = v.getUint16(2);
  let format4 = -1, format12 = -1;
  for (let i = 0; i < count; i++) {
    const record = 4 + i * 8;
    const platform = v.getUint16(record), encoding = v.getUint16(record + 2), offset = v.getUint32(record + 4);
    if (offset + 4 > cmap.byteLength) continue;
    const format = v.getUint16(offset);
    if (format === 12 && (platform === 3 && encoding === 10 || platform === 0)) format12 = offset;
    if (format === 4 && (platform === 3 && (encoding === 1 || encoding === 0) || platform === 0)) format4 = offset;
  }
  if (format12 >= 0) {
    const groups = v.getUint32(format12 + 12);
    return code => {
      for (let g = 0; g < groups; g++) {
        const at = format12 + 16 + g * 12;
        const start = v.getUint32(at), end = v.getUint32(at + 4);
        if (code >= start && code <= end) return v.getUint32(at + 8) + code - start;
      }
      return 0;
    };
  }
  if (format4 >= 0) {
    const segments = v.getUint16(format4 + 6) / 2;
    const ends = format4 + 14, starts = ends + segments * 2 + 2, deltas = starts + segments * 2, ranges = deltas + segments * 2;
    return code => {
      for (let s = 0; s < segments; s++) {
        if (v.getUint16(ends + s * 2) < code) continue;
        const start = v.getUint16(starts + s * 2);
        if (start > code) return 0;
        const delta = v.getInt16(deltas + s * 2), rangeOffset = v.getUint16(ranges + s * 2);
        if (!rangeOffset) return (code + delta) & 0xffff;
        const glyph = v.getUint16(ranges + s * 2 + rangeOffset + (code - start) * 2);
        return glyph ? (glyph + delta) & 0xffff : 0;
      }
      return 0;
    };
  }
  return null;
}

function weightedWidth(tables: Map<string, Uint8Array>): number | null {
  const cmap = tables.get('cmap'), hmtx = tables.get('hmtx'), hhea = tables.get('hhea');
  if (!cmap || !hmtx || !hhea) return null;
  try {
    const lookup = glyphIndex(cmap);
    if (!lookup) return null;
    const metrics = view(hhea).getUint16(34);
    const h = view(hmtx);
    const advance = (glyph: number) => h.getUint16(Math.min(glyph, metrics - 1) * 4);
    let total = 0, weight = 0;
    for (const [char, frequency] of WIDTH_WEIGHTS) {
      const glyph = lookup(char.charCodeAt(0));
      if (!glyph) continue;
      total += advance(glyph) * frequency;
      weight += frequency;
    }
    return weight >= 900 ? total / weight : null;
  } catch { return null; }
}

/** Name, style, axes and metrics of a font from its tables. */
export function fontInfoFromTables(font: FontTables, format: FontFileFormat): FontFileInfo {
  const { tables } = font;
  const head = tables.get('head'), hhea = tables.get('hhea'), os2 = tables.get('OS/2'), name = tables.get('name');
  if (!head || !hhea || !name) throw new FontFileError('The font is missing required tables (head, hhea, name)');
  const outlines = tables.has('CFF ') || tables.has('CFF2') ? 'cff' : 'truetype';
  if (outlines === 'truetype' && !tables.has('glyf') && format !== 'woff2') throw new FontFileError('The font has no glyph outlines');
  const names = fontNames(name);
  const family = names.get(16) || names.get(1) || '';
  if (!family) throw new FontFileError('The font has no family name');
  const subfamily = names.get(17) || names.get(2) || 'Regular';
  const headView = view(head), hheaView = view(hhea);
  const unitsPerEm = headView.getUint16(18);
  if (unitsPerEm < 16 || unitsPerEm > 16384) throw new FontFileError('The font has an invalid units-per-em');
  const os = os2 && os2.byteLength >= 78 ? view(os2) : null;
  const useTypo = !!os && (os.getUint16(62) & 0x80) !== 0;
  const weightClass = os ? os.getUint16(4) : (headView.getUint16(44) & 1 ? 700 : 400);
  const widthClass = os ? os.getUint16(6) : 0;
  const italic = os ? (os.getUint16(62) & 1) !== 0 : (headView.getUint16(44) & 2) !== 0;
  const metrics: FontMetrics = {
    units_per_em: unitsPerEm,
    ascent: useTypo && os ? os.getInt16(68) : hheaView.getInt16(4),
    descent: useTypo && os ? os.getInt16(70) : hheaView.getInt16(6),
    line_gap: useTypo && os ? os.getInt16(72) : hheaView.getInt16(8),
    x_width_avg: Math.round(weightedWidth(tables) ?? (os ? os.getInt16(2) : unitsPerEm / 2)),
  };
  if (os && os.getUint16(0) >= 2 && os2!.byteLength >= 90) {
    metrics.x_height = os.getInt16(86);
    metrics.cap_height = os.getInt16(88);
  }
  const info: FontFileInfo = {
    format, outlines, family, subfamily,
    weight: Math.min(900, Math.max(100, weightClass || 400)),
    italic: italic || /italic|oblique/i.test(subfamily),
    ...(widthClass >= 1 && widthClass <= 9 ? { width_class: widthClass } : {}),
    metrics,
  };
  const fvar = tables.get('fvar');
  if (fvar && fvar.byteLength >= 16) {
    const f = view(fvar);
    const axesOffset = f.getUint16(4), axisCount = f.getUint16(8), axisSize = f.getUint16(10);
    const axes: string[] = [];
    let wght: [number, number] | undefined;
    for (let i = 0; i < axisCount; i++) {
      const at = axesOffset + i * axisSize;
      if (at + 20 > fvar.byteLength) break;
      const tag = tagOf(f, at);
      axes.push(tag);
      if (tag === 'wght') wght = [Math.round(f.getInt32(at + 4) / 65536), Math.round(f.getInt32(at + 12) / 65536)];
    }
    if (axes.length) info.variable = { axes, ...(wght ? { wght } : {}) };
  }
  return info;
}

/** Read a font file's name, style, axes and metrics. Throws FontFileError for anything that is not a usable font. */
export function readFontFile(bytes: Uint8Array, codecs: FontCodecs = {}): FontFileInfo {
  const format = fontFileFormat(bytes);
  const tables = readFontTables(bytes, codecs);
  return fontInfoFromTables(tables, format === 'ttf' && tables.flavor === SFNT_CFF ? 'otf' : format!);
}

function writeBase128(value: number, out: number[]) {
  const bytes: number[] = [];
  do { bytes.unshift(value & 0x7f); value >>>= 7; } while (value);
  for (let i = 0; i < bytes.length - 1; i++) bytes[i] |= 0x80;
  out.push(...bytes);
}

const pad4 = (n: number) => (n + 3) & ~3;

/** A read position in one stream of a transformed table; reading past the end throws. */
function reader(data: Uint8Array) {
  const v = view(data);
  let at = 0;
  const self = {
    u8: () => v.getUint8(at++),
    u16: () => { at += 2; return v.getUint16(at - 2); },
    i16: () => { at += 2; return v.getInt16(at - 2); },
    u32: () => { at += 4; return v.getUint32(at - 4); },
    bytes: (length: number) => {
      if (at + length > data.byteLength) throw new FontFileError('The WOFF2 data is truncated');
      at += length;
      return data.subarray(at - length, at);
    },
    /** 255UInt16 (WOFF2 spec section 3.2). */
    u255: () => {
      const code = self.u8();
      if (code === 253) return self.u16();
      if (code === 255) return self.u8() + 253;
      if (code === 254) return self.u8() + 506;
      return code;
    },
  };
  return self;
}
type Reader = ReturnType<typeof reader>;

const bit = (bitmap: Uint8Array, index: number) => (bitmap[index >> 3] & (0x80 >> (index & 7))) !== 0;

/** The step to one point of a transformed simple glyph: its flag byte and coordinate triplet (WOFF2 spec section 5.2). */
function pointDelta(flag: number, glyphs: Reader): [dx: number, dy: number] {
  const code = flag & 0x7f;
  const sign = (bits: number, value: number) => bits & 1 ? value : -value;
  if (code < 10) return [0, sign(code, ((code & 14) << 7) + glyphs.u8())];
  if (code < 20) return [sign(code, (((code - 10) & 14) << 7) + glyphs.u8()), 0];
  if (code < 84) {
    const b0 = code - 20, b1 = glyphs.u8();
    return [sign(code, 1 + (b0 & 0x30) + (b1 >> 4)), sign(code >> 1, 1 + ((b0 & 0x0c) << 2) + (b1 & 0x0f))];
  }
  if (code < 120) {
    const b0 = code - 84;
    return [sign(code, 1 + (Math.floor(b0 / 12) << 8) + glyphs.u8()), sign(code >> 1, 1 + (((b0 % 12) >> 2) << 8) + glyphs.u8())];
  }
  if (code < 124) {
    const b0 = glyphs.u8(), b1 = glyphs.u8(), b2 = glyphs.u8();
    return [sign(code, (b0 << 4) + (b1 >> 4)), sign(code >> 1, ((b1 & 0x0f) << 8) + b2)];
  }
  return [sign(code, glyphs.u16()), sign(code >> 1, glyphs.u16())];
}

/** A TrueType simple glyph from absolute points, with the flag repeats and short coordinates a font compiler writes. */
function simpleGlyph(ends: number[], points: Array<{ x: number; y: number; on: boolean }>, instructions: Uint8Array, box: Uint8Array | null, overlap: boolean): Uint8Array {
  const flags: number[] = [], xs: number[] = [], ys: number[] = [];
  let lastX = 0, lastY = 0, lastFlag = -1, repeats = 0;
  let xMin = 0, yMin = 0, xMax = 0, yMax = 0;
  const coordinate = (delta: number, out: number[], short: number, same: number) => {
    if (delta === 0) return same;
    if (delta > -256 && delta < 256) { out.push(Math.abs(delta)); return short | (delta > 0 ? same : 0); }
    out.push((delta >> 8) & 0xff, delta & 0xff);
    return 0;
  };
  points.forEach((point, index) => {
    let flag = (point.on ? 0x01 : 0) | (overlap && index === 0 ? 0x40 : 0);
    flag |= coordinate(point.x - lastX, xs, 0x02, 0x10) | coordinate(point.y - lastY, ys, 0x04, 0x20);
    if (flag === lastFlag && repeats !== 255) { flags[flags.length - 1] |= 0x08; repeats++; }
    else { if (repeats) flags.push(repeats); flags.push(flag); repeats = 0; }
    lastFlag = flag; lastX = point.x; lastY = point.y;
    if (index === 0) { xMin = xMax = point.x; yMin = yMax = point.y; }
    else { xMin = Math.min(xMin, point.x); xMax = Math.max(xMax, point.x); yMin = Math.min(yMin, point.y); yMax = Math.max(yMax, point.y); }
  });
  if (repeats) flags.push(repeats);
  const out = new Uint8Array(10 + ends.length * 2 + 2 + instructions.byteLength + flags.length + xs.length + ys.length);
  const v = view(out);
  v.setInt16(0, ends.length);
  // Without a stored box the glyph's is the extent of its points.
  if (box) out.set(box, 2);
  else { v.setInt16(2, xMin); v.setInt16(4, yMin); v.setInt16(6, xMax); v.setInt16(8, yMax); }
  let at = 10;
  for (const end of ends) { v.setUint16(at, end); at += 2; }
  v.setUint16(at, instructions.byteLength); at += 2;
  out.set(instructions, at); at += instructions.byteLength;
  out.set(flags, at); at += flags.length;
  out.set(xs, at); at += xs.length;
  out.set(ys, at);
  return out;
}

/** A composite glyph: its components are stored as in `glyf`, the box and instructions apart. */
function compositeGlyph(composites: Reader, glyphs: Reader, instructions: Reader, box: Uint8Array | null): Uint8Array {
  if (!box) throw new FontFileError('A WOFF2 composite glyph has no bounding box');
  const parts: Uint8Array[] = [];
  let size = 10, more = true, instructed = false;
  while (more) {
    const head = composites.bytes(2);
    const flags = (head[0] << 8) | head[1];
    const rest = composites.bytes(2 + (flags & 0x0001 ? 4 : 2) + (flags & 0x0008 ? 2 : flags & 0x0040 ? 4 : flags & 0x0080 ? 8 : 0));
    parts.push(head, rest);
    size += 2 + rest.byteLength;
    more = (flags & 0x0020) !== 0;
    instructed ||= (flags & 0x0100) !== 0;
  }
  const program = instructed ? instructions.bytes(glyphs.u255()) : null;
  const out = new Uint8Array(size + (program ? 2 + program.byteLength : 0));
  const v = view(out);
  v.setInt16(0, -1);
  out.set(box, 2);
  let at = 10;
  for (const part of parts) { out.set(part, at); at += part.byteLength; }
  if (program) { v.setUint16(at, program.byteLength); out.set(program, at + 2); }
  return out;
}

/**
 * Rebuild `glyf` and `loca` from WOFF2's transformed glyph table (spec
 * section 5.1). `xMins` are the glyphs' left edges, which a transformed
 * `hmtx` leaves out.
 */
function reconstructGlyf(data: Uint8Array): { glyf: Uint8Array; loca: Uint8Array; indexFormat: number; xMins: Int16Array } {
  const header = reader(data);
  header.u16();
  const options = header.u16(), glyphCount = header.u16(), indexFormat = header.u16();
  const sizes = Array.from({ length: 7 }, () => header.u32());
  const body = reader(data.subarray(36));
  const [contours, pointCounts, flags, glyphs, composites, boxes, instructions] = sizes.map(size => reader(body.bytes(size)));
  const boxBitmap = boxes.bytes(((glyphCount + 31) >> 5) << 2);
  const overlaps = options & 1 ? body.bytes((glyphCount + 7) >> 3) : null;
  const parts: Uint8Array[] = [];
  const offsets: number[] = [];
  const xMins = new Int16Array(glyphCount);
  let total = 0;
  for (let glyph = 0; glyph < glyphCount; glyph++) {
    const contourCount = contours.i16();
    const box = bit(boxBitmap, glyph) ? boxes.bytes(8) : null;
    let out: Uint8Array | null = null;
    if (contourCount === -1) out = compositeGlyph(composites, glyphs, instructions, box);
    else if (contourCount > 0) {
      const ends: number[] = [];
      let pointCount = 0;
      for (let contour = 0; contour < contourCount; contour++) { pointCount += pointCounts.u255(); ends.push(pointCount - 1); }
      if (pointCount > 0xffff) throw new FontFileError('A WOFF2 glyph has too many points');
      const points: Array<{ x: number; y: number; on: boolean }> = [];
      let x = 0, y = 0;
      for (let point = 0; point < pointCount; point++) {
        const flag = flags.u8();
        const [dx, dy] = pointDelta(flag, glyphs);
        x += dx; y += dy;
        points.push({ x, y, on: !(flag & 0x80) });
      }
      out = simpleGlyph(ends, points, instructions.bytes(glyphs.u255()), box, !!overlaps && bit(overlaps, glyph));
    } else if (contourCount !== 0 || box) throw new FontFileError('The WOFF2 glyph data is invalid');
    offsets.push(total);
    if (!out) continue;
    xMins[glyph] = view(out).getInt16(2);
    parts.push(out);
    total += pad4(out.byteLength);
    if (total > MAX_FONT_DECODED_BYTES) throw decodedTooLarge();
  }
  offsets.push(total);
  // The short loca format stores half offsets in 16 bits.
  if (!indexFormat && total > 0x1fffe) throw new FontFileError('The WOFF2 glyph data does not fit its index format');
  const glyf = new Uint8Array(total);
  let at = 0;
  for (const part of parts) { glyf.set(part, at); at += pad4(part.byteLength); }
  const loca = new Uint8Array(offsets.length * (indexFormat ? 4 : 2));
  const l = view(loca);
  offsets.forEach((offset, index) => indexFormat ? l.setUint32(index * 4, offset) : l.setUint16(index * 2, offset / 2));
  return { glyf, loca, indexFormat, xMins };
}

/** Rebuild `hmtx` from WOFF2's transformed table (spec section 5.4): left side bearings it leaves out equal the glyph's xMin. */
function reconstructHmtx(data: Uint8Array, metricCount: number, xMins: Int16Array): Uint8Array {
  const source = reader(data);
  const flags = source.u8();
  const glyphCount = xMins.length;
  if (metricCount < 1 || metricCount > glyphCount) throw new FontFileError('The WOFF2 metrics are invalid');
  const out = new Uint8Array(metricCount * 4 + (glyphCount - metricCount) * 2);
  const v = view(out);
  for (let glyph = 0; glyph < metricCount; glyph++) v.setUint16(glyph * 4, source.u16());
  for (let glyph = 0; glyph < metricCount; glyph++) v.setInt16(glyph * 4 + 2, flags & 1 ? xMins[glyph] : source.i16());
  for (let glyph = metricCount; glyph < glyphCount; glyph++) v.setInt16(metricCount * 4 + (glyph - metricCount) * 2, flags & 2 ? xMins[glyph] : source.i16());
  return out;
}

function checksum(data: Uint8Array): number {
  const v = view(data);
  let sum = 0, at = 0;
  for (; at + 4 <= data.byteLength; at += 4) sum = (sum + v.getUint32(at)) >>> 0;
  for (let shift = 24; at < data.byteLength; at++, shift -= 8) sum = (sum + (data[at] << shift)) >>> 0;
  return sum;
}

/** Write tables as a TrueType/OpenType file: sorted directory, tables padded to four bytes, checksums set. */
function writeSfnt(flavor: number, tables: Map<string, Uint8Array>): Uint8Array {
  const tags = [...tables.keys()].sort((a, b) => a < b ? -1 : a > b ? 1 : 0);
  let offset = 12 + tags.length * 16;
  const out = new Uint8Array(tags.reduce((size, tag) => size + pad4(tables.get(tag)!.byteLength), offset));
  const v = view(out);
  const entrySelector = Math.floor(Math.log2(tags.length || 1));
  v.setUint32(0, flavor);
  v.setUint16(4, tags.length);
  v.setUint16(6, 16 << entrySelector);
  v.setUint16(8, entrySelector);
  v.setUint16(10, tags.length * 16 - (16 << entrySelector));
  let headOffset = -1;
  tags.forEach((tag, index) => {
    const data = tables.get(tag)!, record = 12 + index * 16;
    out.set(data, offset);
    // The file's checksum is computed with this field at zero, and the table's too.
    if (tag === 'head' && data.byteLength >= 12) { headOffset = offset; v.setUint32(offset + 8, 0); }
    for (let i = 0; i < 4; i++) out[record + i] = tag.charCodeAt(i);
    v.setUint32(record + 4, checksum(out.subarray(offset, offset + data.byteLength)));
    v.setUint32(record + 8, offset);
    v.setUint32(record + 12, data.byteLength);
    offset += pad4(data.byteLength);
  });
  if (headOffset >= 0) v.setUint32(headOffset + 8, (0xb1b0afba - checksum(out)) >>> 0);
  return out;
}

/**
 * Decode a WOFF2 file to the TrueType/OpenType file it was made from, for
 * tools that read only sfnt. Transformed `glyf`, `loca` and `hmtx` tables are
 * rebuilt; the outlines and metrics are the same, the bytes need not be.
 */
export function decodeWoff2(bytes: Uint8Array, codecs: FontCodecs = {}): Uint8Array {
  if (fontFileFormat(bytes) !== 'woff2') throw new FontFileError('The file is not a WOFF2 font', 'font_unsupported');
  try {
    const transformed = new Map<string, Uint8Array>();
    const { flavor, tables } = readWoff2(bytes, view(bytes), codecs, transformed);
    const glyf = transformed.get('glyf'), hmtx = transformed.get('hmtx');
    if (transformed.size !== (glyf ? 2 : 0) + (hmtx ? 1 : 0) || !glyf !== !transformed.has('loca') || (hmtx && !glyf)) throw new FontFileError('The WOFF2 file uses a table transform that is not supported', 'font_unsupported');
    if (glyf) {
      const rebuilt = reconstructGlyf(glyf);
      const head = tables.get('head'), hhea = tables.get('hhea');
      if (!head || head.byteLength < 54) throw new FontFileError('The font is missing required tables (head)');
      // The offsets were rebuilt in the format the WOFF2 file names, whatever the original head said.
      const ownHead = head.slice();
      view(ownHead).setInt16(50, rebuilt.indexFormat ? 1 : 0);
      tables.set('head', ownHead).set('glyf', rebuilt.glyf).set('loca', rebuilt.loca);
      if (hmtx) {
        if (!hhea || hhea.byteLength < 36) throw new FontFileError('The font is missing required tables (hhea)');
        tables.set('hmtx', reconstructHmtx(hmtx, view(hhea).getUint16(34), rebuilt.xMins));
      }
    }
    return writeSfnt(flavor, tables);
  } catch (error) {
    if (error instanceof FontFileError) throw error;
    throw new FontFileError(`The font file is damaged (${error instanceof Error ? error.message : 'unreadable'})`);
  }
}

/**
 * Encode a TrueType/OpenType or WOFF font as WOFF2 with the null transform:
 * the tables are Brotli-compressed as one stream, unchanged. Browsers decode
 * it like any WOFF2 file.
 */
export function encodeWoff2(bytes: Uint8Array, brotliCompress: (data: Uint8Array) => Uint8Array, codecs: FontCodecs = {}): Uint8Array {
  const format = fontFileFormat(bytes);
  if (format === 'woff2') return bytes;
  const font = readFontTables(bytes, codecs);
  const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
  const tags = [...font.tables.keys()].filter(tag => tag !== 'DSIG').sort(compare);
  const directory: number[] = [];
  const parts: Uint8Array[] = [];
  let streamLength = 0, sfntSize = 12 + tags.length * 16;
  for (const tag of tags) {
    const data = font.tables.get(tag)!;
    const known = (WOFF2_KNOWN_TAGS as readonly string[]).indexOf(tag);
    const transform = tag === 'glyf' || tag === 'loca' ? 3 : 0;
    directory.push((transform << 6) | (known >= 0 ? known : 63));
    if (known < 0) for (let i = 0; i < 4; i++) directory.push(tag.charCodeAt(i));
    writeBase128(data.byteLength, directory);
    parts.push(data);
    streamLength += data.byteLength;
    sfntSize += pad4(data.byteLength);
  }
  const stream = new Uint8Array(streamLength);
  let at = 0;
  for (const part of parts) { stream.set(part, at); at += part.byteLength; }
  const compressed = brotliCompress(stream);
  const total = pad4(48 + directory.length + compressed.byteLength);
  const out = new Uint8Array(total);
  const v = new DataView(out.buffer);
  v.setUint32(0, WOFF2);
  v.setUint32(4, font.flavor === SFNT_APPLE ? SFNT_TRUETYPE : font.flavor);
  v.setUint32(8, total);
  v.setUint16(12, tags.length);
  v.setUint32(16, sfntSize);
  v.setUint32(20, compressed.byteLength);
  v.setUint16(24, 1);
  out.set(directory, 48);
  out.set(compressed, 48 + directory.length);
  return out;
}

/**
 * Reference metrics of the local fonts a fallback face is drawn with, read
 * with `readFontFile` from Arial and Times New Roman (Monotype, as shipped
 * with macOS and Windows).
 */
export const FALLBACK_REFERENCE_FONTS = {
  sans: { local: ['Arial', 'ArialMT'], units_per_em: 2048, x_width_avg: 905 },
  serif: { local: ['Times New Roman', 'TimesNewRomanPSMT'], units_per_em: 2048, x_width_avg: 820 },
} as const;

export interface FallbackOverrides {
  /** Local font the fallback face uses. */
  local: readonly string[];
  /** Percentages, e.g. 104.52. */
  size_adjust: number;
  ascent: number;
  descent: number;
  line_gap: number;
}

const percent = (value: number) => Math.round(value * 10000) / 100;

/**
 * `@font-face` overrides that make a local font take the same space as a
 * webfont while it loads: the average text width sets `size-adjust`, and the
 * vertical metrics are divided by it.
 */
export function fallbackOverrides(metrics: FontMetrics, kind: 'sans' | 'serif' = 'sans'): FallbackOverrides {
  const reference = FALLBACK_REFERENCE_FONTS[kind];
  const sizeAdjust = (metrics.x_width_avg / metrics.units_per_em) / (reference.x_width_avg / reference.units_per_em);
  return {
    local: reference.local,
    size_adjust: percent(sizeAdjust),
    ascent: percent(metrics.ascent / metrics.units_per_em / sizeAdjust),
    descent: percent(Math.abs(metrics.descent) / metrics.units_per_em / sizeAdjust),
    line_gap: percent(Math.max(0, metrics.line_gap) / metrics.units_per_em / sizeAdjust),
  };
}
