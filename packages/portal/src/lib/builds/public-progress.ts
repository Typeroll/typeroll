import type { DeployJob } from '@typeroll/shared';
import { getStore } from '../datastore';
import { buildTasksPath, buildAttemptLimit, type BuildTask } from './queue';
import { describeBuildQueue, readQueueEntries } from './queue-state';
import { buildInputPath, type BuildInput } from './state';
import { withBuildProgressPhase } from './progress-phase';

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

async function buildProgressOf(org: string, job: DeployJob, key: string, task: BuildTask) {
  const publication = (job as PublicationJob).git_publication;
  // Media preparation runs in windows of about 12 minutes. A window that ends
  // with a saved checkpoint starts the next build run from that position, so
  // `attempt` also counts these planned continuations, not only retries.
  const continuations = Math.min(task.media_batches ?? 0, Math.max(0, task.attempt - 1));
  // A queued step's working time starts when a runner claims it, so it has no deadline yet.
  const queue = task.status === 'queued' ? describeBuildQueue({ id: key, task, input: await getStore().getDoc<BuildInput>(buildInputPath(org, key)) }, await readQueueEntries(org)) : null;
  return { status: task.status, attempt: task.attempt,
    media_continuations: continuations, retries: Math.max(0, task.attempt - 1 - continuations), attempt_limit: buildAttemptLimit(task),
    deadline: task.status !== 'queued' && Number.isFinite(task.deadline) ? new Date(task.deadline).toISOString() : null,
    queue,
    step: task.status === 'queued' ? 'waiting_for_runner' : publication?.verification_task_key ? 'verifying_static_files' : task.media_total && (task.media_cursor ?? 0) < task.media_total ? 'preparing_media' : 'building_site',
    queued_since: task.status === 'queued' ? new Date(task.queued_at ?? task.created_at).toISOString() : null,
    retry_behavior: 'A queued step is normal: the build provider starts it when the account has build capacity, and its working time starts only then. Keep waiting and do not trigger another publication; a new one does not cancel this job and waits behind it. Retry only after a terminal failure.',
    attempt_note: 'attempt counts build runs. Large media sets are prepared in windows of about 12 minutes; each window saves its position and the next run continues from it. media_continuations counts those planned windows; retries counts runs that failed and were started again.',
    prepared_reused: task.media_reused ?? 0, completed: task.media_cursor ?? 0, total: task.media_total ?? 0 };
}
