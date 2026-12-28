import { canRetryVerification } from './verificationStatus';
/**
 * The status line of the page editors, the publish button of the overview and
 * the partial editor. The line answers one question: what do visitors see now
 * (lib/visibility.ts has the states and the words)?
 */

import { usePublishingReadiness } from './usePublishingReadiness';
import { PublishingRequirements } from './PublishingRequirements';
import { useEffect, useRef, useState } from 'react';
import { publicationVisibility, unsavedMessage, visibilityMessage, visibilityShort, visibleTime, type Visibility } from '../lib/visibility';
import { useDeployProgress, type DeployProgress } from './useDeployProgress';
import { BuildFailureDetails } from './BuildFailureDetails';
import { startPublication } from './startPublication';
import PublishNext from './PublishNext';
import { customerDeployError, customerPhase, customerQueueNotice, customerVerificationNotice } from '../lib/publishing/customer-messages';
import { DeployErrorView, VerificationNoticeView } from './DeployErrorView';
import { EDITED_EVENT } from './saved-notice';
import { DEPLOY_JOB_EVENT } from './DeployHistory';
import { DEPLOY_RETRY_EVENT, noPublishText, retryLabel, retryTitle, uploadMismatch, uploadMismatchText, uploadRecoveryText, uploadRetryText, uploadedPartsText, usePublicationRetry, verificationRetryText } from './publicationRetry';
import { useContentT } from './content-i18n';
import { usePublishWords } from './publish-words';

export type SaveStatus = 'idle' | 'saving' | 'saved' | 'error';
export type PublishStatus = 'draft' | 'review' | 'unlisted' | 'published' | string;

interface IndicatorProps {
  save: SaveStatus;
  dirty: boolean;
  error: string | null;
  /** The doc's publish-status field (draft/published/...). */
  pubStatus: PublishStatus;
  /** What visitors see of the saved version. Without it the dates below decide. */
  visibility?: Visibility | null;
  /** Only the short words: the page says the rest elsewhere. */
  compact?: boolean;
  /** Writes again what did not reach the live site. */
  onRetry?: () => void;
  retrying?: boolean;
  /** ISO date the underlying doc was last written. */
  docUpdatedAt?: string | null;
  /** ISO date this version was last published. */
  lastDeployedAt?: string | null;
}

const TONE: Partial<Record<Visibility['state'], string>> = { visible: 'var(--color-success)', waiting: '#f6c177', updating: '#f6c177', leaving: '#f6c177', failed: 'var(--color-danger)' };

export function DocStatus({ save, dirty, error, pubStatus, visibility, compact = false, onRetry, retrying = false, docUpdatedAt, lastDeployedAt }: IndicatorProps) {
  // Written in the reader's own time zone, which only the browser knows: the server's HTML has the ISO time.
  const t = useContentT(), words = usePublishWords();
  const [local, setLocal] = useState(false);
  useEffect(() => { setLocal(true); }, []);
  useEffect(() => { if (dirty) window.dispatchEvent(new Event(EDITED_EVENT)); }, [dirty]);
  if (save === 'saving') return <span className="muted text-sm">{t('content.common.saving')}</span>;
  if (save === 'error') return <span className="text-sm" style={{ color: 'var(--color-danger)' }}>{error ?? t('content.publish.editor_status.error')}</span>;
  const shown = visibility ?? publicationVisibility({ status: pubStatus, updatedAt: docUpdatedAt, publishedAt: lastDeployedAt });
  const time = local ? (iso: string) => visibleTime(iso, words.locale) : (iso: string) => iso;
  const full = dirty ? unsavedMessage(shown, words.visibility) : visibilityMessage(shown, { time, brief: true, t: words.visibility });
  const short = dirty ? t('content.common.unsaved_changes') : visibilityShort(shown, time, words.visibility);
  return (
    <span className="text-sm doc-status" data-visibility={dirty ? 'unsaved' : shown.state} style={{ color: 'var(--color-text-muted)' }} title={full}>
      <span aria-hidden="true" style={{ color: dirty ? '#f6c177' : TONE[shown.state] ?? 'var(--color-text-muted)' }}>● </span>
      {compact ? <span>{short}</span> : <><span className="doc-status__full">{full}</span><span className="doc-status__short">{short}</span></>}
      {!compact && !dirty && shown.problem && onRetry && <> <button type="button" className="doc-status__retry" disabled={retrying} onClick={onRetry}>{t(retrying ? 'content.publish.editor_status.trying' : 'content.common.try_again')}</button></>}
      <style>{`
        .doc-status__short { display: none; }
        .doc-status__retry { padding: 0; border: 0; background: none; color: inherit; font: inherit; text-decoration: underline; cursor: pointer; }
        @media (max-width: 599px) { .doc-status__full { display: none; } .doc-status__short { display: inline; } .doc-status__retry { min-height: 44px; } }
      `}</style>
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
  const t = useContentT(), { core } = usePublishWords();
  const { setup, error: setupError, refresh } = usePublishingReadiness(siteId, true, core('core.publish.setup_check_failed'));
  const [err, setErr] = useState<string | null>(null);
  const { job, setJob, watch, canPublish } = useDeployProgress(siteId, setErr, onDeployed, true, core('core.publish.deploy_failed'));
  // Publishing and its retries need `publish` (can_publish). A retry is offered only once the server says
  // this person holds it; the deploy button is hidden once it says they do not.
  const mayPublish = canPublish !== false;
  const retrying = usePublicationRetry(siteId, job, setJob, watch, setErr);
  const retry = canPublish === true ? retrying.kind : null;
  const uploadRetry = retry === 'upload';

  useEffect(() => { onProgress?.(job); }, [job, onProgress]);
  // A retry started in Recent deploys: follow that job here, like one started from this button.
  useEffect(() => {
    const follow = (event: Event) => {
      const detail = (event as CustomEvent<{ id?: string; phase?: string }>).detail;
      if (!detail?.id) return;
      setErr(null); setJob({ id: detail.id, status: 'running', phase: detail.phase }); watch(detail.id);
    };
    window.addEventListener(DEPLOY_RETRY_EVENT, follow);
    return () => window.removeEventListener(DEPLOY_RETRY_EVENT, follow);
  }, [setJob, watch]);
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
    // Behind a running publication the next one may wait; a queued one already includes everything saved.
    if (job?.status === 'queued' || starting.current) return;
    starting.current = true;
    try { await start(event.currentTarget); } finally { starting.current = false; }
  }
  async function start(control: HTMLElement) {
    const current = await refresh();
    if (!current?.ready) return;
    setErr(null);
    // The running publication, which this page goes on showing when no new one starts.
    const before = busy ? job : null;
    try {
      const started = await startPublication(siteId, current, { returnFocus: control, t: core, onConfirmed: () => setJob({ status: 'queued', phase: 'starting' }) });
      if ('cancelled' in started) { setJob(before); return; }
      if ('setupRequired' in started) { await refresh(); setJob(before); return; }
      watch(started.jobId);
    } catch (e) {
      setErr(e instanceof Error ? e.message : t('content.publish.editor_status.start_failed'));
      setJob(before);
    }
  }

  const label = (() => {
    if (staticPreview && (!job || job.status === 'succeeded' && !upToDate)) return t('content.publish.editor_status.build_preview');
    if (!job) return t(pendingDeploy ? 'content.publish.editor_status.publish_arrow' : 'content.publish.editor_status.publish_again');
    if (job.status === 'queued') return t('content.publish.editor_status.queued');
    if (job.phase === 'distributing') return t('content.publish.editor_status.distributing');
    if (job.status === 'running') { const phase = customerPhase(job, core); return phase ? `${phase}…` : t('content.publish.editor_status.running'); }
    if (job.status === 'succeeded') return t(upToDate ? 'content.publish.editor_status.published_done' : pendingDeploy ? 'content.publish.editor_status.publish_arrow' : 'content.publish.editor_status.publish_again');
    return t('content.publish.editor_status.rebuild');
  })();
  const notice = busy ? customerVerificationNotice(job, siteId, core) : null;
  const uploadRecovery = uploadRecoveryText(job, t);
  const queued = busy ? customerQueueNotice(job, core) : null;

  return (
    <>
      {mayPublish && !retrying.refusal && <div className="deploy-control__buttons">
        <button
          type="button"
          className={!staticPreview && pendingDeploy && (!job || (job.status === 'succeeded' && !upToDate)) ? 'btn btn--sm' : 'btn btn--secondary btn--sm'}
          onClick={go}
          disabled={busy || upToDate || setup?.ready !== true}
          title={t(staticPreview ? 'content.publish.editor_status.title_preview' : upToDate ? 'content.publish.editor_status.title_up_to_date' : pendingDeploy ? 'content.publish.editor_status.title_pending' : 'content.publish.editor_status.title_again')}
        >
          {!busy && setup?.ready !== true ? t(setup ? 'content.publish.editor_status.setup_required' : 'content.publish.editor_status.checking_setup') : label}
        </button>
        {!staticPreview && <PublishNext job={job} ready={setup?.ready === true} className="btn btn--secondary btn--sm" onPublish={control => void go({ currentTarget: control })} />}
        {retry && <button type="button" className={retry === 'upload' ? 'btn btn--sm' : 'btn btn--secondary btn--sm'} onClick={() => void retrying.retry(retry)} title={retryTitle(retry, t)}>{retryLabel(retry, t)}</button>}
      </div>}
      <div className="deploy-control__details">
        {notice && <VerificationNoticeView notice={notice} className="text-sm" />}
        {queued && <span role="status" className="text-sm">{queued}</span>}
        {job?.render_report && <span role="status" className="text-sm">{t('content.publish.editor_status.render_report', { rendered: job.render_report.rendered, reused: job.render_report.reused })}</span>}
        {job?.phase === 'distributing' && <span role="status" className="text-sm">{t('content.publish.editor_status.distributing_note')}</span>}
        {busy && uploadRecovery && <span role="status" className="text-sm">{uploadRecovery}</span>}
        {mayPublish && <PublishingRequirements setup={setup} error={setupError} retry={() => { void refresh(); }} />}
        {!mayPublish && <span className="muted text-sm">{noPublishText(t)}</span>}
        {/* A refused retry leaves one action: publish again (the deploy button is hidden meanwhile). */}
        {retrying.refusal && (
          <div className="deploy-error text-sm" role="alert">
            <p>{retrying.refusal}</p>
            {mayPublish && <p><button type="button" className="btn btn--sm" onClick={go} disabled={setup?.ready !== true}>{t('content.publish.editor_status.publish_again')}</button></p>}
          </div>
        )}
        {err && setup?.ready && !retrying.refusal && (uploadRetry || (mayPublish && uploadMismatch(job)) ? (
          <div className="deploy-error text-sm" role="alert">
            <p>{uploadRetry ? uploadRetryText(t) : uploadMismatchText(t)}</p>
            {uploadRetry && uploadedPartsText(job, t) && <p className="muted">{uploadedPartsText(job, t)}</p>}
            <details><summary>{t('content.publish.editor_status.technical_details')}</summary><p>{err}</p></details>
          </div>
        ) : verificationFailed && retry === 'verification' ? (
          <div className="deploy-error text-sm" role="alert">
            <p>{verificationRetryText(t)}</p>
            <details><summary>{t('content.publish.editor_status.technical_details')}</summary><p>{err}</p></details>
          </div>
        ) : <DeployErrorView error={customerDeployError(job, err, siteId, core)} className="deploy-error text-sm" />)}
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
