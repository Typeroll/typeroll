// Reading and writing .typeroll files: a round trip keeps every byte, and a
// package that is damaged, changed, oversized, a zip bomb or carries files
// outside the whitelist is refused before anything is used. Offline.

import { afterEach, describe, expect, it, vi } from 'vitest';
import JSZip from 'jszip';
import { createHash } from 'node:crypto';
import { crc32 } from 'node:zlib';
import { PACKAGE_LIMITS, type SitePackage } from '@typeroll/shared';
import { packageFileTooLarge, packageIntegrity, readSitePackageZip, writeSitePackageZip, zipDeclaredEntryCount } from '../../lib/packages/package-zip';

afterEach(() => { vi.restoreAllMocks(); });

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
    expect([...read.files.keys()]).toEqual([imagePath]);
    expect(Buffer.from(read.files.get(imagePath)!).equals(Buffer.from(image))).toBe(true);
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
    await expect(readSitePackageZip(new Uint8Array(PACKAGE_LIMITS.zip_bytes + 1))).rejects.toMatchObject({ code: 'package_too_large' });
    const many: Record<string, string> = { 'typeroll.json': '{}' };
    for (let index = 0; index <= PACKAGE_LIMITS.entries; index++) many[`media/${index.toString(16).padStart(64, '0')}.png`] = '';
    await expect(readSitePackageZip(await rawZip(many))).rejects.toMatchObject({ code: 'package_too_large' });
  });

  it('keeps the bytes a package holds in memory within a Worker isolate', () => {
    // Reading holds the zip, every unpacked file and the parsed manifest (about four times its JSON) at once.
    const peak = PACKAGE_LIMITS.zip_bytes + PACKAGE_LIMITS.uncompressed_bytes + 4 * PACKAGE_LIMITS.manifest_bytes;
    expect(peak).toBeLessThanOrEqual(96 * 1024 * 1024);
    expect(PACKAGE_LIMITS.media_bytes).toBeLessThanOrEqual(PACKAGE_LIMITS.zip_bytes);
    expect(PACKAGE_LIMITS.manifest_bytes).toBeLessThan(PACKAGE_LIMITS.uncompressed_bytes);
  });

  it('names the limit when it refuses a package that was valid under earlier, larger limits', async () => {
    expect(packageFileTooLarge(150 * 1024 * 1024).message).toBe('The package (150 MB) is larger than the 24 MB a package file may have');
    await expect(readSitePackageZip(new Uint8Array(PACKAGE_LIMITS.zip_bytes + 1))).rejects.toMatchObject({ status: 413, code: 'package_too_large', message: expect.stringContaining('24 MB') });
    // A 40 MB media file was within the earlier 50 MB cap.
    const large = new Uint8Array(40 * 1024 * 1024);
    const path = `media/${sha(large)}.png`;
    const files = new Map([[path, large]]);
    const zip = await rawZip({ 'typeroll.json': JSON.stringify(manifest(files, { media: [] })), [path]: large });
    await expect(readSitePackageZip(zip)).rejects.toMatchObject({ status: 413, code: 'package_too_large', message: `${path} is larger than the 24 MB allowed for one file in a package` });
    const many = new Map(Array.from({ length: 2 }, (_, index) => {
      const bytes = new Uint8Array(20 * 1024 * 1024).fill(index + 1);
      return [`media/${sha(bytes)}.png`, bytes] as const;
    }));
    const unpacked = await rawZip({ 'typeroll.json': JSON.stringify(manifest(many, { media: [] })), ...Object.fromEntries(many) });
    await expect(readSitePackageZip(unpacked)).rejects.toMatchObject({ status: 413, code: 'package_too_large', message: 'The package unpacks to more than the 32 MB allowed' });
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

  it('checks the declared entry count before opening the zip', async () => {
    const files = new Map([[imagePath, image]]);
    const written = await writeSitePackageZip(manifest(files), files);
    expect(zipDeclaredEntryCount(written)).toBe(2);
    expect(zipDeclaredEntryCount(new TextEncoder().encode('not a zip at all, just some text'))).toBeUndefined();
    const open = vi.spyOn(JSZip, 'loadAsync');
    const many: Record<string, string> = { 'typeroll.json': '{}' };
    for (let index = 0; index <= PACKAGE_LIMITS.entries; index++) many[`media/${index.toString(16).padStart(64, '0')}.png`] = '';
    const zip = await rawZip(many);
    open.mockClear();
    await expect(readSitePackageZip(zip)).rejects.toMatchObject({ status: 413, code: 'package_too_large' });
    // A ZIP64 placeholder count is more entries than a package may have.
    const placeholder = written.slice();
    const view = new DataView(placeholder.buffer);
    const record = placeholder.byteLength - 22;
    expect(view.getUint32(record, true)).toBe(0x06054b50);
    view.setUint16(record + 8, 0xffff, true);
    view.setUint16(record + 10, 0xffff, true);
    await expect(readSitePackageZip(placeholder)).rejects.toMatchObject({ status: 413, code: 'package_too_large' });
    expect(open).not.toHaveBeenCalled();
    await readSitePackageZip(written);
    expect(open).toHaveBeenCalledWith(written, { checkCRC32: false });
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
    expect(Buffer.from(read.files.get(imagePath)!).equals(Buffer.from(image))).toBe(true);
  });
});
