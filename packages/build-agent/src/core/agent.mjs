import { EventEmitter } from 'node:events';
import { PortalError, versionGate } from './api.mjs';
import { clampConcurrency } from './container.mjs';
import { LogTail, overallProgress, parseExecutorLine, secretStrings } from './progress.mjs';

const sleeper = (ms, signal) => new Promise(resolve => {
  if (signal?.aborted) return resolve();
  const timer = setTimeout(resolve, ms);
  signal?.addEventListener('abort', () => { clearTimeout(timer); resolve(); }, { once: true });
});

/** The engine revision a claimed job's lease calls must echo. */
export const jobRevision = job => typeof job?.revision === 'string' ? job.revision : typeof job?.engine_revision === 'string' ? job.engine_revision : '';

/** What the window says when the coordinator revoked this agent, by `reason`. */
export const REVOKED_MESSAGES = {
  revoked: 'An Organization owner or admin removed this computer. Sign in again to keep building.',
  grant_revoked: "This computer's sign-in was revoked or has ended. Sign in again to keep building.",
  role_removed: 'The person who connected this computer no longer has the role it needs in the Organization. Someone with that role must sign in again.',
};
/** An Organization owner or admin deactivated this computer in the portal; its sign-in is kept. */
export const DEACTIVATED_MESSAGE = 'An Organization owner or admin deactivated this computer. It builds again when it is activated in the portal.';
export const revokedMessage = reason => REVOKED_MESSAGES[reason] ?? REVOKED_MESSAGES.revoked;

/** The sandbox a step may run in; anything else (still probing, probe failed) builds nothing. */
export const KNOWN_SANDBOXES = new Set(['bubblewrap']);

/** The credentials inside a claimed job, removed from anything the agent shows. */
export const jobSecrets = job => secretStrings([job?.token, job?.media_access, job?.source_url, job?.render_cache?.url, job?.asset_cache?.url, job?.dependency_cache?.url]);

/**
 * One computer's share of an Organization's build queue.
 *
 * Heartbeats tell the coordinator this agent is online and what it is doing;
 * their answers set which Sites it may build, how often to ask for work and
 * whether it was revoked. The claim loop asks for work only while a slot is
 * free, the agent is not paused or stopping, the container engine works and
 * the agent has eligible Sites. Each claimed step runs through `runner`.
 *
 * @typedef {{ start(job: object, hooks: { onLine: (line: string) => void }): { done: Promise<{ code: number | null }>, stop(): Promise<void> } }} StepRunner
 */
export class BuildAgent extends EventEmitter {
  /**
   * @param {{ client: import('./api.mjs').AgentClient, runner: StepRunner, capabilities: object, concurrency?: number, container?: { ok: boolean, engine?: string | null, version?: string }, sleep?: typeof sleeper, now?: () => number, log?: (message: string) => void }} options
   */
  constructor({ client, runner, capabilities, concurrency = 1, container = { ok: false }, sleep = sleeper, now = Date.now, log = () => {} }) {
    super();
    this.client = client; this.runner = runner; this.capabilities = capabilities;
    this.concurrency = clampConcurrency(concurrency); this.container = container;
    this.sleep = sleep; this.now = now; this.log = log;
    this.paused = false; this.revoked = false; this.deactivated = false; this.stopping = false; this.stopped = false;
    this.settings = { enabled_sites: 'all', poll_ms: 5000, fallback_ms: 60_000 };
    /** @type {Map<string, any>} */ this.active = new Map();
    this.queue = []; this.lastError = null; this.lastHeartbeatAt = null; this.connected = false;
    /** The coordinator's version gate: claims stop while update_required. */
    this.version = { min_version: null, latest_version: null, update_required: false };
    this.abort = new AbortController();
    this.recent = [];
  }

  get slotsFree() { return Math.max(0, this.concurrency - this.active.size); }
  get hasEligibleSites() { return this.settings.enabled_sites === 'all' || this.settings.enabled_sites.length > 0; }

  /** The state the coordinator sees. */
  get state() {
    if (this.stopping || this.revoked || !this.containerReady || this.version.update_required) return 'unavailable';
    if (this.paused || this.deactivated) return 'paused';
    return this.slotsFree === 0 ? 'busy' : 'ready';
  }

  /** The container engine works and its sandbox is known: a step never starts while the probe is unfinished or failed. */
  get containerReady() { return Boolean(this.container.ok) && KNOWN_SANDBOXES.has(this.container.sandbox); }

  canClaim() { return !this.stopping && !this.revoked && !this.version.update_required && !this.paused && !this.deactivated && this.containerReady && this.slotsFree > 0 && this.hasEligibleSites; }

  #setVersion(gate) {
    const before = this.version;
    this.version = { min_version: gate.min_version ?? before.min_version, latest_version: gate.latest_version ?? before.latest_version, update_required: gate.update_required };
    if (gate.update_required && !before.update_required) { this.log(`this version is below the coordinator's minimum ${this.version.min_version ?? ''}; no new builds until it is updated`); this.emit('update-required', this.version); }
    if (!gate.update_required && before.update_required) { this.log('the coordinator accepts this version again'); this.wake(); }
    if (this.version.latest_version !== before.latest_version || this.version.update_required !== before.update_required) this.emit('version', this.version);
  }

  heartbeatPayload() {
    return {
      state: this.state, slots_total: this.concurrency, slots_free: this.slotsFree,
      // The coordinator requires an engine name; 'none' when no engine was found.
      container: { ok: this.containerReady, engine: this.container.engine || 'none', ...(this.container.version ? { version: this.container.version } : {}),
        ...(this.container.sandbox ? { sandbox: this.container.sandbox } : {}) },
      active: [...this.active.values()].map(build => ({ task: build.task, site_id: build.site_id, kind: build.kind, stage: build.stage, ...(build.progress !== undefined ? { progress: build.progress } : {}) })),
    };
  }

  #changed() { this.emit('change', this.snapshot()); }

  #refuse(error) {
    if (error instanceof PortalError && error.revoked) { this.#revoke(error.reason); return; }
    this.lastError = error?.message ?? String(error);
    this.connected = !(error instanceof TypeError || error?.name === 'TimeoutError');
  }

  #revoke(reason = 'revoked') {
    if (this.revoked) return;
    this.revoked = true; this.revokedReason = reason;
    this.lastError = revokedMessage(reason);
    this.log(`agent revoked (${reason}); no new builds will be claimed`);
    this.emit('revoked', reason);
  }

  #setDeactivated(value) {
    if (value === this.deactivated) return;
    this.deactivated = value;
    this.log(value ? DEACTIVATED_MESSAGE : 'activated again in the portal');
    // The coordinator refuses the running steps from now on; another computer or the cloud builds them.
    if (value) this.#handBack(); else this.wake();
  }

  /** Stop every running build and give its step back. */
  #handBack() {
    return Promise.all([...this.active.values()].filter(build => !build.stopping && !build.ended).map(async build => {
      build.stopping = true;
      await build.handle?.stop().catch(() => {});
      try { const outcome = await this.client.release(build.job, jobRevision(build.job), build.stage); this.log(`${outcome} ${build.task.slice(0, 12)} after stopping it`); }
      catch (error) { this.log(`could not hand back ${build.task.slice(0, 12)}: ${error.message}`); }
    }));
  }

  async heartbeatOnce() {
    try {
      const settings = await this.client.heartbeat(this.heartbeatPayload());
      this.settings = { enabled_sites: settings.enabled_sites, poll_ms: settings.poll_ms, fallback_ms: settings.fallback_ms };
      this.lastHeartbeatAt = this.now(); this.connected = true;
      if (this.lastError && !this.revoked) this.lastError = null;
      this.#setVersion(settings);
      if (settings.revoked) this.#revoke(settings.reason);
      else this.#setDeactivated(settings.deactivated);
    } catch (error) { this.#refuse(error); }
    this.#changed();
  }

  async refreshQueue() {
    try { this.queue = await this.client.queue(); }
    catch (error) { this.#refuse(error); }
    this.#changed();
  }

  /** Claim at most one step. Returns what the coordinator answered: 'claimed', 'idle', 'pending', 'skipped' or 'error'. */
  async claimOnce() {
    if (!this.canClaim()) return 'skipped';
    let job;
    try { job = await this.client.claim(this.capabilities); }
    catch (error) {
      if (error instanceof PortalError && error.status === 429) return 'pending';
      // Below the coordinator's minimum version: stop claiming; heartbeats and the queue go on.
      if (error instanceof PortalError && error.updateRequired) { this.#setVersion({ ...versionGate(error.details), update_required: true }); this.#changed(); return 'update_required'; }
      this.#refuse(error); this.#changed(); return 'error';
    }
    this.retryAfterMs = undefined;
    if (!job) return 'idle';
    if (job.pending) {
      const suggested = Number(job.retry_after_ms);
      if (Number.isSafeInteger(suggested) && suggested >= 1000 && suggested <= 10_000) this.retryAfterMs = suggested;
      return 'pending';
    }
    if (typeof job.key !== 'string' || typeof job.token !== 'string' || !job.identity) { this.lastError = 'The coordinator answered a claim with an unexpected response.'; this.#changed(); return 'error'; }
    const site = job.identity.site_id;
    // The coordinator filters by enabled Sites; a step it should not have given is returned, never built.
    if (this.settings.enabled_sites !== 'all' && !this.settings.enabled_sites.includes(site)) {
      this.log(`claimed ${job.key} for a Site this agent may not build; returning it`);
      await this.client.release(job, jobRevision(job)).catch(() => {});
      return 'error';
    }
    if (this.stopping || this.revoked || this.deactivated || !this.containerReady) { await this.client.release(job, jobRevision(job)).catch(() => {}); return 'skipped'; }
    try { this.#start(job); }
    catch (error) {
      // The step could not start (for example, the sandbox became unknown meanwhile): give it back at once.
      this.active.delete(job.key);
      this.log(`could not start ${job.key.slice(0, 12)}: ${error.message}; returning it`);
      await this.client.release(job, jobRevision(job)).catch(() => {});
      this.#changed();
      return 'error';
    }
    return 'claimed';
  }

  #start(job) {
    const build = {
      task: job.key, job, site_id: job.identity.site_id, kind: job.kind ?? 'publication', stage: 'source', stageProgress: 0, progress: 0,
      started_at: this.now(), log: new LogTail(200, jobSecrets(job)), result: null, failure: null, stopping: false,
    };
    this.active.set(job.key, build);
    this.log(`started ${build.kind} ${job.key.slice(0, 12)} for Site ${build.site_id}`);
    const handle = this.runner.start(job, {
      onLine: line => {
        const event = parseExecutorLine(line);
        if (event.type === 'stage') {
          build.stage = event.stage; build.stageProgress = event.progress ?? 0;
          build.progress = overallProgress(build.kind, build.stage, build.stageProgress);
        } else if (event.type === 'result') build.result = event.result;
        else if (event.type === 'failed') build.failure = event.code;
        if (event.type !== 'stage') build.log.push(line);
        this.#changed();
      },
    });
    build.handle = handle;
    build.done = handle.done.then(async ({ code }) => {
      if (code !== 0 && !build.stopping) {
        // The executor reports its own failures; this covers a container that ended before it could.
        try {
          const reported = await this.client.reportFailure(job, jobRevision(job), code === 137 ? 'build_agent_container_killed' : 'build_agent_container_exit', build.stage);
          // Refused: the step may have stopped because this computer was deactivated. Then give it back now, not when its lease expires.
          if (!reported) {
            build.ended = true;
            await this.heartbeatOnce();
            if (this.deactivated) { build.stopping = true; await this.client.release(job, jobRevision(job), build.stage); }
          }
        }
        catch (error) { this.log(`could not report ${job.key.slice(0, 12)}: ${error.message}`); }
      }
      this.active.delete(job.key);
      const status = build.stopping ? 'stopped' : code === 0 ? (build.result?.status ?? 'completed') : 'failed';
      this.recent.unshift({ task: job.key, site_id: build.site_id, kind: build.kind, status, code: build.failure, finished_at: this.now(), duration_ms: this.now() - build.started_at, log: build.log.tail(40) });
      this.recent.splice(10);
      this.log(`${status} ${job.key.slice(0, 12)}${build.failure ? ` (${build.failure})` : ''}`);
      this.emit('finished', { task: job.key, status });
      this.#changed();
      // A free slot is a reason to ask for work now, not at the next poll.
      this.wake();
    });
    this.#changed();
  }

  wake() { this.wakeup?.(); }

  /** How long to wait before the next claim: poll_ms, the coordinator's hint while a step is prepared, or twice poll_ms after a refusal. */
  claimDelay(result) {
    if (result === 'pending') return this.retryAfterMs ?? 2 * this.settings.poll_ms;
    return result === 'error' ? 2 * this.settings.poll_ms : this.settings.poll_ms;
  }

  async #claimLoop() {
    while (!this.stopping) {
      const result = await this.claimOnce();
      if (result === 'claimed' && this.canClaim()) continue;
      const delay = this.claimDelay(result);
      await new Promise(resolve => { this.wakeup = resolve; this.sleep(delay, this.abort.signal).then(resolve); });
      this.wakeup = null;
    }
  }

  async #heartbeatLoop() {
    while (!this.abort.signal.aborted) {
      await this.heartbeatOnce();
      // Online for 30 s after a heartbeat; send one at least every 10 s.
      await this.sleep(Math.min(10_000, this.settings.poll_ms * 2), this.abort.signal);
    }
  }

  async #queueLoop() {
    while (!this.abort.signal.aborted) {
      await this.refreshQueue();
      await this.sleep(Math.max(5000, this.settings.poll_ms), this.abort.signal);
    }
  }

  start() {
    this.loops = Promise.all([this.#heartbeatLoop(), this.#claimLoop(), this.#queueLoop()]);
    return this;
  }

  async pause() { this.paused = true; this.log('paused; running builds continue'); await this.heartbeatOnce(); }
  async resume() { this.paused = false; this.log('resumed'); await this.heartbeatOnce(); this.wake(); }
  async setConcurrency(value) { this.concurrency = clampConcurrency(value); await this.heartbeatOnce(); this.wake(); }
  async setContainer(container) { this.container = container; await this.heartbeatOnce(); this.wake(); }

  /**
   * Stop claiming. Running builds finish unless `force`, in which case their
   * containers are stopped and each step is handed back to the coordinator
   * (release, or a failure that says this computer stopped it).
   */
  async stop({ force = false } = {}) {
    this.stopping = true; this.wake(); this.#changed();
    if (force) await this.#handBack();
    await Promise.all([...this.active.values()].map(build => build.done));
    await this.heartbeatOnce();
    this.abort.abort(); this.wake();
    await this.loops;
    this.stopped = true; this.#changed();
  }

  snapshot() {
    const now = this.now();
    return {
      state: this.revoked ? 'revoked' : this.stopped ? 'stopped' : this.stopping ? 'stopping' : this.deactivated ? 'deactivated' : this.state,
      paused: this.paused, deactivated: this.deactivated, revoked: this.revoked, revoked_reason: this.revokedReason ?? null, connected: this.connected, last_error: this.lastError, last_heartbeat_at: this.lastHeartbeatAt, version: this.version,
      slots_total: this.concurrency, slots_free: this.slotsFree, container: this.container, settings: this.settings,
      active: [...this.active.values()].map(build => ({ task: build.task, site_id: build.site_id, kind: build.kind, stage: build.stage, progress: build.progress,
        started_at: build.started_at, elapsed_ms: now - build.started_at, log: build.log.tail(40) })),
      recent: this.recent, queue: this.queue,
    };
  }
}
