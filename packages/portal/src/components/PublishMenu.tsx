import { usePublishingReadiness } from './usePublishingReadiness';
import { PublishingRequirements } from './PublishingRequirements';
/**
 * The Publish ▾ control — one button in the editor header that owns the
 * whole "how does my work get live?" story:
 *
 *   ┌──────────────────────────────┐
 *   │ Changes    ● Unsaved changes │  Save (deliberate) / Discard
 *   │ Visibility [Visible      ▾]  │  draft/review/unlisted/visible
 *   │ Live site  what changed list │  Publish the site
 *   └──────────────────────────────┘
 *
 * Editors autosave to a server-side working copy; nothing here is implicit.
 * Save promotes the working copy through the canonical PUT, a choice of
 * visibility applies immediately, and publishing builds a complete static site
 * from saved content that is not a draft. The panel lists exactly what changed
 * since the last publication. Only the site is published: a page or record is
 * visible or a draft (lib/visibility.ts).
 */

import { useEffect, useId, useRef, useState } from 'react';
import { STATUS_LABEL, statusLabel, visibilityMessage, visibleTime, waitingPlaces, type Visibility } from '../lib/visibility';
import { isPendingDeploy } from './EditorStatus';
import { useDeployProgress } from './useDeployProgress';
import type { PublicationImpact } from '../lib/publishing/impact';
import { cacheSummary, forecastSummary } from '../lib/publishing/cache-summary';
import { startPublication } from './startPublication';
import PublishNext from './PublishNext';
import { customerDeployError, customerDeployWarnings, customerPhase, customerPlanNote, customerQueueNotice, customerVerificationNotice } from '../lib/publishing/customer-messages';
import { DeployErrorView, VerificationNoticeView } from './DeployErrorView';
import { NO_PUBLISH_TEXT, RETRY_LABEL, RETRY_TITLE, UPLOAD_MISMATCH_TEXT, UPLOAD_RETRY_TEXT, VERIFICATION_RETRY_TEXT, uploadMismatch, uploadRecoveryText, uploadedPartsText, usePublicationRetry } from './publicationRetry';
import { PublicationLinkWarnings } from './PublicationLinkWarnings';
import { PublicationReceiptView } from './PublicationReceiptView';
import { dangerConfirmation, confirmInPage } from '../lib/confirm-dialog';

export interface StatusOption {
  value: string;
  label: string;
  description?: string;
}

const DRAFT = 'Visitors do not see it. Preview shows the saved draft.';
const VISIBLE = 'Visitors see it when the site is published. Choosing this does not publish the site.';

/** Pages support the full status ladder. The stored values stay as they are; people read "Visible" for `published`. */
export const PAGE_STATUS_OPTIONS: StatusOption[] = [
  { value: 'draft', label: STATUS_LABEL.draft!, description: DRAFT },
  { value: 'review', label: STATUS_LABEL.review!, description: 'Waiting for review. Visitors do not see it.' },
  { value: 'unlisted', label: STATUS_LABEL.unlisted!, description: 'Visitors with its address can open it when the site is published. Lists, menus and the sitemap leave it out.' },
  { value: 'published', label: STATUS_LABEL.published!, description: VISIBLE },
];

/** The same choices for a record without a page of its own, which has no preview or address. */
export function recordStatusOptions(live: boolean): StatusOption[] {
  const leaves = live ? ' Lists that update at once leave it out within about a minute; other lists when the site is published.' : ' Lists leave it out when the site is published.';
  return [
    { value: 'draft', label: STATUS_LABEL.draft!, description: `Visitors do not see it.${leaves}` },
    { value: 'review', label: STATUS_LABEL.review!, description: `Waiting for review. Visitors do not see it.${leaves}` },
    { value: 'unlisted', label: STATUS_LABEL.unlisted!, description: `No list shows it.${leaves}` },
    { value: 'published', label: STATUS_LABEL.published!, description: live ? 'Visitors see it at once in lists that update without publishing, within about a minute. Other lists show it when the site is published.' : 'Lists show it when the site is published. Choosing this does not publish the site.' },
  ];
}

/** Partials are just a draft or visible. */
export const SIMPLE_STATUS_OPTIONS: StatusOption[] = [
  { value: 'draft', label: STATUS_LABEL.draft!, description: DRAFT },
  { value: 'published', label: STATUS_LABEL.published!, description: VISIBLE },
];

interface ChangesResponse {
  impact?: PublicationImpact;
  last_deployed_at: string | null;
  never_deployed: boolean;
  total: number;
  /** How many of `total` are on the live site already. */
  already_live_total?: number;
  changes: Array<{
    kind: string;
    id: string;
    title: string;
    date_updated: string;
    status?: string;
    will_deploy: boolean;
    /** On the live site already, in lists that update at once. */
    already_live?: boolean;
    action?: 'added' | 'changed' | 'removed';
    details?: Array<{ path: string; before?: string | null; after?: string | null }>;
    details_unavailable?: string;
    changed_by?: Array<{ source: string; at: string | null; summary: string }>;
  }>;
}

/** What blocks or slows the next publication (`plan` in GET /api/sites/{id}/changes-since-deploy?plan=1). */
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
  /** What visitors see of the saved version (lib/visibility.ts). Without it the dates below decide. */
  visibility?: Visibility | null;
  /** The save button's words: what a save will do. */
  saveText?: string;
  /** A working copy with unsaved edits exists. */
  hasUnsaved: boolean;
  /** An autosave/save is in flight. */
  saving?: boolean;
  onSave: () => Promise<unknown> | void;
  onDiscard: () => Promise<void> | void;
  onStatusChange: (status: string) => Promise<void> | void;
  /** Why the last save or status change was refused. On a phone this panel covers the editor's own message. */
  problem?: string | null;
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
  /** The editor shows its own Save beside this menu: unsaved changes alone
   *  do not highlight Publish, so one button at a time asks for attention. */
  saveInToolbar?: boolean;
}

const pad = (n: number) => String(n).padStart(2, '0');

/**
 * A moment as separate local date and time input values (browser inputs speak
 * local time without a zone). Without a moment: the next full hour, so an
 * opened form never shows an empty field that a browser draws as a value.
 */
export function scheduleInputs(iso: string | null | undefined, now = new Date()): { date: string; time: string } {
  let d = iso ? new Date(iso) : null;
  if (!d || Number.isNaN(d.getTime())) { d = new Date(now); d.setMinutes(0, 0, 0); d.setHours(d.getHours() + 1); }
  return { date: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`, time: `${pad(d.getHours())}:${pad(d.getMinutes())}` };
}

/** Local date and time input values as an ISO moment, or null when incomplete. */
export function scheduleIso(date: string, time: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}/.test(time)) return null;
  const d = new Date(`${date}T${time.slice(0, 5)}`);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/** A scheduled moment in the person's own language and clock, e.g. "7 Dec 2026, 14:30". */
export function scheduleText(iso: string, locale?: string | string[]): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(d);
}

/** What the next publication contains, in one plain sentence. */
export function changeSummary(changes: Pick<ChangesResponse, 'total' | 'changes' | 'never_deployed' | 'impact' | 'already_live_total'>): string {
  const count = deployableChangeCount(changes), seen = changes.already_live_total ?? 0;
  const items = (n: number) => `${n} ${n === 1 ? 'item' : 'items'}`;
  if (changes.never_deployed) return count ? `${items(count)} go into the first publication.` : 'Nothing is ready for the first publication yet.';
  // A record in a list that updates at once is not waiting for visitors to see it, but the pages, search and search engines still have its published version.
  const visible = seen ? `${seen} changed ${seen === 1 ? 'record is' : 'records are'} already visible in lists that update at once. Publishing updates the other pages that show ${seen === 1 ? 'it' : 'them'}, search on the site and what search engines read.` : '';
  if (!count) return visible || 'No saved changes since the last publication.';
  const impact = changes.impact;
  let text = `${items(count)} changed since the last publication.`;
  if (impact && impact.comparison !== 'baseline_unavailable') {
    const pages = Math.max(0, (impact.changed_pages ?? 0) + (impact.added_pages ?? 0) - seen);
    const removed = impact.removed_pages ?? 0;
    const other = Math.max(0, count - pages - removed);
    const parts = [pages && `${pages} ${pages === 1 ? 'page' : 'pages'} changed`, removed && `${removed} ${removed === 1 ? 'page' : 'pages'} removed`,
      other && `${other} other ${other === 1 ? 'change' : 'changes'}`].filter(Boolean);
    if (parts.length) text = `Since the last publication: ${parts.join(', ')}.`;
  }
  return visible ? `${text} ${visible}` : text;
}

/** The comparison and build details behind "Technical details". */
function impactDetails(impact: PublicationImpact, total: number): string[] {
  const lines = [impact.comparison === 'baseline_unavailable'
    ? 'A verified content comparison is not available yet. This list currently uses save dates.'
    : `Pages added or changed: ${impact.changed_pages + impact.added_pages}. Pages to remove: ${impact.removed_pages}. Total changes: ${total}.`];
  if (impact.build_forecast) lines.push(forecastSummary(impact.build_forecast));
  if (impact.metadata_only > 0) lines.push(`Items with updated publication timestamps: ${impact.metadata_only}.`);
  if (impact.reasons.includes('toolchain_changed')) lines.push('The build runtime has changed since the last publication.');
  lines.push('This compares saved content. Unchanged pages may be reused; every publication is a complete site.');
  return lines;
}

interface ScheduleFieldProps {
  label: string;
  value: string | null | undefined;
  disabled: boolean;
  /** What happens at the time, e.g. "Becomes visible". */
  verb: string;
  note?: string;
  onChange: (iso: string | null) => Promise<void> | void;
}

/**
 * A scheduled time: "Not scheduled" with Set a time, or the time in the
 * person's own format with Change and Clear. The date and time inputs appear
 * only while a time is being chosen.
 */
function ScheduleField({ label, value, disabled, verb, note, onChange }: ScheduleFieldProps) {
  const id = useId();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(() => scheduleInputs(value));
  const [problem, setProblem] = useState<string | null>(null);
  const zone = (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone; } catch { return null; } })();

  function open() { setDraft(scheduleInputs(value)); setProblem(null); setEditing(true); }
  async function apply() {
    const iso = scheduleIso(draft.date, draft.time);
    if (!iso) { setProblem('Choose a date and a time.'); return; }
    if (Date.parse(iso) <= Date.now()) { setProblem('Choose a time in the future.'); return; }
    await onChange(iso);
    setEditing(false);
  }

  return (
    <div className="pmenu__schedule" role="group" aria-labelledby={`${id}-label`}>
      <div className="pmenu__label" id={`${id}-label`} style={{ marginTop: 8 }}>{label}</div>
      {editing ? (
        <>
          <div className="pmenu__schedule-inputs">
            <label>
              <span className="pmenu__muted">Date</span>
              <input type="date" className="pmenu__select" value={draft.date} disabled={disabled}
                onChange={(event) => setDraft(current => ({ ...current, date: event.target.value }))} />
            </label>
            <label>
              <span className="pmenu__muted">Time</span>
              <input type="time" step={60} className="pmenu__select" value={draft.time} disabled={disabled}
                onChange={(event) => setDraft(current => ({ ...current, time: event.target.value }))} />
            </label>
          </div>
          {zone && <p className="pmenu__hint">Time zone: {zone.replaceAll('_', ' ')}.</p>}
          {problem && <p role="alert" className="pmenu__hint pmenu__hint--error">{problem}</p>}
          <div className="pmenu__actions">
            <button type="button" className="pmenu__btn pmenu__btn--primary" disabled={disabled} onClick={() => void apply()}>Schedule</button>
            <button type="button" className="pmenu__btn pmenu__btn--ghost" onClick={() => setEditing(false)}>Cancel</button>
          </div>
        </>
      ) : (
        <>
          <p className="pmenu__hint" data-schedule-state={value ? 'scheduled' : 'none'}>
            {value ? `${verb} ${scheduleText(value)}.${note ? ` ${note}` : ''}` : 'Not scheduled.'}
          </p>
          <div className="pmenu__actions">
            <button type="button" className="pmenu__btn pmenu__btn--ghost" disabled={disabled} onClick={open}>{value ? 'Change' : 'Set a time…'}</button>
            {value && <button type="button" className="pmenu__btn pmenu__btn--ghost" disabled={disabled} onClick={() => void onChange(null)}>Clear</button>}
          </div>
        </>
      )}
    </div>
  );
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

/**
 * Saved changes that visitors see only after the next publication: included
 * items and removals. The list is capped; items beyond it are counted too.
 * Records that visitors see already are left out, as nothing waits to show.
 */
export function deployableChangeCount(changes: Pick<ChangesResponse, 'total' | 'changes' | 'already_live_total'>): number {
  const listed = changes.changes.filter(change => change.will_deploy || change.action === 'removed').length;
  return Math.max(0, listed + Math.max(0, changes.total - changes.changes.length) - (changes.already_live_total ?? 0));
}

/** The publish button's label and whether it is the finished, disabled state. */
export function deployButtonState(input: { job: { status: string; phase?: string; pages_cache_retention?: unknown[] } | null; changes: ChangesResponse | null; lastDeployedAt?: string | null; ranHere: boolean }): { label: string; done: boolean } {
  const { job, changes } = input;
  if (job?.status === 'queued') return { label: 'Queued…', done: false };
  if (job?.phase === 'distributing') return { label: 'Distributing…', done: false };
  if (job?.status === 'running') { const phase = customerPhase(job); return { label: phase ? `${phase}…` : 'Building…', done: false }; }
  const neverDeployed = changes ? changes.never_deployed : !input.lastDeployedAt;
  const count = changes && !neverDeployed ? deployableChangeCount(changes) : null;
  // The change list this menu loaded predates a publication that just finished
  // here. Only that one is known to include everything: the list can miss
  // changes (an unverified comparison, a new Core release), so a deploy stays
  // possible otherwise.
  if (job?.status === 'succeeded' && input.ranHere)
    return job.pages_cache_retention?.length ? { label: 'Published · cache warning', done: false } : { label: 'Published ✓', done: true };
  if (neverDeployed) return { label: 'Publish the site', done: false };
  if (count) return { label: `Publish ${count} ${count === 1 ? 'change' : 'changes'}`, done: false };
  if (job?.status === 'failed') return { label: 'Publish again', done: false };
  return { label: changes?.already_live_total ? 'Publish the site' : 'Publish again', done: false };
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
  visibility = null,
  saveText = 'Save',
  hasUnsaved,
  saving = false,
  onSave,
  onDiscard,
  onStatusChange,
  problem,
  docUpdatedAt,
  lastDeployedAt,
  previewUrl,
  liveUrl,
  scheduledPublishAt,
  scheduledUnpublishAt,
  onSchedule,
  onReviewChanges,
  saveInToolbar = false,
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
  const { job, setJob, watch, canPublish } = useDeployProgress(siteId, setDeployErr, undefined, !hasUnsaved && !saving);
  // Publishing and its retries need `publish` (can_publish), as on the site overview.
  const mayPublish = canPublish !== false;
  const retrying = usePublicationRetry(siteId, job, setJob, watch, setDeployErr);
  const retry = canPublish === true ? retrying.kind : null;
  const uploadRetry = retry === 'upload';
  const uploadRecovery = uploadRecoveryText(job);
  const busy = job?.status === 'queued' || job?.status === 'running';
  const ranHere = useRef(false);
  if (busy) ranHere.current = true;

  // Above 1000 px the panel hangs below the trigger; its height is capped to the space under it
  // (--pmenu-top), so long setup notices or warnings scroll inside and the deploy buttons stay on screen.
  useEffect(() => {
    const root = rootRef.current;
    if (!open || !root) return;
    const place = () => root.style.setProperty('--pmenu-top', `${Math.max(0, Math.ceil(root.getBoundingClientRect().bottom + 6))}px`);
    place();
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, [open]);

  // Waits for the site to be published. A record that visitors see already does not, except where a page still shows its earlier version.
  const pending = visibility ? visibility.state === 'waiting' || (visibility.state === 'leaving' && visibility.settled) : isPendingDeploy(pubStatus, docUpdatedAt, lastDeployedAt);
  const alsoWaits = visibility?.state === 'visible' && waitingPlaces(visibility).length > 0;
  const attention = (hasUnsaved && !saveInToolbar) || pending;

  useEffect(() => {
    if (!open) return;
    // A confirmation dialog opened from the menu is not "outside": the menu stays open behind it.
    const inDialog = (target: EventTarget | null) => target instanceof Element && target.closest('dialog') !== null;
    const onDown = (e: MouseEvent) => {
      if (inDialog(e.target)) return;
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !inDialog(e.target)) setOpen(false);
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
    // One request: the changes and the plan rest on the same comparison of the whole site.
    fetch(`/api/sites/${siteId}/changes-since-deploy?plan=1`, { cache: 'no-store', signal: controller.signal })
      .then(async response => {
        const data = await response.json();
        // Best effort: without the plan the menu works as before.
        if (!controller.signal.aborted) setPlan(Array.isArray(data?.plan?.blockers) && Array.isArray(data.plan.notes) ? data.plan as PlanResponse : null);
        if (!response.ok) throw new Error(data.error || 'Content comparison is unavailable.');
        return data;
      })
      .then(data => { if (!controller.signal.aborted) setChanges(data); })
      .catch(error => { if (!controller.signal.aborted) { setChanges(null); setChangesError(error instanceof Error ? error.message : 'Content comparison is unavailable.'); } })
      .finally(() => { if (!controller.signal.aborted) setChangesLoading(false); });
    return () => controller.abort();
  }, [open, siteId, docUpdatedAt, hasUnsaved]);

  // Set on the click itself: a second click while setup is checked or the question is open does nothing.
  const starting = useRef(false);
  async function deploy(control?: HTMLElement) {
    // Behind a running publication the next one may wait; a queued one already includes everything saved.
    if (job?.status === 'queued' || starting.current) return;
    starting.current = true;
    try { await startDeploy(control); } finally { starting.current = false; }
  }
  async function startDeploy(control?: HTMLElement) {
    const setup = await refreshSetup();
    if (!setup?.ready) return;
    setDeployErr(null);
    // The running publication, which this page goes on showing when no new one starts.
    const before = busy ? job : null;
    try {
      const started = await startPublication(siteId, setup, { returnFocus: control, onConfirmed: () => setJob({ status: 'queued', phase: 'starting' }) });
      if ('cancelled' in started) { setJob(before); return; }
      if ('setupRequired' in started) { await refreshSetup(); setJob(before); return; }
      watch(started.jobId);
    } catch (e) {
      setDeployErr(e instanceof Error ? e.message : 'The publication could not start.');
      setJob(before);
    }
  }

  // The plan names what is wrong; setup is shown without reading the content.
  const contentInvalid = plan?.blockers.some(item => item.code === 'content_export_invalid') === true;
  // The plan's blockers include the Publishing setup requirements, which the menu already lists with links
  // above the deploy button. Each requirement is shown once.
  const listedRequirements = new Set(mayPublish ? (publishingSetup?.required ?? []).map(item => item.code) : []);
  const planBlockers = (plan?.blockers ?? []).filter(item => !listedRequirements.has(item.code));
  const deployState = deployButtonState({ job, changes, lastDeployedAt, ranHere: ranHere.current });
  // After a refused retry the one action left is a normal publication.
  const deployLabel = retrying.refusal ? 'Publish again' : deployState.label;
  const notice = busy ? customerVerificationNotice(job, siteId) : null;
  const neverDeployed = changes ? changes.never_deployed : !lastDeployedAt;

  async function handleDiscard() {
    if (!await confirmInPage(dangerConfirmation('Discard your unsaved changes?', 'The editor goes back to the last saved version.', 'Discard changes'))) return;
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
          style={{ background: visibility?.problem ? '#f87171' : hasUnsaved || pending || alsoWaits ? '#f6c177' : '#4ade80' }}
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
                    Unsaved changes
                  </span>
                </div>
                <p className="pmenu__hint">Your edits are kept while you work. Save to make them part of the page.</p>
                <div className="pmenu__actions">
                  <button type="button" className="pmenu__btn pmenu__btn--primary" disabled={saving} onClick={() => void onSave()}>
                    {saving ? 'Saving…' : saveText}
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

          {/* ── Visibility ─────────────────────────────────────────────── */}
          <div className="pmenu__section">
            <div className="pmenu__label">Visibility</div>
            <select
              aria-label="Visibility"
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
            {problem && <p role="alert" className="pmenu__hint pmenu__hint--error">{problem}</p>}
            {visibility && !hasUnsaved && <p className="pmenu__hint pmenu__now" data-visibility-now>{visibilityMessage(visibility, { time: visibleTime })}</p>}
            <p id={statusHintId} className="pmenu__hint">
              {statusOptions.find((option) => option.value === pubStatus)?.description ?? 'Drafts are left out when the site is published.'}
            </p>

            {onSchedule && pubStatus !== 'published' && (
              <ScheduleField label="Show automatically" value={scheduledPublishAt} disabled={saving} verb="Becomes visible, and the site is published,"
                note="Only saved content is shown, so save your changes first." onChange={(iso) => onSchedule('publish_at', iso)} />
            )}
            {onSchedule && pubStatus === 'published' && (
              <ScheduleField label="Hide automatically" value={scheduledUnpublishAt} disabled={saving} verb="Becomes a draft again, and the site is published,"
                onChange={(iso) => onSchedule('unpublish_at', iso)} />
            )}
          </div>

          {/* ── The site ─────────────────────────────────────────────── */}
          <div className="pmenu__section">
            <div className="pmenu__label">Live site</div>
            <p className="pmenu__hint" style={{ marginTop: 0 }}>
              {changes?.never_deployed
                ? 'Never published.'
                : changes?.last_deployed_at
                  ? `Last published ${rel(changes.last_deployed_at)}.`
                  : lastDeployedAt
                    ? `Last published ${rel(lastDeployedAt)}.`
                    : ''}
            </p>
            {publishingSetup?.publication?.production && (
              <p className="pmenu__hint pmenu__hint--warn">
                Publishing changes your live website: {publishingSetup.publication.live_domains.join(', ')}.
              </p>
            )}

            {notice && <VerificationNoticeView notice={notice} className="pmenu__hint" />}
            {!!job?.warnings?.length && (() => { const warnings = customerDeployWarnings(job.warnings); return <details className="pmenu__hint pmenu__validation" open={!!job.pages_cache_retention?.length}>
              <summary>{job.pages_cache_retention?.length ? job.status === 'succeeded' ? 'Published with a cache warning' : 'Cache retention observed' : 'Publication notes'}</summary>
              {warnings.notes.map((note, index) => <p key={index}>{note}</p>)}
              {warnings.technical.length > 0 && <details className="pmenu__tech"><summary>Technical details</summary>{warnings.technical.map((line, index) => <p key={index}>{line}</p>)}</details>}
            </details>; })()}
            <PublicationLinkWarnings siteId={siteId} warnings={job?.link_warnings} total={job?.link_warnings_total} />
            <PublicationReceiptView siteId={siteId} className="pmenu__hint" receipt={job?.publication_receipt} />
            {job?.seo_report && <details className="pmenu__hint pmenu__validation">
              <summary>Publication checks: {job.seo_report.error_count} errors · {job.seo_report.warning_count} editorial warnings</summary>
              <p>{job.seo_report.checked_pages} built pages checked. Editorial warnings need review; no content was rewritten.</p>
              {[...job.seo_report.errors, ...job.seo_report.warnings].map((issue, index) => <div key={index}>
                <p><strong>{issue.message}</strong><br />{issue.url}<br />{issue.source.file}:{issue.source.line}{issue.source.block_id ? ` · block ${issue.source.block_id}` : ''}{issue.source.field ? ` · ${issue.source.field}` : ''}<br />{issue.remediation}</p>
              </div>)}
            </details>}
            {job?.render_report && <p role="status" className="pmenu__hint">{job.render_report.rendered} pages rebuilt · {job.render_report.reused} reused</p>}
            {job?.render_report?.cache && cacheSummary(job.render_report.cache) && <details className="pmenu__hint pmenu__tech" data-render-cache><summary>Technical details</summary><p>{cacheSummary(job.render_report.cache)}</p></details>}
            {busy && customerQueueNotice(job) && <p className="pmenu__hint" role="status">{customerQueueNotice(job)} There is no need to publish again.</p>}
            {job?.build_progress && !job.build_progress.queue && <p className="pmenu__hint" role="status">{job.build_progress.step.replaceAll('_', ' ')} — {(job.build_progress.media_continuations ?? 0) > 0 ? `part ${job.build_progress.media_continuations! + 1}${job.build_progress.retries ? `, ${job.build_progress.retries} retried` : ''}` : `attempt ${job.build_progress.attempt}`}{job.build_progress.total > 0 ? ` · ${job.build_progress.completed}/${job.build_progress.total} files` : ''}</p>}
            {job?.phase === 'distributing' && <p className="pmenu__hint" role="status">Distributing… Your site is being made publicly available. The link will appear automatically when ready.</p>}
            {changesLoading && <p className="pmenu__hint">Checking what changed…</p>}
            {changesError && <p role="alert" className="pmenu__hint pmenu__hint--error">{changesError}</p>}
            {!busy && !changesLoading && changes && changes.total === 0 && !changes.never_deployed && !changes.impact && (
              <p className="pmenu__hint">The live site is up to date with your saved content.</p>
            )}
            {!changesLoading && changes?.impact && (
              <div className="pmenu__hint" role="status">
                <p className="pmenu__summary">{changeSummary(changes)}</p>
                <details className="pmenu__tech" data-impact-details>
                  <summary>Technical details</summary>
                  {impactDetails(changes.impact, changes.total).map((line, index) => <p key={index}>{line}</p>)}
                </details>
              </div>
            )}
            {hasUnsaved && (
              <p className="pmenu__hint pmenu__hint--warn">
                Unsaved changes are not published with the site. Save them first.
              </p>
            )}

            {!busy && previewUrl && (!liveUrl || pending) && (pubStatus === 'published' || pubStatus === 'unlisted') && (
              <p className="pmenu__hint">
                {neverDeployed ? 'No live URL yet: publish the site first. Preview is available above.'
                  : pending ? 'Your latest saved changes to this page are not on the live site yet. Visitors see them when the site is published; Preview shows them now.'
                  : 'No live link is available for this page yet. Preview is available above.'}
              </p>
            )}
            {liveUrl && !pending && !busy && (
              (pubStatus === 'published' || pubStatus === 'unlisted') ? (
                <div className="pmenu__actions" style={{ marginTop: '0.35rem' }}>
                  <a
                    className="pmenu__btn pmenu__btn--ghost pmenu__linkbtn"
                    href={liveUrl}
                    target="_blank"
                    rel="noreferrer"
                    title="The page as visitors see it now"
                  >
                    Live URL ↗
                  </a>
                </div>
              ) : (
                <p className="pmenu__hint">No live URL: visitors do not see this page.</p>
              )
            )}
            {plan && (planBlockers.length > 0 || plan.notes.length > 0 || plan.estimate) && (
              <div className="pmenu__plan" aria-label="Before you publish">
                {planBlockers.map(item => <p key={item.code} className="pmenu__hint pmenu__hint--error">{item.message}</p>)}
                {plan.notes.map(item => { const note = customerPlanNote(item); return (
                  <p key={item.code} className="pmenu__hint">{note.text}{note.technical && <span className="pmenu__technical">Technical details: {note.technical}</span>}</p>
                ); })}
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
            {!mayPublish && <p className="pmenu__hint">{NO_PUBLISH_TEXT}</p>}
            {mayPublish && <div className="pmenu__setup"><PublishingRequirements setup={publishingSetup} error={setupError} retry={() => { void refreshSetup(); }} /></div>}
            {mayPublish && <div className="pmenu__actions">
              <button
                type="button"
                className="pmenu__btn pmenu__btn--primary"
                disabled={busy || deployState.done || publishingSetup?.ready !== true || contentInvalid}
                title={deployState.done ? 'The live site has your saved content' : undefined}
                onClick={(event) => void deploy(event.currentTarget)}
              >
                {!busy && publishingSetup?.ready !== true ? (publishingSetup ? 'Publishing setup required' : 'Checking setup…') : deployLabel}
              </button>
              <PublishNext job={job} ready={publishingSetup?.ready === true && !contentInvalid} className="pmenu__btn pmenu__btn--ghost" onPublish={control => void deploy(control)} />
              {retry && (
                <button type="button" className="pmenu__btn pmenu__btn--ghost" onClick={() => void retrying.retry(retry)} title={RETRY_TITLE[retry]}>
                  {RETRY_LABEL[retry]}
                </button>
              )}
            </div>}
            {busy && uploadRecovery && <p className="pmenu__hint" role="status">{uploadRecovery}</p>}
            {retrying.refusal ? (
              <div className="pmenu__error" role="alert"><p className="pmenu__hint pmenu__hint--error">{retrying.refusal}</p></div>
            ) : deployErr && (retry || (mayPublish && uploadMismatch(job))) ? (
              <div className="pmenu__error" role="alert">
                <p className="pmenu__hint pmenu__hint--error">{retry === 'upload' ? UPLOAD_RETRY_TEXT : retry === 'verification' ? VERIFICATION_RETRY_TEXT : UPLOAD_MISMATCH_TEXT}</p>
                {uploadRetry && uploadedPartsText(job) && <p className="pmenu__hint">{uploadedPartsText(job)}</p>}
                <details className="pmenu__hint"><summary>Technical details</summary><p>{deployErr}</p></details>
              </div>
            ) : deployErr && <div className="pmenu__error"><DeployErrorView error={customerDeployError(job, deployErr, siteId)} className="pmenu__hint pmenu__hint--error" /></div>}
            {!changesLoading && changes && changes.total > 0 && (
              <details className="pmenu__change-details">
                <summary>
                  {changes.never_deployed ? 'Content for the first publication' : 'Changes since the last publication'} ({changes.total})
                </summary>
                <div className="pmenu__change-list">
                  <p className="pmenu__hint">
                    {changes.impact?.comparison === 'verified_snapshot' ? 'What changed since the last publication. Drafts and edits that were undone are left out.' : changes.never_deployed
                      ? 'Saved content before the first publication.'
                      : 'Saved content changed since the last publication.'}
                    {' '}Each item appears once, even after multiple edits. The whole site is published.
                  </p>
                  <ul className="pmenu__changes">
                    {changes.changes.map((c) => (
                      <li key={`${c.kind}:${c.id}`}>
                        <span className="pmenu__kind">{KIND_LABEL[c.kind] ?? c.kind}</span>
                        <span className="pmenu__title">{c.title}</span>
                        <span className={c.will_deploy ? 'pmenu__included' : 'pmenu__skip'}>
                          {c.already_live ? c.action === 'removed' ? 'Already hidden. Other pages and search are updated' : 'Visible now. Other pages and search are updated' : c.action === 'removed' ? 'Leaves the site when it is published' : c.will_deploy ? 'Shows when the site is published' : `Left out: ${statusLabel(c.status ?? 'draft').toLowerCase()}`}
                        </span>
                        {c.kind === 'configuration' && c.action === 'changed' && (
                          <span className="pmenu__detail">
                            {c.details_unavailable ? 'Changed since the last publication, which did not record which settings.'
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
        .pmenu__summary { margin: 0; color: #e4e4e7; }
        .pmenu__now { color: #e4e4e7; }
        .pmenu__tech { margin-top: 4px; overflow-wrap: anywhere; }
        .pmenu__tech summary { cursor: pointer; font-size: 0.8rem; }
        .pmenu__tech p { margin: 0.3rem 0 0; font-size: 0.8rem; }
        .pmenu__schedule-inputs { display: grid; grid-template-columns: minmax(0, 1.4fr) minmax(0, 1fr); gap: 6px; }
        .pmenu__schedule-inputs label { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
        .pmenu__technical { display: block; margin-top: 2px; font-size: 0.75rem; overflow-wrap: anywhere; }
        .pmenu__detail { grid-column: 2; font-size: 0.75rem; color: #a1a1aa; overflow-wrap: anywhere; }
        .pmenu__by { display: block; margin-top: 2px; }
        @media (min-width: 1001px) {
          .pmenu__panel { display: flex; flex-direction: column; max-height: calc(100dvh - var(--pmenu-top, 64px) - 12px); overflow: hidden; }
          .pmenu__body { flex: 1 1 auto; min-height: 0; overflow-y: auto; overscroll-behavior: contain; }
          .pmenu__deploy-footer { flex-shrink: 0; }
          /* Long setup notices and errors in the footer scroll on their own, above the deploy buttons. */
          .pmenu__setup, .pmenu__error { max-height: 30dvh; overflow-y: auto; overscroll-behavior: contain; }
        }
        @media (max-width: 1000px) {
          .pmenu__trigger { min-height: 44px; white-space: nowrap; }
          .pmenu__panel { position: fixed; top: max(12px, env(safe-area-inset-top)); right: 12px; bottom: max(12px, env(safe-area-inset-bottom)); width: min(360px, calc(100vw - 24px)); max-height: calc(100dvh - 24px); display: flex; flex-direction: column; overflow: hidden; }
          .pmenu__body { flex: 1; min-height: 0; overflow-y: auto; overscroll-behavior: contain; }
          .pmenu__deploy-footer { flex-shrink: 0; background: #1f1f23; border-radius: 0 0 10px 10px; }
          /* A long setup notice scrolls on its own, so it cannot squeeze the body away on short (landscape) screens. */
          .pmenu__setup, .pmenu__error { max-height: 30dvh; overflow-y: auto; overscroll-behavior: contain; }
          .pmenu__deploy-footer .pmenu__actions { flex-wrap: nowrap; margin-top: 0; }
          .pmenu__deploy-footer .pmenu__btn { flex: 1; }
          .pmenu__mobile-header { flex-shrink: 0; display: flex; align-items: center; justify-content: space-between; gap: 8px; position: sticky; top: 0; padding: 4px 12px; background: #1f1f23; border-bottom: 1px solid #34343a; z-index: 1; }
          .pmenu__mobile-header button { min-height: 44px; padding: 6px 12px; color: #fafafa; background: #26262b; border: 1px solid #34343a; border-radius: 6px; cursor: pointer; }
          .pmenu__actions, .pmenu__row, .pmenu__state { flex-wrap: wrap; }
          .pmenu__btn, .pmenu__select { min-height: 44px; }
          .pmenu__select { font-size: 16px; min-width: 0; max-width: 100%; }
        }
        /* Phones (P036): the sheet takes the full height of the screen, edge to
           edge in portrait and as a side sheet in landscape. */
        @media (max-width: 599px), (max-width: 1000px) and (max-height: 500px) {
          .pmenu__panel { top: 0; right: 0; bottom: 0; max-height: none; border-width: 0 0 0 1px; border-radius: 0; padding: 0 0 env(safe-area-inset-bottom); }
          .pmenu__mobile-header { padding-top: max(4px, env(safe-area-inset-top)); }
          .pmenu__deploy-footer { border-radius: 0; }
        }
        @media (max-width: 599px) {
          .pmenu__panel { left: 0; width: auto; border-width: 0; }
        }
        @media (max-width: 1000px) and (min-width: 600px) and (max-height: 500px) {
          .pmenu__panel { width: min(420px, 100vw); }
        }
        /* A short (landscape) screen scrolls the whole sheet as one, so a setup
           notice or the change list cannot squeeze Status and the live site
           away; the Deploy button stays pinned to the bottom while it scrolls. */
        @media (max-width: 1000px) and (max-height: 500px) {
          .pmenu__panel { overflow-y: auto; overscroll-behavior: contain; }
          .pmenu__mobile-header, .pmenu__body, .pmenu__setup, .pmenu__error, .pmenu__change-details { flex-shrink: 0; }
          .pmenu__body { flex: none; overflow: visible; }
          .pmenu__deploy-footer { display: contents; }
          .pmenu__setup, .pmenu__error { max-height: none; overflow: visible; padding-inline: 0.9rem; }
          .pmenu__deploy-footer .pmenu__actions { position: sticky; bottom: 0; z-index: 1; flex-shrink: 0; margin: 0; padding: 0.5rem 0.9rem; background: #1f1f23; border-top: 1px solid #34343a; }
          .pmenu__change-details { margin: 0 0.9rem 0.5rem; }
        }
      `}</style>
    </div>
  );
}
