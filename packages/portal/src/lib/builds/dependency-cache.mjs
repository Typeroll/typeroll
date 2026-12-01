import fs from 'node:fs/promises';
import path from 'node:path';
import { gzipSync, gunzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
export const MAX_DEPENDENCY_CACHE_BYTES = 64 * 1024 * 1024;
const MAX_DECODED_BYTES = 128 * 1024 * 1024;
const validPath = name => typeof name === 'string' && name.startsWith('node_modules/') && name.length < 1024 &&
  !/[\\\x00-\x1f\x7f]/.test(name) && name.split('/').every(part => part && part !== '.' && part !== '..');
function validate(entries) {
  if (!Array.isArray(entries) || entries.length > 20000) throw Error('dependency_cache_invalid');
  const names = new Map(); let bytes = 0;
  for (const entry of entries) {
    if (!validPath(entry.path) || names.has(entry.path) || !['file', 'link'].includes(entry.kind)) throw Error('dependency_cache_invalid');
    names.set(entry.path, entry);
    if (entry.kind === 'link') {
      if (typeof entry.target !== 'string' || entry.target.startsWith('/') || /[\\\x00-\x1f\x7f]/.test(entry.target) ||
          !validPath(path.posix.normalize(path.posix.join(path.posix.dirname(entry.path), entry.target)))) throw Error('dependency_cache_link');
    } else {
      if (typeof entry.bytes !== 'string' || entry.bytes.length > 36 * 1024 * 1024 || ![0o644, 0o755].includes(entry.mode)) throw Error('dependency_cache_invalid');
      const data = Buffer.from(entry.bytes, 'base64');
      if (data.toString('base64') !== entry.bytes) throw Error('dependency_cache_invalid');
      bytes += data.length;
      if (bytes > MAX_DECODED_BYTES) throw Error('dependency_cache_limit');
    }
  }
  for (const entry of entries) {
    const parts = entry.path.split('/');
    for (let i = 1; i < parts.length; i++) if (names.has(parts.slice(0, i).join('/'))) throw Error('dependency_cache_collision');
    if (entry.kind === 'link' && !names.has(path.posix.normalize(path.posix.join(path.posix.dirname(entry.path), entry.target)))) throw Error('dependency_cache_link');
  }
}
/** Called immediately after npm ci, before any source-controlled script executes. */
export async function packDependencies(root, scope) {
  const entries = [];
  async function walk(directory, prefix) {
    for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
      const name = prefix + '/' + entry.name, target = path.join(directory, entry.name), stat = await fs.lstat(target);
      if (stat.isDirectory()) await walk(target, name);
      else if (stat.isSymbolicLink()) entries.push({ path: name, kind: 'link', target: await fs.readlink(target) });
      else if (stat.isFile() && stat.nlink === 1 && stat.size <= 25 * 1024 * 1024) entries.push({ path: name, kind: 'file', mode: stat.mode & 0o111 ? 0o755 : 0o644, bytes: (await fs.readFile(target)).toString('base64') });
      else throw Error('dependency_cache_invalid');
    }
  }
  await walk(path.join(root, 'node_modules'), 'node_modules'); validate(entries);
  const raw = Buffer.from(JSON.stringify({ format: 1, scope, entries }));
  if (raw.length > MAX_DECODED_BYTES) throw Error('dependency_cache_limit');
  const bytes = gzipSync(raw, { level: 1 });
  if (bytes.length > MAX_DEPENDENCY_CACHE_BYTES) throw Error('dependency_cache_limit');
  return bytes;
}
/** Validate everything before creating files. Restore only into an absent node_modules. */
export async function restoreDependencies(root, bytes, scope, expectedHash) {
  if (bytes.length > MAX_DEPENDENCY_CACHE_BYTES || createHash('sha256').update(bytes).digest('hex') !== expectedHash) throw Error('dependency_cache_integrity');
  const value = JSON.parse(gunzipSync(bytes, { maxOutputLength: MAX_DECODED_BYTES }).toString('utf8'));
  if (value.format !== 1 || value.scope !== scope) throw Error('dependency_cache_scope');
  validate(value.entries);
  const directory = path.join(root, 'node_modules'); await fs.mkdir(directory);
  try {
    for (const entry of value.entries.filter(entry => entry.kind === 'file')) {
      const target = path.join(root, entry.path); await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.writeFile(target, Buffer.from(entry.bytes, 'base64'), { flag: 'wx', mode: entry.mode });
    }
    for (const entry of value.entries.filter(entry => entry.kind === 'link')) {
      const target = path.join(root, entry.path); await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.symlink(entry.target, target);
    }
  } catch (error) { await fs.rm(directory, { recursive: true, force: true }); throw error; }
}
