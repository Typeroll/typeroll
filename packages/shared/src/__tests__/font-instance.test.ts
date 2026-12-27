import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import { decodeWoff2, encodeWoff2, readFontFile, readFontTables } from '../font-file.js';
import { fontWeightAxis, instantiateHarfbuzz, keptWeightRange, limitFontWeightRange } from '../font-instance.js';

const codecs = { brotliDecompress: (data: Uint8Array, maxOutputLength?: number) => new Uint8Array(zlib.brotliDecompressSync(data, maxOutputLength ? { maxOutputLength } : {})) };
const brotli = (data: Uint8Array) => new Uint8Array(zlib.brotliCompressSync(data));
const harfbuzzModule = new WebAssembly.Module(readFileSync(createRequire(import.meta.url).resolve('harfbuzzjs/dist/harfbuzz-subset.wasm')));
const harfbuzz = () => instantiateHarfbuzz(harfbuzzModule);

// Inter (SIL OFL) as Google Fonts serves it: one variable file per subset, weights 100–900, default 400.
const inter = (file: string) => new Uint8Array(readFileSync(fileURLToPath(new URL(`../../../../node_modules/@fontsource-variable/inter/files/${file}`, import.meta.url))));
const sfnt = decodeWoff2(inter('inter-latin-wght-normal.woff2'), codecs);
const same = (a: Uint8Array | undefined, b: Uint8Array | undefined) => !!a && !!b && Buffer.from(a).equals(Buffer.from(b));

describe('keptWeightRange', () => {
  it('keeps the declared weights and always the default', () => {
    expect(keptWeightRange([100, 400, 900], [400, 700])).toEqual([400, 700]);
    expect(keptWeightRange([100, 400, 900], [700, 900])).toEqual([400, 900]);
    expect(keptWeightRange([100, 900, 900], [400, 700])).toEqual([400, 900]);
    expect(keptWeightRange([300, 400, 800], [100, 500])).toEqual([300, 500]);
  });

  it('is null when nothing would be left out', () => {
    expect(keptWeightRange([100, 400, 900], [100, 900])).toBeNull();
    expect(keptWeightRange([400, 400, 700], [300, 800])).toBeNull();
    expect(keptWeightRange([100, 100, 900], [400, 900])).toBeNull();
  });
});

describe('limitFontWeightRange', () => {
  it('limits the weight axis and leaves everything else as it was', () => {
    expect(fontWeightAxis(sfnt)).toEqual([100, 400, 900]);
    const limited = limitFontWeightRange(sfnt, [400, 700], harfbuzz())!;
    expect(fontWeightAxis(limited)).toEqual([400, 400, 700]);
    expect(limited.byteLength).toBeLessThan(sfnt.byteLength * 0.9);
    const before = readFontTables(sfnt).tables, after = readFontTables(limited).tables;
    expect([...after.keys()].sort()).toEqual([...before.keys()].sort());
    // The default weight is the same, so its metrics, character map, names and substitutions are byte for byte the same.
    for (const tag of ['hhea', 'hmtx', 'OS/2', 'cmap', 'maxp', 'name', 'post', 'GSUB']) expect(same(after.get(tag), before.get(tag)), tag).toBe(true);
    const { variable: _before, ...original } = readFontFile(sfnt);
    const { variable, ...rest } = readFontFile(limited);
    expect(rest).toEqual(original);
    expect(variable).toEqual({ axes: ['wght'], wght: [400, 700] });
    // As a webfont it is smaller than the file Google serves.
    expect(encodeWoff2(limited, brotli).byteLength).toBeLessThan(inter('inter-latin-wght-normal.woff2').byteLength * 0.95);
  });

  it('gives the same bytes every time', () => {
    const one = harfbuzz();
    const first = limitFontWeightRange(sfnt, [400, 700], one)!;
    // Also from an instance that has already worked on another font.
    limitFontWeightRange(decodeWoff2(inter('inter-latin-wght-italic.woff2'), codecs), [300, 500], one);
    expect(same(limitFontWeightRange(sfnt, [400, 700], one)!, first)).toBe(true);
    expect(same(limitFontWeightRange(sfnt, [400, 700], harfbuzz())!, first)).toBe(true);
  });

  it('keeps the default weight when the range leaves it out', () => {
    expect(fontWeightAxis(limitFontWeightRange(sfnt, [700, 900], harfbuzz())!)).toEqual([400, 400, 900]);
  });

  it('is null when the range covers the axis, the font has no weight axis or cannot be read', () => {
    expect(limitFontWeightRange(sfnt, [100, 900], harfbuzz())).toBeNull();
    expect(limitFontWeightRange(sfnt, [1, 1000], harfbuzz())).toBeNull();
    // A font without tables has no fvar.
    const empty = new Uint8Array(12);
    new DataView(empty.buffer).setUint32(0, 0x00010000);
    expect(fontWeightAxis(empty)).toBeNull();
    expect(limitFontWeightRange(empty, [400, 700], harfbuzz())).toBeNull();
    expect(limitFontWeightRange(sfnt.subarray(0, 2000), [400, 700], harfbuzz())).toBeNull();
    expect(limitFontWeightRange(new TextEncoder().encode('not a font at all'), [400, 700], harfbuzz())).toBeNull();
  });

  it('is null when HarfBuzz refuses the font', () => {
    // The weight axis is there, the variation data is not.
    const broken = sfnt.slice();
    const view = new DataView(broken.buffer);
    for (let record = 12; record < 12 + view.getUint16(4) * 16; record += 16) {
      const tag = String.fromCharCode(...broken.subarray(record, record + 4));
      if (tag === 'gvar' || tag === 'glyf' || tag === 'loca') broken.fill(0xff, view.getUint32(record + 8), view.getUint32(record + 8) + view.getUint32(record + 12));
    }
    expect(fontWeightAxis(broken)).toEqual([100, 400, 900]);
    expect(limitFontWeightRange(broken, [400, 700], harfbuzz())).toBeNull();
  });
});
