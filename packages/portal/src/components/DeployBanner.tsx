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
import { useState } from 'react';
import { DeployButton } from './EditorStatus';
import type { DeployProgress } from './useDeployProgress';
import { customerQueueNotice } from '../lib/publishing/customer-messages';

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

function relTime(iso: string | null): string {
  if (!iso) return 'never';
  const t = Date.parse(iso);
  if (!t) return iso;
  const diff = Date.now() - t;
  const min = 60_000, hr = 60 * min, day = 24 * hr;
  if (diff < min) return 'just now';
  if (diff < hr) return `${Math.floor(diff / min)} min ago`;
  if (diff < day) return `${Math.floor(diff / hr)} h ago`;
  if (diff < 30 * day) return `${Math.floor(diff / day)} d ago`;
  return new Date(t).toLocaleDateString();
}

export default function DeployBanner({
  siteId,
  pendingPages,
  pendingPartials,
  totalPending,
  visibleNow = 0,
  lastDeployedAt,
  distributing = false,
  staticPreview = false,
}: Props) {
  const [job, setJob] = useState<DeployProgress | null>(null);
  const failed = job?.status === 'failed';
  const active = job?.status === 'queued' || job?.status === 'running';
  const verificationFailed = canRetryVerification(job);
  const neverDeployed = !lastDeployedAt;
  const pending = totalPending > 0;
  const accent = neverDeployed || pending || distributing || failed || active;

  const headline = job?.serving?.state === 'live_unverified' ? 'The new publication is live — final verification is incomplete.'
    : verificationFailed ? 'Publication needs attention — final verification is incomplete.'
    : canRetryUpload(job) ? 'Publication needs attention — the site was built, but its upload stopped.'
    : failed ? 'The latest publication failed.'
    : active && (job?.phase === UPLOAD_RETRY_PHASE || job?.build_progress?.upload_recovery?.uploading_again) ? 'Publication in progress — uploading the built site again.'
    : active ? (customerQueueNotice(job) ? 'Publication in progress — waiting to start.' : 'Publication in progress — waiting for verification.')
    : distributing ? 'Distributing… The link will appear automatically when ready.' : neverDeployed
    ? (staticPreview ? 'This version has no static preview. Use Preview site to review its saved content.' : 'This site has never been published.')
    : pending
      ? staticPreview ? 'Saved changes are ready to preview.' : buildPendingLabel(pendingPages, pendingPartials)
      : `${staticPreview ? 'Static preview' : 'Live site'} is up to date · last published ${relTime(lastDeployedAt)}.`;
  const seen = visibleNow > 0 && !staticPreview && !failed && !active && !distributing ? `${visibleNow} changed ${visibleNow === 1 ? 'record is' : 'records are'} already visible in lists that update at once. Publishing updates search and other pages too.` : null;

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

function buildPendingLabel(pages: number, partials: number): string {
  const parts: string[] = [];
  if (pages > 0) parts.push(`${pages} ${pages === 1 ? 'page' : 'pages'}`);
  if (partials > 0) parts.push(`${partials} ${partials === 1 ? 'block' : 'blocks'}`);
  return `${parts.join(' and ')} edited since the last publication. Visitors do not see the changes yet.`;
}
