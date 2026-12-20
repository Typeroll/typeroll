import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { getStore, type ReadWriteStore } from '../datastore';
import { BUILD_PROTOCOL, assertBuildIdentity, sha256, type BuildIdentity, type RenderReport, type SeoReport, type BuildReport } from './contract.mjs';
import { ConnectionError } from '../publishing/connections';
import type { BuildDiagnostic } from './diagnostics.mjs';
import type { BuildRunner } from '@typeroll/shared';
import { DEFAULT_RENDER_MS_PER_PAGE } from './build-budget.mjs';

export interface BuildTask {
  identity: BuildIdentity;
  engine_revision: string;
  provider_dispatch_id?: string | null;
  status: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';
  created_at: number;
  queued_at?: number;
  completed_at?: number;
  deadline: number;
  attempt: number;
  /** When a runner last claimed this step. A dispatch whose runner served another step is not a failed start. */
  claimed_at?: number;
  media_total?: number;
  media_cursor?: number;
  media_reused?: number;
  media_batches?: number;
  /** Set once the coordinator ran the task again after handing over its artifact failed (refused or timed out). */
  artifact_upload_retried?: boolean;
  media_checkpoint_attempt?: number;
  /** When the coordinator last accepted a media checkpoint of this step. */
  media_checkpoint_at?: number;
  /** Background work nobody waits on. Claims take interactive work first. */
  background?: boolean;
  lease_id: string | null;
  lease_until: number;
  token_hash: string | null;
  artifact_sha256: string | null;
  artifact_key: string | null;
  error_code: string | null;
  /** What the failed step printed: its cause and last lines, redacted. */
  error_detail?: BuildDiagnostic | null;
  warm_token_hash?: string | null;
  warm_until?: number;
  warm_deadline?: number;
  render_report?: RenderReport;
  build_report?: BuildReport;
  seo_report?: SeoReport;
  /** The local build agent holding (or that last held) this step; absent or null for a cloud engine. */
  runner?: BuildRunner | null;
  /** Set when a build agent's attempt failed or vanished: the step was given back once and only the cloud engine may take it. */
  cloud_only?: boolean;
  agent_failure_retried?: boolean;
  /** How often agents gave this step back (release). The second release makes it cloud-only. */
  agent_releases?: number;
  /** The build method and versions that claimed this attempt (see runner-usage.ts). */
  runner_usage?: import('./runner-usage').RunnerUsage;
  /**
   * Batched rendering (render-checkpoint): the render cache a run saved with the
   * routes rendered so far. It belongs to this publication only; the site's
   * baseline (renderCachePath) changes only when a build completes.
   */
  render_checkpoint?: { lease: string; sha256: string;
    /** Its object is named by its digest (renderCheckpointObject), so a later checkpoint or the finished cache of the same run never replaces it. */
    by_digest?: boolean;
    /** A local build agent saved it: an engine that takes the step over starts from the site's baseline instead, as for other agent-written caches. */
    from_agent?: boolean } | null;
  /** Changed routes still to render after the last portion, and all routes of the publication. */
  render_remaining?: number | null;
  render_routes?: number | null;
  /** Runs that ended with a render checkpoint (portions and restarts). */
  render_continuations?: number;
  /** Set once a run gave its rendering to a fresh run; this happens at most once. */
  render_restarted?: boolean;
  /** A portion that made no progress turns batching off: the next run renders the rest in one go. */
  render_batching_disabled?: boolean;
  /** The last render plan a runner reported (build-budget.mjs planRender). */
  render_plan?: RenderPlanRecord | null;
  /**
   * Set when a render that was not batched ran out of time and the step was
   * queued again to render in portions (renderTimeoutRetry). Claims then send
   * `render_progress` even before the first checkpoint, which makes every
   * engine with render checkpoints (Core 0.3.130 and later) render a portion.
   */
  render_batching_forced?: boolean;
  /** Renders of this step that ran out of time and were queued again. */
  render_timeouts?: number;
  /** The least ms per page claims send as `render_rate` after a render ran out of time: twice the rate that run planned with. */
  render_rate_floor?: number | null;
  /**
   * The validated output an engine with `upload_retry` kept in the Organization's private build
   * storage before its upload (direct-upload.mjs retainUploadArtifact). Recorded only after the
   * coordinator checked its index against this frozen step; deleted when the step completes or a
   * newer publication of the same Site version keeps its own (uploadArtifactPointerPath).
   */
  upload_artifact?: UploadArtifactRecord | null;
  /** Set while the step only uploads its retained artifact again: claims then answer `upload_retry`. */
  upload_retry_pending?: boolean;
  /** Upload retries of this step since it was queued (automatic ones stop at MAX_UPLOAD_RETRIES). */
  upload_retries?: number;
}
/** A retained upload artifact: where its objects are and what the coordinator checked. */
export interface UploadArtifactRecord {
  /** The attempt that kept it: its objects are under that lease's task prefix. */
  lease: string;
  index_sha256: string;
  /** The tree digest the post-build validation approved; a retry must upload exactly this tree. */
  tree_sha256: string;
  parts: number;
  part_sha256: string[];
  files: number;
  bytes: number;
  recorded_at: number;
  /** Upload runs that finished, by part: the run's Pages manifest and the lease that saved it. */
  uploaded: Record<string, { lease: string; sha256: string }>;
}
/** Automatic upload retries per publication step; an explicit retry (retry_publication_upload) starts them again. */
export const MAX_UPLOAD_RETRIES = 2;
/** Private build objects expire after seven days; a retry is offered only well inside that. */
export const UPLOAD_ARTIFACT_RETRY_MS = 6 * 24 * 60 * 60_000;
/**
 * Failures of the upload itself that say nothing about the built site: the uploader or its
 * connection stopped, storage or the coordinator answered with a transient status, or the run
 * ended (lease lost). A refused artifact (`upload_artifact_*`), a changed hosting target or a
 * validation failure is never retried.
 */
export const UPLOAD_RETRY_CODES = /^(artifact_upload_failed|transfer_timeout|build_connection_lost|build_lease_lost|build_transfer_failed|build_process_(exit_\d+|exit_terminated|timeout)|coordinator_(408|429|5\d\d)|invalid_pages_upload_grant|upload_manifest_incomplete)$/;
/** The private object of a retained upload artifact. */
export const uploadArtifactKey = (org: string, key: string, lease: string, name: string) => {
  if (!/^[a-f0-9-]{36}$/.test(lease) || !/^(index\.json|part-\d{1,2}\.bin|manifest-\d{1,2}\.json)$/.test(name)) throw new ConnectionError('Invalid upload artifact object.', 400);
  return `builds/${pathPart(org)}/tasks/${pathPart(key)}/${lease}/upload/${name}`;
};
/** Every object of a retained upload artifact, for deletion. */
export const uploadArtifactKeys = (org: string, key: string, record: UploadArtifactRecord) => [
  uploadArtifactKey(org, key, record.lease, 'index.json'),
  ...Array.from({ length: record.parts }, (_, index) => uploadArtifactKey(org, key, record.lease, `part-${index}.bin`)),
  ...Object.entries(record.uploaded ?? {}).map(([index, entry]) => uploadArtifactKey(org, key, entry.lease, `manifest-${index}.json`)),
];
/**
 * Whether a failed upload is queued again to upload the retained artifact, without building,
 * and how: null to fail (or retry) as before. Only for an engine that claimed with
 * `upload_retry`, after the coordinator recorded the artifact, for retryable upload failures,
 * at most MAX_UPLOAD_RETRIES times and within the attempt limit. The working deadline is
 * extended like a render checkpoint, within 6 hours of the step's creation.
 */
export function uploadRetry(task: BuildTask, stage: string, code: string, now = Date.now()): Partial<BuildTask> | null {
  if (!task.upload_artifact || stage !== 'artifact' || !UPLOAD_RETRY_CODES.test(code) || !task.runner_usage?.capabilities?.includes('upload_retry') ||
      (task.upload_retries ?? 0) >= MAX_UPLOAD_RETRIES || task.attempt >= buildAttemptLimit(task) || task.upload_artifact.recorded_at + UPLOAD_ARTIFACT_RETRY_MS <= now) return null;
  const deadline = Math.max(task.deadline, Math.min(now + RENDER_CONTINUATION_DEADLINE_MS, task.created_at + MEDIA_BUILD_DEADLINE_MS));
  if (deadline <= now + 5 * 60_000) return null;
  return { upload_retry_pending: true, upload_retries: (task.upload_retries ?? 0) + 1, deadline };
}
export interface RenderPlanRecord {
  pages: number; remaining: number; ms_per_page: number; rate_source: string; estimate_ms: number;
  available_ms: number | null; fresh_run_ms: number | null; decision: string; portion: number | null; at: number;
}
/** At most this many render checkpoints per step; then the remaining routes render in one run. */
export const MAX_RENDER_CONTINUATIONS = 20;
/** Each render checkpoint that made progress extends the working deadline to at least this far ahead, within 6 hours of creation. */
export const RENDER_CONTINUATION_DEADLINE_MS = 45 * 60_000;
/** A runner's render plan in a bounded shape, or null. */
export function renderPlanRecord(value: unknown, now = Date.now()): RenderPlanRecord | null {
  const plan = value as Record<string, unknown> | null;
  const count = (key: string, max = 20000) => Number.isSafeInteger(plan?.[key]) && (plan![key] as number) >= 0 && (plan![key] as number) <= max ? plan![key] as number : null;
  const ms = (key: string) => count(key, 7 * 24 * 60 * 60_000);
  if (!plan || typeof plan !== 'object' || count('pages') === null || count('ms_per_page', 60_000) === null || ms('estimate_ms') === null ||
      !['render', 'batch', 'checkpoint', 'over_budget'].includes(String(plan.decision))) return null;
  return { pages: count('pages')!, remaining: count('remaining') ?? count('pages')!, ms_per_page: count('ms_per_page', 60_000)!,
    rate_source: ['measured', 'measured_partial', 'measured_smaller', 'render_timeout', 'this_run', 'default'].includes(String(plan.rate_source)) ? String(plan.rate_source) : 'default',
    estimate_ms: ms('estimate_ms')!, available_ms: ms('available_ms'), fresh_run_ms: ms('fresh_run_ms'), decision: String(plan.decision), portion: count('portion'), at: now };
}
/** At most this many renders of one step that ran out of time are queued again (the first one in portions, each later one with half the portion). */
export const MAX_RENDER_TIMEOUT_RETRIES = 3;
/**
 * Whether a render that ran out of time (`build_render_timeout`,
 * `build_validation_timeout`) is queued again, and how: null to fail the step.
 *
 * A render that ran out of time says the estimate was wrong, not that the
 * site cannot be built. When the engine declared render checkpoints (Core
 * 0.3.130 and later), the same frozen step is queued again with batching
 * forced and the rate floor at twice the rate the failed run planned with, so
 * the next run renders a portion about half the size it would have planned. A
 * portion that ran out of time halves again. Forcing happens once per step,
 * and at most MAX_RENDER_TIMEOUT_RETRIES timeouts are retried, within the
 * attempt limit; a step whose batching was turned off (a portion without
 * progress, or the checkpoint limit) fails as before. An engine without
 * render checkpoints fails as before: its failure message asks for an update.
 */
export function renderTimeoutRetry(task: BuildTask, now = Date.now()): Partial<BuildTask> | null {
  if (!task.runner_usage?.capabilities?.includes('render_checkpoint') || task.render_batching_disabled ||
      (task.render_continuations ?? 0) >= MAX_RENDER_CONTINUATIONS || (task.render_timeouts ?? 0) >= MAX_RENDER_TIMEOUT_RETRIES ||
      task.attempt >= buildAttemptLimit(task) || task.deadline <= now) return null;
  // Was the run that ran out of time rendering a portion? Its plan was recorded before it rendered.
  const plan = task.render_plan && (task.claimed_at === undefined || task.render_plan.at >= task.claimed_at) ? task.render_plan : null;
  const batched = plan ? plan.decision === 'batch' : Boolean(task.render_batching_forced || task.render_checkpoint);
  // Batching was already forced once and this run still rendered everything (a renderer without portions): fail.
  if (!batched && task.render_batching_forced) return null;
  const planned = Math.max(plan?.ms_per_page ?? DEFAULT_RENDER_MS_PER_PAGE, task.render_rate_floor ?? 0);
  return { render_batching_forced: true, render_timeouts: (task.render_timeouts ?? 0) + 1, render_rate_floor: Math.min(60_000, planned * 2),
    // Like a render checkpoint: the working deadline is at least RENDER_CONTINUATION_DEADLINE_MS ahead, within 6 hours of creation.
    deadline: Math.max(task.deadline, Math.min(now + RENDER_CONTINUATION_DEADLINE_MS, task.created_at + MEDIA_BUILD_DEADLINE_MS)) };
}
/** The private object of a render checkpoint. */
export const renderCheckpointObject = (org: string, key: string, checkpoint: { lease: string; sha256: string; by_digest?: boolean }) =>
  `builds/${org}/tasks/${key}/${checkpoint.lease}/${checkpoint.by_digest ? `render-checkpoint-${checkpoint.sha256}` : 'render-cache'}.json`;
/**
 * A run that lost its connection after it saved a portion and went on
 * rendering: the step is queued again from that checkpoint, so only the
 * portion it was rendering is lost. Null for any other lost run, which fails
 * as before. The attempt limit bounds it.
 */
export function renderResume(task: BuildTask, now = Date.now()): Partial<BuildTask> | null {
  if (task.status !== 'running' || !task.render_checkpoint?.by_digest || task.render_checkpoint.lease !== task.lease_id || task.render_batching_disabled ||
      task.upload_artifact || task.attempt >= buildAttemptLimit(task) || task.deadline <= now) return null;
  return { status: 'queued', queued_at: now, token_hash: null, lease_id: null, lease_until: 0, provider_dispatch_id: null, runner: null, error_code: 'rendering_build_connection_lost' };
}
/**
 * A local build agent's claim: only queued steps of these Sites and kinds.
 * Engine claims pass none and are unchanged, except that they leave a step
 * held for a local agent (BuildInput.agent_hold_until) alone.
 */
export interface AgentClaimFilter {
  agent_id: string; name: string;
  sites: 'all' | ReadonlySet<string>;
  kinds: ReadonlySet<string>;
}
export interface BuildClaim {
  key: string; identity: BuildIdentity; lease_id: string; token: string;
  expires_at: number; deadline: number; media_cursor: number; media_total: number;
}
const pathPart = (value: string) => { if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(value)) throw new ConnectionError('Invalid build identifier', 400); return value; };
export const buildTasksPath = (org: string) => `organizations/${pathPart(org)}/build_tasks`;
export const buildTaskKey = (identity: BuildIdentity) => sha256(`${identity.site_id}\0${identity.version_id}\0${identity.job_id}\0${identity.commit}`);
export function equalToken(token: string, expected: string | null) {
  return typeof token === 'string' && token.length <= 512 && expected !== null && /^[a-f0-9]{64}$/.test(expected) && timingSafeEqual(Buffer.from(sha256(token), 'hex'), Buffer.from(expected, 'hex'));
}
/**
 * The longest a step may wait in the queue before a runner claims it. Waiting
 * for the provider to start a runner is normal (the provider limits concurrent
 * builds per account), so queue time does not count against the step's
 * working time. This cap only keeps a lost provider build from holding a
 * publication forever.
 */
export const QUEUED_BUILD_LIMIT_MS = 6 * 60 * 60_000;
const queuedSince = (task: Pick<BuildTask, 'queued_at' | 'created_at'>) => task.queued_at ?? task.created_at;
/** When a queued step reaches the queue cap. */
export const queuedBuildExpiresAt = (task: Pick<BuildTask, 'queued_at' | 'created_at'>) => queuedSince(task) + QUEUED_BUILD_LIMIT_MS;
export function queuedBuildExpired(task: BuildTask, now = Date.now()): boolean {
  return task.status === 'queued' && Number.isFinite(queuedSince(task)) && now >= queuedBuildExpiresAt(task);
}
/**
 * The step's working deadline. A queued step keeps the working time it had
 * left when it was queued: claiming it now would move the stored deadline by
 * the time it waited. A running step uses the deadline it was claimed with.
 */
export function buildDeadline(task: Pick<BuildTask, 'status' | 'deadline' | 'queued_at' | 'created_at'>, now = Date.now()): number {
  if (task.status !== 'queued') return task.deadline;
  const since = queuedSince(task);
  return Number.isFinite(since) ? task.deadline + Math.max(0, now - since) : task.deadline;
}
/** Revoke an unclaimed task, never start a replacement or interrupt a live lease. */
export async function expireQueuedBuild(store: ReadWriteStore, org: string, key: string, now = Date.now()) {
  await store.compareAndUpdateDoc<BuildTask>(`${buildTasksPath(org)}/${pathPart(key)}`, task => queuedBuildExpired(task, now),
    { status: 'failed', token_hash: null, lease_id: null, lease_until: 0, error_code: 'build_queue_timeout', completed_at: now });
}
const LEASE_MS = 90_000;
export const MAX_ATTEMPTS = 3;
export const MEDIA_BUILD_DEADLINE_MS = 6 * 60 * 60_000;
export const buildAttemptLimit = (task: BuildTask) => MAX_ATTEMPTS + (task.media_checkpoint_attempt ?? task.media_batches ?? 0);
const rejected = () => new ConnectionError('This build attempt has expired or was cancelled.', 409, 'build_lease_lost');

/** Organization-scoped queue, backed by the existing transactional datastore. */
export class OrganizationBuildQueue {
  constructor(private store: ReadWriteStore = getStore(), private clock = Date.now) {}
  async enqueue(identity: BuildIdentity, engineRevision: string, mediaTotal = 0, purpose?: 'static_verification' | 'media_preparation', preparedMedia = 0) {
    if (!Number.isSafeInteger(mediaTotal) || mediaTotal < 0 || mediaTotal > (purpose === 'static_verification' ? 40000 : 20000)) throw new ConnectionError('Invalid media preparation size.', 400);
    if (!Number.isSafeInteger(preparedMedia) || preparedMedia < 0 || preparedMedia > mediaTotal || purpose && preparedMedia) throw new ConnectionError('Invalid prepared media reuse.', 400);
    assertBuildIdentity(identity);
    const key = purpose === 'static_verification' ? sha256(`${buildTaskKey(identity)}\0verification\0${identity.source_sha256}`) : buildTaskKey(identity), path = `${buildTasksPath(identity.org_id)}/${key}`;
    const task: BuildTask = { identity, engine_revision: engineRevision, status: 'queued', created_at: this.clock(), queued_at: this.clock(), deadline: this.clock() + (mediaTotal ? MEDIA_BUILD_DEADLINE_MS : 45 * 60_000),
      media_total: mediaTotal, media_cursor: preparedMedia, media_reused: preparedMedia, media_batches: 0, ...(purpose === 'media_preparation' ? { background: true } : {}),
      attempt: 0, lease_id: null, lease_until: 0, token_hash: null, artifact_sha256: null, artifact_key: null, error_code: null };
    await this.store.createDocIfMissing(path, task);
    const existing = await this.store.getDoc<BuildTask>(path);
    if (!existing || Object.keys(identity).some(key => existing.identity[key as keyof BuildIdentity] !== identity[key as keyof BuildIdentity])) throw new ConnectionError('The frozen build identity changed.', 409);
    return { key, task: existing };
  }
  /** Run a failed or cancelled task again, unchanged, on another engine revision (after an engine update). */
  async requeue(org: string, key: string, engineRevision: string, options: { keepPreparedMedia?: boolean } = {}) {
    const path = `${buildTasksPath(org)}/${pathPart(key)}`;
    const existing = await this.store.getDoc<BuildTask>(path);
    if (!existing || !['failed', 'cancelled'].includes(existing.status)) return existing;
    const now = this.clock();
    // Media preparation that finished before a later stage failed stays done: the prepared files are kept,
    // and materialization still verifies each one. A failure in the media stage prepares from the start again.
    // Only a publication prepares media; a static verification counts its checks in the same fields.
    const prepared = options.keepPreparedMedia === true && (existing.media_total ?? 0) > 0 && existing.media_cursor === existing.media_total && !/^media_/.test(existing.error_code ?? '');
    await this.store.compareAndUpdateDoc<BuildTask>(path, value => value.status === existing.status && value.engine_revision === existing.engine_revision && value.attempt === existing.attempt, {
      engine_revision: engineRevision, status: 'queued', queued_at: now, deadline: now + (existing.media_total ? MEDIA_BUILD_DEADLINE_MS : 45 * 60_000),
      ...(prepared ? { media_cursor: existing.media_total, media_reused: existing.media_total } : { media_cursor: existing.media_reused ?? 0 }), media_batches: 0, attempt: 0, lease_id: null, lease_until: 0, token_hash: null, artifact_sha256: null, artifact_key: null, error_code: null, error_detail: null,
      render_checkpoint: null, render_remaining: null, render_routes: null, render_continuations: 0, render_restarted: false, render_batching_disabled: false, render_plan: null,
      render_batching_forced: false, render_timeouts: 0, render_rate_floor: null, upload_artifact: null, upload_retry_pending: false, upload_retries: 0 });
    return this.store.getDoc<BuildTask>(path);
  }
  async claim(org: string, engineRevision: string, protocol: number, expected?: { key: string; dispatch_id: string }, agent?: AgentClaimFilter): Promise<BuildClaim | null> {
    if (protocol !== BUILD_PROTOCOL) throw new ConnectionError('Update the build engine before claiming work.', 409, 'build_protocol_unsupported');
    // One equality filter avoids requiring a provider-specific composite index.
    const exact = expected ? await this.store.getDoc<BuildTask>(`${buildTasksPath(org)}/${pathPart(expected.key)}`) : null;
    const pending = expected ? (exact ? [{ ...exact, id: expected.key }] : []) : await this.store.listDocs<BuildTask>(buildTasksPath(org), { filters: [{ field: 'status', op: 'in', value: ['queued', 'running'] }], limit: 100 });
    // Shared Cloudflare runners claim organization work. Background preparation
    // must not keep reclaiming the slot ahead of a user-requested publication.
    // Read kinds only for eligible candidates; exact GitHub claims stay pinned.
    const priority = new Map<string, number>();
    const inputs = new Map<string, { kind: string; agent_hold_until?: number } | null>();
    if (!expected) await Promise.all(pending.filter(task => task.engine_revision === engineRevision && task.lease_until <= this.clock()).map(async task => {
      const input = await this.store.getDoc<{ kind: string; agent_hold_until?: number }>(`organizations/${pathPart(org)}/build_inputs/${pathPart(task.id)}`);
      priority.set(task.id, input?.kind === 'media_preparation' ? 1 : 0);
      inputs.set(task.id, input);
    }));
    for (const task of pending.sort((a, b) => (priority.get(a.id) ?? 0) - (priority.get(b.id) ?? 0) || a.created_at - b.created_at)) {
      if (!['queued', 'running'].includes(task.status) || task.engine_revision !== engineRevision || task.lease_until > this.clock() || (expected && task.provider_dispatch_id === expected.dispatch_id)) continue;
      if (agent) {
        // An agent never touches a step it may not build: no claim, no expiry, no recovery.
        const kind = inputs.get(task.id)?.kind;
        if (task.status !== 'queued' || task.cloud_only || !kind || !agent.kinds.has(kind) || (agent.sites !== 'all' && !agent.sites.has(task.identity.site_id))) continue;
      } else if (!expected && task.status === 'queued' && !task.cloud_only && (inputs.get(task.id)?.agent_hold_until ?? 0) > this.clock()) continue;
      const path = `${buildTasksPath(org)}/${task.id}`;
      if (queuedBuildExpired(task, this.clock())) { await expireQueuedBuild(this.store, org, task.id, this.clock()); continue; }
      if (task.status === 'running' && task.provider_dispatch_id?.startsWith('warm:') && task.deadline > this.clock() && task.attempt < buildAttemptLimit(task)) {
        const input = await this.store.getDoc<{ kind: string }>(`organizations/${org}/build_inputs/${task.id}`);
        if (input?.kind === 'static_verification') {
          // Verification is read-only and bound to an immutable candidate. A
          // lost warm runner may resume the same checks on a cold runner.
          const recovered = await this.store.compareAndUpdateDoc<BuildTask>(path, current => current.status === 'running' &&
            current.lease_id === task.lease_id && current.lease_until <= this.clock() && current.provider_dispatch_id === task.provider_dispatch_id,
            { status: 'queued', queued_at: this.clock(), token_hash: null, lease_id: null, lease_until: 0, provider_dispatch_id: null });
          if (recovered) return this.claim(org, engineRevision, protocol, expected);
        }
      }
      // A run that ended while it uploaded a retained artifact (the provider stopped it, or it lost its
      // connection) is queued to upload that artifact again, without building.
      const resumeUpload = task.status === 'running' ? uploadRetry(task, 'artifact', 'build_connection_lost', this.clock()) : null;
      if (resumeUpload) {
        const requeued = await this.store.compareAndUpdateDoc<BuildTask>(path, current => current.status === 'running' && current.lease_id === task.lease_id && current.lease_until <= this.clock(),
          { ...resumeUpload, status: 'queued', queued_at: this.clock(), token_hash: null, lease_id: null, lease_until: 0, provider_dispatch_id: null, error_code: 'artifact_build_connection_lost' });
        if (requeued) {
          console.warn(JSON.stringify({ event: 'build_upload_retry', org_id: org, task: task.id, reason: 'lease_expired', attempt: task.attempt, upload_retries: resumeUpload.upload_retries }));
          return this.claim(org, engineRevision, protocol, expected, agent);
        }
        continue;
      }
      // A computer that slept, lost its connection, crashed or was revoked says nothing
      // about the site: its step is given back once, to the cloud engine only.
      if (task.status === 'running' && task.runner?.type === 'agent' && !task.agent_failure_retried && task.deadline > this.clock() && task.attempt < buildAttemptLimit(task)) {
        const requeued = await this.store.compareAndUpdateDoc<BuildTask>(path, current => current.status === 'running' && current.lease_id === task.lease_id && current.lease_until <= this.clock(),
          { status: 'queued', queued_at: this.clock(), token_hash: null, lease_id: null, lease_until: 0, provider_dispatch_id: null, runner: null, cloud_only: true, agent_failure_retried: true });
        if (requeued) {
          console.warn(JSON.stringify({ event: 'build_agent_step_requeued', org_id: org, task: task.id, reason: 'lease_expired', attempt: task.attempt }));
          return this.claim(org, engineRevision, protocol, expected, agent);
        }
        continue;
      }
      const resumeRender = renderResume(task, this.clock());
      if (resumeRender) {
        const requeued = await this.store.compareAndUpdateDoc<BuildTask>(path, current => current.status === 'running' && current.lease_id === task.lease_id && current.lease_until <= this.clock(), resumeRender);
        if (requeued) {
          console.warn(JSON.stringify({ event: 'build_render_resume', org_id: org, task: task.id, attempt: task.attempt, remaining: task.render_remaining ?? null }));
          return this.claim(org, engineRevision, protocol, expected, agent);
        }
        continue;
      }
      if (task.status === 'running' || buildDeadline(task, this.clock()) <= this.clock() || task.attempt >= buildAttemptLimit(task)) {
        await this.store.compareAndUpdateDoc<BuildTask>(path, current => ['queued', 'running'].includes(current.status) && current.lease_until <= this.clock(),
          { status: 'failed', token_hash: null, error_code: task.status === 'running' ? 'build_connection_lost' : 'build_timeout', completed_at: this.clock() });
        continue;
      }
      // The working time starts now: time spent waiting for a runner is added
      // to the stored deadline, so a long provider queue never eats build time.
      // Engines read only `deadline` from this response, so older ones work unchanged.
      const token = randomBytes(32).toString('base64url'), lease = randomUUID(), now = this.clock(), deadline = buildDeadline(task, now);
      const won = await this.store.compareAndUpdateDoc<BuildTask>(path, current => current.engine_revision === engineRevision &&
        current.status === 'queued' && !queuedBuildExpired(current, now) && current.lease_until <= now && current.deadline === task.deadline && queuedSince(current) === queuedSince(task) &&
        deadline > now && current.attempt === task.attempt && (!expected || current.provider_dispatch_id !== expected.dispatch_id),
        { status: 'running', lease_id: lease, token_hash: sha256(token), lease_until: now + LEASE_MS, attempt: task.attempt + 1, claimed_at: now, deadline, provider_dispatch_id: expected?.dispatch_id ?? null,
          ...(!agent && task.render_checkpoint?.from_agent ? { render_checkpoint: null, render_remaining: null, render_routes: null } : {}),
          ...(agent ? { runner: { type: 'agent' as const, agent_id: agent.agent_id, name: agent.name } } : task.runner ? { runner: null } : {}) });
      if (won) return { key: task.id, identity: task.identity, lease_id: lease, token, expires_at: now + LEASE_MS, deadline, media_cursor: task.media_cursor ?? 0, media_total: task.media_total ?? 0 };
    }
    return null;
  }
  async authorize(org: string, key: string, lease: string, token: string) {
    const task = await this.store.getDoc<BuildTask>(`${buildTasksPath(org)}/${pathPart(key)}`);
    if (!task || task.status !== 'running' || task.identity.org_id !== org || task.lease_id !== lease ||
        task.lease_until <= this.clock() || task.deadline <= this.clock() || !equalToken(token, task.token_hash)) throw rejected();
    return task;
  }
  async heartbeat(org: string, key: string, lease: string, token: string) {
    const won = await this.store.compareAndUpdateDoc<BuildTask>(`${buildTasksPath(org)}/${pathPart(key)}`, current =>
      current.status === 'running' && current.identity.org_id === org && current.lease_id === lease &&
      current.deadline > this.clock() && current.lease_until > this.clock() && equalToken(token, current.token_hash),
      { lease_until: this.clock() + LEASE_MS });
    if (!won) throw rejected();
  }
  /** Continuations revoke the old lease and preserve the exact publication identity. */
  async checkpointMedia(org: string, key: string, lease: string, token: string, cursor: number, continueBuild = false, keepLease = false) {
    const task = await this.authorize(org, key, lease, token);
    if (!Number.isSafeInteger(cursor) || cursor <= (task.media_cursor ?? 0) || cursor > (task.media_total ?? 0) || cursor - (task.media_cursor ?? 0) > 100 || (continueBuild && cursor !== task.media_total && !keepLease))
      throw new ConnectionError('Invalid media preparation checkpoint.', 400);
    const retainLease = continueBuild || keepLease;
    const won = await this.store.compareAndUpdateDoc<BuildTask>(`${buildTasksPath(org)}/${pathPart(key)}`, current =>
      current.status === 'running' && current.identity.org_id === org && current.lease_id === lease && current.deadline > this.clock() &&
      current.lease_until > this.clock() && equalToken(token, current.token_hash) && current.media_cursor === task.media_cursor,
      { ...(retainLease ? { lease_until: this.clock() + LEASE_MS } : { status: 'queued' as const, queued_at: this.clock(), token_hash: null, lease_id: null, lease_until: 0 }),
        media_cursor: cursor, media_checkpoint_at: this.clock(), media_checkpoint_attempt: task.attempt - (retainLease ? 1 : 0), media_batches: (task.media_batches ?? 0) + (retainLease ? 0 : 1), error_code: null, error_detail: null });
    if (!won) throw rejected();
  }
  /** Record the render plan a runner reported; the lease and progress stay as they are. */
  async recordRenderPlan(org: string, key: string, lease: string, token: string, plan: RenderPlanRecord) {
    const won = await this.store.compareAndUpdateDoc<BuildTask>(`${buildTasksPath(org)}/${pathPart(key)}`, current =>
      current.status === 'running' && current.identity.org_id === org && current.lease_id === lease && current.deadline > this.clock() &&
      current.lease_until > this.clock() && equalToken(token, current.token_hash), { render_plan: plan });
    if (!won) throw rejected();
  }
  /**
   * End this run's rendering and queue the same step for a fresh run, like a
   * media checkpoint: the lease is revoked, the run counts as a planned
   * continuation (not a retry) and the frozen identity is unchanged. Media
   * must be complete, so the fresh run goes straight to materialization and
   * rendering.
   *
   * `restart` gives the whole rendering to a fresh run (at most once).
   * `portion` saves the routes rendered so far (`cache_sha256`, uploaded to
   * this lease's render-cache.json) and how many remain. Only a portion that
   * leaves fewer routes than the last one counts as progress; otherwise
   * batching is turned off and the next run renders the rest in one go, so a
   * checkpoint that cannot hold its routes never loops. Each checkpoint with
   * progress extends the working deadline (RENDER_CONTINUATION_DEADLINE_MS).
   */
  async checkpointRender(org: string, key: string, lease: string, token: string, checkpoint:
    { mode: 'restart' | 'portion'; cache_sha256?: string | null; by_digest?: boolean; remaining?: number; routes?: number; plan: RenderPlanRecord | null }) {
    const task = await this.authorize(org, key, lease, token), now = this.clock();
    if ((task.media_cursor ?? 0) !== (task.media_total ?? 0)) throw new ConnectionError('Media preparation is not complete.', 409);
    const continuations = task.render_continuations ?? 0;
    if (continuations >= MAX_RENDER_CONTINUATIONS || (checkpoint.mode === 'restart' && task.render_restarted)) {
      if (checkpoint.mode === 'restart') return { checkpointed: false, batching: !task.render_batching_disabled };
      throw new ConnectionError('This publication reached its render checkpoint limit.', 409, 'render_checkpoint_limit');
    }
    let patch: Partial<BuildTask>, progressed = true;
    if (checkpoint.mode === 'restart') patch = { render_restarted: true };
    else {
      const remaining = checkpoint.remaining!, sha = checkpoint.cache_sha256 ?? null;
      progressed = sha !== null && (task.render_remaining === null || task.render_remaining === undefined || remaining < task.render_remaining);
      const saved = { lease, sha256: sha!, ...(checkpoint.by_digest ? { by_digest: true } : {}), ...(task.runner?.type === 'agent' ? { from_agent: true } : {}) };
      patch = progressed ? { render_checkpoint: saved, render_remaining: remaining, render_routes: checkpoint.routes ?? null }
        : { render_batching_disabled: true, ...(!task.render_checkpoint && sha ? { render_checkpoint: saved } : {}) };
    }
    const deadline = progressed ? Math.max(task.deadline, Math.min(now + RENDER_CONTINUATION_DEADLINE_MS, task.created_at + MEDIA_BUILD_DEADLINE_MS)) : task.deadline;
    const won = await this.store.compareAndUpdateDoc<BuildTask>(`${buildTasksPath(org)}/${pathPart(key)}`, current =>
      current.status === 'running' && current.identity.org_id === org && current.lease_id === lease && current.deadline > now &&
      current.lease_until > now && equalToken(token, current.token_hash) && (current.render_continuations ?? 0) === continuations,
      { ...patch, status: 'queued', queued_at: now, token_hash: null, lease_id: null, lease_until: 0, deadline,
        render_continuations: continuations + 1, media_checkpoint_attempt: task.attempt, ...(checkpoint.plan ? { render_plan: checkpoint.plan } : {}),
        error_code: null, error_detail: null });
    if (!won) throw rejected();
    return { checkpointed: true, batching: progressed && !task.render_batching_disabled };
  }
  /**
   * Save a portion while the run goes on with the next one: the checkpoint is
   * recorded as for a handover, but the lease stays and no continuation is
   * counted. `saved: false` when batching is off or the portion made no
   * progress; the run then hands over (checkpointRender).
   */
  async saveRender(org: string, key: string, lease: string, token: string, checkpoint: { cache_sha256: string; remaining: number; routes: number; plan: RenderPlanRecord }) {
    const task = await this.authorize(org, key, lease, token), now = this.clock();
    if ((task.media_cursor ?? 0) !== (task.media_total ?? 0)) throw new ConnectionError('Media preparation is not complete.', 409);
    if (task.render_batching_disabled || checkpoint.remaining >= (task.render_remaining ?? Infinity)) return { saved: false, deadline: task.deadline };
    const deadline = Math.max(task.deadline, Math.min(now + RENDER_CONTINUATION_DEADLINE_MS, task.created_at + MEDIA_BUILD_DEADLINE_MS));
    const won = await this.store.compareAndUpdateDoc<BuildTask>(`${buildTasksPath(org)}/${pathPart(key)}`, current =>
      current.status === 'running' && current.identity.org_id === org && current.lease_id === lease && current.deadline > now &&
      current.lease_until > now && equalToken(token, current.token_hash) && (current.render_remaining ?? null) === (task.render_remaining ?? null),
      { render_checkpoint: { lease, sha256: checkpoint.cache_sha256, by_digest: true, ...(task.runner?.type === 'agent' ? { from_agent: true } : {}) }, render_remaining: checkpoint.remaining, render_routes: checkpoint.routes,
        render_plan: checkpoint.plan, deadline, lease_until: now + LEASE_MS });
    if (!won) throw rejected();
    return { saved: true, deadline };
  }
  /** Record the upload artifact this attempt kept, once per step, with the validation it passed. */
  async recordUploadArtifact(org: string, key: string, lease: string, token: string, record: UploadArtifactRecord, validation: SeoReport) {
    const won = await this.store.compareAndUpdateDoc<BuildTask>(`${buildTasksPath(org)}/${pathPart(key)}`, current =>
      current.status === 'running' && current.identity.org_id === org && current.lease_id === lease && current.deadline > this.clock() &&
      current.lease_until > this.clock() && equalToken(token, current.token_hash) && !current.upload_artifact,
      { upload_artifact: record, seo_report: validation, lease_until: this.clock() + LEASE_MS });
    if (!won) throw rejected();
  }
  /** Record one finished upload run of the retained artifact, so a retry can skip it. */
  async recordUploadedPart(org: string, key: string, lease: string, token: string, index: number, manifestSha256: string) {
    const task = await this.authorize(org, key, lease, token);
    const record = task.upload_artifact;
    if (!record || !Number.isSafeInteger(index) || index < 0 || index >= record.parts || !/^[a-f0-9]{64}$/.test(manifestSha256)) throw new ConnectionError('Invalid upload progress.', 400);
    const uploaded = { ...record.uploaded, [String(index)]: { lease, sha256: manifestSha256 } };
    const won = await this.store.compareAndUpdateDoc<BuildTask>(`${buildTasksPath(org)}/${pathPart(key)}`, current =>
      current.status === 'running' && current.lease_id === lease && current.lease_until > this.clock() && equalToken(token, current.token_hash) &&
      current.upload_artifact?.index_sha256 === record.index_sha256 && JSON.stringify(current.upload_artifact.uploaded ?? {}) === JSON.stringify(record.uploaded ?? {}),
      { upload_artifact: { ...record, uploaded }, lease_until: this.clock() + LEASE_MS });
    if (!won) throw rejected();
  }
  async complete(org: string, key: string, lease: string, token: string, artifact: { sha256: string; key: string; render_report?: RenderReport; seo_report?: SeoReport; build_report?: BuildReport; keep_warm?: boolean }) {
    if (!/^[a-f0-9]{64}$/.test(artifact.sha256) || artifact.key !== `builds/${pathPart(org)}/tasks/${pathPart(key)}/${lease}/artifact.json`) throw new ConnectionError('Invalid build artifact scope', 400);
    const won = await this.store.compareAndUpdateDoc<BuildTask>(`${buildTasksPath(org)}/${pathPart(key)}`, current =>
      current.status === 'running' && current.identity.org_id === org && current.lease_id === lease && current.deadline > this.clock() &&
      current.lease_until > this.clock() && equalToken(token, current.token_hash),
      { status: 'completed', completed_at: this.clock(), token_hash: null, lease_until: 0, artifact_sha256: artifact.sha256, artifact_key: artifact.key,
        ...(artifact.keep_warm ? { warm_token_hash: sha256(token), warm_until: this.clock() + 15000, warm_deadline: this.clock() + 180000 } : {}),
        ...(artifact.seo_report ? { seo_report: artifact.seo_report } : {}),
        ...(artifact.build_report ? { build_report: artifact.build_report } : {}),
        ...(artifact.render_report ? { render_report: artifact.render_report } : {}) });
    if (!won) throw rejected();
  }
  /**
   * A local build agent gives back a step it holds (its computer stops or
   * sleeps): the step is queued again at once, with the same frozen identity,
   * instead of waiting for the lease to expire. The release gives back the
   * attempt the claim used and keeps the step's original queue time, so the
   * agent hold (`queued_at + fallback_ms`) is not restarted; the stored
   * deadline gives back only the time it waited before the claim, so the
   * running time still counts. The second release by agents makes the step
   * cloud-only, so agents cannot pass it between them indefinitely.
   */
  async release(org: string, key: string, lease: string, token: string) {
    const path = `${buildTasksPath(org)}/${pathPart(key)}`;
    const task = await this.authorize(org, key, lease, token);
    const now = this.clock(), since = queuedSince(task), releases = (task.agent_releases ?? 0) + 1;
    const won = await this.store.compareAndUpdateDoc<BuildTask>(path, current =>
      current.status === 'running' && current.identity.org_id === org && current.lease_id === lease && current.runner?.type === 'agent' &&
      current.deadline > now && current.lease_until > now && equalToken(token, current.token_hash) &&
      current.attempt === task.attempt && current.deadline === task.deadline && queuedSince(current) === since && (current.agent_releases ?? 0) === releases - 1,
      { status: 'queued', attempt: Math.max(0, task.attempt - 1), ...(Number.isFinite(since) ? { deadline: task.deadline - Math.max(0, now - since) } : {}),
        token_hash: null, lease_id: null, lease_until: 0, runner: null, dependency_cache_lease: null, agent_releases: releases, ...(releases >= 2 ? { cloud_only: true } : {}) } as Partial<BuildTask>);
    if (!won) throw rejected();
    return { agent_releases: releases, cloud_only: releases >= 2 || task.cloud_only === true };
  }
  /** Cancel a step no runner holds, so an abandoned round never takes a runner. */
  async cancelQueued(org: string, key: string) {
    return this.store.compareAndUpdateDoc<BuildTask>(`${buildTasksPath(org)}/${pathPart(key)}`, task => task.status === 'queued' && task.lease_until <= this.clock(),
      { status: 'cancelled', token_hash: null, lease_until: 0, completed_at: this.clock() });
  }
  async cancel(org: string, key: string) {
    return this.store.compareAndUpdateDoc<BuildTask>(`${buildTasksPath(org)}/${pathPart(key)}`, task => ['queued', 'running'].includes(task.status),
      { status: 'cancelled', token_hash: null, lease_until: 0 });
  }
}
