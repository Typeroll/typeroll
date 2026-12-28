import { useEffect, useRef, useState } from 'react';
import type { CacheRecovery } from '../lib/publishing/cache-recovery';
import type { DeployJob } from '@typeroll/shared';
import type { PublicationReceipt } from '../lib/publishing/publication-receipt';
import { PUBLISHING_ENGLISH } from '../lib/publishing/publishing-words';

export interface UploadRecovery { kept: boolean; parts: number; files: number; uploaded_parts: number; uploading_again: boolean; upload_retries: number; message: string }

export interface DeployProgress {
  cache_recovery?: CacheRecovery;
  build_progress?: { status: string; attempt: number; media_continuations?: number; retries?: number; step: string; completed: number; total: number;
    /** Why a queued step has not started yet (see lib/builds/queue-state.ts). */
    queue?: { state: 'waiting_for_provider' | 'waiting_for_other_builds' | 'waiting_for_build_agent'; message: string; queued_for_seconds: number; provider: 'cloudflare' | 'github' } | null;
    /** The built site kept for an upload retry (lib/builds/public-progress.ts uploadRecovery). */
    upload_recovery?: UploadRecovery | null } | null;
  /** A job list entry's kept built site (GET /deploy), before the job is polled. */
  upload_recovery?: UploadRecovery | null;
  render_report?: DeployJob['render_report'];
  seo_report?: DeployJob['seo_report'];
  warnings?: DeployJob['warnings'];
  link_warnings?: DeployJob['link_warnings'];
  link_warnings_total?: DeployJob['link_warnings_total'];
  pages_cache_retention?: DeployJob['pages_cache_retention'];
  /** What a succeeded publication verified and what remains for a reviewer (lib/publishing/publication-receipt.ts). */
  publication_receipt?: PublicationReceipt | null;
  id?: string;
  status: 'queued' | 'running' | 'succeeded' | 'failed';
  phase?: string;
  verification_message?: string | null;
  serving?: DeployJob['serving'];
  error?: string;
  failure?: Partial<NonNullable<DeployJob['failure']>> | null;
}

/**
 * Resume an active deploy after navigation; timers and requests end on unmount.
 * `deployFailed` is what `onFailure` gets for a failed job that names no error: pass it in the reader's language.
 */
export function useDeployProgress(siteId: string, onFailure: (message: string) => void, onDeployed?: () => void, canReload = true, deployFailed: string = PUBLISHING_ENGLISH['core.publish.deploy_failed']) {
  const [job, setJob] = useState<DeployProgress | null>(null);
  // Whether this person may publish here (GET /deploy can_publish); null until known, and from older servers.
  const [canPublish, setCanPublish] = useState<boolean | null>(null);
  const [jobId, watch] = useState<string | null>(null);
  const selectedJob = useRef<string | null>(null);
  const [watchRevision, setWatchRevision] = useState(0);
  function selectJob(id: string) { selectedJob.current = id; watch(id); setWatchRevision(value => value + 1); }
  const callbacks = useRef({ onFailure, onDeployed, canReload, deployFailed });
  callbacks.current = { onFailure, onDeployed, canReload, deployFailed };
  useEffect(() => {
    const controller = new AbortController();
    void fetch(`/api/sites/${siteId}/deploy`, { signal: controller.signal })
      .then(response => response.ok ? response.json() : null)
      .then(data => {
        if (controller.signal.aborted) return;
        if (typeof data?.can_publish === 'boolean') setCanPublish(data.can_publish);
        if (selectedJob.current) return;
        if (data?.active_job?.id) {
          setJob(data.active_job);
          selectJob(data.active_job.id);
        } else if (data?.latest_job?.status === 'succeeded' && (data.latest_job.seo_report || data.latest_job.warnings?.length)) {
          setJob(data.latest_job);
        } else if (data?.latest_job?.status === 'failed') {
          setJob(data.latest_job);
          callbacks.current.onFailure(data.latest_job.error ?? callbacks.current.deployFailed);
        }
      }).catch(() => {});
    return () => controller.abort();
  }, [siteId]);
  useEffect(() => {
    if (!jobId) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function tick() {
      try {
        const response = await fetch(`/api/sites/${siteId}/deploys/${jobId}`, { signal: controller.signal });
        // Caught below and never shown: the next tick asks again.
        if (!response.ok) throw new Error('Deployment status unavailable');
        const data = await response.json() as DeployProgress;
        if (controller.signal.aborted) return;
        setJob(data);
        if (data.phase === 'distributing') document.documentElement.dataset.typerollDeployment = 'distributing';
        if (data.status === 'succeeded') {
          callbacks.current.onDeployed?.();
          const refresh = () => {
            // A resumed background publication must not discard ongoing edits.
            if (callbacks.current.canReload) window.location.reload();
            else timer = setTimeout(refresh, 1000);
          };
          timer = setTimeout(refresh, 600);
          return;
        }
        if (data.status === 'failed') {
          callbacks.current.onFailure(data.error ?? callbacks.current.deployFailed);
          return;
        }
      } catch { /* Transient request failures do not reveal an unverified live link. */ }
      if (!controller.signal.aborted) timer = setTimeout(tick, 3000);
    }
    void tick();
    return () => { controller.abort(); clearTimeout(timer); delete document.documentElement.dataset.typerollDeployment; };
  }, [siteId, jobId, watchRevision]);
  return { job, setJob, watch: selectJob, canPublish };
}

/** A queue state's message as a sentence. The message is the server's own; customerQueueNotice() says the same from the queue's state in the reader's language. */
export const queueSentence = (message: string) => `${message.charAt(0).toUpperCase()}${message.slice(1)}.`;
