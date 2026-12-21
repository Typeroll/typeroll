import { logSkipped } from '../runtime/error-log';
import { randomUUID } from 'node:crypto';
import { paths, usesCustomerPublishing, type Site } from '@typeroll/shared';
import { getStore } from '../datastore';
import { buildTasksPath, type BuildTask } from '../builds/queue';
import { ConnectionError } from './connections';
import { previewTargetId, SITE_PREVIEW_TARGET } from './site-preview';
import type { GitJob } from './customer-runner';

const unavailable = () => new ConnectionError('This deployment cannot resume verification. A finished, already-served publication with unchanged hosting is required.', 409, 'verification_retry_unavailable');

/** Failures after the deployment was verified whose public verification can be resumed without a build. */
export const VERIFICATION_RETRY_CODES: readonly string[] = ['publication_observation_timeout', 'continuation_budget_exceeded', 'publication_cache_refresh_required', 'publication_cache_refresh_external', 'publication_cache_refresh_failed', 'bulk_redirect_record_not_proxied'];

/** The job phase while a publication verifies the site's previous website addresses. */
export const PREVIOUS_HOSTS_PHASE = 'verifying previous website addresses';

/** Only verification capacity/transport failures, never a failed artifact build. */
export function candidateVerificationRetry(job: GitJob, resumed = false) {
  if (resumed && job.verification_retry?.candidate === true) return true;
  return ['shared_runner_start_failed', 'github_build_attempts_exhausted', 'build_queue_timeout', 'shared_build_timeout', 'build_connection_lost', 'verification_static_verification_pending']
    .includes((resumed ? job.verification_retry?.failure : job.failure)?.code ?? '') && !job.git_publication?.candidate_verified_id;
}

/** No source generation, page build, upload or DNS operation is authorized by this recovery; only path-scoped cache refreshes of the site's own addresses. */
export async function assertVerificationRetry(org: string, site: string, job: GitJob, resumed = false) {
  const publication = job.git_publication;
  if (publication?.bulk_redirects?.count && !publication.bulk_activated) throw new ConnectionError('Static redirect overflow has not been activated. Retry the full publication; verification-only recovery cannot change redirect rules.', 409, 'verification_retry_unavailable');
  const failure = resumed ? job.verification_retry?.failure : job.failure;
  const candidate = candidateVerificationRetry(job, resumed);
  if (job.status !== (resumed ? 'running' : 'failed') || job.dry_run || publication?.snapshot_pruned_at || !(candidate || VERIFICATION_RETRY_CODES.includes(failure?.code ?? '')) ||
      !publication?.publication_id || !/^[a-f0-9]{64}$/.test(publication.publication_id) ||
      !publication.commit || !/^[a-f0-9]{40}$/.test(publication.commit) || publication.release_branch ||
      !publication.build_task_key || !publication.static_checks_key || !publication.probe_checks_key || !publication.project_prepared || !publication.deployment_id ||
      (candidate ? !publication.verification_checks_key : !publication.verification_task_key || !publication.public_media_prepared || !(publication.traffic_applied || job.publication_intent === 'domain_prepare') ||
      !publication.candidate_verified_id || publication.candidate_verified_id !== publication.deployment_id ||
      publication.deployment_receipt?.id !== publication.deployment_id || publication.deployment_receipt?.uses_functions !== false ||
      publication.deployment_receipt?.latest_stage?.status !== 'success' || publication.deployment_receipt?.latest_stage?.name !== 'deploy')) throw unavailable();
  const store = getStore();
  const currentSite = await store.getDoc<Site>(paths.site(org, site));
  if (!currentSite || !usesCustomerPublishing(currentSite)) throw unavailable();
  const jobs = await store.listDocs<GitJob>(paths.deploys(org, site));
  const targetId = previewTargetId(job.version_id, publication);
  if (jobs.some(other => other.id !== job.id && !other.dry_run &&
      (targetId === SITE_PREVIEW_TARGET ? previewTargetId(other.version_id, other.git_publication) === targetId : other.version_id === job.version_id) &&
      (other.started_at >= job.started_at || ['queued', 'running'].includes(other.status)))) throw unavailable();
  const target = await store.getDoc<any>(`${paths.site(org, site)}/publishing_targets/${targetId}`);
  if (target?.last_publication && target.last_publication.content_cutoff > publication.content_cutoff) throw unavailable();
  if (target?.job_id && target.job_id !== job.id && target.lease_until > Date.now()) throw unavailable();
  for (const key of [publication.build_task_key, ...(candidate ? [] : [publication.verification_task_key!])]) {
    const task = await store.getDoc<BuildTask>(`${buildTasksPath(org)}/${key}`);
    if (!task || task.status !== 'completed' || task.identity.job_id !== job.id || task.identity.org_id !== org ||
        task.identity.site_id !== site || task.identity.version_id !== job.version_id ||
        task.identity.publication_id !== publication.publication_id || task.identity.commit !== publication.commit) throw unavailable();
  }
  if (candidate && publication.verification_task_key) {
    const task = await store.getDoc<BuildTask>(`${buildTasksPath(org)}/${publication.verification_task_key}`);
    if (!task || task.identity.job_id !== job.id || task.identity.org_id !== org || task.identity.site_id !== site || task.identity.version_id !== job.version_id ||
        task.identity.publication_id !== publication.publication_id || task.identity.commit !== publication.commit) throw unavailable();
  }
}

/** Saving the continuation with the state transition is the durable enqueue. */
export async function retryPublicationVerification(org: string, site: string, jobId: string, version: string, approvedCacheZone?: string) {
  if (!/^[a-zA-Z0-9_-]{1,200}$/.test(jobId)) throw new ConnectionError('Invalid deployment ID.', 400);
  const store = getStore(), path = paths.deploy(org, site, jobId);
  const job = await store.getDoc<GitJob>(path);
  if (!job || job.version_id !== version) throw new ConnectionError('Deployment not found in this version.', 404);
  if (job.status === 'running' && job.verification_retry) return { job_id: jobId, already_running: true };
  await assertVerificationRetry(org, site, job);
  if (approvedCacheZone !== undefined) {
    throw new ConnectionError('Zone-wide cache refreshes are no longer offered: they cannot remove files Cloudflare Pages caches per URL, and they clear other sites in the zone. Retry verification without approve_cache_zone_id.', 409, 'publication_cache_zone_refresh_retired');
  }
  const now = new Date().toISOString(), token = randomUUID();
  const saved = await store.compareAndReplaceDoc(path, job, {
    ...job, status: 'running', phase: 'retrying public verification', observation_started_at: now,
    finished_at: null, error: null, failure: null, coordinator_retries: 0,
    verification_retry: { request_id: token, requested_at: now, failure: job.failure, ...(candidateVerificationRetry(job) ? { candidate: true } : {}) },
    continuation: { token, reason: 'retry_public_verification', due_at: Date.now(), attempt: 0 },
  });
  if (!saved) throw new ConnectionError('Deployment state changed. Read its status before retrying.', 409, 'verification_retry_conflict');
  return { job_id: jobId, verification_only: true, publication_id: job.git_publication!.publication_id };
}

/**
 * A publication that its website already serves, but that stopped while it verified the site's previous
 * addresses, resumes that verification once when its status is read. Releases before 0.3.120 could not
 * accept the noindex of a hosting migration's old project, so such a publication waited until it timed out.
 * Verification only: no build, upload or DNS change, and the usual guards (no newer publication) apply.
 */
export async function resumeStoppedPreviousHostVerification(org: string, site: string, job: GitJob): Promise<boolean> {
  if (job.status !== 'failed' || job.verification_retry || job.failure?.stage !== PREVIOUS_HOSTS_PHASE || !VERIFICATION_RETRY_CODES.includes(job.failure?.code ?? '') ||
    job.serving?.state !== 'live_unverified' || !job.id) return false;
  try { await retryPublicationVerification(org, site, job.id, job.version_id); }
  catch (error) { logSkipped('verification-retry/resumeStoppedPreviousHostVerification/retryPublicationVerification', error); return false; }
  console.info(JSON.stringify({ event: 'previous_host_verification_resumed', org_id: org, site_id: site, job_id: job.id }));
  return true;
}
