// HEIC pictures (the iPhone and iPad camera's default) as JPEG before upload.
//
// Most browsers cannot show HEIC and the build engine cannot make web
// versions of it (image-content.ts), but Safari on iPhone, iPad and Mac can
// decode it. So a picture chosen for upload whose bytes are HEIC/HEIF is
// decoded in the browser, drawn to a canvas the right way up (EXIF
// orientation) and uploaded as a JPEG under the same base name with .jpg.
// The person is told ("Converted from HEIC to JPEG."). Where the browser
// cannot decode it (Chrome, Firefox), the original file is uploaded as before,
// with the HEIC warning.
//
// Drawing to a canvas also leaves out the photo's metadata (location, camera).
// Browser-safe: no Node or framework imports.

import { IMAGE_HEADER_BYTES, sniffImageFormat } from './image-content';

/** What the person is told when a picture was converted. */
export const HEIC_CONVERTED_NOTE = 'Converted from HEIC to JPEG.';
/** JPEG quality of a converted picture. */
export const HEIC_JPEG_QUALITY = 0.9;
/**
 * Safari on iPhone and iPad refuses canvases above 16,777,216 pixels
 * (4096 × 4096). A 12 MP photo fits at full size; a larger one (48 MP) is
 * scaled down to fit, which is still far above what a web page shows.
 */
export const MAX_CANVAS_PIXELS = 16_777_216;
/** A decode that never answers must not hold up the upload. */
const DECODE_TIMEOUT_MS = 20_000;

/** A decoded picture, already the right way up. */
export interface DecodedPicture {
  width: number;
  height: number;
  draw(context: CanvasRenderingContext2D, width: number, height: number): void;
  close(): void;
}

/** What the conversion needs from the browser; tests pass stubs. */
export interface HeicConversionDeps {
  readHeader(file: Blob): Promise<Uint8Array>;
  /** The decoded picture, or null when this browser cannot decode the file. */
  decode(file: Blob): Promise<DecodedPicture | null>;
  /** A JPEG of the picture at the given size, or null when the canvas refused. */
  encode(picture: DecodedPicture, width: number, height: number, quality: number): Promise<Blob | null>;
}

export interface UploadPreparation {
  /** The file to upload: the JPEG when converted, otherwise the chosen file unchanged. */
  file: File;
  converted: boolean;
  /** What to tell the person, when there is something to tell. */
  note?: string;
}

/** The chosen name with .jpg instead of its own extension. */
export function jpegFilename(name: string): string {
  const base = name.replace(/\.[a-z0-9]{1,5}$/i, '').trim() || 'image';
  return `${base}.jpg`;
}

/** The canvas size for a picture: its own, or scaled down to fit MAX_CANVAS_PIXELS. */
export function canvasSize(width: number, height: number, maxPixels = MAX_CANVAS_PIXELS): { width: number; height: number } {
  if (width * height <= maxPixels) return { width, height };
  const scale = Math.sqrt(maxPixels / (width * height));
  return { width: Math.max(1, Math.floor(width * scale)), height: Math.max(1, Math.floor(height * scale)) };
}

const timeout = <T>(promise: Promise<T>, ms: number): Promise<T> => new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error('timeout')), ms);
  promise.then(value => { clearTimeout(timer); resolve(value); }, error => { clearTimeout(timer); reject(error); });
});

async function decodeInBrowser(file: Blob): Promise<DecodedPicture | null> {
  if (typeof createImageBitmap === 'function') {
    try {
      // from-image: turned the way the camera's EXIF orientation says. A browser that does not know the option throws, and the <img> below does the same.
      const bitmap = await timeout(createImageBitmap(file, { imageOrientation: 'from-image' }), DECODE_TIMEOUT_MS);
      return { width: bitmap.width, height: bitmap.height, draw: (context, width, height) => context.drawImage(bitmap, 0, 0, width, height), close: () => bitmap.close() };
    } catch { /* Not decodable as a bitmap here; try an image element. */ }
  }
  if (typeof document === 'undefined' || typeof Image === 'undefined' || typeof URL.createObjectURL !== 'function') return null;
  const url = URL.createObjectURL(file);
  try {
    // An <img> is drawn the way EXIF orientation says (CSS image-orientation: from-image is the default).
    const image = new Image();
    await timeout(new Promise<void>((resolve, reject) => { image.onload = () => resolve(); image.onerror = () => reject(new Error('decode')); image.src = url; }), DECODE_TIMEOUT_MS);
    if (!image.naturalWidth || !image.naturalHeight) { URL.revokeObjectURL(url); return null; }
    return { width: image.naturalWidth, height: image.naturalHeight, draw: (context, width, height) => context.drawImage(image, 0, 0, width, height), close: () => URL.revokeObjectURL(url) };
  } catch {
    URL.revokeObjectURL(url);
    return null;
  }
}

async function encodeInBrowser(picture: DecodedPicture, width: number, height: number, quality: number): Promise<Blob | null> {
  const canvas = document.createElement('canvas');
  canvas.width = width; canvas.height = height;
  const context = canvas.getContext('2d');
  if (!context) return null;
  // JPEG has no transparency: a transparent area becomes white, not black.
  context.fillStyle = '#fff';
  context.fillRect(0, 0, width, height);
  picture.draw(context, width, height);
  const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/jpeg', quality));
  // Safari keeps canvas memory until the size is reset.
  canvas.width = 0; canvas.height = 0;
  return blob;
}

export const browserHeicDeps: HeicConversionDeps = {
  readHeader: async file => new Uint8Array(await file.slice(0, IMAGE_HEADER_BYTES).arrayBuffer()),
  decode: decodeInBrowser,
  encode: encodeInBrowser,
};

/**
 * The file to upload for a chosen file: a JPEG when its bytes are HEIC/HEIF
 * and this browser can decode them, otherwise the file itself. Never throws:
 * any failure keeps the chosen file, which uploads with the HEIC warning.
 * `onConverting` is called once the file is known to be HEIC, before the
 * decode, so a screen can say what it is waiting for.
 */
export async function prepareImageUpload(file: File, deps: HeicConversionDeps = browserHeicDeps, onConverting?: () => void): Promise<UploadPreparation> {
  const unchanged: UploadPreparation = { file, converted: false };
  let header: Uint8Array;
  try { header = await deps.readHeader(file); } catch { return unchanged; }
  if (sniffImageFormat(header) !== 'heic') return unchanged;
  onConverting?.();
  return oneConversionAtATime(async () => {
    let picture: DecodedPicture | null = null;
    try { picture = await deps.decode(file); } catch { picture = null; }
    if (!picture) return unchanged;
    try {
      if (!(picture.width > 0) || !(picture.height > 0)) return unchanged;
      const size = canvasSize(picture.width, picture.height);
      const blob = await deps.encode(picture, size.width, size.height, HEIC_JPEG_QUALITY);
      if (!blob || !blob.size) return unchanged;
      return {
        file: new File([blob], jpegFilename(file.name), { type: 'image/jpeg', lastModified: file.lastModified }),
        converted: true, note: HEIC_CONVERTED_NOTE,
      };
    } catch {
      return unchanged;
    } finally {
      picture.close();
    }
  });
}

// A full-resolution decode of a 48 MP photo holds about 190 MB, so uploads that
// run side by side convert their HEIC photos one at a time; several at once
// can make iOS end the tab and the uploads with it.
let conversionQueue: Promise<unknown> = Promise.resolve();
function oneConversionAtATime<T>(task: () => Promise<T>): Promise<T> {
  const run = conversionQueue.then(task, task);
  conversionQueue = run.catch(() => undefined);
  return run;
}
