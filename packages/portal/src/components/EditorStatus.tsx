import { canRetryVerification } from './verificationStatus';
/**
 * Shared status indicator + deploy button used across the three editors
 * (HtmlPageEditor, PartialEditor). The goal is a
 * single, consistent answer to the question "is what I see live yet?":
 *
 *   ● Saving…
 *   ● Unsaved changes
 *   ● Saved · pending deploy
 *   ● Saved · not on the live site until the first deploy
 *   ● Saved · up to date with live
 *   ● Saved · draft — not on the live site yet
 *
 * Plus a one-click Deploy button that hits /api/sites/{id}/deploy and
 * refreshes the editor so the indicator flips to "up to date".
 */

import { usePublishingReadiness } from './usePublishingReadiness';
import { PublishingRequirements } from './PublishingRequirements';
import { useEffect, useRef, useState } from 'react';
import { useDeployProgress, type DeployProgress } from './useDeployProgress';
import { BuildFailureDetails } from './BuildFailureDetails';
import { startPublication } from './startPublication';
import { customerDeployError, customerPhase, customerQueueNotice, customerVerificationNotice } from '../lib/publishing/customer-messages';
import { DeployErrorView, VerificationNoticeView } from './DeployErrorView';
import { DEPLOY_JOB_EVENT } from './DeployHistory';
import { UPLOAD_MISMATCH_TEXT, UPLOAD_RETRY_TEXT, uploadMismatch, uploadRecoveryText, uploadedPartsText, useUploadRetry } from './useUploadRetry';

export type SaveStatus = 'idle' | 'saving' | 'saved' | 'error';
export type PublishStatus = 'draft' | 'review' | 'unlisted' | 'published' | string;

interface IndicatorProps {
  save: SaveStatus;
  dirty: boolean;
  error: string | null;
  /** The doc's publish-status field (draft/published/...). */
  pubStatus: PublishStatus;
  /** ISO date the underlying doc was last written. */
  docUpdatedAt?: string | null;
  /** ISO date this version was last deployed. */
  lastDeployedAt?: string | null;
}

export function DocStatus({
  save,
  dirty,
  error,
  pubStatus,
  docUpdatedAt,
  lastDeployedAt,
}: IndicatorProps) {
  if (save === 'saving') return <span className="muted text-sm">Saving…</span>;
  if (save === 'error') return <span className="text-sm" style={{ color: 'var(--color-danger)' }}>{error ?? 'Error'}</span>;
  if (dirty) {
    return (
      <span className="text-sm" style={{ color: 'var(--color-text-muted)' }}>
        <span style={{ color: '#f6c177' }}>● </span>Unsaved changes
      </span>
    );
  }

  // Compute deploy state. A doc is "pending deploy" if it's been written
  // since the last deploy of its version (or if no deploy has happened).
  const shipsOnDeploy = pubStatus === 'published' || pubStatus === 'unlisted';
  const pendingDeploy = shipsOnDeploy && (
    !lastDeployedAt || (docUpdatedAt && docUpdatedAt > lastDeployedAt)
  );

  let hint: string;
  let dotColor: string;
  if (!shipsOnDeploy) {
    hint = `Saved · ${pubStatus === 'review' ? 'in review' : pubStatus} — not on the live site yet`;
    dotColor = 'var(--color-text-muted)';
  } else if (pendingDeploy) {
    hint = lastDeployedAt
      ? `Saved · pending deploy`
      : 'Saved · not on the live site until the first deploy';
    dotColor = '#f6c177'; // amber — needs attention
  } else {
    hint = `Saved · up to date with live`;
    dotColor = 'var(--color-success)';
  }

  return (
    <span className="text-sm" style={{ color: 'var(--color-text-muted)' }}>
      <span style={{ color: dotColor }}>● </span>{hint}
    </span>
  );
}

interface DeployButtonProps {
  siteId: string;
  /** Hide the button until the doc actually needs a deploy. */
  pendingDeploy?: boolean;
  staticPreview?: boolean;
  /** Called after a successful deploy. Useful to refresh editor state. */
  onDeployed?: () => void;
  onProgress?: (job: DeployProgress | null) => void;
}


export function DeployButton({ siteId, pendingDeploy = true, onDeployed, onProgress, staticPreview = false }: DeployButtonProps) {
  const { setup, error: setupError, refresh } = usePublishingReadiness(siteId);
  const [err, setErr] = useState<string | null>(null);
  const { job, setJob, watch, canPublish } = useDeployProgress(siteId, setErr, onDeployed);
  // Retry upload needs `publish`, like every publication; hidden until the server says this person holds it.
  const upload = useUploadRetry(siteId, job, setJob, watch, setErr);
  const uploadRetry = upload.available && canPublish === true;

  useEffect(() => { onProgress?.(job); }, [job, onProgress]);
  // Recent deploys on the same page follows the publication this button watches.
  useEffect(() => {
    if (job?.status) window.dispatchEvent(new CustomEvent(DEPLOY_JOB_EVENT, { detail: { id: job.id, status: job.status, phase: job.phase } }));
  }, [job?.id, job?.status, job?.phase]);

  const verificationFailed = canRetryVerification(job);
  const busy = job?.status === 'queued' || job?.status === 'running';
  // A publication that finished while this page watched it: the pending
  // counts this page was rendered with predate it (the page reloads shortly).
  const ranHere = useRef(false);
  if (busy) ranHere.current = true;
  // Only a publication watched here is known to include everything: the pending
  // count covers pages and partials, not settings, media, menus or a new Core.
  const upToDate = job?.status === 'succeeded' && ranHere.current;

  // Set on the click itself: a second click while setup is checked or the question is open does nothing.
  const starting = useRef(false);
  async function go(event: { currentTarget: HTMLElement }) {
    if (busy || starting.current) return;
    starting.current = true;
    try { await start(event.currentTarget); } finally { starting.current = false; }
  }
  async function start(control: HTMLElement) {
    const current = await refresh();
    if (!current?.ready) return;
    setErr(null);
    try {
      const started = await startPublication(siteId, current, { returnFocus: control, onConfirmed: () => setJob({ status: 'queued', phase: 'starting' }) });
      if ('cancelled' in started) { setJob(null); return; }
      if ('setupRequired' in started) { await refresh(); setJob(null); return; }
      watch(started.jobId);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Failed to start deploy');
      setJob(null);
    }
  }

  async function retryVerification() {
    if (!job?.id || busy) return;
    const prior = job;
    setErr(null); setJob({ ...job, status: 'running', phase: 'retrying public verification' });
    try {
      const response = await fetch(`/api/sites/${siteId}/deploy`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ retry_verification_job_id: prior.id }) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? 'Could not retry verification');
      watch(data.job_id);
    } catch (error) { setJob(prior); setErr(error instanceof Error ? error.message : 'Could not retry verification'); }
  }

  const label = (() => {
    if (staticPreview && (!job || job.status === 'succeeded' && !upToDate)) return 'Build static preview';
    if (!job) return pendingDeploy ? 'Deploy →' : 'Redeploy';
    if (job.status === 'queued') return 'Queued…';
    if (job.phase === 'distributing') return 'Distributing…';
    if (job.status === 'running') { const phase = customerPhase(job); return phase ? `${phase}…` : 'Running…'; }
    if (job.status === 'succeeded') return upToDate ? 'Deployed ✓' : pendingDeploy ? 'Deploy →' : 'Redeploy';
    return 'Rebuild…';
  })();
  const notice = busy ? customerVerificationNotice(job, siteId) : null;
  const uploadRecovery = uploadRecoveryText(job);
  const queued = busy ? customerQueueNotice(job) : null;

  return (
    <>
      <div className="deploy-control__buttons">
        <button
          type="button"
          className={!staticPreview && pendingDeploy && (!job || (job.status === 'succeeded' && !upToDate)) ? 'btn btn--sm' : 'btn btn--secondary btn--sm'}
          onClick={go}
          disabled={busy || upToDate || setup?.ready !== true}
          title={staticPreview ? 'Build the saved version at the site’s shared static preview address' : upToDate ? 'The live site has your saved content' : pendingDeploy ? 'There are saved changes not yet on the live site' : 'Rebuild and redeploy the live site'}
        >
          {!busy && setup?.ready !== true ? (setup ? 'Publishing setup required' : 'Checking setup…') : label}
        </button>
        {canRetryVerification(job) && <button type="button" className="btn btn--secondary btn--sm" onClick={() => retryVerification()} title="Check the same published files again. No rebuild, upload or DNS change.">Retry verification</button>}
        {uploadRetry && <button type="button" className="btn btn--sm" onClick={() => void upload.retry()} title="Upload the same built site again. Nothing is rebuilt.">Retry upload</button>}
      </div>
      <div className="deploy-control__details">
        {notice && <VerificationNoticeView notice={notice} className="text-sm" />}
        {queued && <span role="status" className="text-sm">{queued}</span>}
        {job?.render_report && <span role="status" className="text-sm">{job.render_report.rendered} pages rebuilt · {job.render_report.reused} reused</span>}
        {job?.phase === 'distributing' && <span role="status" className="text-sm">Distributing… The link will appear automatically when ready.</span>}
        {busy && uploadRecovery && <span role="status" className="text-sm">{uploadRecovery}</span>}
        <PublishingRequirements setup={setup} error={setupError} retry={() => { void refresh(); }} />
        {upload.refusal && setup?.ready && (
          <div className="deploy-error text-sm" role="alert">
            <p>{upload.refusal}</p>
            {canPublish && <p><button type="button" className="btn btn--secondary btn--sm" onClick={go}>Publish again</button></p>}
          </div>
        )}
        {err && setup?.ready && !upload.refusal && (uploadRetry || uploadMismatch(job) ? (
          <div className="deploy-error text-sm" role="alert">
            <p>{uploadRetry ? UPLOAD_RETRY_TEXT : UPLOAD_MISMATCH_TEXT}</p>
            {uploadRetry && uploadedPartsText(job) && <p className="muted">{uploadedPartsText(job)}</p>}
            <details><summary>Technical details</summary><p>{err}</p></details>
          </div>
        ) : verificationFailed ? (
          <div className="deploy-error text-sm" role="alert">
            <p>The files have been published, but the final checks have not passed. Retry verification without rebuilding.</p>
            <details><summary>Technical details</summary><p>{err}</p></details>
          </div>
        ) : <DeployErrorView error={customerDeployError(job, err, siteId)} className="deploy-error text-sm" />)}
        {err && setup?.ready && job?.status === 'failed' && <BuildFailureDetails failure={job.failure} />}
      </div>
      <style>{`
        .deploy-control__buttons { display: inline-flex; flex-wrap: wrap; align-items: center; gap: 0.5rem; min-width: 0; }
        .deploy-control__details { flex: 1 0 100%; min-width: 0; display: flex; flex-direction: column; align-items: flex-start; gap: 0.35rem; overflow-wrap: anywhere; }
        .deploy-control__details:empty { display: none; }
        .deploy-error { min-width: 0; color: var(--color-danger); overflow-wrap: anywhere; }
        .deploy-error p { margin: 0; }
        .deploy-error details { margin-top: 0.5rem; }
        .deploy-error summary { cursor: pointer; color: var(--color-text-muted); }
        .deploy-error details p { margin-top: 0.5rem; }
      `}</style>
    </>
  );
}

/** Pure helper so a parent can pre-compute pendingDeploy without re-rendering. */
export function isPendingDeploy(
  pubStatus: PublishStatus,
  docUpdatedAt?: string | null,
  lastDeployedAt?: string | null,
): boolean {
  if (pubStatus !== 'published' && pubStatus !== 'unlisted') return false;
  if (!lastDeployedAt) return true;
  if (!docUpdatedAt) return false;
  return docUpdatedAt > lastDeployedAt;
}
