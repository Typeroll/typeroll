// Reading and writing .typeroll files: a round trip keeps every byte, and a
// package that is damaged, changed, oversized, a zip bomb or carries files
// outside the whitelist is refused before anything is used. Offline.

import { describe, expect, it } from 'vitest';
import JSZip from 'jszip';
import { createHash } from 'node:crypto';
import { crc32 } from 'node:zlib';
import { PACKAGE_LIMITS, type SitePackage } from '@typeroll/shared';
import { MAX_SITE_MEDIA_BYTES } from '../../lib/packages/package-media';
import { memorySource, packageFileTooLarge, packageIntegrity, readSitePackageZip, writeSitePackageZip, zipDeclaredEntryCount, type ByteSource } from '../../lib/packages/package-zip';


const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const image = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4, 5]);
const imagePath = `media/${sha(image)}.png`;

function manifest(files: Map<string, Uint8Array>, overrides: Partial<SitePackage> = {}): SitePackage {
  return {
    format: 'typeroll-package', format_version: 1, kind: 'collection', id: 'acme', name: 'Acme', version: '1.0.0', created_at: '2026-11-07T10:00:00Z',
    contents: { block_templates: [{ id: 'hero', name: 'Hero', blocks: [{ id: 'a', type: 'core/image', data: { src: 'typeroll-media:photo' } }] }] },
    media: [{ id: 'photo', path: imagePath, sha256: sha(image), bytes: image.byteLength, content_type: 'image/png', filename: 'photo.png' }],
    integrity: packageIntegrity(files), ...overrides,
  };
}

/** A source of `size` bytes that refuses to be read: for checks that must not read at all. */
const unreadable = (size: number): ByteSource => ({ size, read: async () => { throw new Error('read'); } });

/** Set the uncompressed size the central directory declares for `name`. */
function declareSize(zip: Uint8Array, name: string, size: number): Uint8Array {
  const out = zip.slice();
  const view = new DataView(out.buffer);
  for (let offset = 0; offset + 46 <= out.byteLength; offset++) {
    if (view.getUint32(offset, true) !== 0x02014b50) continue;
    const nameLength = view.getUint16(offset + 28, true);
    if (new TextDecoder().decode(out.subarray(offset + 46, offset + 46 + nameLength)) === name) view.setUint32(offset + 24, size, true);
  }
  return out;
}

async function rawZip(entries: Record<string, Uint8Array | string>): Promise<Uint8Array> {
  const zip = new JSZip();
  for (const [name, content] of Object.entries(entries)) zip.file(name, content);
  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
}

describe('package zip', () => {
  it('round-trips the manifest and files, byte for byte', async () => {
    const files = new Map([[imagePath, image]]);
    const written = await writeSitePackageZip(manifest(files), files);
    const read = await readSitePackageZip(written);
    expect(read.manifest.id).toBe('acme');
    expect(read.files.paths()).toEqual([imagePath]);
    expect(Buffer.from(await read.files.read(imagePath)).equals(Buffer.from(image))).toBe(true);
    // No entry carries the time of writing, so writing again gives the same bytes.
    const entries = Object.values((await JSZip.loadAsync(written)).files);
    expect(entries.filter(entry => entry.dir)).toEqual([]);
    expect(entries.every(entry => entry.date.getTime() === entries[0].date.getTime())).toBe(true);
    expect(sha(await writeSitePackageZip(manifest(files), files))).toBe(sha(written));
  });

  it('refuses a file that does not match its sha256, a missing file and an extra file', async () => {
    const files = new Map([[imagePath, image]]);
    const changed = await rawZip({ 'typeroll.json': JSON.stringify(manifest(files)), [imagePath]: new Uint8Array([9, 9, 9, 9, 9, 9, 9, 9, 9]) });
    await expect(readSitePackageZip(changed)).rejects.toMatchObject({ code: 'package_integrity_failed' });
    const missing = await rawZip({ 'typeroll.json': JSON.stringify(manifest(files)) });
    await expect(readSitePackageZip(missing)).rejects.toMatchObject({ code: 'package_integrity_failed' });
    const other = new Uint8Array([7, 7, 7]);
    const extra = await rawZip({ 'typeroll.json': JSON.stringify(manifest(files)), [imagePath]: image, [`media/${sha(other)}.png`]: other });
    await expect(readSitePackageZip(extra)).rejects.toMatchObject({ code: 'package_integrity_failed' });
    await expect(writeSitePackageZip(manifest(new Map()), files)).rejects.toMatchObject({ code: 'package_integrity_failed' });
  });

  it('refuses paths outside the whitelist, traversal and a missing or invalid manifest', async () => {
    const files = new Map([[imagePath, image]]);
    for (const name of ['../evil.txt', 'scripts/run.js', '__MACOSX/._typeroll.json', 'media/photo.png']) {
      const zip = await rawZip({ 'typeroll.json': JSON.stringify(manifest(files)), [imagePath]: image, [name]: 'x' });
      await expect(readSitePackageZip(zip), name).rejects.toMatchObject({ code: 'package_unsafe' });
    }
    await expect(readSitePackageZip(await rawZip({ [imagePath]: image }))).rejects.toMatchObject({ code: 'package_invalid' });
    await expect(readSitePackageZip(await rawZip({ 'typeroll.json': '{nope' }))).rejects.toMatchObject({ code: 'package_invalid' });
    const invalid = await rawZip({ 'typeroll.json': JSON.stringify({ ...manifest(files), format_version: 9 }), [imagePath]: image });
    await expect(readSitePackageZip(invalid)).rejects.toMatchObject({ status: 422, code: 'package_invalid', details: { errors: [expect.stringMatching(/not supported/)] } });
    await expect(readSitePackageZip(new TextEncoder().encode('not a zip at all, just some text'))).rejects.toMatchObject({ code: 'package_invalid' });
  });

  it('stops a zip bomb at the per-file cap without expanding it', async () => {
    // The media cap plus 10 MB of zeros compresses to a few dozen KB.
    const bomb = new Uint8Array(PACKAGE_LIMITS.media_bytes + 10 * 1024 * 1024);
    const path = `media/${'0'.repeat(64)}.png`;
    const zip = await rawZip({ 'typeroll.json': JSON.stringify(manifest(new Map([[path, bomb]]), { media: [] })), [path]: bomb });
    expect(zip.byteLength).toBeLessThan(1024 * 1024);
    await expect(readSitePackageZip(zip)).rejects.toMatchObject({ status: 413, code: 'package_too_large' });
  });

  it('refuses an oversized file and too many entries before reading', async () => {
    await expect(readSitePackageZip(unreadable(PACKAGE_LIMITS.zip_bytes + 1))).rejects.toMatchObject({ code: 'package_too_large' });
    const many: Record<string, string> = { 'typeroll.json': '{}' };
    for (let index = 0; index <= PACKAGE_LIMITS.entries; index++) many[`media/${index.toString(16).padStart(64, '0')}.png`] = '';
    await expect(readSitePackageZip(await rawZip(many))).rejects.toMatchObject({ code: 'package_too_large' });
  });

  it('allows one media file of the Media library limit and no more', () => {
    expect(PACKAGE_LIMITS.media_bytes).toBe(MAX_SITE_MEDIA_BYTES);
    expect(PACKAGE_LIMITS.media_bytes).toBeLessThanOrEqual(PACKAGE_LIMITS.zip_bytes);
    expect(PACKAGE_LIMITS.manifest_bytes).toBeLessThan(PACKAGE_LIMITS.uncompressed_bytes);
    // Reading holds the parsed manifest (about four times its JSON) and one file at a time, within a Worker isolate.
    expect(4 * PACKAGE_LIMITS.manifest_bytes + PACKAGE_LIMITS.media_bytes).toBeLessThanOrEqual(64 * 1024 * 1024);
  });

  it('names the limit when it refuses a package', async () => {
    expect(packageFileTooLarge(250 * 1024 * 1024).message).toBe('The package (250 MB) is larger than the 200 MB a package file may have');
    await expect(readSitePackageZip(unreadable(PACKAGE_LIMITS.zip_bytes + 1))).rejects.toMatchObject({ status: 413, code: 'package_too_large', message: expect.stringContaining('200 MB') });
    // A file that declares more than one file may have is refused before it is read.
    const path = `media/${sha(image)}.png`;
    const files = new Map([[path, image]]);
    const small = await rawZip({ 'typeroll.json': JSON.stringify(manifest(files, { media: [] })), [path]: image });
    await expect(readSitePackageZip(declareSize(small, path, 30 * 1024 * 1024))).rejects.toMatchObject({ status: 413, code: 'package_too_large', message: `${path} is larger than the 25 MB allowed for one file in a package` });
    // Declared sizes within each file's cap, but more than the package may unpack to in total.
    const many: Record<string, Uint8Array> = {};
    for (let index = 0; index < 17; index++) many[`media/${index.toString(16).padStart(64, '0')}.png`] = new Uint8Array([index]);
    let unpacked = await rawZip({ 'typeroll.json': '{}', ...many });
    for (const name of Object.keys(many)) unpacked = declareSize(unpacked, name, 24 * 1024 * 1024);
    await expect(readSitePackageZip(unpacked)).rejects.toMatchObject({ status: 413, code: 'package_too_large', message: 'The package unpacks to more than the 400 MB allowed' });
  });

  it('refuses an entry whose data does not have the size its directory declares', async () => {
    const files = new Map([[imagePath, image]]);
    const written = await writeSitePackageZip(manifest(files), files);
    for (const delta of [-1, 1]) {
      const damaged = written.slice();
      const view = new DataView(damaged.buffer);
      let changed = 0;
      // Central directory headers: the uncompressed size is at offset 24.
      for (let offset = 0; offset + 46 <= damaged.byteLength; offset++) {
        if (view.getUint32(offset, true) !== 0x02014b50) continue;
        const nameLength = view.getUint16(offset + 28, true);
        if (new TextDecoder().decode(damaged.subarray(offset + 46, offset + 46 + nameLength)) !== 'typeroll.json') continue;
        view.setUint32(offset + 24, view.getUint32(offset + 24, true) + delta, true);
        changed++;
      }
      expect(changed).toBe(1);
      await expect(readSitePackageZip(damaged)).rejects.toMatchObject({ status: 400, code: 'package_invalid', message: expect.stringContaining('typeroll.json could not be read') });
    }
  });

  it('checks the declared entry count before reading the directory', async () => {
    const files = new Map([[imagePath, image]]);
    const written = await writeSitePackageZip(manifest(files), files);
    expect(await zipDeclaredEntryCount(memorySource(written))).toBe(2);
    expect(await zipDeclaredEntryCount(memorySource(new TextEncoder().encode('not a zip at all, just some text')))).toBeUndefined();
    const reads: Array<[number, number]> = [];
    const counted = (bytes: Uint8Array): ByteSource => ({ size: bytes.byteLength, read: async (offset, length) => { reads.push([offset, length]); return bytes.subarray(offset, offset + length); } });
    const many: Record<string, string> = { 'typeroll.json': '{}' };
    for (let index = 0; index <= PACKAGE_LIMITS.entries; index++) many[`media/${index.toString(16).padStart(64, '0')}.png`] = '';
    const zip = await rawZip(many);
    await expect(readSitePackageZip(counted(zip))).rejects.toMatchObject({ status: 413, code: 'package_too_large' });
    // Only the end of the file, where the end record is, was read.
    expect(reads).toEqual([[zip.byteLength - Math.min(zip.byteLength, 22 + 0xffff), Math.min(zip.byteLength, 22 + 0xffff)]]);
    // A ZIP64 placeholder count is more entries than a package may have.
    const placeholder = written.slice();
    const view = new DataView(placeholder.buffer);
    const record = placeholder.byteLength - 22;
    expect(view.getUint32(record, true)).toBe(0x06054b50);
    view.setUint16(record + 8, 0xffff, true);
    view.setUint16(record + 10, 0xffff, true);
    await expect(readSitePackageZip(placeholder)).rejects.toMatchObject({ status: 413, code: 'package_too_large' });
    // A ZIP64 locator before the end record is refused, not misread.
    const locator = new Uint8Array(written.byteLength + 20);
    locator.set(written.subarray(0, record), 0);
    new DataView(locator.buffer).setUint32(record, 0x07064b50, true);
    locator.set(written.subarray(record), record + 20);
    await expect(readSitePackageZip(locator)).rejects.toMatchObject({ status: 400, code: 'package_invalid', message: expect.stringContaining('ZIP64') });
    await readSitePackageZip(written);
  });

  it('ends a read whose storage fails while an entry inflates', async () => {
    const files = new Map([[imagePath, image]]);
    const written = await writeSitePackageZip(manifest(files), files);
    let reads = 0;
    // Reads: the end record, the directory, the manifest's local header and name, then its compressed data.
    const failing: ByteSource = { size: written.byteLength, read: async (offset, length) => { if (++reads === 5) throw new Error('storage failed'); return written.subarray(offset, offset + length); } };
    await expect(readSitePackageZip(failing)).rejects.toMatchObject({ status: 400, code: 'package_invalid', message: 'typeroll.json could not be read: storage failed' });
  });

  it('verifies files by their sha256, not by the zip checksum', async () => {
    const files = new Map([[imagePath, image]]);
    const zip = new JSZip();
    zip.file('typeroll.json', JSON.stringify(manifest(files)));
    zip.file(imagePath, image, { compression: 'STORE' });
    const written = await zip.generateAsync({ type: 'uint8array' });
    // Replace the image's CRC-32 in its local and central headers.
    const crc = new Uint8Array(new Uint32Array([crc32(image)]).buffer);
    let replaced = 0;
    for (let offset = 0; offset <= written.byteLength - 4; offset++) {
      if (crc.every((byte, index) => written[offset + index] === byte)) { written.set([0, 0, 0, 0], offset); replaced++; }
    }
    expect(replaced).toBe(2);
    const read = await readSitePackageZip(written);
    expect(Buffer.from(await read.files.read(imagePath)).equals(Buffer.from(image))).toBe(true);
  });
});
