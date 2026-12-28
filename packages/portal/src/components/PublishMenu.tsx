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
import { visibilityMessage, visibleTime, waitingPlaces, type Visibility } from '../lib/visibility';
import { isPendingDeploy } from './EditorStatus';
import { useDeployProgress } from './useDeployProgress';
import type { PublicationImpact } from '../lib/publishing/impact';
import { cacheSummary, forecastSummary } from '../lib/publishing/cache-summary';
import { startPublication } from './startPublication';
import PublishNext from './PublishNext';
import { customerDeployError, customerDeployWarnings, customerPhase, customerPlanNote, customerQueueNotice, customerVerificationNotice } from '../lib/publishing/customer-messages';
import { DeployErrorView, VerificationNoticeView } from './DeployErrorView';
import { noPublishText, retryLabel, retryTitle, uploadMismatch, uploadMismatchText, uploadRecoveryText, uploadRetryText, uploadedPartsText, usePublicationRetry, verificationRetryText } from './publicationRetry';
import { englishContent, useContentLanguage, useContentT, type ContentKey, type ContentT } from './content-i18n';
import { dateLocale, timeAgo } from './publish-words';
import { PublicationLinkWarnings } from './PublicationLinkWarnings';
import { PublicationReceiptView } from './PublicationReceiptView';
import { dangerConfirmation, confirmInPage } from '../lib/confirm-dialog';
import { englishPublishing, type PublishingT } from '../lib/publishing/publishing-words';
import { usePublishWords } from './publish-words';

export interface StatusOption {
  value: string;
  label: string;
  description?: string;
}

/** The status words (lib/visibility.ts STATUS_LABEL) in the person's language. */
const STATUS_KEY = { draft: 'content.publish.status.draft', review: 'content.publish.status.review', unlisted: 'content.publish.status.unlisted', published: 'content.publish.status.published' } as const;
export function statusWord(status: string, t: ContentT = englishContent): string {
  return status in STATUS_KEY ? t(STATUS_KEY[status as keyof typeof STATUS_KEY]) : status;
}

/** Pages support the full status ladder. The stored values stay as they are; people read "Visible" for `published`. */
export function pageStatusOptions(t: ContentT = englishContent): StatusOption[] {
  return [
    { value: 'draft', label: statusWord('draft', t), description: t('content.publish.status.draft_text') },
    { value: 'review', label: statusWord('review', t), description: t('content.publish.status.review_text') },
    { value: 'unlisted', label: statusWord('unlisted', t), description: t('content.publish.status.unlisted_text') },
    { value: 'published', label: statusWord('published', t), description: t('content.publish.status.published_text') },
  ];
}
/** English, for callers without a translator; the menu shows these choices in the person's language either way. */
export const PAGE_STATUS_OPTIONS: StatusOption[] = pageStatusOptions();

/** The same choices for a record without a page of its own, which has no preview or address. */
export function recordStatusOptions(live: boolean, t: ContentT = englishContent): StatusOption[] {
  const leaves = ` ${t(live ? 'content.publish.status.record_leaves_live' : 'content.publish.status.record_leaves')}`;
  return [
    { value: 'draft', label: statusWord('draft', t), description: `${t('content.publish.status.record_draft_text')}${leaves}` },
    { value: 'review', label: statusWord('review', t), description: `${t('content.publish.status.review_text')}${leaves}` },
    { value: 'unlisted', label: statusWord('unlisted', t), description: `${t('content.publish.status.record_unlisted_text')}${leaves}` },
    { value: 'published', label: statusWord('published', t), description: t(live ? 'content.publish.status.record_published_live_text' : 'content.publish.status.record_published_text') },
  ];
}

/** Partials are just a draft or visible. */
export function simpleStatusOptions(t: ContentT = englishContent): StatusOption[] {
  return [
    { value: 'draft', label: statusWord('draft', t), description: t('content.publish.status.draft_text') },
    { value: 'published', label: statusWord('published', t), description: t('content.publish.status.published_text') },
  ];
}
export const SIMPLE_STATUS_OPTIONS: StatusOption[] = simpleStatusOptions();

/**
 * The choices an editor handed over in English (the constants above, or
 * recordStatusOptions() without a translator), in the person's language.
 * Choices with other words are shown as given.
 */
export function localizedStatusOptions(options: StatusOption[], t: ContentT): StatusOption[] {
  const english = [...pageStatusOptions(), ...recordStatusOptions(true), ...recordStatusOptions(false)];
  const translated = [...pageStatusOptions(t), ...recordStatusOptions(true, t), ...recordStatusOptions(false, t)];
  return options.map(option => {
    const index = english.findIndex(entry => entry.value === option.value && entry.label === option.label && entry.description === option.description);
    return index < 0 ? option : translated[index]!;
  });
}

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
export function changeSummary(changes: Pick<ChangesResponse, 'total' | 'changes' | 'never_deployed' | 'impact' | 'already_live_total'>, t: ContentT = englishContent): string {
  const count = deployableChangeCount(changes), seen = changes.already_live_total ?? 0;
  if (changes.never_deployed) return count ? t('content.publish.summary.first', { count }) : t('content.publish.summary.first_nothing');
  // A record in a list that updates at once is not waiting for visitors to see it, but the pages, search and search engines still have its published version.
  const visible = seen ? t('content.publish.summary.visible', { count: seen }) : '';
  if (!count) return visible || t('content.publish.summary.none');
  const impact = changes.impact;
  let text = t('content.publish.summary.changed', { count });
  if (impact && impact.comparison !== 'baseline_unavailable') {
    const pages = Math.max(0, (impact.changed_pages ?? 0) + (impact.added_pages ?? 0) - seen);
    const removed = impact.removed_pages ?? 0;
    const other = Math.max(0, count - pages - removed);
    const parts = [pages && t('content.publish.summary.pages_changed', { count: pages }), removed && t('content.publish.summary.pages_removed', { count: removed }),
      other && t('content.publish.summary.other_changes', { count: other })].filter(Boolean);
    if (parts.length) text = t('content.publish.summary.since', { parts: parts.join(', ') });
  }
  return visible ? `${text} ${visible}` : text;
}

/** The comparison and build details behind "Technical details". */
function impactDetails(impact: PublicationImpact, total: number, t: ContentT, core: PublishingT = englishPublishing): string[] {
  const lines = [impact.comparison === 'baseline_unavailable'
    ? t('content.publish.impact.unavailable')
    : t('content.publish.impact.counts', { changed: impact.changed_pages + impact.added_pages, removed: impact.removed_pages, total })];
  if (impact.build_forecast) lines.push(forecastSummary(impact.build_forecast, core));
  if (impact.metadata_only > 0) lines.push(t('content.publish.impact.metadata_only', { n: impact.metadata_only }));
  if (impact.reasons.includes('toolchain_changed')) lines.push(t('content.publish.impact.toolchain'));
  lines.push(t('content.publish.impact.note'));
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
  const t = useContentT(), language = useContentLanguage();
  const id = useId();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(() => scheduleInputs(value));
  const [problem, setProblem] = useState<string | null>(null);
  const zone = (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone; } catch { return null; } })();

  function open() { setDraft(scheduleInputs(value)); setProblem(null); setEditing(true); }
  async function apply() {
    const iso = scheduleIso(draft.date, draft.time);
    if (!iso) { setProblem(t('content.publish.schedule.choose')); return; }
    if (Date.parse(iso) <= Date.now()) { setProblem(t('content.publish.schedule.future')); return; }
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
              <span className="pmenu__muted">{t('content.publish.schedule.date')}</span>
              <input type="date" className="pmenu__select" value={draft.date} disabled={disabled}
                onChange={(event) => setDraft(current => ({ ...current, date: event.target.value }))} />
            </label>
            <label>
              <span className="pmenu__muted">{t('content.publish.schedule.time')}</span>
              <input type="time" step={60} className="pmenu__select" value={draft.time} disabled={disabled}
                onChange={(event) => setDraft(current => ({ ...current, time: event.target.value }))} />
            </label>
          </div>
          {zone && <p className="pmenu__hint">{t('content.publish.schedule.time_zone', { zone: zone.replaceAll('_', ' ') })}</p>}
          {problem && <p role="alert" className="pmenu__hint pmenu__hint--error">{problem}</p>}
          <div className="pmenu__actions">
            <button type="button" className="pmenu__btn pmenu__btn--primary" disabled={disabled} onClick={() => void apply()}>{t('content.publish.schedule.apply')}</button>
            <button type="button" className="pmenu__btn pmenu__btn--ghost" onClick={() => setEditing(false)}>{t('content.common.cancel')}</button>
          </div>
        </>
      ) : (
        <>
          <p className="pmenu__hint" data-schedule-state={value ? 'scheduled' : 'none'}>
            {value ? `${verb} ${scheduleText(value, dateLocale(language))}.${note ? ` ${note}` : ''}` : t('content.publish.schedule.none')}
          </p>
          <div className="pmenu__actions">
            <button type="button" className="pmenu__btn pmenu__btn--ghost" disabled={disabled} onClick={open}>{value ? t('content.publish.schedule.change') : t('content.publish.schedule.set')}</button>
            {value && <button type="button" className="pmenu__btn pmenu__btn--ghost" disabled={disabled} onClick={() => void onChange(null)}>{t('content.publish.schedule.clear')}</button>}
          </div>
        </>
      )}
    </div>
  );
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
export function deployButtonState(input: { job: { status: string; phase?: string; pages_cache_retention?: unknown[] } | null; changes: ChangesResponse | null; lastDeployedAt?: string | null; ranHere: boolean }, t: ContentT = englishContent, core: PublishingT = englishPublishing): { label: string; done: boolean } {
  const { job, changes } = input;
  if (job?.status === 'queued') return { label: t('content.publish.button.queued'), done: false };
  if (job?.phase === 'distributing') return { label: t('content.publish.button.distributing'), done: false };
  if (job?.status === 'running') { const phase = customerPhase(job, core); return { label: phase ? `${phase}…` : t('content.publish.button.building'), done: false }; }
  const neverDeployed = changes ? changes.never_deployed : !input.lastDeployedAt;
  const count = changes && !neverDeployed ? deployableChangeCount(changes) : null;
  // The change list this menu loaded predates a publication that just finished
  // here. Only that one is known to include everything: the list can miss
  // changes (an unverified comparison, a new Core release), so a deploy stays
  // possible otherwise.
  if (job?.status === 'succeeded' && input.ranHere)
    return job.pages_cache_retention?.length ? { label: t('content.publish.button.published_cache_warning'), done: false } : { label: t('content.publish.button.published'), done: true };
  if (neverDeployed) return { label: t('content.publish.button.publish_site'), done: false };
  if (count) return { label: t('content.publish.button.publish_changes', { count }), done: false };
  if (job?.status === 'failed') return { label: t('content.publish.button.publish_again'), done: false };
  return { label: changes?.already_live_total ? t('content.publish.button.publish_site') : t('content.publish.button.publish_again'), done: false };
}

const KIND_LABEL: Record<string, ContentKey> = {
  page: 'content.publish.kind.page',
  partial: 'content.publish.kind.partial',
  template: 'content.publish.kind.template',
  configuration: 'content.publish.kind.configuration',
  media: 'content.publish.kind.media',
  menu: 'content.publish.kind.menu',
  form: 'content.publish.kind.form',
  redirect: 'content.publish.kind.redirect',
};

export default function PublishMenu({
  siteId,
  pubStatus,
  statusOptions: givenStatusOptions,
  visibility = null,
  saveText,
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
  const t = useContentT(), language = useContentLanguage(), { core, visibility: visibilityT, locale } = usePublishWords();
  const rel = (iso: string) => timeAgo(iso, t, language);
  const statusOptions = localizedStatusOptions(givenStatusOptions, t);
  const statusHintId = useId();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  const [changes, setChanges] = useState<ChangesResponse | null>(null);
  const [changesLoading, setChangesLoading] = useState(false);
  const [changesError, setChangesError] = useState<string | null>(null);
  const [plan, setPlan] = useState<PlanResponse | null>(null);

  const [deployErr, setDeployErr] = useState<string | null>(null);
  const { setup: publishingSetup, error: setupError, refresh: refreshSetup } = usePublishingReadiness(siteId, open, core('core.publish.setup_check_failed'));
  const { job, setJob, watch, canPublish } = useDeployProgress(siteId, setDeployErr, undefined, !hasUnsaved && !saving, core('core.publish.deploy_failed'));
  // Publishing and its retries need `publish` (can_publish), as on the site overview.
  const mayPublish = canPublish !== false;
  const retrying = usePublicationRetry(siteId, job, setJob, watch, setDeployErr);
  const retry = canPublish === true ? retrying.kind : null;
  const uploadRetry = retry === 'upload';
  const uploadRecovery = uploadRecoveryText(job, t);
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
        if (!response.ok) throw new Error(data.error || t('content.publish.comparison_unavailable'));
        return data;
      })
      .then(data => { if (!controller.signal.aborted) setChanges(data); })
      .catch(error => { if (!controller.signal.aborted) { setChanges(null); setChangesError(error instanceof Error ? error.message : t('content.publish.comparison_unavailable')); } })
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
      const started = await startPublication(siteId, setup, { returnFocus: control, t: core, onConfirmed: () => setJob({ status: 'queued', phase: 'starting' }) });
      if ('cancelled' in started) { setJob(before); return; }
      if ('setupRequired' in started) { await refreshSetup(); setJob(before); return; }
      watch(started.jobId);
    } catch (e) {
      setDeployErr(e instanceof Error ? e.message : t('content.publish.start_failed'));
      setJob(before);
    }
  }

  // The plan names what is wrong; setup is shown without reading the content.
  const contentInvalid = plan?.blockers.some(item => item.code === 'content_export_invalid') === true;
  // The plan's blockers include the Publishing setup requirements, which the menu already lists with links
  // above the deploy button. Each requirement is shown once.
  const listedRequirements = new Set(mayPublish ? (publishingSetup?.required ?? []).map(item => item.code) : []);
  const planBlockers = (plan?.blockers ?? []).filter(item => !listedRequirements.has(item.code));
  const deployState = deployButtonState({ job, changes, lastDeployedAt, ranHere: ranHere.current }, t, core);
  // After a refused retry the one action left is a normal publication.
  const deployLabel = retrying.refusal ? t('content.publish.button.publish_again') : deployState.label;
  const notice = busy ? customerVerificationNotice(job, siteId, core) : null;
  const neverDeployed = changes ? changes.never_deployed : !lastDeployedAt;

  async function handleDiscard() {
    if (!await confirmInPage(dangerConfirmation(t('content.publish.discard.title'), t('content.publish.discard.body'), t('content.publish.discard.confirm')))) return;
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
        {t('content.common.publish')}
        <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
          <path d="M2 3.5 L5 6.5 L8 3.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>

      {open && (
        <div className="pmenu__panel" role="menu">
          <div className="pmenu__mobile-header">
            <strong>{t('content.publish.menu.title')}</strong>
            <button type="button" aria-label={t('content.publish.menu.close')} onClick={() => setOpen(false)}>{t('content.common.close')}</button>
          </div>
          <div className="pmenu__body">
          {/* ── Changes / deliberate save ─────────────────────────── */}
          <div className="pmenu__section">
            <div className="pmenu__label">{t('content.publish.menu.changes')}</div>
            {hasUnsaved ? (
              <>
                <div className="pmenu__row">
                  <span className="pmenu__state">
                    <span className="pmenu__dot" style={{ background: '#f6c177' }} />
                    {t('content.common.unsaved_changes')}
                  </span>
                </div>
                <p className="pmenu__hint">{t('content.publish.menu.unsaved_hint')}</p>
                <div className="pmenu__actions">
                  <button type="button" className="pmenu__btn pmenu__btn--primary" disabled={saving} onClick={() => void onSave()}>
                    {saving ? t('content.common.saving') : saveText ?? t('content.common.save')}
                  </button>
                  {onReviewChanges && (
                    <button type="button" className="pmenu__btn pmenu__btn--ghost" onClick={() => { setOpen(false); onReviewChanges(); }}>
                      {t('content.publish.review.title')}
                    </button>
                  )}
                  <button type="button" className="pmenu__btn pmenu__btn--ghost" disabled={saving} onClick={() => void handleDiscard()}>
                    {t('content.publish.menu.discard')}
                  </button>
                </div>
              </>
            ) : (
              <div className="pmenu__row">
                <span className="pmenu__state">
                  <span className="pmenu__dot" style={{ background: '#4ade80' }} />
                  {t('content.publish.menu.all_saved')}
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
                    {t('content.publish.menu.preview')}
                  </a>
                </div>
                <p className="pmenu__hint">
                  {t('content.publish.menu.preview_hint')}
                </p>
              </>
            )}
          </div>

          {/* ── Visibility ─────────────────────────────────────────────── */}
          <div className="pmenu__section">
            <div className="pmenu__label">{t('content.publish.menu.visibility')}</div>
            <select
              aria-label={t('content.publish.menu.visibility')}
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
            {visibility && !hasUnsaved && <p className="pmenu__hint pmenu__now" data-visibility-now>{visibilityMessage(visibility, { time: iso => visibleTime(iso, locale), t: visibilityT })}</p>}
            <p id={statusHintId} className="pmenu__hint">
              {statusOptions.find((option) => option.value === pubStatus)?.description ?? t('content.publish.menu.drafts_left_out')}
            </p>

            {onSchedule && pubStatus !== 'published' && (
              <ScheduleField label={t('content.publish.schedule.show_label')} value={scheduledPublishAt} disabled={saving} verb={t('content.publish.schedule.show_verb')}
                note={t('content.publish.schedule.show_note')} onChange={(iso) => onSchedule('publish_at', iso)} />
            )}
            {onSchedule && pubStatus === 'published' && (
              <ScheduleField label={t('content.publish.schedule.hide_label')} value={scheduledUnpublishAt} disabled={saving} verb={t('content.publish.schedule.hide_verb')}
                onChange={(iso) => onSchedule('unpublish_at', iso)} />
            )}
          </div>

          {/* ── The site ─────────────────────────────────────────────── */}
          <div className="pmenu__section">
            <div className="pmenu__label">{t('content.publish.menu.live_site')}</div>
            <p className="pmenu__hint" style={{ marginTop: 0 }}>
              {changes?.never_deployed
                ? t('content.publish.menu.never_published')
                : changes?.last_deployed_at
                  ? t('content.publish.menu.last_published', { time: rel(changes.last_deployed_at) })
                  : lastDeployedAt
                    ? t('content.publish.menu.last_published', { time: rel(lastDeployedAt) })
                    : ''}
            </p>
            {publishingSetup?.publication?.production && (
              <p className="pmenu__hint pmenu__hint--warn">
                {t('content.publish.menu.changes_live', { domains: publishingSetup.publication.live_domains.join(', ') })}
              </p>
            )}

            {notice && <VerificationNoticeView notice={notice} className="pmenu__hint" />}
            {!!job?.warnings?.length && (() => { const warnings = customerDeployWarnings(job.warnings, core); return <details className="pmenu__hint pmenu__validation" open={!!job.pages_cache_retention?.length}>
              <summary>{job.pages_cache_retention?.length ? job.status === 'succeeded' ? t('content.publish.menu.cache_warning') : t('content.publish.menu.cache_retention') : t('content.publish.menu.notes')}</summary>
              {warnings.notes.map((note, index) => <p key={index}>{note}</p>)}
              {warnings.technical.length > 0 && <details className="pmenu__tech"><summary>{t('content.publish.technical_details')}</summary>{warnings.technical.map((line, index) => <p key={index}>{line}</p>)}</details>}
            </details>; })()}
            <PublicationLinkWarnings siteId={siteId} warnings={job?.link_warnings} total={job?.link_warnings_total} />
            <PublicationReceiptView siteId={siteId} className="pmenu__hint" receipt={job?.publication_receipt} />
            {job?.seo_report && <details className="pmenu__hint pmenu__validation">
              <summary>{t('content.publish.menu.checks_summary', { errors: job.seo_report.error_count, warnings: job.seo_report.warning_count })}</summary>
              <p>{t('content.publish.menu.checks_text', { n: job.seo_report.checked_pages })}</p>
              {[...job.seo_report.errors, ...job.seo_report.warnings].map((issue, index) => <div key={index}>
                <p><strong>{issue.message}</strong><br />{issue.url}<br />{issue.source.file}:{issue.source.line}{issue.source.block_id ? ` · ${t('content.publish.links.block_id', { id: issue.source.block_id })}` : ''}{issue.source.field ? ` · ${issue.source.field}` : ''}<br />{issue.remediation}</p>
              </div>)}
            </details>}
            {job?.render_report && <p role="status" className="pmenu__hint">{t('content.publish.menu.rebuilt', { rendered: job.render_report.rendered, reused: job.render_report.reused })}</p>}
            {job?.render_report?.cache && cacheSummary(job.render_report.cache, core) && <details className="pmenu__hint pmenu__tech" data-render-cache><summary>{t('content.publish.technical_details')}</summary><p>{cacheSummary(job.render_report.cache, core)}</p></details>}
            {busy && customerQueueNotice(job, core) && <p className="pmenu__hint" role="status">{customerQueueNotice(job, core)} {t('content.publish.menu.no_need_again')}</p>}
            {job?.build_progress && !job.build_progress.queue && <p className="pmenu__hint" role="status">{job.build_progress.step.replaceAll('_', ' ')} — {(job.build_progress.media_continuations ?? 0) > 0 ? `${t('content.publish.menu.progress_part', { n: job.build_progress.media_continuations! + 1 })}${job.build_progress.retries ? `, ${t('content.publish.menu.progress_retried', { n: job.build_progress.retries })}` : ''}` : t('content.publish.menu.progress_attempt', { n: job.build_progress.attempt })}{job.build_progress.total > 0 ? ` · ${t('content.publish.menu.progress_files', { done: job.build_progress.completed, total: job.build_progress.total })}` : ''}</p>}
            {job?.phase === 'distributing' && <p className="pmenu__hint" role="status">{t('content.publish.menu.distributing')}</p>}
            {changesLoading && <p className="pmenu__hint">{t('content.publish.menu.checking_changes')}</p>}
            {changesError && <p role="alert" className="pmenu__hint pmenu__hint--error">{changesError}</p>}
            {!busy && !changesLoading && changes && changes.total === 0 && !changes.never_deployed && !changes.impact && (
              <p className="pmenu__hint">{t('content.publish.menu.up_to_date')}</p>
            )}
            {!changesLoading && changes?.impact && (
              <div className="pmenu__hint" role="status">
                <p className="pmenu__summary">{changeSummary(changes, t)}</p>
                <details className="pmenu__tech" data-impact-details>
                  <summary>{t('content.publish.technical_details')}</summary>
                  {impactDetails(changes.impact, changes.total, t, core).map((line, index) => <p key={index}>{line}</p>)}
                </details>
              </div>
            )}
            {hasUnsaved && (
              <p className="pmenu__hint pmenu__hint--warn">
                {t('content.publish.menu.unsaved_not_published')}
              </p>
            )}

            {!busy && previewUrl && (!liveUrl || pending) && (pubStatus === 'published' || pubStatus === 'unlisted') && (
              <p className="pmenu__hint">
                {neverDeployed ? t('content.publish.menu.no_live_url_yet')
                  : pending ? t('content.publish.menu.pending_changes')
                  : t('content.publish.menu.no_live_link')}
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
                    title={t('content.publish.menu.live_url_title')}
                  >
                    {t('content.publish.menu.live_url')}
                  </a>
                </div>
              ) : (
                <p className="pmenu__hint">{t('content.publish.menu.no_live_url')}</p>
              )
            )}
            {plan && (planBlockers.length > 0 || plan.notes.length > 0 || plan.estimate) && (
              <div className="pmenu__plan" aria-label={t('content.publish.menu.before_publish')}>
                {planBlockers.map(item => <p key={item.code} className="pmenu__hint pmenu__hint--error">{item.message}</p>)}
                {plan.notes.map(item => { const note = customerPlanNote(item, core); return (
                  <p key={item.code} className="pmenu__hint">{note.text}{note.technical && <span className="pmenu__technical">{t('content.publish.technical_details')}: {note.technical}</span>}</p>
                ); })}
                {plan.estimate && (
                  <p className="pmenu__hint">
                    {t(plan.estimate.longer_because.length ? 'content.publish.menu.estimate_longer' : 'content.publish.menu.estimate', { minutes: plan.estimate.typical_minutes })}
                  </p>
                )}
              </div>
            )}

          </div>
          </div>
          <div className="pmenu__section pmenu__deploy-footer">
            {!mayPublish && <p className="pmenu__hint">{noPublishText(t)}</p>}
            {mayPublish && <div className="pmenu__setup"><PublishingRequirements setup={publishingSetup} error={setupError} retry={() => { void refreshSetup(); }} /></div>}
            {mayPublish && <div className="pmenu__actions">
              <button
                type="button"
                className="pmenu__btn pmenu__btn--primary"
                disabled={busy || deployState.done || publishingSetup?.ready !== true || contentInvalid}
                title={deployState.done ? t('content.publish.menu.done_title') : undefined}
                onClick={(event) => void deploy(event.currentTarget)}
              >
                {!busy && publishingSetup?.ready !== true ? (publishingSetup ? t('content.publish.setup.required') : t('content.publish.setup.checking_short')) : deployLabel}
              </button>
              <PublishNext job={job} ready={publishingSetup?.ready === true && !contentInvalid} className="pmenu__btn pmenu__btn--ghost" onPublish={control => void deploy(control)} />
              {retry && (
                <button type="button" className="pmenu__btn pmenu__btn--ghost" onClick={() => void retrying.retry(retry)} title={retryTitle(retry, t)}>
                  {retryLabel(retry, t)}
                </button>
              )}
            </div>}
            {busy && uploadRecovery && <p className="pmenu__hint" role="status">{uploadRecovery}</p>}
            {retrying.refusal ? (
              <div className="pmenu__error" role="alert"><p className="pmenu__hint pmenu__hint--error">{retrying.refusal}</p></div>
            ) : deployErr && (retry || (mayPublish && uploadMismatch(job))) ? (
              <div className="pmenu__error" role="alert">
                <p className="pmenu__hint pmenu__hint--error">{retry === 'upload' ? uploadRetryText(t) : retry === 'verification' ? verificationRetryText(t) : uploadMismatchText(t)}</p>
                {uploadRetry && uploadedPartsText(job, t) && <p className="pmenu__hint">{uploadedPartsText(job, t)}</p>}
                <details className="pmenu__hint"><summary>{t('content.publish.technical_details')}</summary><p>{deployErr}</p></details>
              </div>
            ) : deployErr && <div className="pmenu__error"><DeployErrorView error={customerDeployError(job, deployErr, siteId, core)} className="pmenu__hint pmenu__hint--error" /></div>}
            {!changesLoading && changes && changes.total > 0 && (
              <details className="pmenu__change-details">
                <summary>
                  {changes.never_deployed ? t('content.publish.changes.first_title') : t('content.publish.changes.title')} ({changes.total})
                </summary>
                <div className="pmenu__change-list">
                  <p className="pmenu__hint">
                    {changes.impact?.comparison === 'verified_snapshot' ? t('content.publish.changes.verified') : changes.never_deployed
                      ? t('content.publish.changes.before_first')
                      : t('content.publish.changes.since_last')}
                    {' '}{t('content.publish.changes.once')}
                  </p>
                  <ul className="pmenu__changes">
                    {changes.changes.map((c) => (
                      <li key={`${c.kind}:${c.id}`}>
                        <span className="pmenu__kind">{KIND_LABEL[c.kind] ? t(KIND_LABEL[c.kind]!) : c.kind}</span>
                        <span className="pmenu__title">{c.title}</span>
                        <span className={c.will_deploy ? 'pmenu__included' : 'pmenu__skip'}>
                          {c.already_live ? c.action === 'removed' ? t('content.publish.changes.already_hidden') : t('content.publish.changes.visible_now') : c.action === 'removed' ? t('content.publish.changes.leaves') : c.will_deploy ? t('content.publish.changes.shows') : t('content.publish.changes.left_out', { status: statusWord(c.status ?? 'draft', t).toLowerCase() })}
                        </span>
                        {c.kind === 'configuration' && c.action === 'changed' && (
                          <span className="pmenu__detail">
                            {c.details_unavailable ? t('content.publish.changes.settings_unknown')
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
                    <p className="pmenu__hint">{t('content.publish.changes.showing', { shown: changes.changes.length, total: changes.total })}</p>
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
          border-radius: 6px; cursor: pointer; white-space: nowrap;
          background: #18181b; color: #fafafa; border: 1px solid #3f3f46;
        }
        .pmenu__trigger--attention { background: #4f46e5; border-color: #4f46e5; color: #fff; }
        .pmenu__dot { width: 7px; height: 7px; border-radius: 50%; display: inline-block; flex: none; }
        .pmenu__panel {
          position: absolute; right: 0; top: calc(100% + 6px); z-index: 200;
          /* As wide as the publish buttons need in the interface language, never
             narrower than 320px. Only the button row sets the width: the body
             and the texts of the footer are excluded (contain) and wrap inside it. */
          width: max-content; min-width: min(320px, calc(100vw - 24px)); max-width: min(26rem, calc(100vw - 24px)); padding: 0.25rem 0;
          background: #1f1f23; color: #e4e4e7;
          border: 1px solid #34343a; border-radius: 10px;
          box-shadow: 0 12px 32px rgba(0,0,0,0.4);
          text-align: left;
        }
        .pmenu__deploy-footer { border-top: 1px solid #34343a; }
        /* The direct children of the footer except the button row (no child combinator: this text is server-rendered). */
        .pmenu__mobile-header, .pmenu__body, .pmenu__deploy-footer :not(.pmenu__actions):not(.pmenu__deploy-footer * *) { contain: inline-size; }
        .pmenu__section { padding: 0.7rem 0.9rem; }
        .pmenu__section + .pmenu__section { border-top: 1px solid #2a2a30; }
        .pmenu__label {
          font-size: 0.75rem; text-transform: uppercase; letter-spacing: 0.06em;
          color: #a1a1aa; margin-bottom: 0.45rem; font-weight: 600;
        }
        .pmenu__row { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
        .pmenu__state { display: inline-flex; align-items: center; gap: 7px; font-size: 0.875rem; }
        .pmenu__muted { color: #a1a1aa; font-size: 0.875rem; }
        /* Action rows wrap as whole buttons; a label breaks only when it is wider than the panel itself. */
        .pmenu__actions { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 0.55rem; align-items: center; }
        .pmenu__btn {
          max-width: 100%; text-align: center;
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
          .pmenu__panel { position: fixed; top: max(12px, env(safe-area-inset-top)); right: 12px; bottom: max(12px, env(safe-area-inset-bottom)); min-width: min(360px, calc(100vw - 24px)); max-height: calc(100dvh - 24px); display: flex; flex-direction: column; overflow: hidden; }
          .pmenu__body { flex: 1; min-height: 0; overflow-y: auto; overscroll-behavior: contain; }
          .pmenu__deploy-footer { flex-shrink: 0; background: #1f1f23; border-radius: 0 0 10px 10px; }
          /* A long setup notice scrolls on its own, so it cannot squeeze the body away on short (landscape) screens. */
          .pmenu__setup, .pmenu__error { max-height: 30dvh; overflow-y: auto; overscroll-behavior: contain; }
          .pmenu__deploy-footer .pmenu__actions { margin-top: 0; }
          .pmenu__deploy-footer .pmenu__btn { flex: 1 1 auto; }
          .pmenu__mobile-header { flex-shrink: 0; display: flex; align-items: center; justify-content: space-between; gap: 8px; position: sticky; top: 0; padding: 4px 12px; background: #1f1f23; border-bottom: 1px solid #34343a; z-index: 1; }
          .pmenu__mobile-header button { min-height: 44px; padding: 6px 12px; color: #fafafa; background: #26262b; border: 1px solid #34343a; border-radius: 6px; cursor: pointer; }
          .pmenu__actions, .pmenu__row, .pmenu__state { flex-wrap: wrap; }
          .pmenu__btn, .pmenu__select { min-height: 44px; }
          .pmenu__select { font-size: 16px; min-width: 0; max-width: 100%; }
        }
        /* Phones (P036): the sheet takes the full height of the screen, edge to
           edge in portrait and as a side sheet in landscape. */
        @media (max-width: 599px), (max-width: 1000px) and (max-height: 500px) {
          .pmenu__panel { top: 0; right: 0; bottom: 0; min-width: 0; max-width: none; max-height: none; border-width: 0 0 0 1px; border-radius: 0; padding: 0 0 env(safe-area-inset-bottom); }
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
