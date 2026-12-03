import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { guardHandlers, trustedSender } from '../src/electron/ipc-trust.mjs';

const rendererFile = path.resolve('/Applications/Typeroll Build Agent.app/Contents/Resources/app.asar/src/electron/renderer/index.html');
const expected = { webContentsId: 7, rendererFile };
const event = (overrides = {}) => ({ sender: { id: 7 }, senderFrame: { url: pathToFileURL(rendererFile).href, parent: null }, ...overrides });

test('only the app window\'s top frame on the bundled page may call the agent', () => {
  assert.equal(trustedSender(event(), expected), true);
  assert.equal(trustedSender(event({ sender: { id: 8 } }), expected), false, 'another web contents');
  assert.equal(trustedSender(event({ senderFrame: { url: pathToFileURL(rendererFile).href, parent: {} } }), expected), false, 'a subframe');
  assert.equal(trustedSender(event({ senderFrame: { url: 'https://evil.example/', parent: null } }), expected), false, 'a navigated frame');
  assert.equal(trustedSender(event({ senderFrame: { url: pathToFileURL('/tmp/index.html').href, parent: null } }), expected), false, 'another local file');
  assert.equal(trustedSender(event({ senderFrame: { url: `${pathToFileURL(rendererFile).href}?x=1`, parent: null } }), expected), false);
  assert.equal(trustedSender(event({ senderFrame: null }), expected), false, 'a frame that is gone');
  assert.equal(trustedSender(event(), { ...expected, webContentsId: undefined }), false, 'no window');
});

test('guarded handlers refuse untrusted senders without running', async () => {
  let ran = 0;
  const guarded = guardHandlers({ 'agent:sign-out': () => { ran++; return 'ok'; } }, () => expected);
  assert.equal(guarded['agent:sign-out'](event()), 'ok');
  assert.throws(() => guarded['agent:sign-out'](event({ sender: { id: 9 } })), /Refused agent:sign-out/);
  assert.equal(ran, 1);
});

test('main.mjs takes the single-instance lock and guards every handler', async () => {
  const source = await (await import('node:fs/promises')).readFile(new URL('../src/electron/main.mjs', import.meta.url), 'utf8');
  assert.match(source, /if \(!app\.requestSingleInstanceLock\(\)\) app\.exit\(0\);/);
  assert.match(source, /guardHandlers\(handlers,/);
  assert.equal((source.match(/ipcMain\.handle\(/g) ?? []).length, 1, 'handlers are registered only through the guard');
});
