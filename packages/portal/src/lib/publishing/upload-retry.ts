import { ignoreError } from '../runtime/error-log';
import { randomUUID } from 'node:crypto';
import { paths, type DeployFailureRetry } from '@typeroll/shared';
import { getStore } from '../datastore';
import { buildTasksPath, UPLOAD_ARTIFACT_RETRY_MS, UPLOAD_RETRY_CODES, RENDER_CONTINUATION_DEADLINE_MS, type BuildTask } from '../builds/queue';
import { buildInputPath, readEngineConfiguration, type BuildInput } from '../builds/state';
import { dispatchPendingBuild } from '../builds/jobs';
import { uploadArtifactPointerPath, type UploadArtifactPointer } from '../builds/upload-artifact';
import { ConnectionError } from './connections';
import { VERIFICATION_RETRY_CODES } from './verification-retry';
import type { GitJob } from './customer-runner';

/** The job phase while a publication uploads its retained built site again. */
export const UPLOAD_RETRY_PHASE = 'retrying the upload of the built site';
const REST = 'POST /api/v1/sites/{site_id}/deploy';

const unavailable = (reason: string) => new ConnectionError(`This publication cannot retry its upload without building: ${reason} Publish again.`, 409, 'upload_retry_unavailable');

/** Whether a failed step stopped in the upload of an artifact the coordinator still keeps. */
export function uploadRetryAvailable(task: BuildTask | null | undefined, now = Date.now()): task is BuildTask & { upload_artifact: NonNullable<BuildTask['upload_artifact']> } {
  if (!task || task.status !== 'failed' || !task.upload_artifact || task.upload_artifact.recorded_at + UPLOAD_ARTIFACT_RETRY_MS <= now) return false;
  const code = task.error_code ?? '';
  return code === 'build_connection_lost' || (code.startsWith('artifact_') && UPLOAD_RETRY_CODES.test(code.slice('artifact_'.length)));
}

/** job.failure.retry for a failure resumable without a build, or undefined. */
export function failureRetry(jobId: string, code: string | undefined, task?: BuildTask | null): DeployFailureRetry | undefined {
  if (uploadRetryAvailable(task)) return { without_build: true, action: 'retry_publication_upload', rest: REST, body: { retry_upload_job_id: jobId }, scope: 'upload' };
  if (VERIFICATION_RETRY_CODES.includes(code ?? '')) return { without_build: true, action: 'retry_deploy_verification', rest: REST, body: { retry_verification_job_id: jobId }, scope: 'verification' };
  return undefined;
}

/**
 * Upload a failed publication's retained built site again (retry_publication_upload). The same
 * frozen step is queued to upload only: same Git commit, same frozen content, the artifact its
 * validation approved, no rendering. Requires the step's engine revision and no newer
 * publication of this Site version. Saving the continuation with the state change is the
 * durable enqueue, as for a verification retry.
 */
export async function retryPublicationUpload(org: string, site: string, jobId: string, version: string) {
  if (!/^[a-zA-Z0-9_-]{1,200}$/.test(jobId)) throw new ConnectionError('Invalid deployment ID.', 400);
  const store = getStore(), path = paths.deploy(org, site, jobId);
  const job = await store.getDoc<GitJob & { upload_retry?: unknown }>(path);
  if (!job || job.version_id !== version) throw new ConnectionError('Deployment not found in this version.', 404);
  if (job.status === 'running' && job.upload_retry) return { job_id: jobId, already_running: true };
  const publication = job.git_publication;
  if (job.status !== 'failed' || job.dry_run || !publication?.build_task_key || publication.static_checks_key || publication.deployment_id || publication.snapshot_pruned_at)
    throw unavailable('only a failed publication that stopped before its deployment existed can.');
  const key = publication.build_task_key, taskPath = `${buildTasksPath(org)}/${key}`;
  const task = await store.getDoc<BuildTask>(taskPath);
  if (!uploadRetryAvailable(task)) throw unavailable('its build did not stop in the upload, or the built site is no longer kept.');
  if (task.identity.job_id !== jobId || task.identity.site_id !== site || task.identity.version_id !== job.version_id ||
      task.identity.publication_id !== publication.publication_id || task.identity.commit !== publication.commit) throw unavailable('the built site belongs to another publication.');
  // A newer publication of this version replaces the kept site (and deletes it).
  const pointer = await store.getDoc<UploadArtifactPointer>(uploadArtifactPointerPath(task.identity));
  if (pointer?.key !== key || pointer.lease !== task.upload_artifact.lease) throw unavailable('a newer publication of this version replaced it.');
  const jobs = await store.listDocs<GitJob>(paths.deploys(org, site));
  if (jobs.some(other => other.id !== job.id && !other.dry_run && other.version_id === job.version_id && (other.started_at >= job.started_at || ['queued', 'running'].includes(other.status))))
    throw unavailable('a newer publication of this version exists.');
  const input = await store.getDoc<BuildInput>(buildInputPath(org, key));
  const engine = input && await readEngineConfiguration(org, input.provider ?? 'cloudflare');
  if (!input || !engine || engine.status !== 'ready' || engine.revision !== task.engine_revision)
    throw new ConnectionError('The build engine changed since this upload, so the kept site cannot be uploaded by it. Publish again.', 409, 'upload_retry_engine_changed');

  const now = Date.now(), token = randomUUID();
  const saved = await store.compareAndReplaceDoc(path, job, {
    ...job, status: 'running', phase: UPLOAD_RETRY_PHASE, observation_started_at: new Date(now).toISOString(),
    finished_at: null, error: null, failure: null, coordinator_retries: 0,
    upload_retry: { request_id: token, requested_at: new Date(now).toISOString(), failure: job.failure ?? null },
    continuation: { token, reason: 'retry_publication_upload', due_at: now, attempt: 0 },
  });
  if (!saved) throw new ConnectionError('Deployment state changed. Read its status before retrying.', 409, 'upload_retry_conflict');
  const requeued = await store.compareAndUpdateDoc<BuildTask>(taskPath, current => current.status === 'failed' && current.attempt === task.attempt &&
    current.upload_artifact?.lease === task.upload_artifact.lease, {
    status: 'queued', queued_at: now, attempt: 0, deadline: now + RENDER_CONTINUATION_DEADLINE_MS, lease_id: null, lease_until: 0, token_hash: null,
    error_code: null, error_detail: null, upload_retry_pending: true, upload_retries: 0 });
  if (!requeued) throw new ConnectionError('The build changed. Read the deployment status before retrying.', 409, 'upload_retry_conflict');
  await store.updateDoc(buildInputPath(org, key), { dispatch_id: null, dispatch_uncertain: false, dispatch_attempt: 0, dispatch_lease_until: 0, dispatch_nonce: null, provider_status: null, provider_status_at: null });
  // The publication's continuation dispatches it too; starting the runner now saves a round trip.
  await dispatchPendingBuild(org, key, engine).catch(ignoreError('upload-retry/retryPublicationUpload/dispatchPendingBuild'));
  console.info(JSON.stringify({ event: 'publication_upload_retry', org_id: org, site_id: site, job_id: jobId, task: key, parts: task.upload_artifact.parts }));
  return { job_id: jobId, upload_only: true, publication_id: publication.publication_id, commit: publication.commit,
    files: task.upload_artifact.files, parts: task.upload_artifact.parts, uploaded_parts: Object.keys(task.upload_artifact.uploaded ?? {}).length };
}
