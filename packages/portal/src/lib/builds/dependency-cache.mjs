import fs from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { createGzip, createGunzip } from 'node:zlib';
import { createHash } from 'node:crypto';
export const MAX_DEPENDENCY_CACHE_BYTES = 128 * 1024 * 1024;
export const DEPENDENCY_CACHE_MAGIC = Buffer.from('TYPEROLL-DEPENDENCIES-2\n');
export const INSTALL_DEPENDENCY_CACHE_MAGIC = Buffer.from('TYPEROLL-DEPENDENCIES-3\n');
const MAX_DECODED_BYTES = 512 * 1024 * 1024, MAX_HEADER_BYTES = 8 * 1024 * 1024;
async function runtimeIdentity() {
  // Native dependencies are portable only within the same runtime/base OS.
  // Read public OS metadata; never generate a diagnostic report containing env.
  const os = await fs.readFile('/etc/os-release', 'utf8').catch(() => 'unavailable');
  return { platform: process.platform, arch: process.arch, node: process.versions.node, abi: process.versions.modules, os };
}
const validPath = name => typeof name === 'string' && name.startsWith('node_modules/') && name.length < 1024 &&
  !/[\\\x00-\x1f\x7f]/.test(name) && name.split('/').every(part => part && part !== '.' && part !== '..');
const validWorkspaces = values => Array.isArray(values) && values.every(value => typeof value === 'string' &&
  /^[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)+$/.test(value) && value.split('/').every(part => !['.', '..', 'node_modules', '.git'].includes(part)));
const linkTarget = entry => path.posix.normalize(path.posix.join(path.posix.dirname(entry.path), entry.target));
// A link may climb only with leading `..` segments, from directories no link can replace
// (no entry sits below a link), so its lexical target is also where it physically points.
// A `..` after a name could climb out of another link's target and leave the work directory.
const plainLinkTarget = target => {
  const parts = target.split('/'); let climb = 0;
  while (parts[climb] === '..') climb++;
  return climb < parts.length && parts.slice(climb).every(part => part && part !== '.' && part !== '..');
};
function validate(entries, workspaces) {
  if (!Array.isArray(entries) || entries.length > 50000) throw Error('dependency_cache_invalid');
  const names = new Map(); let bytes = 0;
  for (const entry of entries) {
    if (!validPath(entry.path) || names.has(entry.path) || !['file', 'link', 'directory'].includes(entry.kind)) throw Error('dependency_cache_invalid');
    names.set(entry.path, entry);
    if (entry.kind === 'link') {
      if (typeof entry.target !== 'string' || entry.target.startsWith('/') || /[\\\x00-\x1f\x7f]/.test(entry.target) || !plainLinkTarget(entry.target)) throw Error('dependency_cache_link');
      const target = linkTarget(entry);
      if (!validPath(target) && !workspaces.some(prefix => target === prefix || target.startsWith(prefix + '/'))) throw Error('dependency_cache_link');
    } else if (entry.kind === 'file') {
      if (!Number.isSafeInteger(entry.size) || entry.size < 0 || entry.size > 128 * 1024 * 1024 || ![0o644, 0o755].includes(entry.mode)) throw Error('dependency_cache_invalid');
      bytes += entry.size;
      if (bytes > MAX_DECODED_BYTES) throw Error('dependency_cache_limit');
    }
  }
  for (const entry of entries) {
    const parts = entry.path.split('/');
    for (let i = 1; i < parts.length; i++) {
      const ancestor = names.get(parts.slice(0, i).join('/'));
      if (ancestor && ancestor.kind !== 'directory') throw Error('dependency_cache_collision');
    }
    if (entry.kind === 'link' && !names.has(linkTarget(entry)) &&
        !workspaces.some(prefix => linkTarget(entry) === prefix || linkTarget(entry).startsWith(prefix + '/'))) throw Error('dependency_cache_link');
  }
}
function exactWorkspaceLinks(entries, workspaces, links) {
  if (!links || typeof links !== 'object' || Array.isArray(links) || Object.entries(links).some(([name, target]) =>
    !/^node_modules\/(?:@[A-Za-z0-9_.-]+\/)?[A-Za-z0-9_.-]+$/.test(name) || name.split('/').some(part => part === '.' || part === '..') || !workspaces.includes(target)) ||
    workspaces.some(name => !Object.values(links).includes(name))) throw Error('dependency_cache_workspace_links');
  const declared = new Map(Object.entries(links)), names = new Map(entries.map(entry => [entry.path, entry]));
  for (const [name, target] of declared) {
    const entry = names.get(name);
    if (entry?.kind !== 'link' || linkTarget(entry) !== target) throw Error('dependency_cache_workspace_links');
  }
  for (const entry of entries) if (entry.kind === 'link') {
    let target = linkTarget(entry); const seen = new Set();
    for (let depth = 0;; depth++) {
      if (depth > 64 || seen.has(target)) throw Error('dependency_cache_workspace_links');
      seen.add(target); const parts = target.split('/'); let replaced = false;
      for (let i = 1; i <= parts.length; i++) {
        const ancestor = names.get(parts.slice(0, i).join('/'));
        if (ancestor?.kind === 'link') { target = path.posix.normalize(path.posix.join(linkTarget(ancestor), ...parts.slice(i))); replaced = true; break; }
      }
      if (!replaced) break;
    }
    if (workspaces.some(name => target === name || target.startsWith(name + '/')) && declared.get(entry.path) !== target)
      throw Error('dependency_cache_workspace_links');
  }
}
async function freshWorkspaceRoots(root, workspaces) {
  const rootStat = await fs.lstat(root);
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) throw Error('dependency_cache_workspace_source');
  const real = await fs.realpath(root);
  for (const workspace of workspaces) {
    let target = real;
    for (const part of workspace.split('/')) {
      target = path.join(target, part); const stat = await fs.lstat(target);
      if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error('dependency_cache_workspace_source');
    }
    const manifest = await fs.lstat(path.join(target, 'package.json'));
    if (!manifest.isFile() || manifest.isSymbolicLink()) throw Error('dependency_cache_workspace_source');
  }
}
/** Capture immediately after npm ci, before any source-controlled script executes. */
/** @param {{format?: number, workspaceLinks?: Record<string, string>}} [options] */
export async function packDependencies(root, scope, workspaces = [], { format = 2, workspaceLinks = undefined } = {}) {
  if (!validWorkspaces(workspaces)) throw Error('dependency_cache_scope');
  if (![2, 3].includes(format)) throw Error('dependency_cache_scope');
  if (format === 3) await freshWorkspaceRoots(root, workspaces);
  const entries = [];
  async function walk(directory, prefix) {
    for (const item of await fs.readdir(directory, { withFileTypes: true })) {
      const name = prefix + '/' + item.name, target = path.join(directory, item.name), stat = await fs.lstat(target);
      if (stat.isDirectory()) { entries.push({ path: name, kind: 'directory' }); await walk(target, name); }
      else if (stat.isSymbolicLink()) entries.push({ path: name, kind: 'link', target: await fs.readlink(target) });
      else if (stat.isFile() && stat.nlink === 1) entries.push({ path: name, kind: 'file', mode: stat.mode & 0o111 ? 0o755 : 0o644, size: stat.size });
      else throw Error('dependency_cache_invalid');
      if (entries.length > 50000) throw Error('dependency_cache_limit');
    }
  }
  await walk(path.join(root, 'node_modules'), 'node_modules'); validate(entries, workspaces);
  if (format === 3) exactWorkspaceLinks(entries, workspaces, workspaceLinks);
  const header = Buffer.from(JSON.stringify({ format, scope, workspaces, ...(format === 3 ? { workspace_links: workspaceLinks } : {}), runtime: await runtimeIdentity(), entries }));
  if (header.length > MAX_HEADER_BYTES) throw Error('dependency_cache_limit');
  const length = Buffer.alloc(4); length.writeUInt32BE(header.length);
  async function* payload() {
    yield format === 3 ? INSTALL_DEPENDENCY_CACHE_MAGIC : DEPENDENCY_CACHE_MAGIC; yield length; yield header;
    for (const entry of entries) if (entry.kind === 'file') {
      let count = 0;
      for await (const chunk of createReadStream(path.join(root, entry.path))) { count += chunk.length; if (count > entry.size) throw Error('dependency_cache_changed'); yield chunk; }
      if (count !== entry.size) throw Error('dependency_cache_changed');
    }
  }
  const source = Readable.from(payload()), zip = createGzip({ level: 6 });
  source.on('error', error => zip.destroy(error)); source.pipe(zip);
  const chunks = []; let size = 0;
  try {
    for await (const chunk of zip) { size += chunk.length; if (size > MAX_DEPENDENCY_CACHE_BYTES) throw Error('dependency_cache_limit'); chunks.push(chunk); }
    return Buffer.concat(chunks, size);
  } finally { source.destroy(); zip.destroy(); }
}
class CacheReader {
  constructor(stream) { this.iterator = stream[Symbol.asyncIterator](); this.pending = Buffer.alloc(0); this.total = 0; }
  async more() {
    const next = await this.iterator.next(); if (next.done) return false;
    this.total += next.value.length;
    if (this.total > MAX_DECODED_BYTES + MAX_HEADER_BYTES + 1024) throw Error('dependency_cache_limit');
    this.pending = next.value; return true;
  }
  async take(size) {
    const parts = []; let left = size;
    while (left) {
      if (!this.pending.length && !await this.more()) throw Error('dependency_cache_truncated');
      const part = this.pending.subarray(0, Math.min(left, this.pending.length));
      parts.push(part); this.pending = this.pending.subarray(part.length); left -= part.length;
    }
    return Buffer.concat(parts, size);
  }
  async file(handle, size) {
    let left = size;
    while (left) {
      if (!this.pending.length && !await this.more()) throw Error('dependency_cache_truncated');
      const part = this.pending.subarray(0, Math.min(left, this.pending.length));
      // FileHandle.write may complete only part of a buffer.
      let offset = 0;
      while (offset < part.length) { const result = await handle.write(part, offset); if (!result.bytesWritten) throw Error('dependency_cache_write'); offset += result.bytesWritten; }
      this.pending = this.pending.subarray(part.length); left -= part.length;
    }
  }
  async end() { if (this.pending.length || await this.more()) throw Error('dependency_cache_trailing_bytes'); }
}
/** Validate header/paths before writing; stream files and create links last. */
/** @param {{format?: number, workspaceLinks?: Record<string, string>}} [options] */
export async function restoreDependencies(root, bytes, scope, expectedHash, workspaces = [], { format = 2, workspaceLinks = undefined } = {}) {
  if (!validWorkspaces(workspaces)) throw Error('dependency_cache_scope');
  if (![2, 3].includes(format)) throw Error('dependency_cache_scope');
  if (bytes.length > MAX_DEPENDENCY_CACHE_BYTES || createHash('sha256').update(bytes).digest('hex') !== expectedHash) throw Error('dependency_cache_integrity');
  const source = Readable.from([bytes]), unzip = createGunzip(); source.on('error', error => unzip.destroy(error)); source.pipe(unzip);
  const reader = new CacheReader(unzip), directory = path.join(root, 'node_modules'); let created = false;
  try {
    const magic = format === 3 ? INSTALL_DEPENDENCY_CACHE_MAGIC : DEPENDENCY_CACHE_MAGIC;
    if (!(await reader.take(magic.length)).equals(magic)) throw Error('dependency_cache_invalid');
    const length = (await reader.take(4)).readUInt32BE(0);
    if (!length || length > MAX_HEADER_BYTES) throw Error('dependency_cache_limit');
    const value = JSON.parse((await reader.take(length)).toString('utf8'));
    if (value.format !== format || value.scope !== scope || JSON.stringify(value.workspaces) !== JSON.stringify(workspaces) || JSON.stringify(value.runtime) !== JSON.stringify(await runtimeIdentity())) throw Error('dependency_cache_scope');
    validate(value.entries, workspaces);
    if (format === 3) {
      if (JSON.stringify(value.workspace_links) !== JSON.stringify(workspaceLinks)) throw Error('dependency_cache_workspace_links');
      exactWorkspaceLinks(value.entries, workspaces, workspaceLinks);
      await freshWorkspaceRoots(root, workspaces);
    }
    await fs.mkdir(directory); created = true;
    for (const entry of value.entries) if (entry.kind === 'directory') await fs.mkdir(path.join(root, entry.path), { recursive: true });
    for (const entry of value.entries) if (entry.kind === 'file') {
      const target = path.join(root, entry.path); await fs.mkdir(path.dirname(target), { recursive: true });
      const handle = await fs.open(target, 'wx', entry.mode);
      try { await reader.file(handle, entry.size); } finally { await handle.close(); }
    }
    await reader.end();
    for (const entry of value.entries) if (entry.kind === 'link') {
      const target = path.join(root, entry.path); await fs.mkdir(path.dirname(target), { recursive: true }); await fs.symlink(entry.target, target);
    }
  } catch (error) { if (created) await fs.rm(directory, { recursive: true, force: true }); throw error; }
  finally { source.destroy(); unzip.destroy(); }
}
