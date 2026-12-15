// The build supervisor runs outside the sandbox but reads and writes files in
// the work directory the sandbox can change between steps. It must never
// follow a link the sandbox left there, or it would read or overwrite files
// outside the build.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { assertWorkDirectory, failureDiagnostic, outputFiles, publicationMarker, readWorkFile, workDirectory, writeWorkFile } from '../../lib/builds/executor.mjs';
import { describeStaticOutput } from '../../lib/builds/direct-upload.mjs';

let temp: string, work: string, outside: string;
beforeEach(async () => {
  temp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'typeroll-work-files-')));
  work = path.join(temp, 'work'); outside = path.join(temp, 'outside');
  await fs.mkdir(path.join(work, '.typeroll-runner'), { recursive: true });
  await fs.mkdir(outside);
  await fs.writeFile(path.join(outside, 'secret'), 'supervisor-only');
});
afterEach(async () => { await fs.rm(temp, { recursive: true, force: true }); });

describe('supervisor work files', () => {
  it('writes and reads plain files, replacing what a step left', async () => {
    await fs.writeFile(path.join(work, '.typeroll-runner/batch.mjs'), 'old');
    await writeWorkFile(work, '.typeroll-runner/batch.mjs', 'new');
    expect(await readWorkFile(work, '.typeroll-runner/batch.mjs')).toBe('new');
    expect(Buffer.isBuffer(await readWorkFile(work, '.typeroll-runner/batch.mjs', 1024, null))).toBe(true);
  });

  it('replaces a symlinked file instead of writing through it', async () => {
    await fs.symlink(path.join(outside, 'secret'), path.join(work, '.typeroll-runner/batch.mjs'));
    await writeWorkFile(work, '.typeroll-runner/batch.mjs', 'build step');
    expect(await fs.readFile(path.join(outside, 'secret'), 'utf8')).toBe('supervisor-only');
    expect((await fs.lstat(path.join(work, '.typeroll-runner/batch.mjs'))).isSymbolicLink()).toBe(false);
  });

  it('refuses to read a symlink, a hard link, a FIFO or an oversized file', async () => {
    await fs.symlink(path.join(outside, 'secret'), path.join(work, '.typeroll-runner/progress.json'));
    await expect(readWorkFile(work, '.typeroll-runner/progress.json')).rejects.toThrow();
    await fs.writeFile(path.join(work, 'linked.json'), '{}');
    await fs.link(path.join(work, 'linked.json'), path.join(work, 'second.json'));
    await expect(readWorkFile(work, 'linked.json')).rejects.toThrow('unsafe_build_work_file');
    if (process.platform !== 'win32') {
      execFileSync('mkfifo', [path.join(work, 'fifo.json')]);
      await expect(readWorkFile(work, 'fifo.json')).rejects.toThrow('unsafe_build_work_file');
    }
    await fs.writeFile(path.join(work, 'large.json'), 'x'.repeat(100));
    await expect(readWorkFile(work, 'large.json', 10)).rejects.toThrow('unsafe_build_work_file');
  });

  it('refuses a symlinked parent directory for reads and writes', async () => {
    await fs.rm(path.join(work, '.typeroll-runner'), { recursive: true });
    await fs.symlink(outside, path.join(work, '.typeroll-runner'));
    await expect(writeWorkFile(work, '.typeroll-runner/secret', 'x')).rejects.toThrow('unsafe_build_work_file');
    await expect(readWorkFile(work, '.typeroll-runner/secret')).rejects.toThrow('unsafe_build_work_file');
    expect(await fs.readFile(path.join(outside, 'secret'), 'utf8')).toBe('supervisor-only');
  });

  it('refuses paths that leave work', async () => {
    for (const name of ['../outside/secret', '/etc/passwd', '', 'a//b', './x']) {
      await expect(readWorkFile(work, name)).rejects.toThrow('unsafe_build_work_file');
      await expect(writeWorkFile(work, name, 'x')).rejects.toThrow('unsafe_build_work_file');
    }
  });

  it('creates output directories only as real directories under work', async () => {
    await workDirectory(work, 'dist/.well-known/typeroll');
    expect((await fs.lstat(path.join(work, 'dist/.well-known/typeroll'))).isDirectory()).toBe(true);
    await fs.rm(path.join(work, 'dist'), { recursive: true });
    await fs.symlink(outside, path.join(work, 'dist'));
    await expect(workDirectory(work, 'dist/.well-known/typeroll')).rejects.toThrow('unsafe_build_work_file');
    await expect(fs.access(path.join(outside, '.well-known'))).rejects.toThrow();
  });

  it('refuses a symlinked dist before walking it', async () => {
    await fs.symlink(outside, path.join(work, 'dist'));
    await expect(assertWorkDirectory(work, 'dist')).rejects.toThrow('unsafe_build_work_file');
    await fs.unlink(path.join(work, 'dist'));
    await fs.mkdir(path.join(work, 'dist'));
    await fs.writeFile(path.join(work, 'dist/index.html'), '<p>ok</p>');
    const files = await outputFiles(await assertWorkDirectory(work, 'dist'));
    expect(Object.keys(files)).toEqual(['index.html']);
  });

  it('names the refused file and the rule, relative to work', async () => {
    await fs.writeFile(path.join(work, 'linked.json'), '{}');
    await fs.link(path.join(work, 'linked.json'), path.join(work, 'second.json'));
    const hardLink = await readWorkFile(work, 'linked.json').catch(error => error);
    expect(hardLink.message).toBe('unsafe_build_work_file');
    expect(hardLink.detail).toBe('Unsafe build work file "linked.json": it is a hard link (2 links)');
    await fs.symlink(path.join(outside, 'secret'), path.join(work, '.typeroll-runner/progress.json'));
    expect((await readWorkFile(work, '.typeroll-runner/progress.json').catch(error => error)).detail).toBe('Unsafe build work file ".typeroll-runner/progress.json": it is a symbolic link');
    await fs.writeFile(path.join(work, 'large.json'), 'x'.repeat(100));
    expect((await readWorkFile(work, 'large.json', 10).catch(error => error)).detail).toBe('Unsafe build work file "large.json": it is 100 bytes, over the 10-byte limit');
    await fs.symlink(outside, path.join(work, 'dist'));
    expect((await readWorkFile(work, 'dist/secret').catch(error => error)).detail).toBe('Unsafe build work file "dist/secret": its parent dist is a symbolic link');
    // The detail is the failure's diagnostic: the job and the build log name the file, never an absolute path.
    const diagnostic = failureDiagnostic(hardLink, 'unsafe_build_work_file');
    expect(diagnostic).toEqual({ cause: 'Unsafe build work file "linked.json": it is a hard link (2 links)', lines: ['Unsafe build work file "linked.json": it is a hard link (2 links)'] });
    expect(JSON.stringify(diagnostic)).not.toContain(temp);
  });

  it('names a refused output file', async () => {
    await fs.mkdir(path.join(work, 'dist/assets'), { recursive: true });
    await fs.writeFile(path.join(work, 'dist/assets/a.css'), 'a');
    await fs.link(path.join(work, 'dist/assets/a.css'), path.join(work, 'dist/assets/b.css'));
    const error = await describeStaticOutput(path.join(work, 'dist')).catch(failure => failure);
    expect(error.message).toBe('unsafe_build_output');
    expect(error.detail).toMatch(/^Unsafe build output file "assets\/[ab]\.css": it is a hard link \(2 links\)$/);
  });

  // A ~2,000-page publication failed after uploading both parts with a bare unsafe_build_work_file: the marker
  // lists every page route and the supervisor read it with a 64 KiB limit (Core 0.3.130 and older engines).
  it('reads the publication marker of a large site before the upload', async () => {
    const dist = path.join(work, 'dist');
    await workDirectory(work, 'dist/.well-known/typeroll');
    const routes = Array.from({ length: 2000 }, (_, index) => `/products/category-${index % 40}/product-name-${String(index).padStart(4, '0')}/`);
    const body = JSON.stringify({ id: 'publication-1', paths: routes.sort() });
    await fs.writeFile(path.join(dist, '.well-known/typeroll/publication.json'), body);
    await fs.writeFile(path.join(dist, 'index.html'), '<p>ok</p>');
    expect(Buffer.byteLength(body)).toBeGreaterThan(64 * 1024);
    // What the old engine did:
    const old = await readWorkFile(work, 'dist/.well-known/typeroll/publication.json', 64 * 1024, null).catch(error => error);
    expect(old.message).toBe('unsafe_build_work_file');
    expect(old.detail).toContain('over the 65536-byte limit');
    const description = await describeStaticOutput(dist);
    expect((await publicationMarker(work, description)).toString('utf8')).toBe(body);
    // A marker changed after the output was described, or missing from it, is refused by name.
    await fs.writeFile(path.join(dist, '.well-known/typeroll/publication.json'), JSON.stringify({ id: 'other' }));
    expect((await publicationMarker(work, description).catch(error => error)).detail).toBe('Unsafe build work file "dist/.well-known/typeroll/publication.json": it changed after the output was checked');
    expect((await publicationMarker(work, { files: {} }).catch(error => error)).detail).toContain('the publication marker is missing from the output');
  });
});
