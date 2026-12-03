import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { execCommand } from './process.mjs';

/**
 * The registered agent: where it belongs and its secret. Stored once per
 * computer; the secret is never logged and never passed to a build container.
 * @typedef {{ portal: string, agent_id: string, org_id: string, site_id: string | null, agent_secret: string, name: string, scope_type: 'organization' | 'site', org_name?: string, site_name?: string, registered_at: string }} AgentCredential
 */

const FIELDS = ['portal', 'agent_id', 'org_id', 'agent_secret', 'name', 'scope_type'];
export function validCredential(value) {
  return Boolean(value) && FIELDS.every(key => typeof value[key] === 'string' && value[key]) && ['organization', 'site'].includes(value.scope_type)
    && (value.expires_at === undefined || value.expires_at === null || typeof value.expires_at === 'string');
}

/**
 * Windows: the directory's ACL grants only this user (by SID) and SYSTEM, with
 * inheritance from the profile removed. icacls runs without a shell.
 */
export async function restrictWindowsDirectory(dir, exec = execCommand) {
  const who = await exec('whoami', ['/user', '/fo', 'csv', '/nh'], { timeout: 20_000 });
  const sid = /"(S-1-[0-9-]+)"\s*$/.exec(String(who.stdout ?? '').trim())?.[1];
  if (who.code !== 0 || !sid) throw Error('Could not find this account to protect the sign-in folder.');
  const result = await exec('icacls', [dir, '/inheritance:r', '/grant:r', `*${sid}:(OI)(CI)F`, '*S-1-5-18:(OI)(CI)F'], { timeout: 20_000 });
  if (result.code !== 0) throw Error(`Could not protect ${dir}: ${String(result.stderr || result.stdout || '').trim().split('\n')[0]}`);
}

/**
 * The directory holding a private file: created 0700, a real directory (never
 * a symlink), owned by this user, and tightened to 0700 if it was looser. On
 * Windows its ACL is limited to this user.
 */
const restrictedWindowsDirectories = new Set();
export async function privateDirectory(dir, { disk = fs, platform = process.platform, uid = process.getuid?.(), exec = execCommand } = {}) {
  await disk.mkdir(dir, { recursive: true, mode: 0o700 });
  const stat = await disk.lstat(dir);
  if (stat.isSymbolicLink() || !stat.isDirectory()) throw Error(`${dir} is not a directory; remove it and sign in again.`);
  if (platform === 'win32') {
    // Once per directory and process: icacls is slow and the ACL does not loosen by itself.
    if (!restrictedWindowsDirectories.has(dir)) { await restrictWindowsDirectory(dir, exec); restrictedWindowsDirectories.add(dir); }
    return;
  }
  if (uid !== undefined && stat.uid !== uid) throw Error(`${dir} belongs to another user; remove it and sign in again.`);
  if ((stat.mode & 0o077) !== 0) await disk.chmod(dir, 0o700);
}

/** Write a file only its owner can read, replacing any previous one atomically. */
async function writePrivate(file, bytes, disk, options = {}) {
  await privateDirectory(path.dirname(file), { disk, ...options });
  // A fresh random name, created exclusively: an existing file or link there is never written through.
  const pending = path.join(path.dirname(file), `.${path.basename(file)}.${randomBytes(12).toString('hex')}.tmp`);
  try {
    await disk.writeFile(pending, bytes, { mode: 0o600, flag: 'wx' });
    await disk.chmod(pending, 0o600);
    await disk.rename(pending, file);
  } catch (error) { await disk.rm(pending, { force: true }).catch(() => {}); throw error; }
}

async function readOptional(file, disk) {
  try { return await disk.readFile(file); } catch (error) { if (error?.code === 'ENOENT') return null; throw error; }
}

/**
 * Headless storage: a JSON file with mode 0600 in a 0700 directory, owned by
 * this user, under the user's configuration directory. On Windows the
 * directory's ACL is limited to this user and SYSTEM.
 */
export class FileCredentialStore {
  constructor(file, disk = fs, options = {}) { this.file = file; this.disk = disk; this.options = options; this.kind = 'file'; }
  async load() {
    let stat;
    try { stat = await this.disk.lstat(this.file); } catch (error) { if (error?.code === 'ENOENT') return null; throw error; }
    const platform = this.options.platform ?? process.platform, uid = this.options.uid ?? process.getuid?.();
    if (stat.isSymbolicLink() || !stat.isFile()) throw Error(`${this.file} is not a regular file; remove it and sign in again.`);
    if (platform !== 'win32' && (stat.mode & 0o077) !== 0) throw Error(`${this.file} is readable by other users; remove it and sign in again.`);
    if (platform !== 'win32' && uid !== undefined && stat.uid !== uid) throw Error(`${this.file} belongs to another user; remove it and sign in again.`);
    const bytes = await readOptional(this.file, this.disk);
    if (!bytes) return null;
    const value = JSON.parse(bytes.toString('utf8'));
    return validCredential(value) ? value : null;
  }
  async save(credential) {
    if (!validCredential(credential)) throw new TypeError('Incomplete agent credential');
    await writePrivate(this.file, Buffer.from(JSON.stringify(credential, null, 2) + '\n'), this.disk, this.options);
  }
  async clear() { await this.disk.rm(this.file, { force: true }); }
}

/**
 * Encrypted at rest with an OS-backed cipher, Electron's safeStorage in the
 * app (Keychain, DPAPI, libsecret/kwallet). The cipher is injected so this
 * module never imports Electron. Refuses to store anything when the OS offers
 * no real encryption (safeStorage's plain-text fallback on some Linux desktops).
 * @param {{ isAvailable(): boolean, encrypt(text: string): Buffer, decrypt(bytes: Buffer): string }} cipher
 */
export class EncryptedCredentialStore {
  constructor(file, cipher, disk = fs, options = {}) { this.file = file; this.cipher = cipher; this.disk = disk; this.options = options; this.kind = 'encrypted'; }
  async load() {
    const bytes = await readOptional(this.file, this.disk);
    if (!bytes) return null;
    if (!this.cipher.isAvailable()) throw Error('This computer cannot decrypt the saved sign-in right now.');
    const value = JSON.parse(this.cipher.decrypt(bytes));
    return validCredential(value) ? value : null;
  }
  async save(credential) {
    if (!validCredential(credential)) throw new TypeError('Incomplete agent credential');
    if (!this.cipher.isAvailable()) throw Error('No secure storage is available on this computer, so the sign-in cannot be saved.');
    await writePrivate(this.file, this.cipher.encrypt(JSON.stringify(credential)), this.disk, this.options);
  }
  async clear() { await this.disk.rm(this.file, { force: true }); }
}

/** Non-secret preferences shared by the window and the CLI. */
export class SettingsStore {
  constructor(file, disk = fs, options = {}) { this.file = file; this.disk = disk; this.options = options; }
  async load() {
    const bytes = await readOptional(this.file, this.disk);
    try { return bytes ? JSON.parse(bytes.toString('utf8')) : {}; } catch { return {}; }
  }
  async update(patch) {
    const next = { ...await this.load(), ...patch };
    await writePrivate(this.file, Buffer.from(JSON.stringify(next, null, 2) + '\n'), this.disk, this.options);
    return next;
  }
}
