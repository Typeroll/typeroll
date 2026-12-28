/**
 * Recent deploy jobs for the site. Lazy-fetched on mount so the dashboard
 * server-render stays fast — most users glance at the deploy banner and
 * never look down here.
 *
 * Customer wording comes from customer-messages.ts; the engine's own status
 * words, runner, compression and warning text stay under "Technical details".
 * The list reloads while a publication in it runs and when the deploy button
 * on the same page reports a change (DEPLOY_JOB_EVENT).
 *
 * The latest publication of the selected version offers the retry without a
 * build it allows (Retry upload or Retry verification) to people who may
 * publish (can_publish), like the deploy button; the deploy button then
 * follows the retried job (DEPLOY_RETRY_EVENT). Older failures are history:
 * a newer publication replaced them, so the server would refuse a retry.
 */
import { usePublishWords } from './publish-words';
import { useEffect, useRef, useState } from 'react';
import type { DeployJob } from '@typeroll/shared';
import { BuildFailureDetails } from './BuildFailureDetails';
import { PublicationReceiptView } from './PublicationReceiptView';
import type { PublicationReceipt } from '../lib/publishing/publication-receipt';
import { DEPLOY_RETRY_EVENT, retryLabel, retryTitle, UPLOAD_RETRY_PHASE, VERIFICATION_RETRY_PHASE, requestPublicationRetry, retryKind, uploadedPartsText, type RetryKind } from './publicationRetry';
import type { DeployProgress } from './useDeployProgress';
import { useContentLanguage, useContentT, withContentLabels, type ContentT } from './content-i18n';
import { timeAgo } from './publish-words';
import { customerDeployError, customerDeployWarnings, customerJobStatus, customerJobTarget, customerPhase, customerTriggeredBy, isCompressionPermissionWarning, publishingSettingsHref } from '../lib/publishing/customer-messages';

/** Dispatched on window when a publication starts, changes phase or finishes on this page. */
export const DEPLOY_JOB_EVENT = 'typeroll:deploy-job';

interface Props {
  siteId: string;
}

function duration(job: DeployJob): string {
  if (!job.finished_at) return '—';
  const ms = Date.parse(job.finished_at) - Date.parse(job.started_at);
  if (Number.isNaN(ms) || ms < 0) return '—';
  if (ms < 1000) return `${ms} ms`;
  if (ms < 60_000) return `${Math.round(ms / 100) / 10}s`;
  return `${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1000)}s`;
}

/** Which runner built the job: a local build agent or the Organization's cloud build engine. */
function runnerLine(job: DeployJob, t: ContentT): string | null {
  if (job.status === 'queued') return null;
  const on = (where: string) => t(job.status === 'running' ? 'content.publish.history.building_on' : 'content.publish.history.built_on', { where });
  if (job.runner?.type === 'agent') return on(t('content.publish.history.build_agent', { name: job.runner.name ?? t('content.publish.history.a_build_agent') }));
  if (job.execution_backend === 'organization_cloudflare') return on('Cloudflare');
  if (job.execution_backend === 'organization_github') return on('GitHub Actions');
  return null;
}

type Compression = NonNullable<DeployJob['transport_compression']>;

/** The compression result for a person: nothing when it worked, one sentence when pages go out uncompressed. */
function compressionNote(compression: Compression, t: ContentT): string | null {
  if (compression.action === 'approve_update') return t('content.publish.compression.approve_update');
  if (compression.state === 'permission_required') return t('content.publish.compression.permission_required');
  if (compression.code === 'external_dns') return t('content.publish.compression.external_dns');
  if (compression.code === 'pages_web_analytics') return t('content.publish.compression.web_analytics');
  if (compression.state === 'degraded' || compression.state === 'unavailable') return t('content.publish.compression.degraded');
  return null;
}

function compressionTechnical(compression: Compression, t: ContentT): string | null {
  if (!(['enabled', 'unavailable', 'degraded', 'permission_required'].includes(compression.state) || compression.code === 'external_dns')) return null;
  // The rule is in place but the live host is DNS only, or its record could not be read: say so instead of "compressed".
  if (compression.state === 'enabled' && ['host_not_proxied', 'proxy_unverified'].includes(compression.code)) return compression.message;
  return compression.state === 'enabled' ? t('content.publish.compression.enabled_on', { hosts: compression.hosts?.join(', ') ?? '' })
    : compression.state === 'degraded' ? t('content.publish.compression.rule_changed', { message: compression.message })
    : t('content.publish.compression.uncompressed', { message: compression.message });
}

const STATUS_COLOR: Record<string, string> = {
  succeeded: 'var(--color-success)',
  failed: 'var(--color-danger)',
  running: '#f6c177',
  queued: 'var(--color-text-muted)',
};

const active = (jobs: DeployJob[] | null) => Boolean(jobs?.some(job => job.status === 'queued' || job.status === 'running'));

function DeployHistory({ siteId }: Props) {
  const t = useContentT(), language = useContentLanguage(), core = usePublishWords().core;
  const relTime = (iso: string | undefined) => (iso ? timeAgo(iso, t, language, { floor: true, dateAfterDays: 30 }) : '—');
  const [jobs, setJobs] = useState<DeployJob[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const latest = useRef<DeployJob[] | null>(null);
  const [retryable, setRetryable] = useState<{ jobId: string | null; canPublish: boolean }>({ jobId: null, canPublish: false });
  const [retries, setRetries] = useState<Record<string, { busy?: boolean; message?: string; refused?: boolean }>>({});

  async function retry(job: DeployJob, kind: RetryKind) {
    if (retries[job.id]?.busy) return;
    setRetries(current => ({ ...current, [job.id]: { busy: true } }));
    const outcome = await requestPublicationRetry(siteId, job.id, kind, t);
    if ('jobId' in outcome) {
      setRetries(current => ({ ...current, [job.id]: {} }));
      window.dispatchEvent(new CustomEvent(DEPLOY_RETRY_EVENT, { detail: { id: outcome.jobId, phase: kind === 'upload' ? UPLOAD_RETRY_PHASE : VERIFICATION_RETRY_PHASE } }));
      setRevision(value => value + 1);
      return;
    }
    setRetries(current => ({ ...current, [job.id]: 'refused' in outcome ? { message: outcome.refused, refused: true } : { message: outcome.error } }));
  }

  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function load() {
      try {
        const res = await fetch(`/api/sites/${siteId}/deploy`, { cache: 'no-store', signal: controller.signal });
        const data = await res.json();
        if (controller.signal.aborted) return;
        if (!res.ok) throw new Error(data.error ?? t('content.publish.history.load_failed'));
        latest.current = data.jobs ?? [];
        setJobs(latest.current);
        setRetryable({ jobId: data.latest_job?.id ?? null, canPublish: data.can_publish === true });
        setErr(null);
      } catch (e) {
        if (controller.signal.aborted) return;
        // A list already shown stays; a failed refresh says nothing new about the publications.
        if (!latest.current) setErr(e instanceof Error ? e.message : t('content.publish.history.load_failed'));
      }
      // While a publication in the list runs, follow it until it finishes.
      if (!controller.signal.aborted && active(latest.current)) timer = setTimeout(load, 5000);
    }
    void load();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [siteId, revision]);

  useEffect(() => {
    let last = '';
    const changed = (event: Event) => {
      const job = (event as CustomEvent<{ id?: string; status?: string; phase?: string }>).detail ?? {};
      const key = `${job.id ?? ''}:${job.status ?? ''}`;
      if (key === last) return;
      last = key;
      setRevision(value => value + 1);
    };
    window.addEventListener(DEPLOY_JOB_EVENT, changed);
    return () => window.removeEventListener(DEPLOY_JOB_EVENT, changed);
  }, []);

  if (err) {
    return <p className="text-sm" style={{ color: 'var(--color-danger)' }}>{err}</p>;
  }
  if (jobs === null) {
    return <p className="muted text-sm">{t('content.publish.history.loading')}</p>;
  }
  if (jobs.length === 0) {
    return <p className="muted text-sm">{t('content.publish.history.empty')}</p>;
  }

  return (
    <ul className="dh">
      {jobs.map((j) => {
        const target = customerJobTarget(j, core);
        const by = customerTriggeredBy(j.triggered_by, j.triggered_by_name, core);
        const phase = j.status === 'running' ? customerPhase(j, core) : null;
        // The compression note below says the same, with a link.
        const warnings = customerDeployWarnings(j.transport_compression?.state === 'permission_required' ? j.warnings?.filter(warning => !isCompressionPermissionWarning(warning)) : j.warnings, core);
        const runner = runnerLine(j, t);
        const compression = j.transport_compression ? { note: compressionNote(j.transport_compression, t), technical: compressionTechnical(j.transport_compression, t) } : null;
        const error = j.error ? customerDeployError(j, j.error, siteId, core) : null;
        const progress = j as unknown as DeployProgress;
        const kind = retryable.canPublish && j.id === retryable.jobId ? retryKind(progress) : null;
        const retryState = retries[j.id];
        const parts = kind === 'upload' ? uploadedPartsText(progress, t) : null;
        const technical = [`${j.status}${j.environment ? ` · ${j.environment}` : ''}${j.phase ? ` · ${j.phase}` : ''}`,
          ...(j.error && error?.text !== j.error ? [t('content.publish.history.error_line', { message: j.error })] : []), ...warnings.technical.map(warning => t('content.publish.history.warning_line', { message: warning }))];
        return (
          <li key={j.id} className="dh__row">
            <span className="dh__pip" style={{ background: (j.serving?.state === 'live_unverified' || j.pages_cache_retention?.length ? '#e9a83b' : STATUS_COLOR[j.status]) ?? '#aaa' }} aria-hidden />
            <div className="dh__main">
              <div className="dh__top">
                <span className="dh__status">{customerJobStatus(j, core)}</span>
                {target && <span className="muted text-sm">· {target}</span>}
                {phase && <span className="muted text-sm">· {phase}</span>}
              </div>
              <div className="muted text-sm">
                {relTime(j.started_at)}
                {j.finished_at && ` · ${duration(j)}`}
                {by && ` · ${by}`}
              </div>
              {/* History, not news: no alert role, so a list that loads never interrupts a screen reader. The banner above reports the latest failure. */}
              {error && <div className="text-sm dh__error">{error.text}{error.href && <> <a href={error.href}>{error.hrefLabel ?? t('content.publish.open_publishing_settings')}</a></>}</div>}
              {parts && <div className="muted text-sm">{parts}</div>}
              {kind && !retryState?.refused && (
                <div className="dh__actions">
                  <button type="button" className="btn btn--secondary btn--sm" disabled={retryState?.busy} onClick={() => void retry(j, kind)} title={retryTitle(kind, t)}>{retryLabel(kind, t)}</button>
                </div>
              )}
              {retryState?.message && <div className="text-sm dh__error" role="alert">{retryState.message}</div>}
              {j.status === 'failed' && <BuildFailureDetails failure={j.failure} />}
              {compression?.note && (
                <div className="text-sm dh__note">
                  {compression.note}{j.transport_compression?.state === 'permission_required' && <> <a href={publishingSettingsHref(siteId)}>{t('content.publish.open_publishing_settings')}</a></>}
                </div>
              )}
              {warnings.notes.map((note) => (
                <div key={note} className="text-sm dh__note">{note}</div>
              ))}
              <PublicationReceiptView siteId={siteId} className="text-sm dh__receipt" receipt={(j as DeployJob & { publication_receipt?: PublicationReceipt }).publication_receipt} />
              <details className="dh__technical text-sm">
                <summary>{t('content.publish.technical_details')}</summary>
                {runner && <div data-runner={j.runner?.type ?? j.execution_backend}>{runner}</div>}
                {compression?.technical && <div data-transport-compression={j.transport_compression!.state}>{compression.technical}</div>}
                {technical.map((line, index) => <div key={index}>{line}</div>)}
              </details>
            </div>
            {j.deploy_url && j.status === 'succeeded' && (
              <a href={j.deploy_url} target="_blank" rel="noopener noreferrer" className="text-sm">
                {t('content.publish.history.open')}
              </a>
            )}
          </li>
        );
      })}
      <style>{`
        .dh { list-style: none; padding: 0; margin: 0; display: flex; flex-direction: column; gap: 0.5rem; }
        .dh__row {
          display: flex; align-items: flex-start; gap: 0.75rem;
          padding: 0.55rem 0.7rem;
          border: 1px solid var(--color-border);
          border-radius: 0.5rem;
          background: var(--color-surface);
        }
        .dh__pip {
          width: 8px; height: 8px; border-radius: 999px; flex-shrink: 0;
          margin-top: 0.45rem;
        }
        .dh__main { flex: 1; min-width: 0; overflow-wrap: anywhere; }
        .dh__top { display: inline-flex; flex-wrap: wrap; align-items: baseline; gap: 0.4rem; }
        .dh__status { font-weight: 600; font-size: 0.92rem; }
        .dh__error { color: var(--color-danger); margin-top: 2px; }
        .dh__error a { color: inherit; text-decoration: underline; }
        .dh__note { color: #b7791f; margin-top: 2px; }
        .dh__note a { color: inherit; text-decoration: underline; }
        .dh__actions { margin-top: 4px; }
        .dh__receipt { margin-top: 4px; }
        .dh__technical { margin-top: 4px; color: var(--color-text-muted); }
        .dh__technical summary { cursor: pointer; }
        .dh__technical div { margin-top: 2px; }
      `}</style>
    </ul>
  );
}

export default withContentLabels(DeployHistory);
