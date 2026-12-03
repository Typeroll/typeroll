import { EventEmitter } from 'node:events';
import { setupPlan } from '../core/setup/plan.mjs';

/** A Mac without a container engine and without administrator rights, partway through installing the managed runtime. */
export function mockSetup() {
  const environment = { platform: 'darwin', arch: 'arm64', admin: { is_admin: false, can_elevate: false, how: 'not in the macOS admin group' }, engines: [{ name: 'docker-desktop', label: 'Docker Desktop', installed: true, running: false, start: ['open', ['-a', 'Docker']] }],
    docker: { cli: false, running: false, context: null }, managed: null };
  return { status: 'running', path: 'install:lima', environment, plan: setupPlan(environment), steps: { download: 'running', extract: 'pending', create: 'pending', start: 'pending', probe: 'pending' },
    progress: { received: 22_600_000, total: 50_317_981 } };
}

/** A fixed, plausible state for screenshots and UI work without a portal or container engine. */
export function mockSnapshot(now = Date.now()) {
  const minutes = n => now - n * 60_000;
  return {
    app_version: '0.1.0', signed_in: true, signing_in: null, error: null,
    credential: { portal: 'https://app.typeroll.com', agent_id: 'agt_7f3k2m', org_id: 'org_north', org_name: 'Northwind Studio', site_id: null, site_name: null, scope_type: 'organization', name: 'Studio Mac mini',
      expires_at: new Date(now + 83 * 86_400_000).toISOString() },
    engine: { ok: true, state: 'running', engine: 'docker', version: '29.5.2', cpus: 8, memory: 16 * 1024 ** 3, arch: 'aarch64' },
    image: { state: 'ready', tag: 'typeroll-build-agent:0.1.0', platform: 'linux/arm64' },
    sandbox: { sandbox: 'bubblewrap' },
    settings: { portal: 'https://app.typeroll.com', scope_type: 'organization', concurrency: 2, paused: false },
    agent: {
      state: 'busy', paused: false, revoked: false, connected: true, last_error: null, last_heartbeat_at: now - 4000,
      slots_total: 2, slots_free: 0, container: { ok: true, engine: 'docker', version: '29.5.2', sandbox: 'bubblewrap' },
      settings: { enabled_sites: ['site_harbor', 'site_lumen', 'site_atlas'], poll_ms: 5000, fallback_ms: 60000 },
      active: [
        { task: 'a1f4c2e9b7d0', site_id: 'site_harbor', kind: 'publication', stage: 'rendering', progress: 0.68, started_at: minutes(2.6), elapsed_ms: 156_000,
          log: ['added 412 packages in 21s', 'TYPEROLL_SANDBOX_CACHE image', 'TYPEROLL_SANDBOX {"mode":"bubblewrap"}', 'TYPEROLL_MEDIA_BATCHING {"prepass":1,"grant_requests":2,"sandbox_starts":3,"skipped_windows":4,"metadata_reused":388}', 'Rendering 214 pages', '  /en/ 142 ms', '  /en/about/ 37 ms', '  /en/journal/ 96 ms'] },
        { task: 'c93b07aa41e5', site_id: 'site_lumen', kind: 'media_preparation', stage: 'media', progress: 0.41, started_at: minutes(1.1), elapsed_ms: 66_000,
          log: ['TYPEROLL_DEPENDENCIES cache unavailable; installing the locked dependencies', 'added 312 packages in 14s', 'Preparing media 300/732'] },
      ],
      recent: [{ task: 'e2d1b0c4f8a7', site_id: 'site_atlas', kind: 'publication', status: 'completed', finished_at: minutes(6), duration_ms: 212_000, log: [] }],
      queue: [
        { task: 'a1f4c2e9b7d0', site_id: 'site_harbor', site_name: 'Harbor Coffee', kind: 'publication', status: 'running', runner: { type: 'agent', name: 'Studio Mac mini' }, queued_at: new Date(minutes(2.8)).toISOString(), started_at: new Date(minutes(2.6)).toISOString(), stage: 'rendering', progress: 0.68 },
        { task: 'c93b07aa41e5', site_id: 'site_lumen', site_name: 'Lumen Clinic', kind: 'media_preparation', status: 'running', runner: { type: 'agent', name: 'Studio Mac mini' }, queued_at: new Date(minutes(1.3)).toISOString(), started_at: new Date(minutes(1.1)).toISOString(), stage: 'media', progress: 0.41 },
        { task: 'f0e9d8c7b6a5', site_id: 'site_atlas', site_name: 'Atlas Outdoor', kind: 'publication', status: 'running', runner: { type: 'agent', name: 'Office laptop (Anna)' }, queued_at: new Date(minutes(1)).toISOString(), started_at: new Date(minutes(0.8)).toISOString(), stage: 'dependencies', progress: 0.12 },
        { task: '1a2b3c4d5e6f', site_id: 'site_juniper', site_name: 'Juniper Legal', kind: 'publication', status: 'running', runner: { type: 'cloudflare' }, queued_at: new Date(minutes(3)).toISOString(), started_at: new Date(minutes(2)).toISOString(), stage: 'artifact', progress: 0.9 },
        { task: '9f8e7d6c5b4a', site_id: 'site_harbor', site_name: 'Harbor Coffee', kind: 'static_verification', status: 'queued', runner: null, queued_at: new Date(minutes(0.2)).toISOString() },
      ],
    },
    messages: [{ at: minutes(6), message: 'completed e2d1b0c4f8a7' }],
    version_gate: { min_version: '0.1.0', latest_version: '0.2.0', update_required: false },
    update: process.platform === 'linux' || process.argv.includes('--mock-unsigned')
      ? { status: 'available', current: '0.1.0', version: '0.2.0', url: 'https://github.com/Typeroll/typeroll/releases/tag/build-agent-v0.2.0', notice: 'This copy is not signed. It cannot update itself; download new versions from the release page.' }
      : { status: 'waiting_for_builds', current: '0.1.0', version: '0.2.0' },
  };
}

export class MockService extends EventEmitter {
  constructor({ signedOut = false, containerSandbox = false, setup = false } = {}) {
    super(); this.state = mockSnapshot();
    if (setup) this.state = { ...this.state, setup: mockSetup(), engine: { ok: false, state: 'missing', installed: false, error: 'No container engine is running.' }, image: { state: 'unknown' }, sandbox: null };
    if (containerSandbox) this.state = { ...this.state, sandbox: { sandbox: 'container', reason: 'bwrap: Creating new namespace failed' } };
    if (signedOut) this.state = { ...this.state, signed_in: false, credential: null, agent: null };
  }
  snapshot() { const fresh = mockSnapshot(); return { ...this.state, agent: this.state.agent && { ...fresh.agent, paused: this.state.agent.paused, state: this.state.agent.state, slots_total: this.state.agent.slots_total }, settings: this.state.settings }; }
  #set(patch) { this.state = { ...this.state, ...patch }; this.emit('change', this.snapshot()); }
  async signIn() { this.#set(mockSnapshot()); }
  async signOut() { this.#set({ signed_in: false, credential: null, agent: null }); }
  async pause() { this.#set({ agent: { ...this.state.agent, paused: true, state: 'paused' }, settings: { ...this.state.settings, paused: true } }); }
  async resume() { this.#set({ agent: { ...this.state.agent, paused: false, state: 'busy' }, settings: { ...this.state.settings, paused: false } }); }
  async setConcurrency(value) { const n = Math.max(1, Math.min(8, Number(value) || 1)); this.#set({ agent: { ...this.state.agent, slots_total: n }, settings: { ...this.state.settings, concurrency: n } }); }
  async refreshEngine() {}
  log() {}
  async stopAgent() {}
  get agent() { return null; }
}
