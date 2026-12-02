import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { BuildAgent } from './agent.mjs';
import { AgentClient, registerAgent } from './api.mjs';
import { agentClaimCapabilities, clampConcurrency, defaultConcurrency, detectEngine, ensureImage, probeSandbox, setManagedRuntime } from './container.mjs';
import { sandboxExplanation } from './setup/plan.mjs';
import { DEFAULT_PORTAL, signIn } from './oauth.mjs';
import { containerStepRunner } from './runner.mjs';

/** The generated container build context (see scripts/build.mjs) and what it declares. */
export async function loadImageContext(contextDir) {
  const image = JSON.parse(await fs.readFile(path.join(contextDir, 'image.json'), 'utf8'));
  if (!/^\d+\.\d+\.\d+/.test(image.core_version ?? '') || !/^\d+\.\d+\.\d+/.test(image.app_version ?? '') || !/^[a-f0-9]{64}$/.test(image.context_sha256 ?? '') || image.capabilities?.protocol !== 1)
    throw Error('The bundled build image context is incomplete; run `npm run build` in packages/build-agent.');
  return { ...image, context_dir: contextDir };
}

/**
 * What to register as. The consent screen decides: a Site approval registers
 * that Site's agent. An Organization approval registers an Organization agent,
 * even if "One Site" was chosen in the app (the person approved more).
 */
export function approvedScope(token) {
  return token.site_id ? { type: 'site', site_id: token.site_id } : { type: 'organization' };
}

const publicCredential = credential => credential && {
  portal: credential.portal, agent_id: credential.agent_id, org_id: credential.org_id, org_name: credential.org_name ?? null,
  site_id: credential.site_id ?? null, site_name: credential.site_name ?? null, scope_type: credential.scope_type, name: credential.name,
};

/**
 * Everything the window and the CLI share: sign-in, the container engine and
 * image, and the running agent. Emits 'change' with a snapshot.
 */
export class AgentService extends EventEmitter {
  /**
   * @param {{ credentials: { load(): Promise<any>, save(value: any): Promise<void>, clear(): Promise<void> }, settings: import('./credentials.mjs').SettingsStore, contextDir: string, appVersion: string, openBrowser: (url: string) => unknown, fetchImpl?: typeof fetch, exec?: any, spawnImpl?: any, log?: (message: string) => void, platform?: string, arch?: string, hostname?: string, cpus?: number }} options
   */
  constructor({ credentials, settings, contextDir, appVersion, openBrowser, fetchImpl = fetch, exec, spawnImpl, log = () => {}, platform = process.platform, arch = process.arch, hostname = os.hostname(), cpus = os.cpus().length }) {
    super();
    Object.assign(this, { credentials, settingsStore: settings, contextDir, appVersion, openBrowser, fetchImpl, exec, spawnImpl, logger: log, platform, arch, hostname, cpus });
    this.credential = null; this.settings = {}; this.engine = { ok: false, state: 'checking' }; this.image = { state: 'unknown' }; this.sandbox = null;
    this.agent = null; this.signingIn = null; this.error = null; this.messages = [];
  }

  log(message) {
    this.messages.push({ at: Date.now(), message }); this.messages.splice(0, Math.max(0, this.messages.length - 100));
    this.logger(message); this.#changed();
  }

  #changed() { this.emit('change', this.snapshot()); }

  async init() {
    this.settings = await this.settingsStore.load();
    setManagedRuntime(this.settings.runtime);
    try { this.credential = await this.credentials.load(); }
    catch (error) { this.error = error.message; }
    this.#changed();
    await this.refreshEngine();
    if (this.credential) await this.startAgent();
    // Docker Desktop, Colima or a Podman machine may start after this app: look again every 30 s until it answers.
    this.engineWatch = setInterval(() => { if (!this.containerStatus().ok && this.engine.state !== 'checking' && this.image.state !== 'building') this.refreshEngine().catch(() => {}); }, 30_000);
    this.engineWatch.unref?.();
    return this;
  }

  /** Stop watching the engine (the agent itself stops with stopAgent). */
  close() { clearInterval(this.engineWatch); }

  get concurrency() { return clampConcurrency(this.settings.concurrency ?? defaultConcurrency(this.cpus)); }

  /**
   * Detect the engine and make sure the agent image exists. The setup
   * assistant passes the engine and runtime it just set up.
   */
  async refreshEngine(choice) {
    if (choice) {
      this.settings = await this.settingsStore.load();
      setManagedRuntime(this.settings.runtime);
      this.image = { state: 'unknown' };
    }
    this.engine = { ...this.engine, state: 'checking' }; this.#changed();
    const engine = await detectEngine({ ...(this.exec ? { exec: this.exec } : {}), preferred: this.settings.engine });
    this.engine = { ...engine, state: engine.ok ? 'running' : engine.installed ? 'stopped' : 'missing' };
    if (engine.ok && (this.image.state !== 'ready' || this.image.platform !== engine.platform || this.image.engine !== engine.engine)) {
      try {
        const context = await loadImageContext(this.contextDir);
        // The image version is the app version: an updated app builds its own image on start.
        if (context.app_version !== this.appVersion) throw Error(`The bundled build image is for version ${context.app_version}, not ${this.appVersion}; run \`npm run build\` in packages/build-agent.`);
        this.image = { state: 'building', tag: `typeroll-build-agent:${context.app_version}` }; this.sandbox = null; this.#changed();
        const exec = this.exec ? { exec: this.exec } : {};
        const ready = await ensureImage({ engine: engine.engine, image: context, platform: engine.platform, ...exec, onLog: message => this.log(message) });
        this.image = { state: 'ready', tag: ready.tag, capabilities: agentClaimCapabilities(ready.capabilities), platform: engine.platform, engine: engine.engine };
        // Bubblewrap where the engine allows it in a step container; otherwise the explicit container mode.
        this.sandbox = await probeSandbox({ engine: engine.engine, tag: ready.tag, platform: engine.platform, ...exec });
        this.sandbox.explanation = this.sandbox.sandbox === 'bubblewrap' ? null : sandboxExplanation({ engine: engine.engine, rootless: engine.rootless, reason: this.sandbox.reason });
        this.log(this.sandbox.sandbox === 'bubblewrap' ? 'Build sandbox: bubblewrap inside the container, as on cloud engines'
          : `Build sandbox: container only; bubblewrap cannot start here (${this.sandbox.reason}). Build code can reach the network in every step.`);
      } catch (error) { this.image = { state: 'error', error: error.message }; this.log(error.message); }
    }
    if (this.agent && this.image.capabilities) this.agent.capabilities = this.image.capabilities;
    await this.agent?.setContainer(this.containerStatus());
    this.#changed();
    return this.engine;
  }

  containerStatus() {
    return { ok: Boolean(this.engine.ok && this.image.state === 'ready' && this.sandbox), engine: this.engine.engine ?? null, version: this.engine.version, ...(this.sandbox ? { sandbox: this.sandbox.sandbox } : {}) };
  }

  /**
   * Sign in through the system browser and register this computer.
   * @param {{ portal?: string, scopeType: 'organization' | 'site', name?: string, onUrl?: (url: string) => void, signal?: AbortSignal, start?: boolean }} input
   *   start: begin building right away (the window); the CLI's `login` only registers.
   */
  async signIn({ portal = this.settings.portal ?? DEFAULT_PORTAL, scopeType = 'organization', name = this.hostname, onUrl, signal, start = true }) {
    if (this.credential) throw Error('Already signed in. Sign out first.');
    this.error = null; this.signingIn = { portal, scope_type: scopeType }; this.#changed();
    try {
      const token = await signIn({ portal, openBrowser: this.openBrowser, fetchImpl: this.fetchImpl, onUrl, signal });
      const registered = await registerAgent({ portal: token.portal, accessToken: token.access_token, name, platform: this.platform, arch: this.arch,
        appVersion: this.appVersion, concurrency: this.concurrency, scope: approvedScope(token) }, this.fetchImpl);
      if (scopeType === 'site' && !registered.site_id) this.log('The approval was for the whole Organization, so this computer builds every Site enabled for local builds.');
      this.credential = { portal: token.portal, ...registered, name, scope_type: registered.site_id ? 'site' : 'organization', registered_at: new Date().toISOString() };
      await this.credentials.save(this.credential);
      this.settings = await this.settingsStore.update({ portal: token.portal, scope_type: scopeType });
      this.log(`Signed in to ${token.portal} as ${name}`);
      if (start) await this.startAgent();
    } catch (error) { this.error = error.message; throw error; }
    finally { this.signingIn = null; this.#changed(); }
  }

  async startAgent() {
    if (this.agent || !this.credential) return;
    const credential = this.credential;
    const client = new AgentClient({ portal: credential.portal, agentId: credential.agent_id, orgId: credential.org_id, secret: credential.agent_secret, appVersion: this.appVersion, fetchImpl: this.fetchImpl });
    const runner = containerStepRunner({ engine: () => this.engine, image: () => this.image.tag, sandbox: () => this.sandbox?.sandbox ?? 'container', origin: credential.portal, orgId: credential.org_id, concurrency: () => this.concurrency,
      ...(this.spawnImpl ? { spawnImpl: this.spawnImpl } : {}), ...(this.exec ? { exec: this.exec } : {}) });
    // The image declares the executor's capabilities; claims wait for it while the image is missing.
    this.agent = new BuildAgent({ client, runner, capabilities: this.image.capabilities ?? { protocol: 1 }, concurrency: this.concurrency, container: this.containerStatus(), log: message => this.log(message) });
    this.agent.on('change', () => this.#changed());
    this.agent.on('revoked', () => this.log('This computer can no longer build for the Organization. Sign in again.'));
    this.agent.on('version', gate => { this.versionGate = gate; this.emit('version', gate); });
    this.agent.on('update-required', gate => this.emit('update-required', gate));
    if (this.settings.paused) this.agent.paused = true;
    this.agent.start();
  }

  /** The setup assistant's state, shown in the window. */
  setSetupState(state) { this.setupState = state; this.#changed(); }

  /** The app's update state, shown in the window. */
  setUpdateState(state) { this.updateState = state; this.#changed(); }

  /** For the update controller: stop claiming and let running builds finish. */
  async drain() { await this.stopAgent({ force: false }); }

  async pause() { this.settings = await this.settingsStore.update({ paused: true }); await this.agent?.pause(); this.#changed(); }
  async resume() { this.settings = await this.settingsStore.update({ paused: false }); await this.agent?.resume(); this.#changed(); }
  async setConcurrency(value) { this.settings = await this.settingsStore.update({ concurrency: clampConcurrency(value) }); await this.agent?.setConcurrency(this.concurrency); this.#changed(); }

  /** Stop the agent: finish running builds, or with `force` stop and hand them back. */
  async stopAgent({ force = false } = {}) {
    const agent = this.agent;
    if (!agent) return;
    await agent.stop({ force });
    this.agent = null; this.#changed();
  }

  async signOut({ force = true } = {}) {
    await this.stopAgent({ force });
    await this.credentials.clear();
    this.credential = null; this.log('Signed out'); this.#changed();
  }

  snapshot() {
    return {
      app_version: this.appVersion, signed_in: Boolean(this.credential), credential: publicCredential(this.credential), signing_in: this.signingIn,
      error: this.error, engine: this.engine, image: { state: this.image.state, tag: this.image.tag, platform: this.image.platform, error: this.image.error }, sandbox: this.sandbox,
      settings: { portal: this.settings.portal ?? DEFAULT_PORTAL, scope_type: this.settings.scope_type ?? 'organization', concurrency: this.concurrency, paused: Boolean(this.settings.paused) },
      agent: this.agent?.snapshot() ?? null, messages: this.messages.slice(-20), version_gate: this.versionGate ?? null, update: this.updateState ?? null, setup: this.setupState ?? null,
    };
  }
}
