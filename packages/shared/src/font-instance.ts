/**
 * Limits a variable font's weight axis with HarfBuzz's subsetter, so a
 * self-hosted file carries only the weights its site uses.
 *
 * HarfBuzz is passed in as WebAssembly (`harfbuzz-subset.wasm` of the
 * `harfbuzzjs` package, which needs no imports), so this module stays free of
 * loaders: a Worker imports the file as a compiled module, Node compiles it
 * from disk.
 */
import { readFontTables } from './font-file.js';

/** The exports of `harfbuzz-subset.wasm` used here (hb-blob.h, hb-face.h, hb-subset.h). */
interface HarfbuzzSubset {
  memory: WebAssembly.Memory;
  malloc(size: number): number;
  free(pointer: number): void;
  hb_blob_create(data: number, length: number, mode: number, userData: number, destroy: number): number;
  hb_blob_destroy(blob: number): void;
  hb_blob_get_length(blob: number): number;
  hb_blob_get_data(blob: number, length: number): number;
  hb_face_create(blob: number, index: number): number;
  hb_face_destroy(face: number): void;
  hb_face_reference_blob(face: number): number;
  hb_subset_input_create_or_fail(): number;
  hb_subset_input_destroy(input: number): void;
  hb_subset_input_keep_everything(input: number): void;
  hb_subset_input_set_axis_range(input: number, face: number, tag: number, min: number, max: number, defaultValue: number): number;
  hb_subset_or_fail(face: number, input: number): number;
}

const WGHT = 0x77676874;
const HB_MEMORY_MODE_READONLY = 1;

/** The weight axis of a TrueType/OpenType file as [min, default, max], or null when it has none. */
export function fontWeightAxis(sfnt: Uint8Array): [min: number, def: number, max: number] | null {
  const fvar = readFontTables(sfnt).tables.get('fvar');
  if (!fvar || fvar.byteLength < 16) return null;
  const view = new DataView(fvar.buffer, fvar.byteOffset, fvar.byteLength);
  const axes = view.getUint16(4), count = view.getUint16(8), size = view.getUint16(10);
  for (let i = 0; i < count; i++) {
    const at = axes + i * size;
    if (at + 16 > fvar.byteLength) break;
    if (view.getUint32(at) === WGHT) return [view.getInt32(at + 4) / 65536, view.getInt32(at + 8) / 65536, view.getInt32(at + 12) / 65536];
  }
  return null;
}

/**
 * The part of a weight axis a font limited to `range` keeps, or null when
 * that is the whole axis. The font's default weight always stays: its metrics
 * describe that weight, so a range that leaves it out is widened to it.
 */
export function keptWeightRange(axis: readonly [min: number, def: number, max: number], range: readonly [number, number]): [number, number] | null {
  const min = Math.max(axis[0], Math.min(range[0], axis[1])), max = Math.min(axis[2], Math.max(range[1], axis[1]));
  return min <= axis[0] && max >= axis[2] ? null : [min, max];
}

/** A fresh HarfBuzz from the compiled `harfbuzz-subset.wasm`. */
export function instantiateHarfbuzz(module: WebAssembly.Module): WebAssembly.Instance {
  const instance = new WebAssembly.Instance(module, {});
  // The module is built as a library: its static constructors run here, once, before any other call.
  (instance.exports._initialize as (() => void) | undefined)?.();
  return instance;
}

/**
 * Limit the weight axis of a variable TrueType/OpenType file to `range`
 * (`keptWeightRange`), keeping every glyph, character, layout feature and
 * name. The default weight stays the default, so the font's metrics are
 * unchanged and every remaining weight draws as before.
 *
 * Returns null when there is nothing to do or it cannot be done: no weight
 * axis, a range that already covers the axis, or a font HarfBuzz refuses.
 */
export function limitFontWeightRange(sfnt: Uint8Array, range: readonly [number, number], hb: WebAssembly.Instance): Uint8Array | null {
  let axis: ReturnType<typeof fontWeightAxis>;
  try { axis = fontWeightAxis(sfnt); } catch { return null; }
  const kept = axis && keptWeightRange(axis, range);
  if (!axis || !kept) return null;
  const [min, max] = kept, axisDefault = axis[1];

  const x = hb.exports as unknown as HarfbuzzSubset;
  const data = x.malloc(sfnt.byteLength);
  if (!data) return null;
  let blob = 0, face = 0, input = 0, subset = 0, result = 0;
  try {
    new Uint8Array(x.memory.buffer).set(sfnt, data);
    blob = x.hb_blob_create(data, sfnt.byteLength, HB_MEMORY_MODE_READONLY, 0, 0);
    face = x.hb_face_create(blob, 0);
    input = x.hb_subset_input_create_or_fail();
    if (!input) return null;
    x.hb_subset_input_keep_everything(input);
    if (!x.hb_subset_input_set_axis_range(input, face, WGHT, min, max, axisDefault)) return null;
    subset = x.hb_subset_or_fail(face, input);
    if (!subset) return null;
    result = x.hb_face_reference_blob(subset);
    const length = x.hb_blob_get_length(result);
    if (!length) return null;
    // Read the memory again: it may have grown, which replaces the buffer.
    const start = x.hb_blob_get_data(result, 0);
    return new Uint8Array(x.memory.buffer).slice(start, start + length);
  } catch {
    // A trap inside HarfBuzz (out of memory, a font it cannot parse) is a refusal like any other.
    return null;
  } finally {
    if (result) x.hb_blob_destroy(result);
    if (subset) x.hb_face_destroy(subset);
    if (input) x.hb_subset_input_destroy(input);
    if (face) x.hb_face_destroy(face);
    if (blob) x.hb_blob_destroy(blob);
    x.free(data);
  }
}
