import { afterEach, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { gzipSync, gunzipSync } from 'node:zlib';
import { dependencyCacheKey, dependencyWorkspaces } from '../../lib/builds/dependency-cache-key.mjs';
import { packDependencies, restoreDependencies, DEPENDENCY_CACHE_MAGIC } from '../../lib/builds/dependency-cache.mjs';
const roots: string[] = [];
const root = async () => { const p = await fs.mkdtemp(path.join(os.tmpdir(), 'dependency-cache-')); roots.push(p); return p; };
const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
afterEach(async () => { for (const p of roots.splice(0)) await fs.rm(p, { recursive: true, force: true }); });
const source = () => ({ 'package.json': '{"dependencies":{"example":"1.0.0"}}', 'package-lock.json': JSON.stringify({ lockfileVersion: 3, packages: { '': {}, 'node_modules/example': { resolved: 'https://registry.npmjs.org/example/-/example-1.0.0.tgz', integrity: 'sha512-c3ludGhldGlj' } } }) });
it('binds immutable dependency bytes to package, lock, npm settings and runtime', () => {
  const files = source(), key = dependencyCacheKey(files, '22.23.5'); expect(key).toMatch(/^[a-f0-9]{64}$/);
  // Wire-compatible legacy scope: old installed executors compute this exact key.
  expect(key).toBe('6620e65fa2643f7a4afa09902ee3549c421a879d86b8f02f048828006ef19138');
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
  [{ path: 'node_modules/../escaped', kind: 'file', size: 0, mode: 420 }],
  [{ path: 'node_modules/link', kind: 'link', target: '../../outside' }],
  [{ path: 'node_modules/a', kind: 'link', target: 'b' }, { path: 'node_modules/a/write', kind: 'file', size: 0, mode: 420 }, { path: 'node_modules/b', kind: 'file', size: 0, mode: 420 }],
  // Lexically node_modules/node_modules/q, but node_modules/a/b/c/l points at node_modules/x, so
  // climbing four levels from it physically leaves the work directory.
  [...['a', 'a/b', 'a/b/c', 'x', 'node_modules', 'node_modules/q'].map(name => ({ path: `node_modules/${name}`, kind: 'directory' })),
    { path: 'node_modules/a/b/c/l', kind: 'link', target: '../../../x' },
    { path: 'node_modules/m', kind: 'link', target: 'a/b/c/l/../../../../node_modules/q' }],
].map(entries => [entries]))('rejects unsafe archives before creating any files', async entries => {
  const from = await root(), to = await root(); await fs.mkdir(path.join(from, 'node_modules'));
  const baseline = gunzipSync(await packDependencies(from, 'scope')), headerLength = baseline.readUInt32BE(DEPENDENCY_CACHE_MAGIC.length);
  const runtime = JSON.parse(baseline.subarray(DEPENDENCY_CACHE_MAGIC.length + 4, DEPENDENCY_CACHE_MAGIC.length + 4 + headerLength).toString()).runtime;
  const header = Buffer.from(JSON.stringify({ format: 2, scope: 'scope', workspaces: [], runtime, entries })), length = Buffer.alloc(4); length.writeUInt32BE(header.length);
  const bytes = gzipSync(Buffer.concat([DEPENDENCY_CACHE_MAGIC, length, header]));
  await expect(restoreDependencies(to, bytes, 'scope', sha(bytes))).rejects.toThrow('dependency_cache');
  expect(await fs.readdir(to)).toEqual([]);
});

it('binds a workspace installation to frozen source while allowing contained workspace links', async () => {
  const files = source(), lock = JSON.parse(files['package-lock.json']);
  lock.packages['node_modules/@example/shared'] = { resolved: 'packages/shared', link: true };
  lock.packages['packages/shared'] = { name: '@example/shared', version: '1.0.0' };
  const frozen = { ...files, 'package-lock.json': JSON.stringify(lock), 'packages/shared/package.json': '{"name":"@example/shared"}', 'packages/shared/index.js': 'export const value = 1;' };
  const scope = dependencyCacheKey(frozen, '22.23.5'), workspaces = dependencyWorkspaces(frozen);
  expect(scope).toMatch(/^[a-f0-9]{64}$/); expect(workspaces).toEqual(['packages/shared']);
  if (!scope || !workspaces) throw Error('Expected a frozen-workspace cache');
  expect(dependencyCacheKey({ ...frozen, 'packages/shared/index.js': 'changed' }, '22.23.5')).not.toBe(scope);
  expect(dependencyCacheKey({ ...frozen, 'content/page.json': 'changed' }, '22.23.5')).toBe(scope);
  const from = await root(), to = await root();
  for (const dir of [from, to]) { await fs.mkdir(path.join(dir, 'packages/shared'), { recursive: true }); await fs.writeFile(path.join(dir, 'packages/shared/index.js'), 'frozen source'); }
  await fs.mkdir(path.join(from, 'node_modules/@example'), { recursive: true });
  await fs.symlink('../../packages/shared', path.join(from, 'node_modules/@example/shared'));
  const bytes = await packDependencies(from, scope, workspaces);
  await restoreDependencies(to, bytes, scope, sha(bytes), workspaces);
  expect(await fs.readFile(path.join(to, 'node_modules/@example/shared/index.js'), 'utf8')).toBe('frozen source');
  await expect(restoreDependencies(await root(), bytes, scope, sha(bytes), [])).rejects.toThrow('scope');
});

it('streams a native dependency larger than the Pages per-file limit and refuses truncation', async () => {
  const from = await root(), to = await root(); await fs.mkdir(path.join(from, 'node_modules/native'), { recursive: true });
  const handle = await fs.open(path.join(from, 'node_modules/native/large.node'), 'w');
  await handle.truncate(30 * 1024 * 1024); await handle.close();
  const bytes = await packDependencies(from, 'scope'); await restoreDependencies(to, bytes, 'scope', sha(bytes));
  expect((await fs.stat(path.join(to, 'node_modules/native/large.node'))).size).toBe(30 * 1024 * 1024);
  const damaged = bytes.subarray(0, bytes.length - 8), failed = await root();
  await expect(restoreDependencies(failed, damaged, 'scope', sha(damaged))).rejects.toThrow();
  expect(await fs.readdir(failed)).toEqual([]);
});

it('refuses native dependencies captured on another base operating system', async () => {
  const from = await root(), to = await root(); await fs.mkdir(path.join(from, 'node_modules'));
  const original = gunzipSync(await packDependencies(from, 'scope')), start = DEPENDENCY_CACHE_MAGIC.length + 4;
  const header = JSON.parse(original.subarray(start, start + original.readUInt32BE(DEPENDENCY_CACHE_MAGIC.length)).toString());
  header.runtime.os = 'A different base operating system';
  const changed = Buffer.from(JSON.stringify(header)), length = Buffer.alloc(4); length.writeUInt32BE(changed.length);
  const bytes = gzipSync(Buffer.concat([DEPENDENCY_CACHE_MAGIC, length, changed]));
  await expect(restoreDependencies(to, bytes, 'scope', sha(bytes))).rejects.toThrow('scope');
  expect(await fs.readdir(to)).toEqual([]);
});
