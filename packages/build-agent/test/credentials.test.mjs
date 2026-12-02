import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { EncryptedCredentialStore, FileCredentialStore, SettingsStore } from '../src/core/credentials.mjs';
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
