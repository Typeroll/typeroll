import { canRetryVerification } from './verificationStatus';
import { canRetryUpload, UPLOAD_RETRY_PHASE } from './publicationRetry';
/**
 * Dashboard-level summary of what's not yet on the live site.
 *
 * Three states:
 *  - Never published    → amber banner, "Publish"
 *  - Waiting changes    → amber banner with counts + "Publish"
 *  - Up to date         → quiet line with the last publication + "Publish again"
 * Records that visitors see already, in lists that update at once, are not
 * counted as waiting but named beside it.
 */
import { usePublishWords } from './publish-words';
import { useState } from 'react';
import { DeployButton } from './EditorStatus';
import type { DeployProgress } from './useDeployProgress';
import { customerQueueNotice } from '../lib/publishing/customer-messages';
import { useContentLanguage, useContentT, withContentLabels, type ContentT } from './content-i18n';
import { timeAgo } from './publish-words';

interface Props {
  siteId: string;
  pendingPages: number;
  pendingPartials: number;
  totalPending: number;
  /** Changed records that visitors see already. */
  visibleNow?: number;
  lastDeployedAt: string | null;
  distributing?: boolean;
  staticPreview?: boolean;
}

function DeployBanner({
  siteId,
  pendingPages,
  pendingPartials,
  totalPending,
  visibleNow = 0,
  lastDeployedAt,
  distributing = false,
  staticPreview = false,
}: Props) {
  const t = useContentT(), language = useContentLanguage(), core = usePublishWords().core;
  const relTime = (iso: string | null) => (iso ? timeAgo(iso, t, language, { floor: true, dateAfterDays: 30 }) : t('content.publish.time.never'));
  const [job, setJob] = useState<DeployProgress | null>(null);
  const failed = job?.status === 'failed';
  const active = job?.status === 'queued' || job?.status === 'running';
  const verificationFailed = canRetryVerification(job);
  const neverDeployed = !lastDeployedAt;
  const pending = totalPending > 0;
  const accent = neverDeployed || pending || distributing || failed || active;

  const headline = job?.serving?.state === 'live_unverified' ? t('content.publish.banner.live_unverified')
    : verificationFailed ? t('content.publish.banner.verification_incomplete')
    : canRetryUpload(job) ? t('content.publish.banner.upload_stopped')
    : failed ? t('content.publish.banner.failed')
    : active && (job?.phase === UPLOAD_RETRY_PHASE || job?.build_progress?.upload_recovery?.uploading_again) ? t('content.publish.banner.uploading_again')
    : active ? (customerQueueNotice(job, core) ? t('content.publish.banner.waiting_to_start') : t('content.publish.banner.waiting_for_verification'))
    : distributing ? t('content.publish.distributing_link') : neverDeployed
    ? (staticPreview ? t('content.publish.banner.no_static_preview') : t('content.publish.banner.never_published'))
    : pending
      ? staticPreview ? t('content.publish.banner.ready_to_preview') : buildPendingLabel(pendingPages, pendingPartials, t)
      : t(staticPreview ? 'content.publish.banner.preview_up_to_date' : 'content.publish.banner.live_up_to_date', { time: relTime(lastDeployedAt) });
  const seen = visibleNow > 0 && !staticPreview && !failed && !active && !distributing ? t('content.publish.banner.visible_now', { count: visibleNow }) : null;

  return (
    <div className={`deploy-banner ${accent ? 'deploy-banner--accent' : 'deploy-banner--quiet'}`}>
      <div className="deploy-banner__pip" aria-hidden />
      <div className="deploy-banner__text">{headline}{seen && <span className="deploy-banner__seen">{seen}</span>}</div>
      <div className="deploy-banner__actions">
        <DeployButton siteId={siteId} staticPreview={staticPreview} pendingDeploy={accent} onProgress={setJob} />
      </div>
      <style>{`
        .deploy-banner {
          display: flex; flex-wrap: wrap; align-items: center; gap: 0.75rem;
          padding: 0.75rem 1rem;
          border-radius: var(--radius-md);
          border: 1px solid var(--color-border);
          background: var(--color-surface);
          margin-bottom: 1.5rem;
        }
        .deploy-banner--accent {
          background: color-mix(in srgb, #f6c177 12%, var(--color-surface));
          border-color: color-mix(in srgb, #f6c177 35%, var(--color-border));
        }
        .deploy-banner__pip {
          width: 10px; height: 10px; border-radius: 999px; flex-shrink: 0;
          background: var(--color-success);
        }
        .deploy-banner--accent .deploy-banner__pip { background: #f6c177; }
        .deploy-banner__text { min-width: 0; flex: 1 1 14rem; font-size: 0.95rem; color: var(--color-text); }
        .deploy-banner__seen { display: block; font-size: 0.875rem; color: var(--color-text-muted); }
        /* The buttons sit beside the headline; status lines and errors (deploy-control__details) take a full-width row below both. */
        .deploy-banner__actions { display: contents; }
        .deploy-banner .deploy-control__details { padding-inline-start: calc(10px + 0.75rem); font-size: 0.9rem; }
        @media (max-width: 700px) {
          .deploy-banner { flex-wrap: wrap; }
          .deploy-banner .deploy-control__details { padding-inline-start: 0; }
          .deploy-banner__actions select { font-size: 16px; }
        }
        /* Large enough to tap on a phone and on a tablet such as an iPad. */
        @media (max-width: 700px), (pointer: coarse) {
          .deploy-banner__actions button, .deploy-banner__actions select { min-height: 44px; }
        }
      `}</style>
    </div>
  );
}

function buildPendingLabel(pages: number, partials: number, t: ContentT): string {
  const parts: string[] = [];
  if (pages > 0) parts.push(t('content.publish.count.pages', { count: pages }));
  if (partials > 0) parts.push(t('content.publish.count.blocks', { count: partials }));
  return t('content.publish.banner.pending', { what: parts.join(t('content.publish.banner.and')) });
}

export default withContentLabels(DeployBanner);
