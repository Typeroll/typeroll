import { useState } from 'react';
import type { DeployProgress } from './useDeployProgress';

/** The job phase while the kept built site is uploaded again (lib/publishing/upload-retry.ts). */
export const UPLOAD_RETRY_PHASE = 'retrying the upload of the built site';

/** A failed publication whose built site can be uploaded again without building (job.failure.retry). */
export function canRetryUpload(job: DeployProgress | null | undefined): boolean {
  const retry = job?.failure?.retry;
  return job?.status === 'failed' && retry?.without_build === true && retry.action === 'retry_publication_upload';
}

/** The kept built site did not match what was checked, so nothing was uploaded. */
export function uploadMismatch(job: DeployProgress | null | undefined): boolean {
  return job?.status === 'failed' && job.failure?.code === 'artifact_upload_artifact_mismatch';
}

export const UPLOAD_MISMATCH_TEXT = 'The kept built site did not match what was checked, so nothing was uploaded. Publish again to build the site anew. The live site has not changed.';
export const UPLOAD_RETRY_TEXT = 'The site was built and checked, but its upload to the host stopped. Retry the upload to send the same built site again, without rebuilding. The live site has not changed.';

// Refusals of POST /api/sites/{id}/deploy { retry_upload_job_id }; the server's own message comes first.
const REFUSALS: Record<string, string> = {
  upload_retry_engine_changed: 'The build engine changed since this build, so the kept site cannot be uploaded again. Publish again to build it with the current engine.',
  upload_retry_unavailable: 'The kept built site can no longer be uploaded: a newer publication replaced it, or it is no longer kept. Publish again.',
  upload_retry_conflict: 'The publication changed while you retried. Publish again, or reload the page to see its status.',
};

/** A refused upload retry in plain language. Every refusal ends in a normal publication. */
export function uploadRetryRefusal(code: string | undefined, message: string | undefined): string {
  return message || REFUSALS[code ?? ''] || 'The upload could not be retried. Publish again.';
}

/** The progress line while a kept built site is uploaded again, or null. */
export function uploadRecoveryText(job: DeployProgress | null | undefined): string | null {
  const recovery = job?.build_progress?.upload_recovery;
  if (!recovery?.kept || !recovery.uploading_again) return null;
  const parts = recovery.parts > 1 ? ` ${recovery.uploaded_parts} of ${recovery.parts} parts uploaded.` : '';
  return `${recovery.message}${parts}`;
}

/** How much of a stopped upload already arrived; those parts are skipped by the retry. */
export function uploadedPartsText(job: DeployProgress | null | undefined): string | null {
  const recovery = job?.build_progress?.upload_recovery;
  if (!recovery?.kept || recovery.parts < 2 || recovery.uploaded_parts < 1) return null;
  return `${recovery.uploaded_parts} of ${recovery.parts} parts already arrived; the retry skips them.`;
}

/**
 * The "Retry upload" action shared by the Overview and the Publish menu. It calls
 * the same retry as the API and MCP (retry_publication_upload) and keeps a
 * refusal so the caller can offer a normal publication instead.
 */
export function useUploadRetry(siteId: string, job: DeployProgress | null, setJob: (job: DeployProgress | null) => void, watch: (id: string) => void, onError: (message: string | null) => void) {
  const [refusal, setRefusal] = useState<{ jobId: string; text: string } | null>(null);
  const busy = job?.status === 'queued' || job?.status === 'running';
  async function retry() {
    if (!job?.id || busy || !canRetryUpload(job)) return;
    const prior = job, jobId = job.id;
    onError(null); setRefusal(null);
    setJob({ ...job, status: 'running', phase: UPLOAD_RETRY_PHASE });
    try {
      const response = await fetch(`/api/sites/${siteId}/deploy`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ retry_upload_job_id: jobId }) });
      const data = await response.json().catch(() => ({})) as { job_id?: string; error?: string; code?: string };
      if (!response.ok || !data.job_id) {
        setJob({ ...prior, failure: prior.failure ? { ...prior.failure, retry: undefined } : prior.failure });
        setRefusal({ jobId, text: uploadRetryRefusal(data.code, data.error) });
        onError(prior.error ?? 'Deploy failed');
        return;
      }
      watch(data.job_id);
    } catch {
      // No answer is not a refusal: the same retry stays available.
      setJob(prior);
      onError('The upload retry could not be requested because the server did not answer. Try again.');
    }
  }
  // A refusal belongs to the job it was given for; a new publication clears it.
  const current = refusal && refusal.jobId === job?.id ? refusal.text : null;
  return { available: canRetryUpload(job) && !current, refusal: current, retry, clearRefusal: () => setRefusal(null) };
}
