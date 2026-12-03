// Typeroll Build Agent window. The agent itself lives in src/core and runs
// the same way headless (bin/typeroll-build-agent.mjs).
import { app, BrowserWindow, clipboard, dialog, ipcMain, safeStorage, shell } from 'electron';
import electronUpdater from 'electron-updater';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openSystemBrowser } from '../core/browser.mjs';
import { EncryptedCredentialStore, SettingsStore } from '../core/credentials.mjs';
import os from 'node:os';
import { AgentService } from '../core/service.mjs';
import { RELEASE_TAG, UpdateController, releasePageUrl, runningAppSignature, updatePolicy } from '../core/updates.mjs';
import { SetupAssistant } from '../core/setup/assistant.mjs';
import { SettingsStore as Settings } from '../core/credentials.mjs';
import { guardHandlers } from './ipc-trust.mjs';
import { MockService } from './mock.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const pkg = JSON.parse(await fs.readFile(path.join(here, '../../package.json'), 'utf8'));
const mock = process.argv.includes('--mock') || process.env.TYPEROLL_AGENT_MOCK === '1';
const screenshot = process.argv.find(arg => arg.startsWith('--screenshot='))?.slice('--screenshot='.length);
const rendererFile = path.join(here, 'renderer/index.html');
if (process.env.TYPEROLL_BUILD_AGENT_HOME) app.setPath('userData', path.resolve(process.env.TYPEROLL_BUILD_AGENT_HOME));
// Mocked windows (screenshots) never share the real app's data, lock or sign-in.
else if (mock) app.setPath('userData', await fs.mkdtemp(path.join(os.tmpdir(), 'typeroll-build-agent-mock-')));

// One app per configuration directory: two would claim with the same credential and fight over the same containers.
if (!app.requestSingleInstanceLock()) app.exit(0);

/** Electron safeStorage, refusing Linux's plain-text fallback. */
const cipher = {
  isAvailable: () => safeStorage.isEncryptionAvailable() && (process.platform !== 'linux' || safeStorage.getSelectedStorageBackend() !== 'basic_text'),
  encrypt: text => safeStorage.encryptString(text),
  decrypt: bytes => safeStorage.decryptString(bytes),
};

let window = null, service = null, updates = null, setup = null, signInAbort = null, quitting = false;

/** The guided setup for a missing or stopped container engine. */
function createSetup() {
  const userData = app.getPath('userData');
  const assistant = new SetupAssistant({ dataDir: userData, stateFile: path.join(userData, 'setup.json'), settings: new Settings(path.join(userData, 'settings.json')),
    refreshEngine: choice => service.refreshEngine(choice), sandboxStatus: () => service.snapshot().sandbox, log: message => service.log(message) });
  assistant.on('change', state => service.setSetupState(state));
  return assistant;
}

/**
 * Updates from this version's GitHub releases. Only a release the operating
 * system verifies as Autopilot Sverige AB's updates itself (electron-updater):
 * a notarized macOS app, or a Windows app with a valid Authenticode signature
 * whose app-update.yml names that publisher. Linux and any other copy are
 * told about a newer release and where to download it (updatePolicy).
 */
async function createUpdates() {
  const policy = await updatePolicy({ platform: process.platform, packaged: app.isPackaged, signature: runningAppSignature() });
  let updater;
  if (policy.mode === 'auto') {
    updater = electronUpdater.autoUpdater;
    updater.autoDownload = true;
    updater.autoInstallOnAppQuit = true;
    updater.logger = { info: message => console.log(message), warn: message => console.warn(message), error: message => console.error(message), debug: () => {} };
  } else if (policy.reason) service.log(`Automatic updates: ${policy.reason}`);
  const controller = new UpdateController({ currentVersion: pkg.version, updater, mode: policy.mode, ...(policy.mode === 'disabled' ? { disabledReason: policy.reason } : { notice: policy.reason }),
    serverLatest: () => service.versionGate?.latest_version ?? null, isBuilding: () => Boolean(service.agent?.active.size),
    drain: () => service.drain(), resume: () => service.startAgent(), log: message => service.log(message) });
  controller.on('change', state => { if (state.status === 'installing') quitting = true; service.setUpdateState(state); });
  service.setUpdateState(controller.state);
  service.on('version', gate => controller.onServerVersion(gate));
  return controller;
}

function createService() {
  if (mock) return new MockService({ signedOut: process.argv.includes('--mock-signed-out'), noSandbox: process.argv.includes('--mock-no-sandbox'), setup: process.argv.includes('--mock-setup') });
  const userData = app.getPath('userData');
  return new AgentService({
    credentials: new EncryptedCredentialStore(path.join(userData, 'agent-credential.bin'), cipher),
    settings: new SettingsStore(path.join(userData, 'settings.json')),
    contextDir: app.isPackaged ? path.join(process.resourcesPath, 'container') : path.join(here, '../../container/.context'),
    appVersion: pkg.version, openBrowser: openSystemBrowser, log: message => console.log(message),
  });
}

let pending = null;
function publish() {
  if (pending) return;
  pending = setTimeout(() => { pending = null; window?.webContents.send('agent:change', service.snapshot()); }, 200);
}

function createWindow() {
  window = new BrowserWindow({
    width: 1120, height: 820, minWidth: 820, minHeight: 600, title: 'Typeroll Build Agent', backgroundColor: '#fafaf9', show: !screenshot,
    // macOS and Windows use the packaged application's icon.
    ...(process.platform === 'linux' ? { icon: path.join(here, 'renderer/brand/icon.png') } : {}),
    webPreferences: { preload: path.join(here, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false },
  });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', event => event.preventDefault());
  window.on('closed', () => { window = null; });
  window.loadFile(rendererFile);
  if (screenshot) window.webContents.once('did-finish-load', () => setTimeout(async () => {
    // The whole page, beyond the visible window, through the DevTools protocol.
    const debug = window.webContents.debugger; debug.attach('1.3');
    const { cssContentSize: size } = await debug.sendCommand('Page.getLayoutMetrics');
    const { data } = await debug.sendCommand('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: { x: 0, y: 0, width: size.width, height: size.height, scale: 1 } });
    await fs.mkdir(path.dirname(screenshot), { recursive: true });
    await fs.writeFile(screenshot, Buffer.from(data, 'base64'));
    console.log(`Saved ${screenshot}`);
    quitting = true; app.quit();
  }, 1200));
}

const handlers = {
  'agent:snapshot': () => service.snapshot(),
  'agent:sign-in': async (_event, input) => {
    signInAbort = new AbortController();
    const scopeType = input?.scopeType === 'site' ? 'site' : 'organization';
    try { await service.signIn({ portal: String(input?.portal ?? ''), scopeType, name: String(input?.name ?? '').trim() || undefined, signal: signInAbort.signal }); return { ok: true }; }
    catch (error) { return { ok: false, error: error.message }; }
    finally { signInAbort = null; }
  },
  'agent:cancel-sign-in': () => { signInAbort?.abort(); },
  'agent:sign-out': async () => {
    if (service.agent?.active.size) {
      const { response } = await dialog.showMessageBox(window, { type: 'warning', buttons: ['Stop builds and sign out', 'Cancel'], defaultId: 1, cancelId: 1,
        message: 'Builds are running on this computer.', detail: 'Signing out stops them and hands them back to the Organization queue.' });
      if (response !== 0) return { ok: false };
    }
    await service.signOut({ force: true }); return { ok: true };
  },
  'agent:pause': () => service.pause(),
  'agent:resume': () => service.resume(),
  'agent:concurrency': (_event, value) => service.setConcurrency(value),
  'agent:refresh-engine': () => service.refreshEngine(),
  'agent:check-updates': () => updates?.check(),
  'setup:detect': () => setup?.detect().then(() => true),
  'setup:run': (_event, id) => setup?.runPath(String(id)).then(() => true),
  'setup:cancel': () => setup?.cancel(),
  'setup:copy': (_event, value) => { clipboard.writeText(String(value).slice(0, 4000)); },
  'agent:open-portal': () => {
    const portal = service.snapshot().credential?.portal ?? service.snapshot().settings.portal;
    if (/^https:\/\//.test(portal)) shell.openExternal(portal);
  },
  // Only the release page of the version the update check found, never a URL from the renderer.
  'agent:open-release': () => {
    const version = service.snapshot().update?.version;
    const url = releasePageUrl(version);
    if (url && RELEASE_TAG.test(`build-agent-v${version}`)) shell.openExternal(url);
  },
};

app.on('second-instance', () => { if (window) { if (window.isMinimized()) window.restore(); window.focus(); } });

app.whenReady().then(async () => {
  service = createService();
  service.on('change', publish);
  // Every call must come from this app's own window, its top frame on the bundled page.
  for (const [channel, handler] of Object.entries(guardHandlers(handlers, () => ({ webContentsId: window?.webContents.id, rendererFile }))))
    ipcMain.handle(channel, handler);
  createWindow();
  if (!mock) {
    updates = await createUpdates();
    setup = createSetup();
    service.init().catch(error => console.error(error)).finally(() => {
      updates.start();
      // Look at once, so the window can offer setup when no engine works (and resume one a restart interrupted).
      setup.detect().catch(error => console.error(error));
    });
  }
  app.on('activate', () => { if (!window) createWindow(); });
});

// Quitting finishes running builds unless the person chooses to stop them.
app.on('before-quit', async event => {
  if (quitting || mock || !service?.agent) return;
  event.preventDefault();
  let force = false;
  if (service.agent.active.size) {
    const { response } = await dialog.showMessageBox(window ?? undefined, { type: 'question', buttons: ['Finish builds, then quit', 'Stop builds now', 'Cancel'], defaultId: 0, cancelId: 2,
      message: `${service.agent.active.size} build(s) are running on this computer.`,
      detail: 'Finishing lets them complete; no new builds start meanwhile. Stopping hands them back to the Organization queue.' });
    if (response === 2) return;
    force = response === 1;
  }
  quitting = true;
  await service.stopAgent({ force }).catch(() => {});
  app.quit();
});

app.on('window-all-closed', () => { if (process.platform !== 'darwin' || screenshot) app.quit(); });
