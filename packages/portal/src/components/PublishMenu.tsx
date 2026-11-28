import { usePublishingReadiness } from './usePublishingReadiness';
import { PublishingRequirements } from './PublishingRequirements';
/**
 * The Publish ▾ control — one button in the editor header that owns the
 * whole "how does my work get live?" story:
 *
 *   ┌──────────────────────────────┐
 *   │ Changes    ● Unsaved changes │  Save (deliberate) / Discard
 *   │ Status     [Published    ▾]  │  draft/review/unlisted/published
 *   │ Deploy     what changed list │  Redeploy site → live
 *   └──────────────────────────────┘
 *
 * Editors autosave to a server-side working copy; nothing here is implicit.
 * Save promotes the working copy through the canonical PUT, status changes
 * apply immediately, and Redeploy prepares a complete static site from saved
 * + published content (the panel lists exactly what changed since the last
 * deploy so the redeploy button is never a mystery).
 */

import { useEffect, useId, useRef, useState } from 'react';
import { isPendingDeploy } from './EditorStatus';
import { useDeployProgress, queueSentence } from './useDeployProgress';
import type { PublicationImpact } from '../lib/publishing/impact';
import { cacheSummary, forecastSummary } from '../lib/publishing/cache-summary';
import { liveDomainConfirmMessage, postDeploy } from './liveDomainConfirmation';

export interface StatusOption {
  value: string;
  label: string;
  description?: string;
}

/** Pages support the full status ladder. */
export const PAGE_STATUS_OPTIONS: StatusOption[] = [
  { value: 'draft', label: 'Draft', description: 'Excluded from deploys. Use Preview to view the saved draft.' },
  { value: 'review', label: 'In review', description: 'Awaiting review. Excluded from deploys.' },
  { value: 'unlisted', label: 'Unlisted', description: 'Included in deploys, but hidden from menus and the sitemap.' },
  { value: 'published', label: 'Published', description: 'Included in the next deploy. Changing this status does not deploy the site.' },
];

/** Partials are just draft/published. */
export const SIMPLE_STATUS_OPTIONS: StatusOption[] = [
  { value: 'draft', label: 'Draft', description: 'Excluded from deploys. Use Preview to view the saved draft.' },
  { value: 'published', label: 'Published', description: 'Included in the next deploy. Changing this status does not deploy the site.' },
];

interface ChangesResponse {
  impact?: PublicationImpact;
  last_deployed_at: string | null;
  never_deployed: boolean;
  total: number;
  changes: Array<{
    kind: string;
    id: string;
    title: string;
    date_updated: string;
    status?: string;
    will_deploy: boolean;
    action?: 'added' | 'changed' | 'removed';
    details?: Array<{ path: string; before?: string | null; after?: string | null }>;
    details_unavailable?: string;
    changed_by?: Array<{ source: string; at: string | null; summary: string }>;
  }>;
}

/** What blocks or slows the next publication (GET /api/sites/{id}/publication-plan). */
interface PlanResponse {
  verdict: 'ready' | 'ready_with_notes' | 'blocked';
  blockers: Array<{ code: string; message: string }>;
  notes: Array<{ code: string; message: string }>;
  estimate: { typical_minutes: number; based_on_publications: number; longer_because: string[] } | null;
}


interface PublishMenuProps {
  siteId: string;
  /** The doc's publish status (draft/review/unlisted/published). */
  pubStatus: string;
  /** Which statuses this doc kind supports. */
  statusOptions: StatusOption[];
  /** A working copy with unsaved edits exists. */
  hasUnsaved: boolean;
  /** An autosave/save is in flight. */
  saving?: boolean;
  onSave: () => Promise<void> | void;
  onDiscard: () => Promise<void> | void;
  onStatusChange: (status: string) => Promise<void> | void;
  docUpdatedAt?: string | null;
  lastDeployedAt?: string | null;
  /** Opens the SAVED version in a new tab (drafts visible, unsaved edits
   *  excluded). Omit for docs without their own URL (partials). */
  previewUrl?: string | null;
  /** The page's permalink on the deployed live site. */
  liveUrl?: string | null;
  /** Scheduled publishing (optional — omit for docs without schedules).
   *  The sweep flips status and deploys when the time comes. */
  scheduledPublishAt?: string | null;
  scheduledUnpublishAt?: string | null;
  onSchedule?: (field: 'publish_at' | 'unpublish_at', iso: string | null) => Promise<void> | void;
  /** Opens the saved-vs-draft review overlay (docs that support it). */
  onReviewChanges?: () => void;
}

/** ISO ↔ datetime-local (browser inputs speak local time without a zone). */
function isoToLocalInput(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
function localInputToIso(v: string): string | null {
  if (!v) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function rel(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime();
  const m = Math.round(diff / 60_000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.round(h / 24);
  return `${d} d ago`;
}

const KIND_LABEL: Record<string, string> = {
  page: 'Page',
  partial: 'Partial',
  template: 'Template',
  configuration: 'Configuration',
  media: 'Image',
  menu: 'Menu',
  form: 'Form',
  redirect: 'Redirect',
};

export default function PublishMenu({
  siteId,
  pubStatus,
  statusOptions,
  hasUnsaved,
  saving = false,
  onSave,
  onDiscard,
  onStatusChange,
  docUpdatedAt,
  lastDeployedAt,
  previewUrl,
  liveUrl,
  scheduledPublishAt,
  scheduledUnpublishAt,
  onSchedule,
  onReviewChanges,
}: PublishMenuProps) {
  const statusHintId = useId();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  const [changes, setChanges] = useState<ChangesResponse | null>(null);
  const [changesLoading, setChangesLoading] = useState(false);
  const [changesError, setChangesError] = useState<string | null>(null);
  const [plan, setPlan] = useState<PlanResponse | null>(null);

  const [deployErr, setDeployErr] = useState<string | null>(null);
  const { setup: publishingSetup, error: setupError, refresh: refreshSetup } = usePublishingReadiness(siteId, open);
  const { job, setJob, watch } = useDeployProgress(siteId, setDeployErr, undefined, !hasUnsaved && !saving);
  const busy = job?.status === 'queued' || job?.status === 'running';

  const pending = isPendingDeploy(pubStatus, docUpdatedAt, lastDeployedAt);
  const attention = hasUnsaved || pending;

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    setChangesLoading(true);
    setChangesError(null);
    fetch(`/api/sites/${siteId}/changes-since-deploy`, { cache: 'no-store', signal: controller.signal })
      .then(async response => { const data = await response.json(); if (!response.ok) throw new Error(data.error || 'Content comparison is unavailable.'); return data; })
      .then(data => { if (!controller.signal.aborted) setChanges(data); })
      .catch(error => { if (!controller.signal.aborted) { setChanges(null); setChangesError(error instanceof Error ? error.message : 'Content comparison is unavailable.'); } })
      .finally(() => { if (!controller.signal.aborted) setChangesLoading(false); });
    // Best effort: without the plan the menu works as before.
    fetch(`/api/sites/${siteId}/publication-plan`, { cache: 'no-store', signal: controller.signal })
      .then(async response => { const data = response.ok ? await response.json() : null; return Array.isArray(data?.blockers) && Array.isArray(data?.notes) ? data as PlanResponse : null; })
      .then(data => { if (!controller.signal.aborted) setPlan(data); })
      .catch(() => { if (!controller.signal.aborted) setPlan(null); });
    return () => controller.abort();
  }, [open, siteId, docUpdatedAt, hasUnsaved]);

  async function deploy() {
    if (busy) return;
    const setup = await refreshSetup();
    if (!setup?.ready) return;
    const live = setup.publication?.production ? setup.publication : null;
    const message = live ? liveDomainConfirmMessage(live)
      : 'Deploy the saved site to production? Visitors see the new version when it finishes.';
    if (!confirm(message)) return;
    setDeployErr(null);
    setJob({ status: 'queued', phase: 'starting' });
    try {
      const body = { environment: 'production' as const, ...(live ? { confirm_live_domains: true } : {}) };
      let { res, data, cancelled } = await postDeploy(siteId, body);
      if (cancelled) { setJob(null); return; }
      if (!res.ok && data.code === 'unsaved_content') {
        const targets = (data.unsaved ?? []).map((target: {kind:string;id:string}) => `${target.kind}: ${target.id}`).join('\n');
        if (!confirm(`These edits are not saved:\n${targets}\n\nPublish saved content only? Unsaved edits will remain untouched.`)) { setJob(null); return; }
        ({ res, data, cancelled } = await postDeploy(siteId, { ...body, allow_unsaved: true }));
        if (cancelled) { setJob(null); return; }
      }
      if (!res.ok && data.code === 'publishing_setup_required') {
        await refreshSetup();
        setJob(null);
        return;
      }
      if (!res.ok || !(data.jobId ?? data.job_id)) throw new Error(data.error ?? 'Failed to start deploy');
      watch((data.jobId ?? data.job_id) as string);
    } catch (e) {
      setDeployErr(e instanceof Error ? e.message : 'Failed to start deploy');
      setJob(null);
    }
  }

  const deployLabel = (() => {
    if (!job) return (changes ? changes.never_deployed : !lastDeployedAt) ? 'Deploy site' : 'Redeploy site';
    if (job.status === 'queued') return 'Queued…';
    if (job.phase === 'distributing') return 'Distributing…';
    if (job.status === 'running') return job.phase ? `${job.phase}…` : 'Building…';
    if (job.status === 'succeeded') return job.pages_cache_retention?.length ? 'Deployed · cache warning' : 'Deployed ✓';
    return 'Failed';
  })();

  async function handleDiscard() {
    if (!confirm('Discard your unsaved changes and go back to the last saved version?')) return;
    await onDiscard();
  }

  return (
    <div className="pmenu" ref={rootRef}>
      <button
        type="button"
        className={`pmenu__trigger${attention ? ' pmenu__trigger--attention' : ''}`}
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-haspopup="true"
      >
        <span
          className="pmenu__dot"
          style={{ background: attention ? '#f6c177' : '#4ade80' }}
        />
        Publish
        <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
          <path d="M2 3.5 L5 6.5 L8 3.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>

      {open && (
        <div className="pmenu__panel" role="menu">
          <div className="pmenu__mobile-header">
            <strong>Publishing</strong>
            <button type="button" aria-label="Close publishing menu" onClick={() => setOpen(false)}>Close</button>
          </div>
          <div className="pmenu__body">
          {/* ── Changes / deliberate save ─────────────────────────── */}
          <div className="pmenu__section">
            <div className="pmenu__label">Changes</div>
            {hasUnsaved ? (
              <>
                <div className="pmenu__row">
                  <span className="pmenu__state">
                    <span className="pmenu__dot" style={{ background: '#f6c177' }} />
                    Unsaved changes <span className="pmenu__muted">(autosaved as a working copy)</span>
                  </span>
                </div>
                <div className="pmenu__actions">
                  <button type="button" className="pmenu__btn pmenu__btn--primary" disabled={saving} onClick={() => void onSave()}>
                    {saving ? 'Saving…' : 'Save'}
                  </button>
                  {onReviewChanges && (
                    <button type="button" className="pmenu__btn pmenu__btn--ghost" onClick={() => { setOpen(false); onReviewChanges(); }}>
                      Review changes
                    </button>
                  )}
                  <button type="button" className="pmenu__btn pmenu__btn--ghost" disabled={saving} onClick={() => void handleDiscard()}>
                    Discard
                  </button>
                </div>
              </>
            ) : (
              <div className="pmenu__row">
                <span className="pmenu__state">
                  <span className="pmenu__dot" style={{ background: '#4ade80' }} />
                  All changes saved
                </span>
              </div>
            )}
            {previewUrl && (
              <>
                <div className="pmenu__actions">
                  <a
                    className="pmenu__btn pmenu__btn--ghost pmenu__linkbtn"
                    href={previewUrl}
                    target="_blank"
                    rel="noreferrer"
                  >
                    Preview ↗
                  </a>
                </div>
                <p className="pmenu__hint">
                  Opens the saved version in a new tab — drafts visible, unsaved edits excluded.
                </p>
              </>
            )}
          </div>

          {/* ── Status ─────────────────────────────────────────────── */}
          <div className="pmenu__section">
            <div className="pmenu__label">Status</div>
            <select
              aria-label="Publishing status"
              aria-describedby={statusHintId}
              className="pmenu__select"
              value={pubStatus}
              disabled={saving}
              onChange={(e) => void onStatusChange(e.target.value)}
            >
              {statusOptions.map((o) => (
                <option key={o.value} value={o.value}>{o.label}</option>
              ))}
            </select>
            <p id={statusHintId} className="pmenu__hint">
              {statusOptions.find((option) => option.value === pubStatus)?.description ?? 'Only published and unlisted content is included in deploys.'}
            </p>

            {onSchedule && pubStatus !== 'published' && (
              <>
                <div className="pmenu__label" style={{ marginTop: 8 }}>Publish automatically</div>
                <div className="pmenu__row">
                  <input
                    type="datetime-local"
                    className="pmenu__select"
                    value={isoToLocalInput(scheduledPublishAt)}
                    disabled={saving}
                    onChange={(e) => void onSchedule('publish_at', localInputToIso(e.target.value))}
                  />
                  {scheduledPublishAt && (
                    <button type="button" className="pmenu__btn pmenu__btn--ghost" disabled={saving}
                      onClick={() => void onSchedule('publish_at', null)}>
                      Clear
                    </button>
                  )}
                </div>
                <p className="pmenu__hint">
                  {scheduledPublishAt
                    ? `Publishes and deploys ${new Date(scheduledPublishAt).toLocaleString()}. Schedules apply to SAVED content — save your draft first.`
                    : 'Pick a time to publish + deploy automatically.'}
                </p>
              </>
            )}
            {onSchedule && pubStatus === 'published' && (
              <>
                <div className="pmenu__label" style={{ marginTop: 8 }}>Unpublish automatically</div>
                <div className="pmenu__row">
                  <input
                    type="datetime-local"
                    className="pmenu__select"
                    value={isoToLocalInput(scheduledUnpublishAt)}
                    disabled={saving}
                    onChange={(e) => void onSchedule('unpublish_at', localInputToIso(e.target.value))}
                  />
                  {scheduledUnpublishAt && (
                    <button type="button" className="pmenu__btn pmenu__btn--ghost" disabled={saving}
                      onClick={() => void onSchedule('unpublish_at', null)}>
                      Clear
                    </button>
                  )}
                </div>
                {scheduledUnpublishAt && (
                  <p className="pmenu__hint">
                    Reverts to draft and redeploys {new Date(scheduledUnpublishAt).toLocaleString()}.
                  </p>
                )}
              </>
            )}
          </div>

          {/* ── Deploy ─────────────────────────────────────────────── */}
          <div className="pmenu__section">
            <div className="pmenu__label">Live site</div>
            <p className="pmenu__hint" style={{ marginTop: 0 }}>
              {changes?.never_deployed
                ? 'Never deployed.'
                : changes?.last_deployed_at
                  ? `Last deployed ${rel(changes.last_deployed_at)}.`
                  : lastDeployedAt
                    ? `Last deployed ${rel(lastDeployedAt)}.`
                    : ''}
            </p>
            {publishingSetup?.publication?.production && (
              <p className="pmenu__hint pmenu__hint--warn">
                Deploying publishes to your live website: {publishingSetup.publication.live_domains.join(', ')}.
              </p>
            )}

            {busy && job?.verification_message && <p role="status" className="pmenu__hint">{job.verification_message}</p>}
            {!!job?.warnings?.length && <details className="pmenu__hint pmenu__validation" open={!!job.pages_cache_retention?.length}>
              <summary>{job.pages_cache_retention?.length ? job.status === 'succeeded' ? 'Published with a cache warning' : 'Cache retention observed' : 'Publication warnings'}</summary>
              {job.warnings.map((warning, index) => <p key={index}>{warning}</p>)}
            </details>}
            {job?.seo_report && <details className="pmenu__hint pmenu__validation">
              <summary>Publication checks: {job.seo_report.error_count} errors · {job.seo_report.warning_count} editorial warnings</summary>
              <p>{job.seo_report.checked_pages} built pages checked. Editorial warnings need review; no content was rewritten.</p>
              {[...job.seo_report.errors, ...job.seo_report.warnings].map((issue, index) => <div key={index}>
                <p><strong>{issue.message}</strong><br />{issue.url}<br />{issue.source.file}:{issue.source.line}{issue.source.block_id ? ` · block ${issue.source.block_id}` : ''}{issue.source.field ? ` · ${issue.source.field}` : ''}<br />{issue.remediation}</p>
              </div>)}
            </details>}
            {job?.render_report && <p role="status" className="pmenu__hint">{job.render_report.rendered} pages rebuilt · {job.render_report.reused} reused</p>}
            {job?.render_report?.cache && cacheSummary(job.render_report.cache) && <p className="pmenu__hint" role="status">{cacheSummary(job.render_report.cache)}</p>}
            {job?.build_progress?.queue && <p className="pmenu__hint" role="status">{queueSentence(job.build_progress.queue.message)} The build starts automatically; there is no need to publish again.</p>}
            {job?.build_progress && !job.build_progress.queue && <p className="pmenu__hint" role="status">{job.build_progress.step.replaceAll('_', ' ')} — {(job.build_progress.media_continuations ?? 0) > 0 ? `part ${job.build_progress.media_continuations! + 1}${job.build_progress.retries ? `, ${job.build_progress.retries} retried` : ''}` : `attempt ${job.build_progress.attempt}`}{job.build_progress.total > 0 ? ` · ${job.build_progress.completed}/${job.build_progress.total} files` : ''}</p>}
            {job?.phase === 'distributing' && <p className="pmenu__hint" role="status">Distributing… Your site is being made publicly available. The link will appear automatically when ready.</p>}
            {changesLoading && <p className="pmenu__hint">Checking what changed…</p>}
            {changesError && <p role="alert" className="pmenu__hint pmenu__hint--error">{changesError}</p>}
            {!busy && !changesLoading && changes && changes.total === 0 && !changes.never_deployed && !changes.impact && (
              <p className="pmenu__hint">The live site is up to date with your saved content.</p>
            )}
            {!changesLoading && changes?.impact && (
              <div className="pmenu__hint" role="status">
                {changes.impact.comparison === 'baseline_unavailable'
                  ? 'A verified content comparison is not available yet. This list currently uses save dates.'
                  : changes.total === 0 ? 'No saved public content changes.'
                  : `Pages added or changed: ${changes.impact.changed_pages + changes.impact.added_pages}. Pages to remove: ${changes.impact.removed_pages}. Total changes: ${changes.total}.`}
                {changes.impact.build_forecast && <p>{forecastSummary(changes.impact.build_forecast)}</p>}
                {changes.impact.metadata_only > 0 && <p>Items with updated publication timestamps: {changes.impact.metadata_only}.</p>}
                {changes.impact.reasons.includes('toolchain_changed') && <p>The build runtime has changed since the last publication.</p>}
                <p>This compares saved content. Unchanged pages may be reused; every deployment publishes a complete site.</p>
              </div>
            )}
            {hasUnsaved && (
              <p className="pmenu__hint pmenu__hint--warn">
                Your unsaved changes are NOT included in a deploy — Save first.
              </p>
            )}

            {!busy && previewUrl && (!liveUrl || pending) && (pubStatus === 'published' || pubStatus === 'unlisted') && (
              <p className="pmenu__hint">No live URL yet — deploy the saved page first. Preview is available above.</p>
            )}
            {liveUrl && !pending && !busy && (
              (pubStatus === 'published' || pubStatus === 'unlisted') ? (
                <div className="pmenu__actions" style={{ marginTop: '0.35rem' }}>
                  <a
                    className="pmenu__btn pmenu__btn--ghost pmenu__linkbtn"
                    href={liveUrl}
                    target="_blank"
                    rel="noreferrer"
                    title="The currently deployed version of this page"
                  >
                    Live URL ↗
                  </a>
                </div>
              ) : (
                <p className="pmenu__hint">No live URL — the page isn't published.</p>
              )
            )}
            {plan && (plan.blockers.length > 0 || plan.notes.length > 0 || plan.estimate) && (
              <div className="pmenu__plan" aria-label="Before you deploy">
                {plan.blockers.map(item => <p key={item.code} className="pmenu__hint pmenu__hint--error">{item.message}</p>)}
                {plan.notes.map(item => <p key={item.code} className="pmenu__hint">{item.message}</p>)}
                {plan.estimate && (
                  <p className="pmenu__hint">
                    Usually takes about {plan.estimate.typical_minutes} min{plan.estimate.longer_because.length ? '; this one takes longer' : ''}.
                  </p>
                )}
              </div>
            )}

          </div>
          </div>
          <div className="pmenu__section pmenu__deploy-footer">
            <div className="pmenu__setup"><PublishingRequirements setup={publishingSetup} error={setupError} retry={() => { void refreshSetup(); }} /></div>
            <div className="pmenu__actions">
              <button
                type="button"
                className="pmenu__btn pmenu__btn--primary"
                disabled={busy || publishingSetup?.ready !== true}
                onClick={() => void deploy()}
              >
                {!busy && publishingSetup?.ready !== true ? (publishingSetup ? 'Publishing setup required' : 'Checking setup…') : deployLabel}
              </button>
            </div>
            {deployErr && <p className="pmenu__hint pmenu__hint--error">{deployErr}</p>}
            {!changesLoading && changes && changes.total > 0 && (
              <details className="pmenu__change-details">
                <summary>
                  {changes.never_deployed ? 'Content for first deploy' : 'Changes since last deploy'} ({changes.total})
                </summary>
                <div className="pmenu__change-list">
                  <p className="pmenu__hint">
                    {changes.impact?.comparison === 'verified_snapshot' ? 'Net public content changes compared with this version’s last verified publication. Draft-only and reverted content edits are excluded.' : changes.never_deployed
                      ? 'Saved content before the first deploy.'
                      : 'Saved content changed since the last deploy.'}
                    {' '}Each item appears once, even after multiple edits. Deploy rebuilds the whole site.
                  </p>
                  <ul className="pmenu__changes">
                    {changes.changes.map((c) => (
                      <li key={`${c.kind}:${c.id}`}>
                        <span className="pmenu__kind">{KIND_LABEL[c.kind] ?? c.kind}</span>
                        <span className="pmenu__title">{c.title}</span>
                        <span className={c.will_deploy ? 'pmenu__included' : 'pmenu__skip'}>
                          {c.action === 'removed' ? 'Removed from next deploy' : c.will_deploy ? 'Included in deploy' : `Not included: ${c.status ?? 'draft'}`}
                        </span>
                        {c.kind === 'configuration' && c.action === 'changed' && (
                          <span className="pmenu__detail">
                            {c.details_unavailable ? 'Changed since the last deploy; the earlier deploy did not record which settings.'
                              : (c.details ?? []).slice(0, 5).map(detail => detail.before !== undefined ? `${detail.path}: ${detail.before ?? '—'} → ${detail.after ?? '—'}` : detail.path).join(' · ')}
                            {(c.changed_by ?? []).slice(0, 3).map(source => (
                              <span key={`${source.source}:${source.at}:${source.summary}`} className="pmenu__by">{source.at ? `${rel(source.at)}: ` : ''}{source.summary}</span>
                            ))}
                          </span>
                        )}
                      </li>
                    ))}
                  </ul>
                  {changes.total > changes.changes.length && (
                    <p className="pmenu__hint">Showing {changes.changes.length} of {changes.total} changed items.</p>
                  )}
                </div>
              </details>
            )}
          </div>
        </div>
      )}

      <style>{`
        .pmenu__mobile-header { display: none; }
        .pmenu { position: relative; display: inline-block; }
        .pmenu__trigger {
          display: inline-flex; align-items: center; gap: 6px;
          padding: 0.35rem 0.7rem; font-size: 0.85rem; font-weight: 600;
          border-radius: 6px; cursor: pointer;
          background: #18181b; color: #fafafa; border: 1px solid #3f3f46;
        }
        .pmenu__trigger--attention { background: #4f46e5; border-color: #4f46e5; color: #fff; }
        .pmenu__dot { width: 7px; height: 7px; border-radius: 50%; display: inline-block; flex: none; }
        .pmenu__panel {
          position: absolute; right: 0; top: calc(100% + 6px); z-index: 200;
          width: 320px; padding: 0.25rem 0;
          background: #1f1f23; color: #e4e4e7;
          border: 1px solid #34343a; border-radius: 10px;
          box-shadow: 0 12px 32px rgba(0,0,0,0.4);
          text-align: left;
        }
        .pmenu__deploy-footer { border-top: 1px solid #34343a; }
        .pmenu__section { padding: 0.7rem 0.9rem; }
        .pmenu__section + .pmenu__section { border-top: 1px solid #2a2a30; }
        .pmenu__label {
          font-size: 0.75rem; text-transform: uppercase; letter-spacing: 0.06em;
          color: #a1a1aa; margin-bottom: 0.45rem; font-weight: 600;
        }
        .pmenu__row { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
        .pmenu__state { display: inline-flex; align-items: center; gap: 7px; font-size: 0.875rem; }
        .pmenu__muted { color: #a1a1aa; font-size: 0.875rem; }
        .pmenu__actions { display: flex; gap: 6px; margin-top: 0.55rem; align-items: center; }
        .pmenu__btn {
          padding: 0.32rem 0.7rem; font-size: 0.875rem; font-weight: 600;
          border-radius: 6px; cursor: pointer; border: 1px solid transparent;
        }
        .pmenu__btn:disabled { opacity: 0.55; cursor: default; }
        .pmenu__btn--primary { background: #4f46e5; color: #fff; }
        .pmenu__btn--ghost { background: none; color: #a1a1aa; border-color: #34343a; }
        .pmenu__linkbtn { text-decoration: none; display: inline-flex; align-items: center; }
        .pmenu__linkbtn:hover { color: #e4e4e7; border-color: #52525b; }
        .pmenu__select {
          width: 100%; padding: 0.5rem 0.625rem; font-size: 1rem;
          background: #26262b; color: #fafafa;
          border: 1px solid #34343a; border-radius: 6px;
        }
        select.pmenu__select {
          appearance: none; padding-right: 2rem;
          background-image: url(data:image/svg+xml,%3Csvg%20xmlns=%22http://www.w3.org/2000/svg%22%20width=%2212%22%20height=%228%22%20viewBox=%220%200%2012%208%22%3E%3Cpath%20d=%22M1%201l5%205%205-5%22%20fill=%22none%22%20stroke=%22%23d4d4d8%22%20stroke-width=%221.5%22/%3E%3C/svg%3E);
          background-repeat: no-repeat; background-position: right 0.65rem center;
        }
        .pmenu__hint { margin: 0.4rem 0 0; font-size: 0.875rem; color: #a1a1aa; line-height: 1.45; }
        .pmenu__validation { overflow-wrap: anywhere; }
        .pmenu__hint--warn { color: #f6c177; }
        .pmenu__hint--error { color: #f87171; }
        .pmenu__change-details { margin-top: 8px; border-top: 1px solid #34343a; }
        .pmenu__change-details summary { padding: 10px 0; min-height: 44px; font-size: 0.875rem; line-height: 1.4; cursor: pointer; overflow-wrap: anywhere; }
        .pmenu__change-details summary:focus-visible { outline: 2px solid #a5b4fc; outline-offset: 2px; }
        .pmenu__change-list { max-height: min(16rem, 30dvh); overflow-y: auto; overscroll-behavior: contain; }
        .pmenu__changes { list-style: none; margin: 8px 0 0; padding: 0; }
        .pmenu__changes li { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 4px 8px; font-size: 0.875rem; line-height: 1.4; padding: 8px 0; min-width: 0; border-top: 1px solid #34343a; }
        .pmenu__kind { align-self: start; font-size: 0.75rem; color: #a1a1aa; border: 1px solid #34343a; border-radius: 4px; padding: 1px 4px; }
        .pmenu__title { overflow-wrap: anywhere; }
        .pmenu__included, .pmenu__skip { grid-column: 2; font-size: 0.75rem; }
        .pmenu__included { color: #a1a1aa; }
        .pmenu__skip { color: #f6c177; }
        .pmenu__plan { margin-top: 8px; }
        .pmenu__detail { grid-column: 2; font-size: 0.75rem; color: #a1a1aa; overflow-wrap: anywhere; }
        .pmenu__by { display: block; margin-top: 2px; }
        @media (max-width: 1000px) {
          .pmenu__trigger { min-height: 44px; white-space: nowrap; }
          .pmenu__panel { position: fixed; top: max(12px, env(safe-area-inset-top)); right: 12px; bottom: max(12px, env(safe-area-inset-bottom)); width: min(360px, calc(100vw - 24px)); max-height: calc(100dvh - 24px); display: flex; flex-direction: column; overflow: hidden; }
          .pmenu__body { flex: 1; min-height: 0; overflow-y: auto; overscroll-behavior: contain; }
          .pmenu__deploy-footer { flex-shrink: 0; background: #1f1f23; border-radius: 0 0 10px 10px; }
          /* A long setup notice scrolls on its own, so it cannot squeeze the body away on short (landscape) screens. */
          .pmenu__setup { max-height: 30dvh; overflow-y: auto; overscroll-behavior: contain; }
          .pmenu__deploy-footer .pmenu__actions { flex-wrap: nowrap; margin-top: 0; }
          .pmenu__deploy-footer .pmenu__btn { flex: 1; }
          .pmenu__mobile-header { flex-shrink: 0; display: flex; align-items: center; justify-content: space-between; gap: 8px; position: sticky; top: 0; padding: 4px 12px; background: #1f1f23; border-bottom: 1px solid #34343a; z-index: 1; }
          .pmenu__mobile-header button { min-height: 44px; padding: 6px 12px; color: #fafafa; background: #26262b; border: 1px solid #34343a; border-radius: 6px; cursor: pointer; }
          .pmenu__actions, .pmenu__row, .pmenu__state { flex-wrap: wrap; }
          .pmenu__btn, .pmenu__select { min-height: 44px; }
          .pmenu__select { font-size: 16px; min-width: 0; max-width: 100%; }
        }
      `}</style>
    </div>
  );
}
