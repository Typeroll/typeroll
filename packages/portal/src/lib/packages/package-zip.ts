// Reading and writing Typeroll package files (`.typeroll`).
//
// A package is a zip with exactly these entries (see shared site-package.ts):
//   typeroll.json             the manifest
//   media/<sha256>.<ext>      media files
//   fonts/<sha256>.woff2      redistributable font files
//
// A package usually comes from someone else, so reading one treats it as
// hostile input. Before anything is parsed the zip size and the entry count
// its end-of-central-directory record declares are checked. Opening the zip
// reads only its directory: nothing is decompressed (no CRC-32 pass), because
// the manifest is parsed and validated and every other file is checked
// against its sha256 instead. Every entry name must be on the whitelist above;
// each entry is decompressed as a stream that stops at its own cap (the
// manifest, a media file, a font file) and at the package total, so a zip
// bomb is refused without being expanded. The manifest is then checked with
// sitePackageErrors, and every file's sha256 must equal its integrity entry,
// with no file missing and none extra. Nothing is written anywhere while
// reading.

import { createHash } from 'node:crypto';
import JSZip from 'jszip';
import {
  MAX_FONT_UPLOAD_BYTES, PACKAGE_LIMITS, SITE_PACKAGE_MANIFEST, sitePackageErrors,
  type SitePackage,
} from '@typeroll/shared';

export type PackageErrorCode =
  | 'package_invalid' | 'package_too_large' | 'package_unsafe' | 'package_integrity_failed'
  | 'package_selection_invalid' | 'package_conflict' | 'package_media_unavailable' | 'package_permission'
  | 'font_licence_required' | 'font_redistribution_unconfirmed' | 'package_source_unavailable'
  | 'package_download_expired' | 'package_import_partial' | 'package_options_invalid'
  // Placing blocks in a page (a collection insert, a paste).
  | 'page_not_found' | 'block_not_found' | 'collection_insert_invalid' | 'clipboard_paste_invalid' | 'clipboard_permission'
  | 'clipboard_invalid' | 'clipboard_too_large' | 'structure_locked'
  // A new site from a package or another site (new-site-source.ts, site-create.ts).
  | 'site_source_invalid' | 'site_source_not_found' | 'package_not_a_site' | 'package_signature_invalid' | 'site_create_failed';

/** A refused package or request, with an HTTP status and a stable code. */
export class PackageError extends Error {
  constructor(message: string, readonly status: number, readonly code: PackageErrorCode, readonly details?: Record<string, unknown>) {
    super(message);
    this.name = 'PackageError';
  }
}

export interface PackageFiles {
  manifest: SitePackage;
  /** Zip path (`media/…`, `fonts/…`) → bytes. The manifest is not in here. */
  files: Map<string, Uint8Array>;
}

const MEDIA_ENTRY = /^media\/[a-f0-9]{64}\.[a-z0-9]{2,5}$/;
const FONT_ENTRY = /^fonts\/[a-f0-9]{64}\.woff2$/;
const DIRECTORIES = new Set(['media/', 'fonts/']);

export const sha256Hex = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

function capFor(name: string): number {
  if (name === SITE_PACKAGE_MANIFEST) return PACKAGE_LIMITS.manifest_bytes;
  if (MEDIA_ENTRY.test(name)) return PACKAGE_LIMITS.media_bytes;
  if (FONT_ENTRY.test(name)) return MAX_FONT_UPLOAD_BYTES;
  return 0;
}

const unsafe = (name: string) => new PackageError(
  `The package contains "${name.slice(0, 120)}", which is not part of a Typeroll package. A package holds only ${SITE_PACKAGE_MANIFEST}, media/<sha256>.<ext> and fonts/<sha256>.woff2.`,
  400, 'package_unsafe',
);

/** Size the zip's central directory declares for an entry, when it is known. */
function declaredSize(entry: JSZip.JSZipObject): number | undefined {
  const size = (entry as unknown as { _data?: { uncompressedSize?: unknown } })._data?.uncompressedSize;
  return typeof size === 'number' && Number.isFinite(size) ? size : undefined;
}

/**
 * The entry count a zip's end-of-central-directory record declares, read
 * without opening the zip; undefined when there is no such record. A ZIP64
 * placeholder (0xffff) is returned as is.
 */
export function zipDeclaredEntryCount(bytes: Uint8Array): number | undefined {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // The record is 22 bytes plus a comment of at most 65535 bytes, at the end.
  for (let offset = bytes.byteLength - 22; offset >= Math.max(0, bytes.byteLength - 22 - 0xffff); offset--) {
    if (view.getUint32(offset, true) === 0x06054b50) return Math.max(view.getUint16(offset + 8, true), view.getUint16(offset + 10, true));
  }
  return undefined;
}

/**
 * Decompress one zip entry as a stream. `take` sees each chunk's size and
 * returns an error to stop reading at once; stream errors reject as they are.
 * With `expectedBytes` (the size the zip declares, already checked against
 * its cap) the output is allocated once and filled in place, so an entry is
 * never held twice; an entry of any other size is refused.
 */
export function inflateZipEntry(entry: JSZip.JSZipObject, take: (chunkBytes: number) => Error | undefined, expectedBytes?: number): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const chunks: Uint8Array[] = [];
    const preallocated = expectedBytes === undefined ? null : new Uint8Array(expectedBytes);
    let total = 0;
    let done = false;
    const stream = (entry as unknown as { internalStream(type: 'uint8array'): JSZip.JSZipStreamHelper<Uint8Array> }).internalStream('uint8array');
    const fail = (error: Error) => { if (!done) { done = true; stream.pause(); reject(error); } };
    stream
      .on('data', (chunk: Uint8Array) => {
        if (done) return;
        const refused = take(chunk.byteLength);
        if (refused) { fail(refused); return; }
        if (preallocated) {
          if (total + chunk.byteLength > preallocated.byteLength) { fail(new Error(`more data than the ${preallocated.byteLength} bytes its directory declares`)); return; }
          preallocated.set(chunk, total);
        } else chunks.push(chunk);
        total += chunk.byteLength;
      })
      .on('error', (error: Error) => fail(error))
      .on('end', () => {
        if (done) return;
        if (preallocated) {
          if (total !== preallocated.byteLength) { fail(new Error(`${total} bytes, not the ${preallocated.byteLength} bytes its directory declares`)); return; }
          done = true;
          resolve(preallocated);
          return;
        }
        done = true;
        const out = new Uint8Array(total);
        let offset = 0;
        for (const chunk of chunks) { out.set(chunk, offset); offset += chunk.byteLength; }
        resolve(out);
      });
    stream.resume();
  });
}

const megabytes = (bytes: number) => `${Math.round(bytes / 1024 / 1024)} MB`;
const tooLarge = (message: string) => new PackageError(message, 413, 'package_too_large');

/** The refusal of a package file over the size limit. */
export function packageFileTooLarge(bytes?: number): PackageError {
  return tooLarge(`${bytes === undefined ? 'The package' : `The package (${megabytes(bytes)})`} is larger than the ${megabytes(PACKAGE_LIMITS.zip_bytes)} a package file may have`);
}

const entryTooLarge = (name: string, cap: number) => tooLarge(`${name} is larger than the ${megabytes(cap)} allowed for ${name === SITE_PACKAGE_MANIFEST ? 'the manifest' : 'one file'} in a package`);
const unpackedTooLarge = () => tooLarge(`The package unpacks to more than the ${megabytes(PACKAGE_LIMITS.uncompressed_bytes)} allowed`);

interface Budget { left: number }

/** Decompress one entry, refusing as soon as it passes its cap or the package total. */
function readCapped(entry: JSZip.JSZipObject, cap: number, budget: Budget): Promise<Uint8Array> {
  let total = 0;
  return inflateZipEntry(entry, bytes => {
    total += bytes;
    budget.left -= bytes;
    if (total > cap) return entryTooLarge(entry.name, cap);
    if (budget.left < 0) return unpackedTooLarge();
    return undefined;
  }, declaredSize(entry)).catch((error: Error) => {
    throw error instanceof PackageError ? error : new PackageError(`${entry.name} could not be read: ${error.message}`, 400, 'package_invalid');
  });
}

/**
 * Read and verify a `.typeroll` file. Throws PackageError for anything that
 * is not a complete, intact package.
 */
export async function readSitePackageZip(bytes: Uint8Array): Promise<PackageFiles> {
  if (bytes.byteLength > PACKAGE_LIMITS.zip_bytes) throw packageFileTooLarge(bytes.byteLength);
  if (bytes.byteLength < 22) throw new PackageError('The file is not a Typeroll package (not a zip file)', 400, 'package_invalid');
  const count = zipDeclaredEntryCount(bytes);
  if (count !== undefined && count > PACKAGE_LIMITS.entries) throw new PackageError(`The package has ${count === 0xffff ? 'too many' : count} entries; at most ${PACKAGE_LIMITS.entries} are allowed`, 413, 'package_too_large');
  let zip: JSZip;
  // The directory only: entries are decompressed below, each with its cap.
  try { zip = await JSZip.loadAsync(bytes, { checkCRC32: false }); }
  catch (error) { throw new PackageError(`The file is not a Typeroll package: ${error instanceof Error ? error.message : 'unreadable zip'}`, 400, 'package_invalid'); }

  const entries = Object.values(zip.files);
  if (entries.length > PACKAGE_LIMITS.entries) throw new PackageError(`The package has ${entries.length} entries; at most ${PACKAGE_LIMITS.entries} are allowed`, 413, 'package_too_large');
  let declared = 0;
  for (const entry of entries) {
    if (entry.unsafeOriginalName && entry.unsafeOriginalName !== entry.name) throw unsafe(entry.unsafeOriginalName);
    if (entry.dir) { if (!DIRECTORIES.has(entry.name)) throw unsafe(entry.name); continue; }
    const cap = capFor(entry.name);
    if (!cap) throw unsafe(entry.name);
    const size = declaredSize(entry);
    if (size !== undefined) {
      if (size > cap) throw entryTooLarge(entry.name, cap);
      declared += size;
    }
  }
  if (declared > PACKAGE_LIMITS.uncompressed_bytes) throw unpackedTooLarge();

  const manifestEntry = zip.file(SITE_PACKAGE_MANIFEST);
  if (!manifestEntry) throw new PackageError(`The package has no ${SITE_PACKAGE_MANIFEST}`, 400, 'package_invalid');
  const budget: Budget = { left: PACKAGE_LIMITS.uncompressed_bytes };
  const manifestBytes = await readCapped(manifestEntry, PACKAGE_LIMITS.manifest_bytes, budget);
  let manifest: unknown;
  try { manifest = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(manifestBytes)); }
  catch { throw new PackageError(`${SITE_PACKAGE_MANIFEST} is not valid JSON`, 400, 'package_invalid'); }
  const errors = sitePackageErrors(manifest);
  if (errors.length) throw new PackageError(`The package manifest is not valid: ${errors[0]}${errors.length > 1 ? ` (and ${errors.length - 1} more)` : ''}`, 422, 'package_invalid', { errors: errors.slice(0, 50) });
  const pkg = manifest as SitePackage;

  const integrity = pkg.integrity.files;
  const files = new Map<string, Uint8Array>();
  for (const entry of entries) {
    if (entry.dir || entry.name === SITE_PACKAGE_MANIFEST) continue;
    const expected = integrity[entry.name];
    if (!expected) throw new PackageError(`${entry.name} is not listed in the package's integrity list`, 422, 'package_integrity_failed');
    const content = await readCapped(entry, capFor(entry.name), budget);
    if (sha256Hex(content) !== expected) throw new PackageError(`${entry.name} does not match its sha256; the package was changed or damaged`, 422, 'package_integrity_failed');
    files.set(entry.name, content);
  }
  const missing = Object.keys(integrity).filter(path => !files.has(path));
  if (missing.length) throw new PackageError(`The package is missing ${missing.length} file${missing.length === 1 ? '' : 's'} its integrity list names (${missing[0]})`, 422, 'package_integrity_failed', { missing: missing.slice(0, 50) });
  for (const media of pkg.media) {
    if (files.get(media.path)!.byteLength !== media.bytes) throw new PackageError(`media ${media.id}: the file has ${files.get(media.path)!.byteLength} bytes, the manifest says ${media.bytes}`, 422, 'package_integrity_failed');
  }
  for (const font of pkg.fonts ?? []) {
    if (files.get(font.path)!.byteLength !== font.bytes) throw new PackageError(`font ${font.family}: the file has ${files.get(font.path)!.byteLength} bytes, the manifest says ${font.bytes}`, 422, 'package_integrity_failed');
  }
  return { manifest: pkg, files };
}

/** The integrity list for a set of files. */
export function packageIntegrity(files: ReadonlyMap<string, Uint8Array>): SitePackage['integrity'] {
  return { algorithm: 'sha256', files: Object.fromEntries([...files].sort(([a], [b]) => a.localeCompare(b)).map(([path, content]) => [path, sha256Hex(content)])) };
}

/**
 * Write a package. The manifest's integrity list must describe `files`
 * exactly (packageIntegrity builds it), so a signature over the manifest
 * covers every file.
 */
export async function writeSitePackageZip(manifest: SitePackage, files: ReadonlyMap<string, Uint8Array>): Promise<Uint8Array> {
  const expected = packageIntegrity(files).files;
  const listed = manifest.integrity?.files ?? {};
  const mismatch = [...new Set([...Object.keys(expected), ...Object.keys(listed)])].find(path => expected[path] !== listed[path]);
  if (mismatch) throw new PackageError(`The manifest's integrity list does not match ${mismatch}`, 500, 'package_integrity_failed');
  const zip = new JSZip();
  // A fixed date keeps the same package byte-identical when written again.
  // createFolders: false stops JSZip adding a `media/` entry stamped with the
  // current time, which made two writes differ across a two-second boundary.
  const date = new Date(Date.UTC(2020, 0, 1));
  zip.file(SITE_PACKAGE_MANIFEST, JSON.stringify(manifest, null, 2), { date, createFolders: false, compression: 'DEFLATE' });
  for (const [path, content] of [...files].sort(([a], [b]) => a.localeCompare(b))) {
    // Images, video and WOFF2 are compressed already.
    zip.file(path, content, { date, binary: true, createFolders: false, compression: path.endsWith('.svg') ? 'DEFLATE' : 'STORE' });
  }
  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE', compressionOptions: { level: 6 } });
}
