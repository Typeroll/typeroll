import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
const MAX_BYTES = 100000;
const checksum = bytes => createHash('sha256').update(bytes).digest('hex');
function locations(root, digest) {
  if (!/^[a-f0-9]{64}$/.test(digest)) throw Error('integrity_failed');
  const directories = ['node_modules', 'node_modules/.cache', 'node_modules/.cache/typeroll-sandbox'].map(name => path.join(root, name));
  return { directories, file: path.join(directories.at(-1), digest + '.deb') };
}
async function directory(target, create) {
  if (create) await fs.mkdir(target).catch(error => { if (error.code !== 'EEXIST') throw error; });
  let stat;
  try { stat = await fs.lstat(target); } catch (error) { if (!create && error.code === 'ENOENT') return false; throw error; }
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error('integrity_failed');
  return true;
}
/** An inert private dependency-cache entry, never executable before its pin is verified again. */
export async function readCachedSandbox(root, digest) {
  const { directories, file } = locations(root, digest);
  for (const target of directories) if (!await directory(target, false)) return null;
  let stat;
  try { stat = await fs.lstat(file); } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size < 1 || stat.size > MAX_BYTES) throw Error('integrity_failed');
  const bytes = await fs.readFile(file);
  if (bytes.length !== stat.size || checksum(bytes) !== digest) throw Error('integrity_failed');
  return bytes;
}
/** Capture only before source scripts run; existing dependency framing retains its whole-package bytes. */
export async function cacheSandbox(root, bytes, digest) {
  if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.length > MAX_BYTES || checksum(bytes) !== digest) throw Error('integrity_failed');
  const { directories, file } = locations(root, digest);
  for (const target of directories) await directory(target, true);
  const previous = await readCachedSandbox(root, digest);
  if (previous) return;
  await fs.writeFile(file, bytes, { flag: 'wx', mode: 0o644 });
  await readCachedSandbox(root, digest);
}
