// The guided setup: detect, recommend, and on the person's click run one
// path step by step, persisting progress so it resumes after a restart.
import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execCommand } from '../process.mjs';
import { detectEnvironment } from './detect.mjs';
import { sandboxExplanation, setupPlan } from './plan.mjs';
import { LIMA_INSTANCE, downloadVerified, elevatedWslInstall, limaCommands, limaDockerWrapper, linuxInstallCommands, managedPaths, pinFor, pkexec, subordinateIdsCommand, validLinuxUser, windowsPodmanCommands } from './runtimes.mjs';

const ENGINE_OF = { 'docker-desktop': 'docker', orbstack: 'docker', colima: 'docker', 'rancher-desktop': 'docker', dockerd: 'docker', podman: 'podman' };

async function findFile(root, name, depth = 4) {
  for (const entry of await fs.readdir(root, { withFileTypes: true }).catch(() => [])) {
    const target = path.join(root, entry.name);
    if (entry.isFile() && entry.name.toLowerCase() === name) return target;
    if (entry.isDirectory() && depth > 0) { const found = await findFile(target, name, depth - 1); if (found) return found; }
  }
  return null;
}

/**
 * state.status: idle | detecting | detected | running | needs_restart | manual | ready | failed | cancelled
 * state.steps: { [stepId]: 'pending' | 'running' | 'done' | 'failed' }, state.progress: { received, total } while downloading.
 */
export class SetupAssistant extends EventEmitter {
  /**
   * @param {{ dataDir: string, stateFile: string, settings: import('../credentials.mjs').SettingsStore, refreshEngine: () => Promise<any>, sandboxStatus: () => any,
   *   run?: typeof execCommand, fetchImpl?: typeof fetch, platform?: string, arch?: string, disk?: typeof fs, detect?: typeof detectEnvironment, log?: (message: string) => void }} options
   */
  constructor({ dataDir, stateFile, settings, refreshEngine, sandboxStatus, run = (binary, args, options) => execCommand(binary, args, { timeout: 60_000, ...options }), fetchImpl = fetch,
    platform = process.platform, arch = process.arch, disk = fs, detect = detectEnvironment, log = () => {} }) {
    super();
    Object.assign(this, { dataDir, stateFile, settings, refreshEngine, sandboxStatus, run, fetchImpl, platform, arch, disk, detectImpl: detect, log });
    this.state = { status: 'idle', steps: {} };
  }

  #set(patch) { this.state = { ...this.state, ...patch }; this.emit('change', this.state); }
  async #persist(patch) {
    const saved = { ...await this.#saved(), ...patch, updated_at: new Date().toISOString() };
    await this.disk.mkdir(path.dirname(this.stateFile), { recursive: true });
    await this.disk.writeFile(this.stateFile, JSON.stringify(saved, null, 2));
    return saved;
  }
  async #saved() { try { return JSON.parse(await this.disk.readFile(this.stateFile, 'utf8')); } catch { return {}; } }

  /** Is the app-managed runtime installed and running? */
  async managedStatus() {
    const paths = managedPaths(this.dataDir);
    if (this.platform === 'darwin') {
      const { limactl, env, status } = limaCommands(this.dataDir);
      if (!await this.disk.access(limactl).then(() => true, () => false)) return null;
      const listed = await this.run(status[0], status[1], { env: { ...process.env, ...env } });
      const instance = String(listed.stdout ?? '').split('\n').map(line => { try { return JSON.parse(line); } catch { return null; } }).find(item => item?.name === LIMA_INSTANCE);
      return { kind: 'lima', installed: Boolean(instance), running: instance?.status === 'Running', bin: paths.bin, env };
    }
    if (this.platform === 'win32') {
      const podman = await findFile(paths.podman, 'podman.exe');
      return podman ? { kind: 'podman', installed: true, running: false, bin: path.dirname(podman), env: windowsPodmanCommands(this.dataDir).env } : null;
    }
    return null;
  }

  /** Detect and plan. Never asks for anything. Resumes a path a restart interrupted. */
  async detect() {
    this.#set({ status: 'detecting' });
    const managed = await this.managedStatus();
    const env = await this.detectImpl({ platform: this.platform, arch: this.arch, user: os.userInfo().username, uid: process.getuid?.(), home: os.homedir(),
      run: (binary, args) => this.run(binary, args), exists: name => this.disk.access(name).then(() => true, () => false),
      readFile: name => this.disk.readFile(name, 'utf8').catch(() => null), managed });
    const plan = setupPlan(env), saved = await this.#saved();
    const resume = saved.awaiting_restart && saved.path ? saved.path : null;
    this.#set({ status: plan.status === 'ready' && !resume ? 'detected' : 'detected', environment: env, plan, resume, sandbox: this.sandboxStatus() });
    if (resume === 'wsl:enable' && env.wsl?.installed) { await this.#persist({ awaiting_restart: false, path: null }); this.#set({ resume: null, notice: 'WSL 2 is on. Continue with Podman.' }); }
    return this.state;
  }

  cancel() { this.abort?.abort(); }

  async #step(id, work) {
    if (this.abort.signal.aborted) throw Object.assign(Error('Cancelled'), { cancelled: true });
    this.#set({ steps: { ...this.state.steps, [id]: 'running' }, current: id });
    try { const result = await work(); this.#set({ steps: { ...this.state.steps, [id]: 'done' } }); await this.#persist({ path: this.state.path, completed: Object.keys(this.state.steps).filter(key => this.state.steps[key] === 'done') }); return result; }
    catch (error) { this.#set({ steps: { ...this.state.steps, [id]: 'failed' } }); throw error; }
  }

  async #command([binary, args], options = {}) {
    const result = await this.run(binary, args, { timeout: 30 * 60_000, ...options });
    if (result.code !== 0) throw Error(`${path.basename(binary)} failed: ${String(result.stderr || result.error || result.stdout || `exit ${result.code}`).trim().split('\n').slice(-1)[0]}`);
    return result;
  }

  /** Use an engine: remember the choice and let the agent detect it, build the image and probe the sandbox. */
  async #useEngine(engine, runtime = null) {
    await this.settings.update({ engine, runtime });
    await this.#step('probe', () => this.refreshEngine({ engine, runtime }));
    const sandbox = this.sandboxStatus();
    // Ready only when builds can be sandboxed; otherwise the window says why nothing builds here.
    this.#set({ status: sandbox?.sandbox === 'bubblewrap' ? 'ready' : 'detected', sandbox });
    await this.#persist({ path: null, awaiting_restart: false });
  }

  /** Run one path. Called only from the person's click; privileged steps show their command before this. */
  async runPath(id) {
    const entry = this.state.plan?.paths.find(candidate => candidate.id === id);
    if (!entry?.available) throw Error('This setup path is not available here.');
    this.abort = new AbortController();
    this.#set({ status: 'running', path: id, steps: Object.fromEntries(entry.steps.map(step => [step.id, 'pending'])), error: null, progress: null });
    await this.#persist({ path: id });
    try {
      if (id.startsWith('use:')) return await this.#useEngine(ENGINE_OF[id.slice(4)]);
      if (id.startsWith('start:')) {
        const engine = this.state.environment.engines.find(candidate => candidate.name === id.slice(6));
        await this.#step('start', () => this.#command(engine.start));
        return await this.#useEngine(ENGINE_OF[engine.name]);
      }
      if (id === 'managed' || id === 'install:lima' || id === 'install:podman') return await this.#installManaged(id);
      if (id === 'wsl:enable') {
        await this.#step('enable-wsl', () => this.#command(elevatedWslInstall()));
        await this.#persist({ path: id, awaiting_restart: true });
        return this.#set({ status: 'needs_restart', notice: 'Restart Windows to finish turning on WSL 2. This app continues the setup after the restart.' });
      }
      if (id === 'linux:install-podman' || id === 'linux:subids') {
        const user = os.userInfo().username;
        if (id === 'linux:subids' && !validLinuxUser(user)) throw Error('This account name cannot be passed to usermod; ask your administrator to add subordinate ids.');
        const commands = id === 'linux:subids' ? [subordinateIdsCommand(user, this.state.environment.rootless?.files)] : linuxInstallCommands(this.state.environment.distribution.package_manager);
        if (!this.state.environment.admin.pkexec) return this.#set({ status: 'manual', notice: 'Run the command shown in a terminal, then select Check again.' });
        await this.#step(id === 'linux:subids' ? 'subids' : 'install', () => this.#command(pkexec(commands)));
        await this.detect();
        return id === 'linux:install-podman' ? await this.#useEngine('podman') : this.state;
      }
      this.#set({ status: 'manual' });
    } catch (error) {
      this.#set(error.cancelled || this.abort.signal.aborted ? { status: 'cancelled', error: null } : { status: 'failed', error: error.message });
      this.log(`setup ${id} stopped: ${error.message}`);
    }
    return this.state;
  }

  async #installManaged(id) {
    const paths = managedPaths(this.dataDir);
    if (this.platform === 'darwin') {
      const lima = limaCommands(this.dataDir), env = { ...process.env, ...lima.env };
      const installed = await this.disk.access(lima.limactl).then(() => true, () => false);
      if (!installed) {
        const pin = pinFor('lima', 'darwin', this.arch);
        await this.#step('download', () => downloadVerified(pin, path.join(paths.downloads, 'lima.tar.gz'), { fetchImpl: this.fetchImpl, signal: this.abort.signal, disk: this.disk,
          onProgress: progress => this.#set({ progress }) }));
        await this.#step('extract', async () => {
          await this.disk.mkdir(paths.lima, { recursive: true });
          await this.#command(lima.extract);
          await this.disk.rm(path.join(paths.downloads, 'lima.tar.gz'), { force: true });
        });
      }
      await this.disk.mkdir(paths.bin, { recursive: true });
      await this.disk.writeFile(path.join(paths.bin, 'docker'), limaDockerWrapper(this.dataDir), { mode: 0o755 });
      const status = await this.managedStatus();
      if (!status?.installed) await this.#step('create', () => this.#command(lima.create, { env }));
      if (!status?.running) await this.#step('start', () => this.#command(lima.start, { env }));
      return this.#useEngine('docker', { kind: 'lima', bin: paths.bin, env: lima.env, limactl: lima.limactl });
    }
    if (this.platform === 'win32') {
      const commands = windowsPodmanCommands(this.dataDir);
      let podman = await findFile(paths.podman, 'podman.exe');
      if (!podman) {
        const pin = pinFor('podman', 'win32', this.arch);
        await this.#step('download', () => downloadVerified(pin, path.join(paths.downloads, 'podman.zip'), { fetchImpl: this.fetchImpl, signal: this.abort.signal, disk: this.disk,
          onProgress: progress => this.#set({ progress }) }));
        await this.#step('extract', async () => { await this.disk.mkdir(paths.podman, { recursive: true }); await this.#command(commands.extract, { env: { ...process.env, ...commands.extractEnv } }); });
        podman = await findFile(paths.podman, 'podman.exe');
        if (!podman) throw Error('podman.exe is missing from the verified download.');
      }
      await this.#step('create', () => this.#command([podman, ['machine', 'init', '--rootful', '--now', LIMA_INSTANCE]]));
      return this.#useEngine('podman', { kind: 'podman-machine', bin: path.dirname(podman), env: commands.env });
    }
    throw Error(`No managed runtime for ${this.platform}.`);
  }

  /** The isolation the probe found, explained. */
  static explain(engine, sandbox) {
    if (!sandbox) return null;
    return sandbox.sandbox === 'bubblewrap' ? 'Bubblewrap inside the container, as on Typeroll Cloud: rendering has no network access.'
      : sandboxExplanation({ engine: engine?.engine, rootless: engine?.rootless, reason: sandbox.reason });
  }
}
