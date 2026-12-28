import crypto from 'node:crypto';
import {
  cssFontFaces, decodeWoff2, encodeWoff2, fontWeightAxis, instantiateHarfbuzz, keptWeightRange, limitFontWeightRange, readFontFile,
} from '@typeroll/shared';
// A compiled module in the Worker (Workers cannot compile WebAssembly at run
// time; the Cloudflare Vite plugin ships the file with the script), and
// compiled from the same file in tests (vitest.config.ts).
import harfbuzzModule from 'harfbuzzjs/dist/harfbuzz-subset.wasm';
import type { FrozenThemeFonts } from '../extensions/theme-fonts';
import { brotliCompress, FONT_CODECS } from './codecs';
import { fontFileName } from './font-delivery';

const DIRECTORY = '/_typeroll/fonts/';
/** A smaller file replaces the copied one only when it saves at least this share of its bytes. */
const MIN_SAVING = 0.05;

class Skipped extends Error {}

/**
 * The weight range each copied file must keep: every weight its @font-face
 * rules declare. Only Google's basic Latin WOFF2 files are listed, upright
 * and italic: those are the files pages preload, and the other subsets load
 * only on pages with their characters.
 */
function declaredWeightRanges(css: string): Map<string, [number, number]> {
  const ranges = new Map<string, [number, number]>();
  const other = new Set<string>();
  for (const face of cssFontFaces(css)) {
    if (!face.url.startsWith(DIRECTORY)) continue;
    const name = face.url.slice(DIRECTORY.length);
    if (!face.latin || !name.endsWith('.woff2')) { other.add(name); continue; }
    const range = ranges.get(name);
    ranges.set(name, range ? [Math.min(range[0], face.weight[0]), Math.max(range[1], face.weight[1])] : face.weight);
  }
  for (const name of other) ranges.delete(name);
  return ranges;
}

/** The file with its weight axis limited to `range`, or null when it already has no other weights. */
function limitedFile(original: Uint8Array, range: [number, number]): Uint8Array | null {
  const info = readFontFile(original, FONT_CODECS);
  if (info.outlines !== 'truetype') throw new Skipped('unsupported_outlines');
  const sfnt = decodeWoff2(original, FONT_CODECS);
  const axis = fontWeightAxis(sfnt);
  if (!axis) throw new Skipped('no_weight_axis');
  if (!keptWeightRange(axis, range)) return null;
  // A fresh instance per file: the result never depends on what ran before, and its memory goes with it.
  const limited = limitFontWeightRange(sfnt, range, instantiateHarfbuzz(harfbuzzModule));
  if (!limited) throw new Skipped('not_limited');
  const smaller = encodeWoff2(limited, brotliCompress, FONT_CODECS);
  if (smaller.byteLength > original.byteLength * (1 - MIN_SAVING)) throw new Skipped('not_smaller');
  // The fallback font is matched to these numbers; a file that reads differently is not the same font to a page.
  if (JSON.stringify(readFontFile(smaller, FONT_CODECS).metrics) !== JSON.stringify(info.metrics)) throw new Skipped('metrics_changed');
  return smaller;
}

/**
 * Reduce copied variable Google files to the weights the site's stylesheet
 * declares. Google serves a variable family's whole weight axis whatever
 * range is asked for, and a browser never draws a weight outside the declared
 * `font-weight` range, so the rest of the axis is only download size.
 *
 * A replaced file gets a new name and hash like any copied file, and the same
 * copied set always gives the same result, so an unchanged site keeps its
 * files from one publication to the next. Never fails: a file that cannot be
 * reduced stays as copied.
 */
export function shrinkVariableFonts(fonts: FrozenThemeFonts): FrozenThemeFonts {
  const ranges = declaredWeightRanges(fonts.css);
  const files = new Map(fonts.files.map(file => [file.name, file]));
  let css = fonts.css;
  for (const file of fonts.files) {
    const range = ranges.get(file.name);
    if (!range || range[0] >= range[1]) continue;
    try {
      const smaller = limitedFile(new Uint8Array(Buffer.from(file.data, 'base64')), range);
      if (!smaller) continue;
      const name = fontFileName(smaller);
      files.delete(file.name);
      files.set(name, { name, sha256: crypto.createHash('sha256').update(smaller).digest('hex'), data: Buffer.from(smaller).toString('base64') });
      css = css.split(`${DIRECTORY}${file.name}`).join(`${DIRECTORY}${name}`);
    } catch (error) {
      console.warn(JSON.stringify({
        event: 'font_shrink_skipped', file: file.name, weights: range,
        ...(error instanceof Skipped ? { reason: error.message } : { reason: 'error', error: error instanceof Error ? error.message : 'unknown' }),
      }));
    }
  }
  return { css_url: fonts.css_url, css, files: [...files.values()].sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0) };
}
