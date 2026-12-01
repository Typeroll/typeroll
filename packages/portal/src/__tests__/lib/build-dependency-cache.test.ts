import { afterEach, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { dependencyCacheKey } from '../../lib/builds/dependency-cache-key.mjs';
import { packDependencies, restoreDependencies } from '../../lib/builds/dependency-cache.mjs';
const roots: string[] = [];
const root = async () => { const p = await fs.mkdtemp(path.join(os.tmpdir(), 'dependency-cache-')); roots.push(p); return p; };
const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
afterEach(async () => { for (const p of roots.splice(0)) await fs.rm(p, { recursive: true, force: true }); });
const source = () => ({ 'package.json': '{"dependencies":{"example":"1.0.0"}}', 'package-lock.json': JSON.stringify({ lockfileVersion: 3, packages: { '': {}, 'node_modules/example': { resolved: 'https://registry.npmjs.org/example/-/example-1.0.0.tgz', integrity: 'sha512-c3ludGhldGlj' } } }) });
it('binds immutable dependency bytes to package, lock, npm settings and runtime', () => {
  const files = source(), key = dependencyCacheKey(files, '22.23.5'); expect(key).toMatch(/^[a-f0-9]{64}$/);
  expect(dependencyCacheKey({ ...files, 'unrelated-page.json': 'changed' }, '22.23.5')).toBe(key);
  for (const changed of [{ ...files, '.npmrc': 'omit=optional' }, { ...files, 'package.json': '{}' }]) expect(dependencyCacheKey(changed, '22.23.5')).not.toBe(key);
  expect(dependencyCacheKey(files, '22.23.6')).not.toBe(key);
  const lock = JSON.parse(files['package-lock.json']); lock.packages['node_modules/example'].resolved = 'file:../workspace';
  expect(dependencyCacheKey({ ...files, 'package-lock.json': JSON.stringify(lock) }, '22.23.5')).toBeNull();
});
it('restores executable files and contained bin links with byte integrity', async () => {
  const from = await root(), to = await root();
  await fs.mkdir(path.join(from, 'node_modules/example/bin'), { recursive: true }); await fs.mkdir(path.join(from, 'node_modules/.bin'));
  await fs.writeFile(path.join(from, 'node_modules/example/bin/run'), 'synthetic executable', { mode: 0o755 });
  await fs.symlink('../example/bin/run', path.join(from, 'node_modules/.bin/run'));
  const bytes = await packDependencies(from, 'scope'); await restoreDependencies(to, bytes, 'scope', sha(bytes));
  expect(await fs.readFile(path.join(to, 'node_modules/.bin/run'), 'utf8')).toBe('synthetic executable');
  expect((await fs.stat(path.join(to, 'node_modules/example/bin/run'))).mode & 0o111).not.toBe(0);
  await expect(restoreDependencies(await root(), bytes, 'other', sha(bytes))).rejects.toThrow('scope');
  await expect(restoreDependencies(await root(), bytes, 'scope', '0'.repeat(64))).rejects.toThrow('integrity');
});
it.each([
  [{ path: 'node_modules/../escaped', kind: 'file', bytes: '', mode: 420 }],
  [{ path: 'node_modules/link', kind: 'link', target: '../../outside' }],
  [{ path: 'node_modules/a', kind: 'link', target: 'b' }, { path: 'node_modules/a/write', kind: 'file', bytes: '', mode: 420 }, { path: 'node_modules/b', kind: 'file', bytes: '', mode: 420 }],
].map(entries => [entries]))('rejects unsafe archives before creating any files', async entries => {
  const to = await root(), bytes = gzipSync(JSON.stringify({ format: 1, scope: 'scope', entries }));
  await expect(restoreDependencies(to, bytes, 'scope', sha(bytes))).rejects.toThrow('dependency_cache');
  expect(await fs.readdir(to)).toEqual([]);
});
