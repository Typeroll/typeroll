import { useEffect, useRef, useState } from 'react';
import type { SiteVersion } from '@typeroll/shared';
import { confirmInPage, dangerConfirmation, type ConfirmationText } from '../lib/confirm-dialog';
import { withReturn } from '../lib/site-return-path';
import { rememberVersion } from './site-version-cookie';
import { ENGLISH, coreT, type CoreT, type Labels } from './publishing-text';

interface Props {
  siteId: string;
  versions: SiteVersion[];
  currentVersionId: string;
  /** May create, promote, reset and delete branches, as the versions API decides (an administrator of an active site). */
  canManage?: boolean;
  /** The picker's own words in the person's interface language; English when left out. */
  labels?: { version: string; main: string };
  /** The words of the open menu and its questions (`core.switcher.`, `core.common.`, `nav.`); English when left out. */
  text?: Labels;
}

interface ChangeSet { added: string[]; modified: string[]; deleted: string[] }
export interface VersionDiff {
  pages: ChangeSet;
  partials: ChangeSet;
  redirects: ChangeSet;
  contentTypes: ChangeSet;
  pageTemplates: ChangeSet;
  /** Absent in a diff from a portal that predates block types on branches. */
  blockTypes?: ChangeSet;
  /** Absent in a diff from a portal that predates menus. */
  menus?: ChangeSet;
  settings: 'unchanged' | 'modified';
  /** Absent in a diff from a portal that predates site fields. */
  siteFields?: 'unchanged' | 'modified';
  totalChanges: number;
}

type SyncAction = 'promote' | 'reset';

function openVersion(versionId: string) {
  rememberVersion(versionId);
  window.location.reload();
}

function changeCount(c: ChangeSet): number {
  return c.added.length + c.modified.length + c.deleted.length;
}

/** "Pages: 2 added, 1 changed", one line for each kind of content that differs. */
export function diffLines(diff: VersionDiff, t: CoreT = ENGLISH): string[] {
  const sets: Array<[string, ChangeSet | undefined]> = [
    [t('nav.pages'), diff.pages], [t('nav.partials'), diff.partials], [t('nav.redirects'), diff.redirects], [t('core.switcher.diff.content_types'), diff.contentTypes],
    [t('nav.templates'), diff.pageTemplates], [t('nav.blocks'), diff.blockTypes], [t('nav.menus'), diff.menus],
  ];
  const lines = sets.filter((entry): entry is [string, ChangeSet] => !!entry[1] && changeCount(entry[1]) > 0).map(([label, set]) =>
    t('core.switcher.diff.line', { label, changes: ([[set.added, 'added'], [set.modified, 'changed'], [set.deleted, 'deleted']] as const).filter(([list]) => list.length).map(([list, word]) => t(`core.switcher.diff.${word}`, { count: list.length })).join(', ') }));
  if (diff.settings === 'modified') lines.push(t('core.switcher.diff.settings'));
  if (diff.siteFields === 'modified') lines.push(t('core.switcher.diff.site_fields'));
  return lines;
}

/** Cancel in the reader's language; the dialog's own English word without one. */
const cancelIn = (t: CoreT): { cancelLabel?: string } => (t === ENGLISH ? {} : { cancelLabel: t('core.common.cancel') });

/** What promoting or resetting a branch does, with what differs from Main. */
export function syncConfirmation(action: SyncAction, name: string, diff: VersionDiff, t: CoreT = ENGLISH): ConfirmationText {
  return action === 'promote'
    ? {
      title: t('core.switcher.promote.title', { name }),
      body: [t('core.switcher.promote.body')],
      items: diffLines(diff, t), confirmLabel: t('core.switcher.promote.confirm', { count: diff.totalChanges }), live: true, ...cancelIn(t),
    }
    : {
      title: t('core.switcher.reset.title', { name }),
      body: [t('core.switcher.reset.body')],
      items: diffLines(diff, t), confirmLabel: t('core.switcher.reset.confirm', { count: diff.totalChanges }), danger: true, ...cancelIn(t),
    };
}

/** What the menu says under a version's name. */
export function versionMeta(version: Pick<SiteVersion, 'kind' | 'robots_blocked' | 'last_merged_at'>, t: CoreT = ENGLISH): string {
  if (version.kind === 'main') return t('core.switcher.meta.production');
  return [t('core.switcher.meta.branch'), ...(version.last_merged_at ? [t('core.switcher.meta.merged')] : []), ...(version.robots_blocked ? [t('core.switcher.meta.robots_blocked')] : [])].join(' · ');
}

/** The Site's versions as the versions API lists them now; null when they cannot be read. */
export async function currentVersions(siteId: string, fetchImpl: typeof fetch = fetch): Promise<SiteVersion[] | null> {
  try {
    const response = await fetchImpl(`/api/sites/${encodeURIComponent(siteId)}/versions`);
    const list = response.ok ? (await response.json() as { versions?: unknown }).versions : null;
    return Array.isArray(list) && list.length ? list as SiteVersion[] : null;
  } catch { return null; }
}

export default function VersionPicker({ siteId, versions: loaded, currentVersionId, canManage = false, labels = { version: 'Version', main: 'Main' }, text }: Props) {
  const t = coreT(text);
  // The main version has no name of its own: it reads in the person's language. A branch keeps the name it was given.
  const nameOf = (version: SiteVersion | undefined): string => !version || version.kind === 'main' ? labels.main : version.name;
  // The list the page was rendered with, replaced by the versions API's when the menu opens: a branch made, merged
  // or deleted since (by the assistant, an API client or another tab) shows as the API lists it.
  const [versions, setVersions] = useState(loaded);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    let stopped = false;
    void currentVersions(siteId).then(list => { if (list && !stopped) setVersions(list); });
    return () => { stopped = true; };
  }, [open, siteId]);
  const [error, setError] = useState<string | null>(null);
  // The running step of promote, reset or delete, shown in the menu.
  const [busy, setBusy] = useState<string | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const current = versions.find((v) => v.id === currentVersionId) ?? versions[0];

  useEffect(() => {
    // While a question is open or its answer runs, the menu stays to show the result.
    if (!open || busy) return;
    function onClick(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    }
    function onKey(e: KeyboardEvent) {
      if (e.key !== 'Escape') return;
      setOpen(false);
      trigger.current?.focus();
    }
    document.addEventListener('mousedown', onClick);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onClick);
      document.removeEventListener('keydown', onKey);
    };
  }, [open, busy]);

  /** One branch action: a refusal is shown in the menu, success leaves the page. */
  async function run(step: string, work: () => Promise<boolean>) {
    setBusy(step); setError(null);
    let left = false;
    try { left = await work(); }
    catch (e) { setError(e instanceof Error ? e.message : t('core.switcher.error.failed')); }
    if (!left) setBusy(null);
  }
  async function call<T>(path: string, method: string, fallback: string): Promise<T> {
    const res = await fetch(`/api/sites/${siteId}/versions/${current!.id}${path}`, { method });
    const data = await res.json().catch(() => ({})) as T & { error?: string };
    if (!res.ok) throw new Error(data.error ?? fallback);
    return data;
  }

  const sync = (action: SyncAction) => run(t('core.switcher.busy.comparing'), async () => {
    const diff = await call<VersionDiff>('/diff', 'GET', t('core.switcher.error.compare'));
    if (!diff.totalChanges) throw new Error(t('core.switcher.error.no_changes'));
    if (!await confirmInPage(syncConfirmation(action, current!.name, diff, t), trigger.current)) return false;
    setBusy(action === 'promote' ? t('core.switcher.busy.promoting') : t('core.switcher.busy.resetting'));
    await call(`/${action}`, 'POST', action === 'promote' ? t('core.switcher.error.promote') : t('core.switcher.error.reset'));
    // The page shows the branch as it is now.
    window.location.reload();
    return true;
  });

  const deleteCurrent = () => run(t('core.switcher.busy.waiting'), async () => {
    if (!current || current.kind === 'main') return false;
    if (!await confirmInPage({ ...dangerConfirmation(t('core.switcher.delete.title', { name: current.name }), t('core.switcher.delete.body'), t('core.switcher.delete.confirm')), ...cancelIn(t) }, trigger.current)) return false;
    setBusy(t('core.switcher.busy.deleting'));
    const deleted = await call<{ preview?: { left?: string[] } }>('', 'DELETE', t('core.switcher.error.delete'));
    // The branch is gone; what Typeroll could not take offline is shown before leaving the page.
    const left = deleted.preview?.left ?? [];
    if (left.length) {
      await confirmInPage({ title: t('core.switcher.delete.preview_left.title'), body: [t('core.switcher.delete.preview_left.body')], items: left,
        confirmLabel: t('core.switcher.delete.preview_left.confirm'), ...cancelIn(t) }, trigger.current);
    }
    openVersion('main');
    return true;
  });

  return (
      <div className="vp" ref={ref}>
        <button
          ref={trigger}
          type="button"
          className={`vp__trigger vp__trigger--${current?.kind ?? 'main'}`}
          aria-haspopup="listbox"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
        >
          <span className="vp__label">{labels.version}</span>
          <span className="vp__current">
            <span className={`vp__pip vp__pip--${current?.kind ?? 'main'}`} aria-hidden />
            <span className="vp__name">{nameOf(current)}</span>
            <svg className="vp__chev" width="11" height="11" viewBox="0 0 12 12" aria-hidden>
              <path d="M2.5 4.5L6 8l3.5-3.5" stroke="currentColor" strokeWidth="1.5" fill="none" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </span>
          {current?.kind === 'branch' && current.robots_blocked && (
            <span className="vp__meta">🔒 {t('core.switcher.meta.robots_blocked')}</span>
          )}
        </button>

        {open && (
          <div className="vp__menu" role="listbox" aria-label={t('core.switcher.switch_version')}>
            <div className="vp__menu-label">{t('core.switcher.versions')}</div>
            {versions.map((v) => (
              <button
                key={v.id}
                type="button"
                role="option"
                aria-selected={v.id === currentVersionId}
                className={`vp__item ${v.id === currentVersionId ? 'vp__item--active' : ''}`}
                onClick={() => (v.id === currentVersionId ? setOpen(false) : openVersion(v.id))}
              >
                <span className={`vp__pip vp__pip--${v.kind}`} aria-hidden />
                <span className="vp__item-body">
                  <span className="vp__item-name">{nameOf(v)}</span>
                  <span className="vp__item-meta">
                    {versionMeta(v, t)}
                  </span>
                </span>
                {v.id === currentVersionId && (
                  <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden>
                    <path d="M3 7.5l2.8 2.8L11 5" stroke="currentColor" strokeWidth="1.75" fill="none" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                )}
              </button>
            ))}
            {canManage && (
              <a className="vp__new" href={withReturn(`/app/sites/${siteId}/branches/new`, returnHere(siteId))}>
                <span className="vp__new-icon" aria-hidden>+</span>
                {t('core.switcher.new_branch')}
              </a>
            )}
            {canManage && current?.kind === 'branch' && (
              <>
                <button type="button" className="vp__action" disabled={!!busy} onClick={() => void sync('promote')}>
                  <span className="vp__action-icon" aria-hidden>↑</span>
                  {t('core.switcher.promote')}
                </button>
                <button type="button" className="vp__action" disabled={!!busy} onClick={() => void sync('reset')}>
                  <span className="vp__action-icon" aria-hidden>↺</span>
                  {t('core.switcher.reset')}
                </button>
                <button type="button" className="vp__delete" disabled={!!busy} onClick={() => void deleteCurrent()}>
                  <span className="vp__delete-icon" aria-hidden>🗑</span>
                  {t('core.switcher.delete_branch')}
                </button>
              </>
            )}
            {busy && <div className="vp__busy" role="status">{busy}</div>}
            {error && <div className="vp__error" role="alert">{error}</div>}
          </div>
        )}
      </div>
  );
}

/** The page the menu is open on, so a new branch shows the same page. The form itself keeps the page it came from. */
function returnHere(siteId: string): string {
  const { pathname, search } = window.location;
  if (pathname === `/app/sites/${siteId}/branches/new`) return new URLSearchParams(search).get('return') ?? `/app/sites/${siteId}`;
  return `${pathname}${search}`;
}
