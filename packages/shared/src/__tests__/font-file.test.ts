import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { decodeWoff2, encodeWoff2, fallbackOverrides, FontFileError, fontFileFormat, MAX_FONT_DECODED_BYTES, readFontFile, readFontTables } from '../font-file.js';

const codecs = {
  brotliDecompress: (data: Uint8Array, maxOutputLength?: number) => new Uint8Array(zlib.brotliDecompressSync(data, maxOutputLength ? { maxOutputLength } : {})),
  inflate: (data: Uint8Array, maxOutputLength?: number) => new Uint8Array(zlib.inflateSync(data, maxOutputLength ? { maxOutputLength } : {})),
};
const brotli = (data: Uint8Array) => new Uint8Array(zlib.brotliCompressSync(data));

function table(size: number, write: (view: DataView, bytes: Uint8Array) => void): Uint8Array {
  const bytes = new Uint8Array(size);
  write(new DataView(bytes.buffer), bytes);
  return bytes;
}
const utf16 = (text: string) => { const out = new Uint8Array(text.length * 2); text.split('').forEach((c, i) => { out[i * 2] = c.charCodeAt(0) >> 8; out[i * 2 + 1] = c.charCodeAt(0) & 0xff; }); return out; };

/** A minimal TrueType font: "Test Sans" Semibold Italic, space 250 and letters 600 wide. */
function testFont(widthClass = 0): Uint8Array {
  const family = utf16('Test Sans'), style = utf16('Semibold Italic');
  const tables: Record<string, Uint8Array> = {
    head: table(54, v => { v.setUint32(0, 0x00010000); v.setUint16(18, 1000); }),
    hhea: table(36, v => { v.setInt16(4, 800); v.setInt16(6, -200); v.setInt16(8, 0); v.setUint16(34, 3); }),
    'OS/2': table(96, v => { v.setUint16(0, 4); v.setInt16(2, 500); v.setUint16(4, 600); v.setUint16(6, widthClass); v.setUint16(62, 1); v.setInt16(86, 500); v.setInt16(88, 700); }),
    name: table(30 + family.length + style.length, (v, b) => {
      v.setUint16(2, 2); v.setUint16(4, 30);
      [[1, family.length, 0], [2, style.length, family.length]].forEach(([id, length, offset], i) => {
        const at = 6 + i * 12; v.setUint16(at, 3); v.setUint16(at + 2, 1); v.setUint16(at + 4, 0x409); v.setUint16(at + 6, id); v.setUint16(at + 8, length); v.setUint16(at + 10, offset);
      });
      b.set(family, 30); b.set(style, 30 + family.length);
    }),
    // Format 4: space → glyph 1, a–z → glyphs 2–27.
    cmap: table(12 + 16 + 4 * 2 * 3 + 2, v => {
      v.setUint16(2, 1); v.setUint16(4, 3); v.setUint16(6, 1); v.setUint32(8, 12);
      const s = 12, seg = 3; v.setUint16(s, 4); v.setUint16(s + 2, 16 + seg * 8); v.setUint16(s + 6, seg * 2);
      const ends = [0x20, 0x7a, 0xffff], starts = [0x20, 0x61, 0xffff], deltas = [1 - 0x20, 2 - 0x61, 1];
      ends.forEach((e, i) => v.setUint16(s + 14 + i * 2, e));
      starts.forEach((e, i) => v.setUint16(s + 16 + seg * 2 + i * 2, e));
      deltas.forEach((e, i) => v.setInt16(s + 16 + seg * 4 + i * 2, e));
    }),
    hmtx: table(12, v => { v.setUint16(0, 500); v.setUint16(4, 250); v.setUint16(8, 600); }),
    maxp: table(6, v => { v.setUint32(0, 0x00005000); v.setUint16(4, 28); }),
    glyf: new Uint8Array(4),
    loca: new Uint8Array(58),
    post: table(32, v => v.setUint32(0, 0x00030000)),
  };
  const tags = Object.keys(tables).sort();
  let offset = 12 + tags.length * 16;
  const size = tags.reduce((total, tag) => total + ((tables[tag].byteLength + 3) & ~3), offset);
  const out = new Uint8Array(size);
  const v = new DataView(out.buffer);
  v.setUint32(0, 0x00010000); v.setUint16(4, tags.length);
  tags.forEach((tag, i) => {
    const at = 12 + i * 16;
    for (let c = 0; c < 4; c++) out[at + c] = tag.charCodeAt(c);
    v.setUint32(at + 8, offset); v.setUint32(at + 12, tables[tag].byteLength);
    out.set(tables[tag], offset);
    offset += (tables[tag].byteLength + 3) & ~3;
  });
  return out;
}

/** The same font in a WOFF 1 container, every table deflated. */
function woff(sfnt: Uint8Array): Uint8Array {
  const { flavor, tables } = readFontTables(sfnt);
  const tags = [...tables.keys()];
  // A table that does not get smaller is stored as it is.
  const compressed = tags.map(tag => { const raw = tables.get(tag)!, packed = new Uint8Array(zlib.deflateSync(raw)); return packed.byteLength < raw.byteLength ? packed : raw; });
  let offset = 44 + tags.length * 20;
  const size = compressed.reduce((total, data) => total + ((data.byteLength + 3) & ~3), offset);
  const out = new Uint8Array(size);
  const v = new DataView(out.buffer);
  v.setUint32(0, 0x774f4646); v.setUint32(4, flavor); v.setUint32(8, size); v.setUint16(12, tags.length);
  tags.forEach((tag, i) => {
    const at = 44 + i * 20;
    for (let c = 0; c < 4; c++) out[at + c] = tag.charCodeAt(c);
    v.setUint32(at + 4, offset); v.setUint32(at + 8, compressed[i].byteLength); v.setUint32(at + 12, tables.get(tag)!.byteLength);
    out.set(compressed[i], offset);
    offset += (compressed[i].byteLength + 3) & ~3;
  });
  return out;
}

describe('readFontFile', () => {
  it('reads the family, style, weight and metrics of a TrueType font', () => {
    const info = readFontFile(testFont(), codecs);
    expect(info).toMatchObject({ format: 'ttf', outlines: 'truetype', family: 'Test Sans', subfamily: 'Semibold Italic', weight: 600, italic: true });
    expect(info.metrics).toMatchObject({ units_per_em: 1000, ascent: 800, descent: -200, line_gap: 0, x_height: 500, cap_height: 700 });
    // Space (250) weighs 180 of 1000; every letter is 600 wide.
    expect(info.metrics.x_width_avg).toBe(Math.round((250 * 180 + 600 * 820) / 1000));
  });

  it('reads the width class, so a condensed upload can be told apart', () => {
    expect(readFontFile(testFont(3), codecs).width_class).toBe(3);
    expect(readFontFile(testFont(5), codecs).width_class).toBe(5);
    // Missing or out of range: no width class.
    expect(readFontFile(testFont(), codecs)).not.toHaveProperty('width_class');
    expect(readFontFile(testFont(12), codecs)).not.toHaveProperty('width_class');
  });

  it('reads WOFF and WOFF2 files', () => {
    const sfnt = testFont();
    const expected = { ...readFontFile(sfnt, codecs) };
    expect(readFontFile(woff(sfnt), codecs)).toEqual({ ...expected, format: 'woff' });
    expect(readFontFile(encodeWoff2(sfnt, brotli), codecs)).toEqual({ ...expected, format: 'woff2' });
  });

  it('reads a variable WOFF2 webfont and its weight axis', () => {
    const bytes = new Uint8Array(readFileSync(fileURLToPath(new URL('../../../docs-site/public/brand/fonts/fraunces-latin-normal.woff2', import.meta.url))));
    const info = readFontFile(bytes, codecs);
    expect(info.family).toBe('Fraunces');
    expect(info.variable).toEqual({ axes: ['opsz', 'wght'], wght: [100, 900] });
    expect(info.metrics.units_per_em).toBe(2000);
  });

  it('refuses files that are not single fonts', () => {
    expect(() => readFontFile(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>'))).toThrow(FontFileError);
    const collection = new Uint8Array(16); collection.set([0x74, 0x74, 0x63, 0x66]);
    expect(() => readFontFile(collection)).toThrow(/collections/);
    expect(fontFileFormat(new Uint8Array(4))).toBeNull();
    const truncated = testFont().subarray(0, 60);
    expect(() => readFontFile(truncated)).toThrow(FontFileError);
  });

  it('needs a codec to decompress', () => {
    expect(() => readFontFile(encodeWoff2(testFont(), brotli))).toThrow(/WOFF2 decompression/);
  });
});

/** A WOFF2 file whose directory declares one `head` table of `declared` bytes, over the given Brotli stream. */
function woff2Declaring(declared: number, compressed: Uint8Array): Uint8Array {
  const directory = [1]; // known tag 1 (head), null transform
  const digits: number[] = [];
  let rest = declared;
  do { digits.unshift(rest & 0x7f); rest = Math.floor(rest / 128); } while (rest);
  digits.forEach((digit, i) => directory.push(i < digits.length - 1 ? digit | 0x80 : digit));
  const out = new Uint8Array(48 + directory.length + compressed.byteLength);
  const v = new DataView(out.buffer);
  v.setUint32(0, 0x774f4632); v.setUint32(4, 0x00010000); v.setUint32(8, out.byteLength); v.setUint16(12, 1); v.setUint32(20, compressed.byteLength);
  out.set(directory, 48); out.set(compressed, 48 + directory.length);
  return out;
}

/** A WOFF file whose directory declares one deflated `head` table of `declared` bytes. */
function woffDeclaring(declared: number, compressed: Uint8Array): Uint8Array {
  const out = new Uint8Array(64 + compressed.byteLength);
  const v = new DataView(out.buffer);
  v.setUint32(0, 0x774f4646); v.setUint32(4, 0x00010000); v.setUint32(8, out.byteLength); v.setUint16(12, 1);
  [...'head'].forEach((char, i) => { out[44 + i] = char.charCodeAt(0); });
  v.setUint32(48, 64); v.setUint32(52, compressed.byteLength); v.setUint32(56, declared);
  out.set(compressed, 64);
  return out;
}

describe('decompression bounds', () => {
  const zeros = new Uint8Array(8 * 1024 * 1024);
  const spied = () => ({ brotliDecompress: vi.fn(codecs.brotliDecompress), inflate: vi.fn(codecs.inflate) });

  it('stops a WOFF2 stream that expands past the lengths its directory declares', () => {
    const file = woff2Declaring(54, new Uint8Array(zlib.brotliCompressSync(zeros)));
    expect(file.byteLength).toBeLessThan(200);
    const bounded = spied();
    expect(() => readFontTables(file, bounded)).toThrow(FontFileError);
    expect(() => readFontTables(file, bounded)).toThrow(/larger than the file declares/);
    // The codec is given the declared length as its output bound.
    expect(bounded.brotliDecompress.mock.calls[0]![1]).toBe(54);
    // A codec that ignores the bound is still refused by the length of what it returned.
    expect(() => readFontTables(file, { brotliDecompress: data => new Uint8Array(zlib.brotliDecompressSync(data)) })).toThrow(/larger than the file declares/);
  });

  it('refuses a WOFF2 file that declares more table data than the limit, without decompressing', () => {
    const bounded = spied();
    const file = woff2Declaring(MAX_FONT_DECODED_BYTES + 1, new Uint8Array(zlib.brotliCompressSync(zeros)));
    expect(() => readFontTables(file, bounded)).toThrow(/decompresses to more than 40 MB/);
    expect(bounded.brotliDecompress).not.toHaveBeenCalled();
  });

  it('stops a WOFF table that inflates past its declared size', () => {
    const file = woffDeclaring(54_000, new Uint8Array(zlib.deflateSync(zeros)));
    const bounded = spied();
    expect(() => readFontTables(file, bounded)).toThrow(/larger than the file declares/);
    expect(bounded.inflate.mock.calls[0]![1]).toBe(54_000);
    expect(() => readFontTables(file, { inflate: data => new Uint8Array(zlib.inflateSync(data)) })).toThrow(FontFileError);
  });

  it('refuses a WOFF file whose tables declare more than the limit, without inflating', () => {
    const bounded = spied();
    expect(() => readFontTables(woffDeclaring(MAX_FONT_DECODED_BYTES + 1, new Uint8Array(zlib.deflateSync(zeros))), bounded)).toThrow(/decompresses to more than 40 MB/);
    expect(bounded.inflate).not.toHaveBeenCalled();
  });
});

describe('encodeWoff2', () => {
  it('stores every table unchanged under the null transform', () => {
    const sfnt = testFont();
    const encoded = encodeWoff2(sfnt, brotli);
    expect(fontFileFormat(encoded)).toBe('woff2');
    expect(encoded.byteLength % 4).toBe(0);
    expect(new DataView(encoded.buffer).getUint32(8)).toBe(encoded.byteLength);
    const original = readFontTables(sfnt).tables, decoded = readFontTables(encoded, codecs).tables;
    expect([...decoded.keys()].sort()).toEqual([...original.keys()].sort());
    for (const [tag, data] of original) expect(Buffer.from(decoded.get(tag)!).equals(Buffer.from(data)), tag).toBe(true);
    // glyf and loca use transform version 3 (null).
    const flags = [...encoded.subarray(48, 48 + 40)];
    expect(flags).toContain((3 << 6) | 10);
    expect(flags).toContain((3 << 6) | 11);
  });

  it('converts WOFF and leaves WOFF2 as it is', () => {
    const sfnt = testFont();
    const fromWoff = encodeWoff2(woff(sfnt), brotli, codecs);
    expect(readFontFile(fromWoff, codecs).family).toBe('Test Sans');
    const woff2 = encodeWoff2(sfnt, brotli);
    expect(encodeWoff2(woff2, brotli)).toBe(woff2);
  });
});

const u16 = (...values: number[]) => values.flatMap(value => [(value >> 8) & 0xff, value & 0xff]);
const u32 = (...values: number[]) => values.flatMap(value => [(value >>> 24) & 0xff, (value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff]);

/**
 * A WOFF2 file with the glyph and metrics transforms (spec sections 5.1 and
 * 5.4), written by hand: an empty glyph, a triangle with instructions and the
 * overlap bit, a glyph with a stored box whose points use the other
 * coordinate encodings, and a composite with instructions.
 */
function transformedWoff2(): Uint8Array {
  const streams = [
    u16(0, 1, 1, 0xffff), // contours per glyph; -1 is a composite
    [3, 4], // points per contour
    [11, 11, 90 | 0x80, 0, 37, 123 | 0x80, 124], // one flag per point; the high bit is off-curve
    [100, 200, 99, 43, 2, 5, 0x35, 0x3e, 0x87, 0xd0, 0x0b, 0xb8, 0x0f, 0xa0, 0, 3], // coordinates, then each glyph's instruction length
    u16(0x0103, 1, 10, 0xffec), // component of glyph 1 at (10, -20), with instructions
    [0x30, 0, 0, 0, ...u16(-2000 & 0xffff, -2100 & 0xffff, 1100, 2000), ...u16(110, -20 & 0xffff, 310, 280)], // which glyphs store a box, then the boxes
    [0xb0, 0x01, 1, 2, 3], // instructions
  ];
  const glyf = [...u16(0, 1, 4, 0), ...u32(...streams.map(stream => stream.length)), ...streams.flat(), 0x40 /* overlap: glyph 1 */];
  // Two advance widths; the first two left side bearings are left out (they equal xMin), the last two are stored.
  const hmtx = [0x01, ...u16(500, 600, 7, -8 & 0xffff)];
  const tables: Array<[index: number, transform: number, data: number[]]> = [
    [1, 0, [...table(54, v => { v.setUint32(0, 0x00010000); v.setUint16(18, 1000); v.setInt16(50, 1); })]],
    [2, 0, [...table(36, v => v.setUint16(34, 2))]],
    [4, 0, [...table(6, v => { v.setUint32(0, 0x00005000); v.setUint16(4, 4); })]],
    [10, 0, glyf], [11, 0, []], [3, 1, hmtx],
  ];
  // Each entry: the tag and transform, the original length and, for a transformed table, its length in the stream.
  const directory = tables.flatMap(([index, transform, data]) => [index | (transform << 6), index === 10 ? 80 : index === 11 ? 10 : data.length, ...(index === 10 || index === 11 || transform ? [data.length] : [])]);
  const compressed = brotli(Uint8Array.from(tables.flatMap(([, , data]) => data)));
  const out = new Uint8Array(48 + directory.length + compressed.byteLength);
  const v = new DataView(out.buffer);
  v.setUint32(0, 0x774f4632); v.setUint32(4, 0x00010000); v.setUint32(8, out.byteLength); v.setUint16(12, tables.length); v.setUint32(20, compressed.byteLength);
  out.set(directory, 48); out.set(compressed, 48 + directory.length);
  return out;
}

describe('decodeWoff2', () => {
  const bytesOf = (data: Uint8Array | undefined) => [...data ?? []];
  const fileChecksum = (file: Uint8Array) => { const v = new DataView(file.buffer, file.byteOffset, file.byteLength); let sum = 0; for (let at = 0; at < file.byteLength; at += 4) sum = (sum + v.getUint32(at)) >>> 0; return sum; };

  it('rebuilds transformed glyphs, their index and the metrics', () => {
    const sfnt = decodeWoff2(transformedWoff2(), codecs);
    const { flavor, tables } = readFontTables(sfnt);
    expect(flavor).toBe(0x00010000);
    expect([...tables.keys()]).toEqual(['glyf', 'head', 'hhea', 'hmtx', 'loca', 'maxp']);
    const triangle = [...u16(1, 100, 0, 300, 300, 2, 2), 0xb0, 0x01, 0x73, 0x33, 0x02, 100, 200, 100, ...u16(300)];
    const boxed = [...u16(1, -2000 & 0xffff, -2100 & 0xffff, 1100, 2000, 3, 0), 0x15, 0x17, 0x00, 0x01, 20, ...u16(1000, -3000 & 0xffff), 5, 6, ...u16(2000, -4000 & 0xffff), 0, 0, 0];
    const composite = [...u16(0xffff, 110, -20 & 0xffff, 310, 280, 0x0103, 1, 10, 0xffec, 3), 1, 2, 3, 0];
    expect(bytesOf(tables.get('glyf'))).toEqual([...triangle, ...boxed, ...composite]);
    // Short offsets, in the format the WOFF2 file names; head follows it.
    expect(bytesOf(tables.get('loca'))).toEqual(u16(0, 0, 12, 28, 40));
    expect(new DataView(sfnt.buffer).getInt16(readFontTables(sfnt).tables.get('head')!.byteOffset + 50)).toBe(0);
    expect(bytesOf(tables.get('hmtx'))).toEqual(u16(500, 0, 600, 100, 7, -8 & 0xffff));
    expect(fileChecksum(sfnt)).toBe(0xb1b0afba);
  });

  it('decodes a real webfont to the outlines its WOFF2 file holds', () => {
    const woff2 = new Uint8Array(readFileSync(fileURLToPath(new URL('../../../docs-site/public/brand/fonts/fraunces-latin-normal.woff2', import.meta.url))));
    const sfnt = decodeWoff2(woff2, codecs);
    expect(fontFileFormat(sfnt)).toBe('ttf');
    expect(fileChecksum(sfnt)).toBe(0xb1b0afba);
    expect(readFontFile(sfnt, codecs)).toEqual({ ...readFontFile(woff2, codecs), format: 'ttf' });
    const tables = readFontTables(sfnt).tables, stored = readFontTables(woff2, codecs).tables;
    for (const [tag, data] of stored) if (tag !== 'head') expect(Buffer.from(tables.get(tag)!).equals(Buffer.from(data)), tag).toBe(true);
    const glyf = tables.get('glyf')!, loca = tables.get('loca')!;
    const glyphs = new DataView(tables.get('maxp')!.buffer, tables.get('maxp')!.byteOffset).getUint16(4);
    const long = new DataView(tables.get('head')!.buffer, tables.get('head')!.byteOffset).getInt16(50) === 1;
    expect(loca.byteLength).toBe((glyphs + 1) * (long ? 4 : 2));
    const last = new DataView(loca.buffer, loca.byteOffset, loca.byteLength);
    expect(long ? last.getUint32(glyphs * 4) : last.getUint16(glyphs * 2) * 2).toBe(glyf.byteLength);
    // The rebuilt glyph table. This value was checked once against fontkit
    // 3.1.1's own WOFF2 decoder: the outline, box and advance of all 245
    // glyphs were the same.
    expect(crypto.createHash('sha256').update(glyf).digest('hex')).toBe('c3ed5d4656f51831172f687a11ef700f5063d6f90fedc2a23b227822a790a014');
    // Encoded again it is the same font.
    expect(readFontFile(encodeWoff2(sfnt, brotli), codecs)).toEqual(readFontFile(woff2, codecs));
  });

  it('refuses damaged glyph data and other containers', () => {
    const file = transformedWoff2();
    expect(() => decodeWoff2(testFont(), codecs)).toThrow(/not a WOFF2/);
    expect(() => decodeWoff2(file)).toThrow(/WOFF2 decompression/);
    // The same file with its contour counts overwritten: composites without the box they must store.
    const cut = (codecs.brotliDecompress(file.subarray(48 + 15)) as Uint8Array).slice();
    cut.fill(0xff, 96 + 36, 96 + 36 + 8);
    const damaged = new Uint8Array([...file.subarray(0, 48 + 15), ...brotli(cut)]);
    new DataView(damaged.buffer).setUint32(20, damaged.byteLength - 63);
    expect(() => decodeWoff2(damaged, codecs)).toThrow(FontFileError);
  });
});

describe('fallbackOverrides', () => {
  it('matches Arial to itself', () => {
    expect(fallbackOverrides({ units_per_em: 2048, ascent: 1854, descent: -434, line_gap: 67, x_width_avg: 905 })).toEqual({
      local: ['Arial', 'ArialMT'], size_adjust: 100, ascent: 90.53, descent: 21.19, line_gap: 3.27,
    });
  });

  it('scales the vertical metrics by size-adjust', () => {
    const overrides = fallbackOverrides({ units_per_em: 1000, ascent: 900, descent: -250, line_gap: 0, x_width_avg: 486 }, 'serif');
    expect(overrides.local).toEqual(['Times New Roman', 'TimesNewRomanPSMT']);
    expect(overrides.size_adjust).toBeCloseTo(121.38, 1);
    expect(overrides.ascent).toBeCloseTo(90 / 1.2138, 1);
  });
});
