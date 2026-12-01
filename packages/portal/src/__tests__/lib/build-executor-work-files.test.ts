// The build supervisor runs outside the sandbox but reads and writes files in
// the work directory the sandbox can change between steps. It must never
// follow a link the sandbox left there, or it would read or overwrite files
// outside the build.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { assertWorkDirectory, outputFiles, readWorkFile, workDirectory, writeWorkFile } from '../../lib/builds/executor.mjs';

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
});
