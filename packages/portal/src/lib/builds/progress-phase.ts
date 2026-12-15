// The phase a publication reports while its build step runs, derived from the
// step's saved media checkpoints. The coordinator writes the phase when it
// observes the build; between observations a long media preparation used to
// keep reporting the count it first saw (`0 of 1679 files ready`) while
// `build_progress` counted on. This keeps `job.phase` and
// `job.coordinator_observed_at` in step with the task, on the coordinator side,
// so it works with every engine that saves media checkpoints.

import { paths } from '@typeroll/shared';
import { getStore } from '../datastore';
import { buildTasksPath, type BuildTask } from './queue';

const MEDIA_PHASE = /^preparing media: (\d+) of (\d+) files ready; continuing automatically$/;
const BUILDING_PHASE = /^building on (?:GitHub Actions|Cloudflare)$/;

export const mediaPhase = (completed: number, total: number) => `preparing media: ${completed} of ${total} files ready; continuing automatically`;
export const buildingPhase = (provider?: string | null) => provider === 'github' ? 'building on GitHub Actions' : 'building on Cloudflare';
/** Phases that only describe the publication's own build step, so its progress may replace them. */
export const isBuildWorkPhase = (phase: unknown): phase is string => typeof phase === 'string' && (MEDIA_PHASE.test(phase) || BUILDING_PHASE.test(phase));

/**
 * The media count a phase was derived from and the attempt it belongs to. An
 * engine update runs the same task again from its reused media, with a lower
 * cursor; its engine revision tells that attempt apart from the previous one.
 */
export interface PhaseProgress { task_key: string; engine_revision: string; completed: number; total: number }

export interface ProgressJob {
  status?: string;
  phase?: string;
  coordinator_observed_at?: string;
  git_publication?: { build_task_key?: string | null; verification_task_key?: string | null; build_provider?: string | null } | null;
  build_wait?: { key: string; phase: string; resume_phase: string | null } | null;
  phase_progress?: PhaseProgress | null;
}

export type ProgressPatch = { phase?: string; coordinator_observed_at?: string; phase_progress?: PhaseProgress };

/** The build step's own phase: its media count while media remains, else building. */
export function buildTaskPhase(task: Pick<BuildTask, 'media_cursor' | 'media_total'>, provider?: string | null): string {
  const total = task.media_total ?? 0, completed = task.media_cursor ?? 0;
  return total && completed < total ? mediaPhase(completed, total) : buildingPhase(provider);
}

/**
 * What a publication job should report for build task `key`, or null when it
 * already does or its phase is about something else. Only a running job whose
 * phase describes this same build step follows it; a queue message for a step
 * no runner has claimed, a verification step and every later phase stay as
 * the coordinator wrote them. Within one attempt the count never moves back.
 */
export function followBuildProgress(job: ProgressJob, key: string, task: BuildTask): ProgressPatch | null {
  if (job.status !== 'running' || job.git_publication?.build_task_key !== key || job.git_publication.verification_task_key) return null;
  if (!['queued', 'running'].includes(task.status)) return null;
  const wait = job.build_wait;
  const showingQueue = Boolean(wait && wait.key === key && job.phase === wait.phase);
  if (showingQueue) {
    // A claimed step is no longer waiting; the coordinator would restore the working phase on its next look.
    if (task.status !== 'running' || (wait!.resume_phase && !isBuildWorkPhase(wait!.resume_phase))) return null;
  } else if (!isBuildWorkPhase(job.phase)) return null;
  const mark: PhaseProgress = { task_key: key, engine_revision: task.engine_revision, completed: task.media_cursor ?? 0, total: task.media_total ?? 0 };
  const previous = job.phase_progress;
  if (previous && previous.task_key === key && previous.engine_revision === mark.engine_revision && previous.completed > mark.completed) return null;
  const patch: ProgressPatch = {};
  const phase = buildTaskPhase(task, job.git_publication.build_provider);
  if (phase !== job.phase) patch.phase = phase;
  if (!previous || previous.task_key !== key || previous.engine_revision !== mark.engine_revision || previous.completed !== mark.completed || previous.total !== mark.total) patch.phase_progress = mark;
  const seen = Math.max(task.media_checkpoint_at ?? 0, task.claimed_at ?? 0);
  const observed = job.coordinator_observed_at ? Date.parse(job.coordinator_observed_at) : NaN;
  if (seen > 0 && (!Number.isFinite(observed) || seen > observed)) patch.coordinator_observed_at = new Date(seen).toISOString();
  if (!patch.phase && !patch.coordinator_observed_at) return null;
  return patch;
}

/** The job as a status read reports it: its phase and observation time follow its build step. */
export function withBuildProgressPhase<T extends ProgressJob>(job: T, key: string | null | undefined, task: BuildTask | null | undefined): T {
  if (!key || !task) return job;
  const patch = followBuildProgress(job, key, task);
  if (!patch) return job;
  const { phase_progress: _mark, ...visible } = patch;
  return { ...job, ...visible };
}

/**
 * Save the phase a media checkpoint moved the build to on the publication job.
 * Best effort: a checkpoint is accepted whether or not its job could be
 * updated, and the write never replaces a phase that moved on meanwhile.
 */
export async function recordCheckpointPhase(org: string, key: string): Promise<void> {
  const store = getStore();
  const task = await store.getDoc<BuildTask>(`${buildTasksPath(org)}/${key}`);
  if (!task?.identity || task.identity.org_id !== org) return;
  const jobPath = paths.deploy(org, task.identity.site_id, task.identity.job_id);
  const job = await store.getDoc<ProgressJob & { version_id?: string }>(jobPath);
  if (!job || job.version_id !== task.identity.version_id) return;
  const patch = followBuildProgress(job, key, task);
  if (!patch) return;
  await store.compareAndUpdateDoc<ProgressJob>(jobPath, current => current.phase === job.phase && followBuildProgress(current, key, task) !== null, patch);
}
