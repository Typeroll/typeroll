// Reading and writing Typeroll package files (`.typeroll`).
//
// A package is a zip with exactly these entries (see shared site-package.ts):
//   typeroll.json             the manifest
//   media/<sha256>.<ext>      media files
//   fonts/<sha256>.woff2      redistributable font files
//
// A package can be larger than the memory of one request, so it is never
// held whole. Reading takes random access to the zip (bytes in memory, or a
// file staged in private storage: package-storage.ts) and holds at most the
// manifest and one media or font file at a time; writing emits the zip entry
// by entry to a sink (zip-io.ts).
//
// A package usually comes from someone else, so reading one treats it as
// hostile input. Before anything is parsed the zip size and the entry count
// its end-of-central-directory record declares are checked; ZIP64 is
// refused. Every entry name must be on the whitelist above, appear once, and
// declare a size within its cap (the manifest, a media file, a font file);
// the declared sizes together must fit the unpacked total. Each entry is then
// decompressed as a stream that stops at its own cap and at the package total,
// so a zip bomb is refused without being expanded. The manifest is read
// first and checked with sitePackageErrors; then every other file is read
// once, one at a time, and its sha256 must equal its integrity entry, with no
// file missing and none extra. Nothing is written anywhere while reading.
//
// The files of a read package are read again, one at a time and verified
// again, when an import, collection or new site uses them (`files.read`).
// The CRC-32 is not checked: the sha256 of every file is.

import { createHash } from 'node:crypto';
import {
  MAX_FONT_UPLOAD_BYTES, PACKAGE_LIMITS, SITE_PACKAGE_MANIFEST, sitePackageErrors,
  type SitePackage,
} from '@typeroll/shared';
import {
  memorySource, readZipDirectory, readZipEntry, ZipFormatError, ZipWriter,
  type ByteSink, type ByteSource, type ZipDirectory, type ZipEntry,
} from './zip-io';

export type PackageErrorCode =
  | 'package_invalid' | 'package_too_large' | 'package_unsafe' | 'package_integrity_failed'
  | 'package_selection_invalid' | 'package_conflict' | 'package_media_unavailable' | 'package_permission'
  | 'font_licence_required' | 'font_redistribution_unconfirmed' | 'package_source_unavailable'
  | 'package_download_expired' | 'package_import_partial' | 'package_options_invalid' | 'package_scripts_confirmation_required'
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

/**
 * The files of a package (`media/…`, `fonts/…`), read one at a time. The
 * manifest is not among them. `read` returns a file's bytes, checked against
 * the sha256 the package lists for it; nothing is kept after it returns.
 */
export interface PackageFileSource {
  paths(): string[];
  has(path: string): boolean;
  read(path: string): Promise<Uint8Array>;
}

export interface PackageFiles {
  manifest: SitePackage;
  files: PackageFileSource;
}

/** A package file as bytes in memory, or random access to a staged one. */
export type PackageInput = Uint8Array | ByteSource;

/** Files already in memory (clipboard packages, tests). */
export function memoryFiles(files: ReadonlyMap<string, Uint8Array> = new Map()): PackageFileSource {
  return {
    paths: () => [...files.keys()],
    has: path => files.has(path),
    async read(path) {
      const bytes = files.get(path);
      if (!bytes) throw new PackageError(`The package has no file ${path}`, 422, 'package_integrity_failed');
      return bytes;
    },
  };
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

const megabytes = (bytes: number) => `${Math.round(bytes / 1024 / 1024)} MB`;
const tooLarge = (message: string) => new PackageError(message, 413, 'package_too_large');

/** The refusal of a package file over the size limit. */
export function packageFileTooLarge(bytes?: number): PackageError {
  return tooLarge(`${bytes === undefined ? 'The package' : `The package (${megabytes(bytes)})`} is larger than the ${megabytes(PACKAGE_LIMITS.zip_bytes)} a package file may have`);
}

const entryTooLarge = (name: string, cap: number) => tooLarge(`${name} is larger than the ${megabytes(cap)} allowed for ${name === SITE_PACKAGE_MANIFEST ? 'the manifest' : 'one file'} in a package`);
const unpackedTooLarge = () => tooLarge(`The package unpacks to more than the ${megabytes(PACKAGE_LIMITS.uncompressed_bytes)} allowed`);
const tooManyEntries = (count?: number) => tooLarge(`The package has ${count === undefined || count === 0xffff ? 'too many' : count} entries; at most ${PACKAGE_LIMITS.entries} are allowed`);

interface Budget { left: number }

/** Decompress one entry, refusing as soon as it passes its cap or the package total. */
async function readCapped(source: ByteSource, directory: ZipDirectory, entry: ZipEntry, budget: Budget): Promise<Uint8Array> {
  const cap = capFor(entry.name);
  let total = 0;
  try {
    return await readZipEntry(source, directory, entry, bytes => {
      total += bytes;
      budget.left -= bytes;
      if (total > cap) return entryTooLarge(entry.name, cap);
      if (budget.left < 0) return unpackedTooLarge();
      return undefined;
    });
  } catch (error) {
    if (error instanceof PackageError) throw error;
    throw new PackageError(`${entry.name} could not be read: ${error instanceof Error ? error.message : 'unreadable'}`, 400, 'package_invalid');
  }
}

const asSource = (input: PackageInput): ByteSource => input instanceof Uint8Array ? memorySource(input) : input;

/** The central directory of a package, with every entry name and declared size checked. */
async function packageDirectory(source: ByteSource): Promise<{ directory: ZipDirectory; byName: Map<string, ZipEntry> }> {
  if (source.size > PACKAGE_LIMITS.zip_bytes) throw packageFileTooLarge(source.size);
  if (source.size < 22) throw new PackageError('The file is not a Typeroll package (not a zip file)', 400, 'package_invalid');
  let directory: ZipDirectory;
  try { directory = await readZipDirectory(source, PACKAGE_LIMITS.entries); }
  catch (error) {
    if (error instanceof ZipFormatError && error.kind === 'too_many_entries') throw tooManyEntries(error.count);
    throw new PackageError(`The file is not a Typeroll package: ${error instanceof Error ? error.message : 'unreadable zip'}`, 400, 'package_invalid');
  }
  const byName = new Map<string, ZipEntry>();
  let declared = 0;
  for (const entry of directory.entries) {
    if (entry.directory) { if (!DIRECTORIES.has(entry.name)) throw unsafe(entry.name); continue; }
    const cap = capFor(entry.name);
    if (!cap) throw unsafe(entry.name);
    if (byName.has(entry.name)) throw new PackageError(`The package contains ${entry.name.slice(0, 120)} more than once`, 400, 'package_unsafe');
    if (entry.size > cap) throw entryTooLarge(entry.name, cap);
    declared += entry.size;
    byName.set(entry.name, entry);
  }
  if (declared > PACKAGE_LIMITS.uncompressed_bytes) throw unpackedTooLarge();
  return { directory, byName };
}

/**
 * Read and verify a `.typeroll` file. Throws PackageError for anything that
 * is not a complete, intact package. Holds the manifest and one file at a
 * time; the returned `files` read the package again on demand, so the input
 * must stay available while they are used.
 */
export async function readSitePackageZip(input: PackageInput): Promise<PackageFiles> {
  const source = asSource(input);
  const { directory, byName } = await packageDirectory(source);

  const manifestEntry = byName.get(SITE_PACKAGE_MANIFEST);
  if (!manifestEntry) throw new PackageError(`The package has no ${SITE_PACKAGE_MANIFEST}`, 400, 'package_invalid');
  const budget: Budget = { left: PACKAGE_LIMITS.uncompressed_bytes };
  let manifest: unknown;
  {
    const manifestBytes = await readCapped(source, directory, manifestEntry, budget);
    try { manifest = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(manifestBytes)); }
    catch { throw new PackageError(`${SITE_PACKAGE_MANIFEST} is not valid JSON`, 400, 'package_invalid'); }
  }
  const errors = sitePackageErrors(manifest);
  if (errors.length) throw new PackageError(`The package manifest is not valid: ${errors[0]}${errors.length > 1 ? ` (and ${errors.length - 1} more)` : ''}`, 422, 'package_invalid', { errors: errors.slice(0, 50) });
  const pkg = manifest as SitePackage;

  const integrity = pkg.integrity.files;
  const fileEntries = [...byName.values()].filter(entry => entry.name !== SITE_PACKAGE_MANIFEST);
  for (const entry of fileEntries) {
    if (!integrity[entry.name]) throw new PackageError(`${entry.name} is not listed in the package's integrity list`, 422, 'package_integrity_failed');
  }
  const missing = Object.keys(integrity).filter(path => !byName.has(path));
  if (missing.length) throw new PackageError(`The package is missing ${missing.length} file${missing.length === 1 ? '' : 's'} its integrity list names (${missing[0]})`, 422, 'package_integrity_failed', { missing: missing.slice(0, 50) });
  for (const media of pkg.media) {
    const size = byName.get(media.path)!.size;
    if (size !== media.bytes) throw new PackageError(`media ${media.id}: the file has ${size} bytes, the manifest says ${media.bytes}`, 422, 'package_integrity_failed');
  }
  for (const font of pkg.fonts ?? []) {
    const size = byName.get(font.path)!.size;
    if (size !== font.bytes) throw new PackageError(`font ${font.family}: the file has ${size} bytes, the manifest says ${font.bytes}`, 422, 'package_integrity_failed');
  }
  // In the order they are stored, so a staged package is read front to back.
  for (const entry of [...fileEntries].sort((a, b) => a.localOffset - b.localOffset)) {
    const content = await readCapped(source, directory, entry, budget);
    if (sha256Hex(content) !== integrity[entry.name]) throw new PackageError(`${entry.name} does not match its sha256; the package was changed or damaged`, 422, 'package_integrity_failed');
  }

  return {
    manifest: pkg,
    files: {
      paths: () => fileEntries.map(entry => entry.name),
      has: path => path !== SITE_PACKAGE_MANIFEST && byName.has(path),
      async read(path) {
        const entry = path === SITE_PACKAGE_MANIFEST ? undefined : byName.get(path);
        if (!entry) throw new PackageError(`The package has no file ${path}`, 422, 'package_integrity_failed');
        const content = await readCapped(source, directory, entry, { left: PACKAGE_LIMITS.uncompressed_bytes });
        if (sha256Hex(content) !== integrity[path]) throw new PackageError(`${path} does not match its sha256; the package was changed or damaged`, 422, 'package_integrity_failed');
        return content;
      },
    },
  };
}

/** The integrity list for a set of files. */
export function packageIntegrity(files: ReadonlyMap<string, Uint8Array>): SitePackage['integrity'] {
  return packageIntegrityOf([...files].map(([path, content]) => ({ path, sha256: sha256Hex(content) })));
}

/** The integrity list for files whose sha256 is known. */
export function packageIntegrityOf(files: ReadonlyArray<{ path: string; sha256: string }>): SitePackage['integrity'] {
  return { algorithm: 'sha256', files: Object.fromEntries([...files].sort((a, b) => a.path.localeCompare(b.path)).map(file => [file.path, file.sha256])) };
}

const asFileSource = (files: ReadonlyMap<string, Uint8Array> | PackageFileSource): PackageFileSource => files instanceof Map ? memoryFiles(files) : files as PackageFileSource;

/**
 * Write a package to a sink, the manifest first and then each file in path
 * order, one file in memory at a time. The manifest's integrity list must
 * name exactly the files, and each file must match its sha256 as it is read,
 * so a signature over the manifest covers every file. Returns the bytes
 * written. A refusal can come after part of the zip was written; the caller
 * discards it.
 */
export async function streamSitePackageZip(manifest: SitePackage, input: ReadonlyMap<string, Uint8Array> | PackageFileSource, sink: ByteSink): Promise<number> {
  const files = asFileSource(input);
  const listed = manifest.integrity?.files ?? {};
  const paths = files.paths();
  const mismatch = [...new Set([...paths, ...Object.keys(listed)])].find(path => !listed[path] || !files.has(path));
  if (mismatch) throw new PackageError(`The manifest's integrity list does not match ${mismatch}`, 500, 'package_integrity_failed');
  const zip = new ZipWriter(sink);
  await zip.add(SITE_PACKAGE_MANIFEST, new TextEncoder().encode(JSON.stringify(manifest, null, 2)), { compress: true });
  for (const path of [...paths].sort((a, b) => a.localeCompare(b))) {
    const content = await files.read(path);
    if (sha256Hex(content) !== listed[path]) throw new PackageError(`The manifest's integrity list does not match ${path}`, 500, 'package_integrity_failed');
    // Images, video and WOFF2 are compressed already.
    await zip.add(path, content, { compress: path.endsWith('.svg') });
  }
  return zip.finish();
}

/** Write a package in memory (small packages and tests); see streamSitePackageZip. */
export async function writeSitePackageZip(manifest: SitePackage, files: ReadonlyMap<string, Uint8Array> | PackageFileSource): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  const total = await streamSitePackageZip(manifest, files, { async write(chunk) { chunks.push(chunk.slice()); } });
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { out.set(chunk, offset); offset += chunk.byteLength; }
  return out;
}

export { zipDeclaredEntryCount, memorySource, type ByteSource, type ByteSink } from './zip-io';
