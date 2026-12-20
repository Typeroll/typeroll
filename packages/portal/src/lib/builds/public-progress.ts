import { logSkipped } from '../runtime/error-log';
import type { DeployJob } from '@typeroll/shared';
import { getStore } from '../datastore';
import { buildTasksPath, buildAttemptLimit, type BuildTask } from './queue';
import { describeBuildQueue, readQueueEntries } from './queue-state';
import { buildInputPath, type BuildInput } from './state';
import { withBuildProgressPhase } from './progress-phase';
import { buildAttemptParts } from './activity';
import { RUN_LIMITS } from './build-budget.mjs';

type PublicationJob = DeployJob & { git_publication?: { verification_task_key?: string | null; build_task_key?: string | null } | null };

/** The job's current build step: its verification step once it has one, else its build. Only a task of this exact job. */
async function publicationTask(org: string, site: string, job: DeployJob) {
  const publication = (job as PublicationJob).git_publication;
  const key = publication?.verification_task_key ?? publication?.build_task_key;
  if (!key || !/^[a-f0-9]{64}$/.test(key)) return null;
  const task = await getStore().getDoc<BuildTask>(`${buildTasksPath(org)}/${key}`);
  if (!task || task.identity.org_id !== org || task.identity.site_id !== site || task.identity.job_id !== job.id || task.identity.version_id !== job.version_id) return null;
  return { key, task };
}

/** Read the exact task, never expose tokens or other sites' organization activity (the queue state counts other steps by kind only). */
export async function publicationBuildProgress(org: string, site: string, job: DeployJob) {
  const found = await publicationTask(org, site, job);
  return found ? buildProgressOf(org, job, found.key, found.task) : null;
}

/**
 * A status read: the job with its phase and `coordinator_observed_at` following
 * its build step (see progress-phase.ts), and that step's progress, from one
 * read of the task, so the two never disagree in one response.
 */
export async function publicationStatus<T extends DeployJob>(org: string, site: string, job: T): Promise<{ job: T; build_progress: Awaited<ReturnType<typeof publicationBuildProgress>> }> {
  const found = await publicationTask(org, site, job);
  if (!found) return { job, build_progress: null };
  return { job: withBuildProgressPhase(job, found.key, found.task), build_progress: await buildProgressOf(org, job, found.key, found.task) };
}

/**
 * A job list entry with `upload_recovery` when its built site is kept for an
 * upload retry (job.failure.retry names retry_publication_upload), so a list
 * shows how many parts already arrived without polling the job. One task read
 * per such job; every other job is returned as it is.
 */
export async function withUploadRecovery<T extends DeployJob>(org: string, site: string, job: T): Promise<T & { upload_recovery?: ReturnType<typeof uploadRecovery> }> {
  if (job.status !== 'failed' || job.failure?.retry?.action !== 'retry_publication_upload') return job;
  try {
    const publication = (job as PublicationJob).git_publication;
    const key = publication?.build_task_key;
    if (!key || !/^[a-f0-9]{64}$/.test(key)) return job;
    const task = await getStore().getDoc<BuildTask>(`${buildTasksPath(org)}/${key}`);
    if (!task || task.identity.org_id !== org || task.identity.site_id !== site || task.identity.job_id !== job.id) return job;
    const recovery = uploadRecovery(task);
    return recovery ? { ...job, upload_recovery: recovery } : job;
  } catch (error) { logSkipped('public-progress/withUploadRecovery/test', error); return job; }
}

/**
 * How rendering fits the provider's run limit: the limit, and the last render
 * plan the runner reported (pages, estimate, time left, decision). Null until
 * a runner reported one, or for a runner that does not report plans.
 */
export function buildTimeProgress(task: Pick<BuildTask, 'render_plan' | 'runner'>, provider: string | null | undefined) {
  const plan = task.render_plan;
  if (!plan) return null;
  const limit = task.runner?.type === 'agent' ? RUN_LIMITS.agent : provider === 'github' ? RUN_LIMITS.github : RUN_LIMITS.cloudflare;
  const minutes = (ms: number) => Math.max(1, Math.round(ms / 60_000));
  const message = plan.decision === 'render' ? `Rendering ${plan.remaining} pages takes about ${minutes(plan.estimate_ms)} minutes and fits this build run.`
    : plan.decision === 'batch' && plan.portion !== null && plan.portion >= plan.remaining ? `The remaining ${plan.remaining} pages take about ${minutes(plan.estimate_ms)} minutes and fit this build run.`
    : plan.decision === 'batch' ? `Rendering ${plan.remaining} pages takes about ${minutes(plan.estimate_ms)} minutes, more than this build run has left, so it renders up to ${plan.portion} of them, saves them and continues in the same run while time is left; after that the next run takes over.`
      : plan.decision === 'checkpoint' ? 'Too little time was left in the build run to render, so a fresh run renders the pages.'
        : `Rendering ${plan.remaining} pages takes about ${minutes(plan.estimate_ms)} minutes, more than a build run has; it renders anyway and may stop at the time limit.`;
  return { provider: limit.provider, run_limit_ms: limit.run_limit_ms, page_count: plan.pages, remaining_pages: plan.remaining, ms_per_page: plan.ms_per_page,
    rate_source: plan.rate_source, estimated_render_ms: plan.estimate_ms, available_render_ms: plan.available_ms, decision: plan.decision,
    fits: plan.decision === 'render', portion: plan.portion, planned_at: new Date(plan.at).toISOString(), message };
}

/** Batched rendering: routes of the publication, how many are rendered and saved, and the runs it took so far. */
export function renderProgress(task: Pick<BuildTask, 'render_routes' | 'render_remaining' | 'render_continuations'>) {
  if (!Number.isSafeInteger(task.render_routes) || !Number.isSafeInteger(task.render_remaining)) return null;
  const routes = task.render_routes!, remaining = Math.min(task.render_remaining!, routes);
  return { routes, completed: routes - remaining, remaining, continuations: task.render_continuations ?? 0 };
}

/**
 * A render that ran out of time and was queued again (queue.renderTimeoutRetry): whether batching
 * was forced, how many renders ran out of time, and the rate floor the next runs plan with. Null otherwise.
 */
export function renderRecovery(task: Pick<BuildTask, 'render_batching_forced' | 'render_timeouts' | 'render_rate_floor'>) {
  if (!task.render_batching_forced && !task.render_timeouts) return null;
  const timeouts = task.render_timeouts ?? 0;
  return { forced_batching: task.render_batching_forced === true, render_timeouts: timeouts, ms_per_page_floor: task.render_rate_floor ?? null,
    message: `Rendering ran out of time in ${timeouts === 1 ? 'one build run' : `${timeouts} build runs`}, so the build renders in smaller portions over several runs. Keep waiting; the live site is unchanged.` };
}

/**
 * A kept built site (P37): whether the step keeps one, and whether it only uploads it again because an
 * upload stopped (queue.uploadRetry). Null when the step keeps none.
 */
export function uploadRecovery(task: Pick<BuildTask, 'upload_artifact' | 'upload_retry_pending' | 'upload_retries'> & { status?: BuildTask['status'] }) {
  const record = task.upload_artifact;
  if (!record) return null;
  const retries = task.upload_retries ?? 0;
  // A failed or finished step uploads nothing more, whatever its last retry flag says.
  const again = task.upload_retry_pending === true && task.status !== 'failed' && task.status !== 'completed';
  return { kept: true, parts: record.parts, files: record.files, uploaded_parts: Object.keys(record.uploaded ?? {}).length,
    uploading_again: again, upload_retries: retries,
    message: again ? `The upload stopped, so the build engine uploads the same built site again without building it${retries > 1 ? ` (retry ${retries})` : ''}. Parts that already arrived are skipped. Keep waiting; the live site is unchanged.`
      : 'The built site is kept until its upload succeeds, so a stopped upload is retried without building.' };
}

async function buildProgressOf(org: string, job: DeployJob, key: string, task: BuildTask) {
  const publication = (job as PublicationJob).git_publication;
  // Media preparation runs in windows of about 12 minutes, and a large site
  // may render over several runs. A window or portion that ends with a saved
  // checkpoint starts the next build run from that position, so `attempt`
  // also counts these planned continuations, not only retries.
  const parts = buildAttemptParts(task);
  const input = await getStore().getDoc<BuildInput>(buildInputPath(org, key));
  // A queued step's working time starts when a runner claims it, so it has no deadline yet.
  const queue = task.status === 'queued' ? describeBuildQueue({ id: key, task, input }, await readQueueEntries(org)) : null;
  return { status: task.status, attempt: task.attempt,
    media_continuations: parts.media_continuations, render_continuations: parts.render_continuations ?? 0, retries: parts.retries, attempt_limit: buildAttemptLimit(task),
    deadline: task.status !== 'queued' && Number.isFinite(task.deadline) ? new Date(task.deadline).toISOString() : null,
    queue,
    step: task.status === 'queued' ? 'waiting_for_runner' : publication?.verification_task_key ? 'verifying_static_files' : task.media_total && (task.media_cursor ?? 0) < task.media_total ? 'preparing_media' : 'building_site',
    queued_since: task.status === 'queued' ? new Date(task.queued_at ?? task.created_at).toISOString() : null,
    retry_behavior: 'A queued step is normal: the build provider starts it when the account has build capacity, and its working time starts only then. Keep waiting and do not trigger another publication; a new one does not cancel this job and waits behind it. Retry only after a terminal failure.',
    attempt_note: 'attempt counts build runs. Large media sets are prepared in windows of about 12 minutes, and a site with more pages than one run can render is rendered in portions. Each window or portion saves its position; a run goes on with the next portion while it has time, and then the next run continues from there. media_continuations and render_continuations count those planned runs; retries counts runs that failed and were started again.',
    prepared_reused: task.media_reused ?? 0, completed: task.media_cursor ?? 0, total: task.media_total ?? 0,
    rendering: renderProgress(task), build_time: buildTimeProgress(task, input?.provider ?? null), render_recovery: renderRecovery(task), upload_recovery: uploadRecovery(task) };
}
