import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { EncryptedCredentialStore, FileCredentialStore, SettingsStore, privateDirectory, restrictWindowsDirectory } from '../src/core/credentials.mjs';
import { configDirectory } from '../src/core/paths.mjs';

const credential = { portal: 'https://app.typeroll.com', agent_id: 'agt_1', org_id: 'org_1', site_id: null, agent_secret: 'S3cret-value-that-is-long-enough', name: 'Laptop', scope_type: 'organization', registered_at: '2026-12-02T00:00:00.000Z' };
const temp = () => fs.mkdtemp(path.join(os.tmpdir(), 'typeroll-agent-test-'));

test('headless credentials are a 0600 file in a 0700 directory, replaced atomically', { skip: process.platform === 'win32' }, async () => {
  const dir = await temp();
  try {
    const store = new FileCredentialStore(path.join(dir, 'config', 'agent-credential.json'));
    assert.equal(await store.load(), null);
    await store.save(credential);
    assert.equal((await fs.stat(store.file)).mode & 0o777, 0o600);
    assert.equal((await fs.stat(path.dirname(store.file))).mode & 0o777, 0o700);
    assert.deepEqual(await store.load(), credential);
    assert.deepEqual((await fs.readdir(path.dirname(store.file))), ['agent-credential.json']);
    await store.clear();
    assert.equal(await store.load(), null);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('a credential file others can read is refused', { skip: process.platform === 'win32' }, async () => {
  const dir = await temp();
  try {
    const store = new FileCredentialStore(path.join(dir, 'agent-credential.json'));
    await store.save(credential);
    await fs.chmod(store.file, 0o644);
    await assert.rejects(store.load(), /readable by other users/);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('incomplete credentials are never written', async () => {
  const dir = await temp();
  try {
    await assert.rejects(new FileCredentialStore(path.join(dir, 'c.json')).save({ ...credential, agent_secret: '' }), TypeError);
    await assert.rejects(new FileCredentialStore(path.join(dir, 'c.json')).save({ ...credential, scope_type: 'agency' }), TypeError);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('the app stores the credential encrypted at rest with the OS cipher', async () => {
  const dir = await temp();
  try {
    // A stand-in for Electron safeStorage: reversible, and never the plain text.
    const cipher = { available: true, isAvailable() { return this.available; }, encrypt: text => Buffer.from(text).map(byte => byte ^ 0x5a), decrypt: bytes => Buffer.from(bytes).map(byte => byte ^ 0x5a).toString() };
    const store = new EncryptedCredentialStore(path.join(dir, 'agent-credential.bin'), cipher);
    await store.save(credential);
    const raw = await fs.readFile(store.file);
    assert.ok(!raw.includes(Buffer.from(credential.agent_secret)));
    assert.deepEqual(await store.load(), credential);
    cipher.available = false;
    await assert.rejects(store.save(credential), /No secure storage/);
    await assert.rejects(store.load(), /cannot decrypt/);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('settings merge and survive a corrupt file', async () => {
  const dir = await temp();
  try {
    const settings = new SettingsStore(path.join(dir, 'settings.json'));
    assert.deepEqual(await settings.load(), {});
    await settings.update({ concurrency: 3 });
    assert.deepEqual(await settings.update({ paused: true }), { concurrency: 3, paused: true });
    await fs.writeFile(settings.file, '{');
    assert.deepEqual(await settings.load(), {});
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('the configuration directory matches Electron userData on each platform', () => {
  assert.equal(configDirectory({ platform: 'darwin', env: {}, home: '/Users/a' }), '/Users/a/Library/Application Support/Typeroll Build Agent');
  assert.equal(configDirectory({ platform: 'linux', env: {}, home: '/home/a' }), '/home/a/.config/Typeroll Build Agent');
  assert.equal(configDirectory({ platform: 'linux', env: { XDG_CONFIG_HOME: '/x' }, home: '/home/a' }), '/x/Typeroll Build Agent');
  assert.ok(configDirectory({ platform: 'win32', env: { APPDATA: 'C:\\Users\\a\\AppData\\Roaming' }, home: 'C:\\Users\\a' }).endsWith('Typeroll Build Agent'));
  assert.equal(configDirectory({ platform: 'linux', env: { TYPEROLL_BUILD_AGENT_HOME: '/srv/agent' } }), '/srv/agent');
});

test('the pending file has a fresh random name and is created exclusively, never written through an existing file', async () => {
  const dir = await temp();
  try {
    const writes = [];
    const disk = { ...fs, writeFile: async (name, bytes, options) => { writes.push({ name, flag: options.flag }); return fs.writeFile(name, bytes, options); } };
    const store = new FileCredentialStore(path.join(dir, 'agent-credential.json'), disk);
    await store.save(credential); await store.save(credential);
    assert.deepEqual(writes.map(write => write.flag), ['wx', 'wx']);
    assert.notEqual(writes[0].name, writes[1].name);
    for (const write of writes) assert.match(path.basename(write.name), /^\.agent-credential\.json\.[a-f0-9]{24}\.tmp$/);
    assert.ok(!writes[0].name.includes(String(process.pid)), 'not predictable from the process id');
    assert.deepEqual(await fs.readdir(dir), ['agent-credential.json'], 'nothing pending is left behind');
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('the credential directory is tightened to 0700, and a link or another owner is refused', { skip: process.platform === 'win32' }, async () => {
  const dir = await temp();
  try {
    const loose = path.join(dir, 'loose');
    await fs.mkdir(loose, { mode: 0o755 }); await fs.chmod(loose, 0o755);
    await new FileCredentialStore(path.join(loose, 'agent-credential.json')).save(credential);
    assert.equal((await fs.stat(loose)).mode & 0o777, 0o700);
    await fs.mkdir(path.join(dir, 'real'));
    await fs.symlink(path.join(dir, 'real'), path.join(dir, 'link'));
    await assert.rejects(new FileCredentialStore(path.join(dir, 'link', 'agent-credential.json')).save(credential), /not a directory/);
    await assert.rejects(new FileCredentialStore(path.join(dir, 'other', 'c.json'), fs, { uid: process.getuid() + 1 }).save(credential), /belongs to another user/);
    const store = new FileCredentialStore(path.join(loose, 'agent-credential.json'), fs, { uid: process.getuid() + 1 });
    await assert.rejects(store.load(), /belongs to another user/);
    await fs.rm(store.file); await fs.symlink(path.join(dir, 'real'), store.file);
    await assert.rejects(new FileCredentialStore(store.file).load(), /not a regular file/);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('Windows: the directory ACL is limited to this account and SYSTEM, without a shell', async () => {
  const calls = [];
  const exec = async (binary, args) => { calls.push([binary, ...args]); return binary === 'whoami' ? { code: 0, stdout: '"desktop-1\\ada","S-1-5-21-1-2-3-1001"\r\n' } : { code: 0, stdout: 'processed 1 file' }; };
  await restrictWindowsDirectory('C:\\Users\\ada\\AppData\\Roaming\\Typeroll Build Agent', exec);
  assert.deepEqual(calls[1], ['icacls', 'C:\\Users\\ada\\AppData\\Roaming\\Typeroll Build Agent', '/inheritance:r', '/grant:r', '*S-1-5-21-1-2-3-1001:(OI)(CI)F', '*S-1-5-18:(OI)(CI)F']);
  await assert.rejects(restrictWindowsDirectory('C:\\x', async () => ({ code: 0, stdout: 'garbage' })), /Could not find this account/);
  const dir = await temp();
  try {
    calls.length = 0;
    await privateDirectory(path.join(dir, 'win'), { platform: 'win32', exec });
    assert.equal(calls.filter(call => call[0] === 'icacls').length, 1);
    await privateDirectory(path.join(dir, 'win'), { platform: 'win32', exec });
    assert.equal(calls.filter(call => call[0] === 'icacls').length, 1, 'once per directory');
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});
