import { useState } from 'react';
import type { DeployProgress, UploadRecovery } from './useDeployProgress';
import { canRetryVerification } from './verificationStatus';

/**
 * Retrying a failed publication without building it, shared by the site
 * overview (DeployButton), the editor's Publish menu and Recent deploys: the
 * same requests as the API and MCP (retry_publication_upload,
 * retry_deploy_verification) behind the same `publish` gate (can_publish).
 */

/** The job phase while the kept built site is uploaded again (lib/publishing/upload-retry.ts). */
export const UPLOAD_RETRY_PHASE = 'retrying the upload of the built site';
export const VERIFICATION_RETRY_PHASE = 'retrying public verification';

/** Dispatched on window when a retry starts outside the deploy button, which then follows that job. */
export const DEPLOY_RETRY_EVENT = 'typeroll:deploy-retry';

export type RetryKind = 'upload' | 'verification';

/** A failed publication whose built site can be uploaded again without building (job.failure.retry). */
export function canRetryUpload(job: DeployProgress | null | undefined): boolean {
  const retry = job?.failure?.retry;
  return job?.status === 'failed' && retry?.without_build === true && retry.action === 'retry_publication_upload';
}

/** Which retry without a build a failed publication allows, if any. */
export function retryKind(job: DeployProgress | null | undefined): RetryKind | null {
  if (canRetryUpload(job)) return 'upload';
  if (canRetryVerification(job ?? null)) return 'verification';
  return null;
}

export const RETRY_LABEL: Record<RetryKind, string> = { upload: 'Retry upload', verification: 'Retry verification' };
export const RETRY_TITLE: Record<RetryKind, string> = {
  upload: 'Upload the same built site again. Nothing is rebuilt.',
  verification: 'Check the same published files again. No rebuild, upload or DNS change.',
};
const RETRY_PHASE: Record<RetryKind, string> = { upload: UPLOAD_RETRY_PHASE, verification: VERIFICATION_RETRY_PHASE };
const RETRY_BODY: Record<RetryKind, string> = { upload: 'retry_upload_job_id', verification: 'retry_verification_job_id' };

/** The kept built site did not match what was checked, so nothing was uploaded. */
export function uploadMismatch(job: DeployProgress | null | undefined): boolean {
  return job?.status === 'failed' && job.failure?.code === 'artifact_upload_artifact_mismatch';
}

export const UPLOAD_MISMATCH_TEXT = 'The kept built site did not match what was checked, so nothing was uploaded. Publish again to build the site anew. The live site has not changed.';
export const UPLOAD_RETRY_TEXT = 'The site was built and checked, but its upload to the host stopped. Retry the upload to send the same built site again, without rebuilding. The live site has not changed.';
export const VERIFICATION_RETRY_TEXT = 'The files have been published, but the final checks have not passed. Retry verification without rebuilding.';
/** Shown instead of the publish controls to a person who may not publish this site. */
export const NO_PUBLISH_TEXT = 'Publishing this site needs the publish permission. Ask someone who can publish it.';

// Refusals of an upload retry; the server's own message comes first.
const REFUSALS: Record<string, string> = {
  upload_retry_engine_changed: 'The build engine changed since this build, so the kept site cannot be uploaded again. Publish again to build it with the current engine.',
  upload_retry_unavailable: 'The kept built site can no longer be uploaded: a newer publication replaced it, or it is no longer kept. Publish again.',
  upload_retry_conflict: 'The publication changed while you retried. Publish again, or reload the page to see its status.',
};

/** A refused upload retry in plain language. Every refusal ends in a normal publication. */
export function uploadRetryRefusal(code: string | undefined, message: string | undefined): string {
  return message || REFUSALS[code ?? ''] || 'The upload could not be retried. Publish again.';
}

/** The kept built site of a polled job (build_progress) or of a job list entry (GET /deploy). */
function recoveryOf(job: DeployProgress | null | undefined): UploadRecovery | null {
  return job?.build_progress?.upload_recovery ?? job?.upload_recovery ?? null;
}

/** The progress line while a kept built site is uploaded again, or null. */
export function uploadRecoveryText(job: DeployProgress | null | undefined): string | null {
  const recovery = recoveryOf(job);
  if (!recovery?.kept || !recovery.uploading_again) return null;
  const parts = recovery.parts > 1 ? ` ${recovery.uploaded_parts} of ${recovery.parts} parts uploaded.` : '';
  return `${recovery.message}${parts}`;
}

/** How much of a stopped upload already arrived; those parts are skipped by the retry. */
export function uploadedPartsText(job: DeployProgress | null | undefined): string | null {
  const recovery = recoveryOf(job);
  if (!recovery?.kept || recovery.parts < 2 || recovery.uploaded_parts < 1) return null;
  return `${recovery.uploaded_parts} of ${recovery.parts} parts already arrived; the retry skips them.`;
}

export type RetryOutcome = { jobId: string } | { refused: string } | { error: string };

/** Ask for a retry without a build: the same POST /deploy body as the API. */
export async function requestPublicationRetry(siteId: string, jobId: string, kind: RetryKind): Promise<RetryOutcome> {
  try {
    const response = await fetch(`/api/sites/${siteId}/deploy`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ [RETRY_BODY[kind]]: jobId }) });
    const data = await response.json().catch(() => ({})) as { job_id?: string; error?: string; code?: string };
    if (response.ok && data.job_id) return { jobId: data.job_id };
    if (kind === 'upload') return { refused: uploadRetryRefusal(data.code, data.error) };
    return { error: data.error ?? 'Could not retry verification' };
  } catch {
    // No answer is not a refusal: the same retry stays available.
    return { error: `The ${kind === 'upload' ? 'upload' : 'verification'} retry could not be requested because the server did not answer. Try again.` };
  }
}

/**
 * Retry the watched job without building. An upload refusal is kept, for the
 * job it was given for, so the caller offers a normal publication instead.
 */
export function usePublicationRetry(siteId: string, job: DeployProgress | null, setJob: (job: DeployProgress | null) => void, watch: (id: string) => void, onError: (message: string | null) => void) {
  const [refusal, setRefusal] = useState<{ jobId: string; text: string } | null>(null);
  const busy = job?.status === 'queued' || job?.status === 'running';
  async function retry(kind: RetryKind) {
    if (!job?.id || busy || retryKind(job) !== kind) return;
    const prior = job, jobId = job.id;
    onError(null); setRefusal(null);
    setJob({ ...job, status: 'running', phase: RETRY_PHASE[kind] });
    const outcome = await requestPublicationRetry(siteId, jobId, kind);
    if ('jobId' in outcome) { watch(outcome.jobId); return; }
    if ('refused' in outcome) {
      setJob({ ...prior, failure: prior.failure ? { ...prior.failure, retry: undefined } : prior.failure });
      setRefusal({ jobId, text: outcome.refused });
      onError(prior.error ?? 'Deploy failed');
      return;
    }
    setJob(prior);
    onError(outcome.error);
  }
  const current = refusal && refusal.jobId === job?.id ? refusal.text : null;
  return { kind: current ? null : retryKind(job), refusal: current, retry };
}
