import fs from 'node:fs/promises';
import path from 'node:path';

/**
 * The registered agent: where it belongs and its secret. Stored once per
 * computer; the secret is never logged and never passed to a build container.
 * @typedef {{ portal: string, agent_id: string, org_id: string, site_id: string | null, agent_secret: string, name: string, scope_type: 'organization' | 'site', org_name?: string, site_name?: string, registered_at: string }} AgentCredential
 */

const FIELDS = ['portal', 'agent_id', 'org_id', 'agent_secret', 'name', 'scope_type'];
export function validCredential(value) {
  return Boolean(value) && FIELDS.every(key => typeof value[key] === 'string' && value[key]) && ['organization', 'site'].includes(value.scope_type);
}

/** Write a file only its owner can read, replacing any previous one atomically. */
async function writePrivate(file, bytes, disk) {
  await disk.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const pending = `${file}.${process.pid}.tmp`;
  await disk.writeFile(pending, bytes, { mode: 0o600, flag: 'w' });
  await disk.chmod(pending, 0o600);
  await disk.rename(pending, file);
}

async function readOptional(file, disk) {
  try { return await disk.readFile(file); } catch (error) { if (error?.code === 'ENOENT') return null; throw error; }
}

/**
 * Headless storage: a JSON file with mode 0600 in a 0700 directory under the
 * user's configuration directory. On Windows the file inherits the profile's
 * ACL, which is private to the user by default.
 */
export class FileCredentialStore {
  constructor(file, disk = fs) { this.file = file; this.disk = disk; this.kind = 'file'; }
  async load() {
    const bytes = await readOptional(this.file, this.disk);
    if (!bytes) return null;
    const stat = await this.disk.stat(this.file);
    if (process.platform !== 'win32' && (stat.mode & 0o077) !== 0) throw Error(`${this.file} is readable by other users; remove it and sign in again.`);
    const value = JSON.parse(bytes.toString('utf8'));
    return validCredential(value) ? value : null;
  }
  async save(credential) {
    if (!validCredential(credential)) throw new TypeError('Incomplete agent credential');
    await writePrivate(this.file, Buffer.from(JSON.stringify(credential, null, 2) + '\n'), this.disk);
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
  constructor(file, cipher, disk = fs) { this.file = file; this.cipher = cipher; this.disk = disk; this.kind = 'encrypted'; }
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
    await writePrivate(this.file, this.cipher.encrypt(JSON.stringify(credential)), this.disk);
  }
  async clear() { await this.disk.rm(this.file, { force: true }); }
}

/** Non-secret preferences shared by the window and the CLI. */
export class SettingsStore {
  constructor(file, disk = fs) { this.file = file; this.disk = disk; }
  async load() {
    const bytes = await readOptional(this.file, this.disk);
    try { return bytes ? JSON.parse(bytes.toString('utf8')) : {}; } catch { return {}; }
  }
  async update(patch) {
    const next = { ...await this.load(), ...patch };
    await writePrivate(this.file, Buffer.from(JSON.stringify(next, null, 2) + '\n'), this.disk);
    return next;
  }
}
