// What an uploaded picture really is, read from its first bytes.
//
// A file's name and the type the browser sends for it say nothing about its
// content: a text file renamed broken.jpg arrives as image/jpeg. Finalizing an
// upload therefore refuses a picture whose first bytes are not image data, and
// one whose file is damaged or cut off (image-integrity.ts), before anything
// uses it (lib/publishing/media-storage.ts, lib/media-finalize.ts). The library
// and the picker run the same checks on the chosen file before sending it.
//
// HEIC (the iPhone camera's default) is image data, but only Safari shows it
// and the build engine's image library cannot decode it, so no web versions
// are prepared. It is accepted with a warning wherever it is uploaded, shown
// or published (heicWarning, publicationHeicWarnings).
//
// Browser-safe: no Node or framework imports.

import { CHECKED_FORMATS, damageText, imageDamage, type DamageReason } from './image-integrity';

/** How many leading bytes tell the format. */
export const IMAGE_HEADER_BYTES = 64;

export type ImageFormat = 'jpeg' | 'png' | 'gif' | 'webp' | 'avif' | 'heic' | 'bmp' | 'tiff' | 'ico' | 'jxl';

const ascii = (bytes: Uint8Array, start: number, length: number) => String.fromCharCode(...bytes.subarray(start, start + length));
const startsWith = (bytes: Uint8Array, signature: number[], offset = 0) => bytes.length >= offset + signature.length && signature.every((value, index) => bytes[offset + index] === value);

const AVIF_BRANDS = new Set(['avif', 'avis']);
const HEIC_BRANDS = new Set(['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'hevm', 'hevs', 'mif1', 'msf1', 'mif2']);

/** The image format the leading bytes belong to, or null when they are not a picture this library knows. */
export function sniffImageFormat(bytes: Uint8Array): ImageFormat | null {
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return 'jpeg';
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'png';
  if (bytes.length >= 6 && /^GIF8[79]a$/.test(ascii(bytes, 0, 6))) return 'gif';
  if (bytes.length >= 12 && ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 4) === 'WEBP') return 'webp';
  if (startsWith(bytes, [0xff, 0x0a]) || startsWith(bytes, [0, 0, 0, 0x0c, 0x4a, 0x58, 0x4c, 0x20, 0x0d, 0x0a, 0x87, 0x0a])) return 'jxl';
  if (bytes.length >= 16 && ascii(bytes, 4, 4) === 'ftyp') {
    // ISO media file: the major brand and the compatible brands that fit in the header.
    const size = ((bytes[0]! << 24) >>> 0) + (bytes[1]! << 16) + (bytes[2]! << 8) + bytes[3]!;
    const end = Math.min(size >= 16 ? size : bytes.length, bytes.length);
    const brands = [ascii(bytes, 8, 4)];
    for (let offset = 16; offset + 4 <= end; offset += 4) brands.push(ascii(bytes, offset, 4));
    if (brands.some(brand => AVIF_BRANDS.has(brand))) return 'avif';
    if (brands.some(brand => HEIC_BRANDS.has(brand))) return 'heic';
    return null;
  }
  if (bytes.length >= 4 && ['II*\0', 'MM\0*', 'II+\0', 'MM\0+'].includes(ascii(bytes, 0, 4))) return 'tiff';
  if (startsWith(bytes, [0, 0, 1, 0]) || startsWith(bytes, [0, 0, 2, 0])) return 'ico';
  if (bytes.length >= 14 && ascii(bytes, 0, 2) === 'BM') return 'bmp';
  return null;
}

const essence = (type: string | null | undefined) => (type ?? '').split(';')[0]!.trim().toLowerCase();

/** HEIC and HEIF: pictures most browsers cannot show. */
export const HEIC_MEDIA_TYPES: ReadonlySet<string> = new Set(['image/heic', 'image/heif', 'image/heic-sequence', 'image/heif-sequence']);

/** True for a HEIC/HEIF picture, by its type or its name. */
export function isHeicMedia(media: { mime_type?: string | null; filename?: string | null; type?: string | null; name?: string | null }): boolean {
  return HEIC_MEDIA_TYPES.has(essence(media.mime_type ?? media.type)) || /\.hei[cf]$/i.test(media.filename ?? media.name ?? '');
}

/** Why a HEIC picture is a problem, and what to do instead. */
export const HEIC_WARNING = 'HEIC pictures don’t show in most browsers: visitors using Chrome, Firefox or an Android phone see a broken image, and Typeroll cannot make smaller web versions of them. Export the picture as JPEG and upload that instead. On a Mac, open it in Preview and choose File → Export → JPEG; on an iPhone, Settings → Camera → Formats → Most Compatible saves new photos as JPEG.';

/** The warning for a HEIC file, or null for any other file. */
export function heicWarning(media: Parameters<typeof isHeicMedia>[0]): string | null {
  return isHeicMedia(media) ? HEIC_WARNING : null;
}

/** Pictures whose content is checked: every image type except the SVG/XML family, which is sanitized instead. */
export function checksImageContent(type: string | null | undefined): boolean {
  const value = essence(type);
  return value.startsWith('image/') && !value.endsWith('+xml') && value !== 'image/svg';
}

export interface ImageContentProblem { code: 'media_not_an_image' | 'media_heic_renamed' | 'media_damaged'; message: string }

/**
 * Whether the leading bytes of a file uploaded as `type` are a picture. Null
 * when they are, or when the type is not a picture this checks. A picture in
 * another format than its type (a PNG named .jpg) passes: browsers show it.
 * A HEIC picture renamed to another picture type does not: it would bypass
 * the HEIC warnings and still not show in most browsers.
 */
export function imageContentProblem(type: string | null | undefined, filename: string, header: Uint8Array): ImageContentProblem | null {
  const declared = essence(type);
  if (!checksImageContent(declared)) return null;
  const name = filename || 'The file';
  const format = sniffImageFormat(header.subarray(0, IMAGE_HEADER_BYTES));
  if (!format) {
    return { code: 'media_not_an_image', message: `${name} is not a picture: its content is not image data, although its name or type says ${declared}. Browsers would show a broken image. Open the original in an image app, export it as JPEG or PNG and upload that file.` };
  }
  if (format === 'heic' && !HEIC_MEDIA_TYPES.has(declared)) {
    return { code: 'media_heic_renamed', message: `${name} is a HEIC picture with a ${declared} name or type. ${HEIC_WARNING}` };
  }
  return null;
}

/** What a person or an agent is told about a damaged picture. */
export const damagedMessage = (filename: string, reason: DamageReason): string =>
  `${filename || 'The file'} is damaged: ${damageText(reason)}. It was not saved. Open the original in an image app, export it as PNG or JPEG and upload that file. If the file was sent as text (base64), send the file itself instead, through an upload address or a public URL.`;

/** The largest picture that is read whole in the browser; the server refuses larger files. */
const MAX_PICTURE_BYTES = 25 * 1024 * 1024;

/** Whether a whole file uploaded as `type` is a picture that can be shown: its format, and that nothing is missing or changed in it. */
export function imageFileProblem(type: string | null | undefined, filename: string, bytes: Uint8Array): ImageContentProblem | null {
  const problem = imageContentProblem(type, filename, bytes);
  if (problem || !checksImageContent(type)) return problem;
  const damage = imageDamage(sniffImageFormat(bytes.subarray(0, IMAGE_HEADER_BYTES)), bytes);
  return damage ? { code: 'media_damaged', message: damagedMessage(filename, damage) } : null;
}

/** How much of a picture was looked at, for the answer of an upload. */
export interface PictureCheck { checked: 'whole_file' | 'first_and_last_bytes' | 'format'; not_checked?: string }
export const wholeFileCheck = (type: string | null | undefined, header: Uint8Array): PictureCheck | null => {
  if (!checksImageContent(type)) return null;
  const format = sniffImageFormat(header.subarray(0, IMAGE_HEADER_BYTES));
  return format && CHECKED_FORMATS.has(format) ? { checked: 'whole_file' }
    : { checked: 'format', not_checked: `Whether the ${(format ?? 'picture').toUpperCase()} file is complete: only PNG, JPEG, GIF and WebP files are checked for that.` };
};

/** The same check for a file chosen in the browser, before it is sent. */
export async function fileImageContentProblem(file: Blob & { name?: string }, type: string): Promise<ImageContentProblem | null> {
  if (!checksImageContent(type) || typeof file.slice !== 'function') return null;
  let bytes: Uint8Array;
  try { bytes = new Uint8Array(await file.slice(0, file.size > MAX_PICTURE_BYTES ? IMAGE_HEADER_BYTES : file.size).arrayBuffer()); }
  catch { return null; } // The server checks the stored file anyway.
  return file.size > MAX_PICTURE_BYTES ? imageContentProblem(type, file.name ?? '', bytes) : imageFileProblem(type, file.name ?? '', bytes);
}

/** Deploy warning for published HEIC pictures; empty when there are none. */
export function publicationHeicWarnings(media: ReadonlyArray<{ id: string; mime_type?: string | null; filename?: string | null }>): string[] {
  const heic = media.filter(item => isHeicMedia(item));
  if (!heic.length) return [];
  const names = heic.slice(0, 10).map(item => item.filename || item.id).join(', ');
  return [`${heic.length} HEIC picture${heic.length === 1 ? ' is' : 's are'} published (${names}${heic.length > 10 ? ', …' : ''}). Most browsers cannot show HEIC, so visitors using Chrome, Firefox or an Android phone see a broken image. Export ${heic.length === 1 ? 'it' : 'them'} as JPEG and upload the JPEG; then delete the HEIC file in Media and choose the JPEG to show instead, so the pages that use it change too.`];
}
