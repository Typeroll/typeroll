import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { BuildAgent, KNOWN_SANDBOXES, revokedMessage } from './agent.mjs';
import { AgentClient, registerAgent } from './api.mjs';
import { LIMA_SECCOMP_PATH, SECCOMP_PROFILE_FILE, agentClaimCapabilities, agentNetworkName, clampConcurrency, defaultConcurrency, detectEngine, ensureImage, probeSandbox, setManagedRuntime } from './container.mjs';
import { execCommand } from './process.mjs';
import { limaInstallCommand } from './setup/runtimes.mjs';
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
  expires_at: credential.expires_at ?? null,
};

/**
 * Where the engine reads the bubblewrap seccomp profile. The Docker CLI reads
 * the file itself, so a local CLI gets the bundled file; the app-managed Lima
 * VM runs its CLI inside the VM, which mounts nothing from the Mac, so the
 * profile is copied in first.
 */
export async function prepareSeccompProfile({ contextDir, runtime, exec = execCommand, disk = fs }) {
  const local = path.join(contextDir, SECCOMP_PROFILE_FILE);
  const profile = await disk.readFile(local, 'utf8');
  if (JSON.parse(profile)?.defaultAction !== 'SCMP_ACT_ERRNO') throw Error('The bundled seccomp profile is invalid; reinstall the app.');
  if (runtime?.kind !== 'lima') return local;
  if (!runtime.limactl) throw Error('The Typeroll runtime is incomplete; run its setup again.');
  const [binary, args] = limaInstallCommand(runtime.limactl, LIMA_SECCOMP_PATH);
  const copied = await exec(binary, args, { input: profile, timeout: 60_000, env: { ...process.env, ...runtime.env } });
  if (copied.code !== 0) throw Error(`Could not copy the seccomp profile into the Typeroll runtime: ${String(copied.stderr || copied.error || '').trim().split('\n')[0]}`);
  return LIMA_SECCOMP_PATH;
}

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
    this.credential = null; this.settings = {}; this.engine = { ok: false, state: 'checking' }; this.image = { state: 'unknown' }; this.sandbox = null; this.seccompProfile = null;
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
    // A sandbox that could not start is probed again: the engine may have been restarted or reconfigured since.
    if (engine.ok && (this.image.state !== 'ready' || !this.knownSandbox || this.image.platform !== engine.platform || this.image.engine !== engine.engine)) {
      try {
        const context = await loadImageContext(this.contextDir);
        // The image version is the app version: an updated app builds its own image on start.
        if (context.app_version !== this.appVersion) throw Error(`The bundled build image is for version ${context.app_version}, not ${this.appVersion}; run \`npm run build\` in packages/build-agent.`);
        // Nothing starts while the image is rebuilt and the sandbox probed again: the sandbox is unknown until then.
        this.image = { state: 'building', tag: `typeroll-build-agent:${context.app_version}` }; this.sandbox = null; this.#changed();
        await this.agent?.setContainer(this.containerStatus());
        const exec = this.exec ? { exec: this.exec } : {};
        const ready = await ensureImage({ engine: engine.engine, image: context, platform: engine.platform, contextOnStdin: this.settings.runtime?.kind === 'lima', ...exec, onLog: message => this.log(message) });
        this.image = { state: 'ready', tag: ready.tag, id: ready.id, capabilities: agentClaimCapabilities(ready.capabilities), platform: engine.platform, engine: engine.engine };
        this.seccompProfile = await prepareSeccompProfile({ contextDir: this.contextDir, runtime: this.settings.runtime, ...exec });
        // Bubblewrap where the engine allows it in a step container; otherwise nothing builds here.
        this.sandbox = await probeSandbox({ engine: engine.engine, image: ready.id, platform: engine.platform, seccompProfile: this.seccompProfile, ...exec });
        this.sandbox.explanation = this.sandbox.sandbox === 'bubblewrap' ? null : sandboxExplanation({ engine: engine.engine, rootless: engine.rootless, reason: this.sandbox.reason });
        const outcome = this.sandbox.sandbox === 'bubblewrap' ? 'Build sandbox: bubblewrap inside the container, as on cloud engines' : `Build sandbox unavailable: ${this.sandbox.reason}. No builds start.`;
        // An unavailable sandbox is probed every 30 s; its log line is not repeated.
        if (outcome !== this.sandboxOutcome) this.log(outcome);
        this.sandboxOutcome = outcome;
      } catch (error) { this.image = { state: 'error', error: error.message }; this.sandbox = null; this.log(error.message); }
    }
    if (this.agent && this.image.capabilities) this.agent.capabilities = this.image.capabilities;
    await this.agent?.setContainer(this.containerStatus());
    this.#changed();
    return this.engine;
  }

  /** The sandbox steps run in, only when the probe found one they may use. */
  get knownSandbox() { return KNOWN_SANDBOXES.has(this.sandbox?.sandbox) ? this.sandbox.sandbox : undefined; }

  containerStatus() {
    const sandbox = this.knownSandbox;
    return { ok: Boolean(this.engine.ok && this.image.state === 'ready' && this.image.id && sandbox), engine: this.engine.engine ?? null, version: this.engine.version, ...(sandbox ? { sandbox } : {}) };
  }

  /**
   * Sign in through the system browser and register this computer.
   * @param {{ portal?: string, scopeType: 'organization' | 'site', name?: string, onUrl?: (url: string, redirectUri: string) => void, signal?: AbortSignal, readCallback?: (problem: string | null) => Promise<string | null>, start?: boolean }} input
   *   start: begin building right away (the window); the CLI's `login` only registers.
   */
  async signIn({ portal = this.settings.portal ?? DEFAULT_PORTAL, scopeType = 'organization', name = this.hostname, onUrl, signal, readCallback, start = true }) {
    if (this.credential) throw Error('Already signed in. Sign out first.');
    this.error = null; this.signingIn = { portal, scope_type: scopeType }; this.#changed();
    try {
      const token = await signIn({ portal, openBrowser: this.openBrowser, fetchImpl: this.fetchImpl, onUrl, signal, readCallback });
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
    const runner = containerStepRunner({ engine: () => this.engine, image: () => this.image.id, sandbox: () => this.knownSandbox, seccompProfile: () => this.seccompProfile,
      network: agentNetworkName(credential.agent_id), origin: credential.portal, orgId: credential.org_id, concurrency: () => this.concurrency,
      ...(this.spawnImpl ? { spawnImpl: this.spawnImpl } : {}), ...(this.exec ? { exec: this.exec } : {}) });
    // The image declares the executor's capabilities; claims wait for it while the image is missing.
    this.agent = new BuildAgent({ client, runner, capabilities: this.image.capabilities ?? { protocol: 1 }, concurrency: this.concurrency, container: this.containerStatus(), log: message => this.log(message) });
    this.agent.on('change', () => this.#changed());
    this.agent.on('revoked', reason => this.log(revokedMessage(reason)));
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

  /** Sign out here and, when the portal answers, revoke this computer there too. */
  async signOut({ force = true } = {}) {
    await this.stopAgent({ force });
    const credential = this.credential;
    if (credential) {
      try { await new AgentClient({ portal: credential.portal, agentId: credential.agent_id, orgId: credential.org_id, secret: credential.agent_secret, appVersion: this.appVersion, fetchImpl: this.fetchImpl }).signOut(); }
      catch (error) { if (!error.revoked) this.log('The portal could not be told about the sign-out; remove this computer under Build agents in the portal.'); }
    }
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
