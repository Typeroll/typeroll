// Page actions in the browser: change the address, set the publication date,
// duplicate and delete. The Pages list links to a page with them
// (PageSettingsForms); the page editors can embed PageSettingsActions.

import { useEffect, useId, useState } from 'react';
import { slugError, type PageAddressSource } from '../lib/page-address';
import { confirmInPage, type ConfirmationText } from '../lib/confirm-dialog';
import { announceSaved, announceSavedOnNextPage } from './saved-notice';
import { seenByVisitors, type Visibility } from '../lib/visibility';
import { usePublishWords } from './publish-words';
import { englishContent, useContentT, withContentLabels, type ContentT } from './content-i18n';
import { rich } from './publish-words';

export interface PageActionTarget {
  id: string;
  title: string;
  status: string;
  /** The page's address, or null without a public page. */
  address: string | null;
  source: PageAddressSource;
  /** For a slug address: where the slug goes, e.g. /news/{slug}. */
  pattern?: string;
  slug: string;
  path?: string | null;
  route_template?: string;
  content_type_label: string;
  date_published?: string | null;
  /** An HTML page (kept from an import) cannot be duplicated: new pages are built with blocks. */
  content_mode?: string;
  /** What visitors see of it now, when that is known. */
  visibility?: SeenPage | null;
}
/** The part of a page's visibility that these actions speak about. */
export type SeenPage = Pick<Visibility, 'state' | 'live_on_save' | 'earlier_version_visible' | 'record'>;

const api = (siteId: string, pageId: string, tail = '') => `/api/sites/${encodeURIComponent(siteId)}/pages/${encodeURIComponent(pageId)}${tail}`;
const visible = (status: string) => status === 'published' || status === 'unlisted';

async function errorOf(response: Response, fallback: string): Promise<string> {
  const body = await response.json().catch(() => ({})) as { error?: string };
  return body.error ?? fallback;
}

/** What deleting a page does, for the confirmation. */
export function deleteConfirmation(page: Pick<PageActionTarget, 'title' | 'status' | 'address' | 'visibility'>, t: ContentT = englishContent): ConfirmationText {
  const name = page.title || t('content.pages.actions.this_page');
  // A draft can still be on the site: visitors see it until the site is published.
  const live = visible(page.status) || Boolean(page.visibility && seenByVisitors(page.visibility));
  return {
    title: t('content.pages.actions.delete_title', { name }),
    body: [
      t(page.visibility?.record.has_own_page === false ? 'content.pages.actions.delete_record_body' : 'content.pages.actions.delete_page_body'),
      live
        ? page.visibility?.live_on_save ? t('content.pages.actions.delete_live_lists')
          : page.visibility?.record.has_own_page === false ? t('content.pages.actions.delete_record_listed')
            : t('content.pages.actions.delete_page_live', { address: page.address ?? t('content.pages.actions.its_address') })
        : t('content.pages.actions.delete_not_live'),
    ],
    confirmLabel: page.visibility?.record.has_own_page === false ? t('content.common.delete') : t('content.pages.actions.delete_page'),
    live,
    danger: true,
  };
}

/** Delete after the in-page confirmation, then open the Pages list (`listUrl`, with its filter) with a notice. */
export async function deletePage(siteId: string, page: PageActionTarget, listUrl = `/app/sites/${encodeURIComponent(siteId)}/pages`, t: ContentT = englishContent): Promise<string | null> {
  if (!(await confirmInPage(deleteConfirmation(page, t)))) return null;
  const response = await fetch(api(siteId, page.id), { method: 'DELETE' });
  if (!response.ok) return errorOf(response, t('content.pages.actions.delete_failed'));
  const { visibility } = await response.json().catch(() => ({})) as { visibility?: Visibility };
  announceSavedOnNextPage({ action: 'deleted', status: page.status, page_id: page.id, visibility });
  // Replaces this page: Back does not open the settings of a page that is gone.
  window.location.replace(listUrl);
  return '';
}

export function PageAddressForm({ siteId, page, disabled = false, onSaved }: { siteId: string; page: PageActionTarget; disabled?: boolean; onSaved: (address: string | null, redirects: Array<{ from_path: string; to_path: string }>, value: string) => void }) {
  const t = useContentT(), core = usePublishWords().core;
  const id = useId();
  const byPath = page.source === 'path';
  const [value, setValue] = useState(byPath ? page.path ?? page.address ?? '' : page.slug);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  if (page.source === 'home') return <p className="muted text-sm">{rich(t('content.pages.actions.address_home'), { address: <code>/</code> })}</p>;
  if (page.source === 'none') return <p className="muted text-sm">{t('content.pages.actions.address_none', { type: page.content_type_label.toLowerCase() })}</p>;
  if (page.source === 'fields') return <p className="muted text-sm">{rich(t('content.pages.actions.address_fields', { type: page.content_type_label.toLowerCase() }), { address: <code>{page.address}</code>, pattern: <code>{page.route_template}</code> })}</p>;
  const trimmed = value.trim();
  const local = byPath ? (trimmed.startsWith('/') && trimmed.length > 1 ? null : t('content.pages.actions.path_invalid')) : slugError(trimmed, core);
  const next = byPath ? trimmed : page.pattern?.replace('{slug}', trimmed || '…') ?? `/${trimmed}`;
  const unchanged = byPath ? trimmed === (page.path ?? page.address) : trimmed === page.slug;
  const shownError = error || (trimmed && !unchanged ? local ?? '' : '');
  async function save(event: Event) {
    event.preventDefault();
    if (local) { setError(local); return; }
    setBusy(true); setError('');
    try {
      const response = await fetch(api(siteId, page.id, '/address'), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(byPath ? { path: trimmed } : { slug: trimmed }) });
      if (!response.ok) { setError(await errorOf(response, t('content.pages.actions.address_failed'))); return; }
      const result = await response.json() as { address: string | null; auto_redirects?: Array<{ from_path: string; to_path: string }> };
      onSaved(result.address, result.auto_redirects ?? [], trimmed);
    } finally { setBusy(false); }
  }
  return <form className="page-actions__form" onSubmit={event => void save(event as unknown as Event)} noValidate>
    <label htmlFor={`${id}-address`}>{byPath ? t('content.pages.actions.path') : t('content.pages.actions.slug')}</label>
    <input id={`${id}-address`} name={byPath ? 'path' : 'slug'} value={value} disabled={disabled || busy} autoComplete="off" autoCapitalize="none" spellCheck={false}
      aria-invalid={shownError ? 'true' : undefined} aria-describedby={`${id}-address-help${shownError ? ` ${id}-address-error` : ''}`}
      onChange={event => { setValue((event.target as HTMLInputElement).value); setError(''); }} />
    {shownError && <p id={`${id}-address-error`} className="page-actions__error" role="alert">{shownError}</p>}
    <p id={`${id}-address-help`} className="muted text-sm">
      {unchanged ? rich(t('content.pages.actions.address_now'), { address: <code>{page.address}</code> }) : rich(t('content.pages.actions.address_new'), { address: <code>{next}</code> })}
      {!byPath && <> · {t('content.pages.actions.slug_rule')}</>}
    </p>
    <p className="muted text-sm">{rich(t('content.pages.actions.address_redirect_note'), { address: <code>{page.address}</code> })}</p>
    {disabled && <p className="muted text-sm">{t('content.pages.actions.address_save_first')}</p>}
    <button type="submit" className="btn btn--sm" disabled={disabled || busy || unchanged || !!local}>{busy ? t('content.common.saving') : t('content.pages.actions.change_address')}</button>
  </form>;
}

/** The date part of a stored date, as the site shows it (UTC). */
const dateOnly = (value: string | null | undefined) => (value ?? '').slice(0, 10);

export function PublicationDateForm({ siteId, page, onSaved }: { siteId: string; page: PageActionTarget; onSaved: (value: string | null, visibility?: Visibility) => void }) {
  const t = useContentT();
  const id = useId();
  const [value, setValue] = useState(dateOnly(page.date_published));
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const stored = dateOnly(page.date_published);
  async function save(next: string) {
    setBusy(true); setError('');
    try {
      // Keep the stored time when only the form re-sends the same day.
      const date_published = !next ? null : next === stored ? page.date_published : `${next}T00:00:00.000Z`;
      const response = await fetch(api(siteId, page.id), { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ date_published }) });
      if (!response.ok) { setError(await errorOf(response, t('content.pages.actions.date_failed'))); return; }
      const { visibility } = await response.json().catch(() => ({})) as { visibility?: Visibility };
      setValue(next);
      onSaved(date_published ?? null, visibility);
    } finally { setBusy(false); }
  }
  return <form className="page-actions__form" onSubmit={event => { event.preventDefault(); void save(value); }}>
    <label htmlFor={`${id}-date`}>{t('content.pages.actions.publication_date')}</label>
    <input id={`${id}-date`} type="date" value={value} disabled={busy} aria-describedby={`${id}-date-help`} aria-invalid={error ? 'true' : undefined}
      onChange={event => { setValue((event.target as HTMLInputElement).value); setError(''); }} />
    {error && <p className="page-actions__error" role="alert">{error}</p>}
    <p id={`${id}-date-help`} className="muted text-sm">{t('content.pages.actions.date_help')} {page.visibility?.live_on_save ? t('content.pages.actions.date_live') : t('content.pages.actions.date_on_publish')}</p>
    <div className="page-actions__row">
      <button type="submit" className="btn btn--sm" disabled={busy || value === stored}>{busy ? t('content.common.saving') : t('content.pages.actions.save_date')}</button>
      {stored && <button type="button" className="btn btn--secondary btn--sm" disabled={busy} onClick={() => void save('')}>{t('content.pages.actions.remove_date')}</button>}
    </div>
  </form>;
}

const CSS = `
.page-actions__form { display:grid; gap:.4rem; margin:0 0 1.25rem; min-width:0; }
.page-actions__form label { font-weight:600; font-size:.875rem; }
.page-actions__form input { min-height:44px; padding:.5rem .75rem; font:inherit; color:var(--color-text); background:var(--color-surface); border:1px solid var(--color-border); border-radius:var(--radius-md); min-width:0; max-width:100%; }
.page-actions__form input[aria-invalid="true"] { border-color:var(--color-danger); box-shadow:0 0 0 1px var(--color-danger); }
.page-actions__form > .btn, .page-actions__row .btn { justify-self:start; min-height:36px; }
.page-actions__form p { margin:0; overflow-wrap:anywhere; }
.page-actions__error { color:var(--color-danger); font-size:.875rem; }
/* Present from the start, so a screen reader announces what is saved. */
.page-actions__status { margin:0 0 1rem; overflow-wrap:anywhere; }
.page-actions__status[data-empty] { margin:0; }
.page-actions__row { display:flex; flex-wrap:wrap; gap:.5rem; }
.page-actions__footer { display:flex; flex-wrap:wrap; justify-content:space-between; gap:.5rem; border-top:1px solid var(--color-border); padding-top:1rem; }
@media (pointer:coarse) { .page-actions__form .btn, .page-actions__footer .btn { min-height:44px; } }
`;

/**
 * Duplicate as a draft and open the copy. `beforeLeave` lets an editor save
 * what is still waiting to autosave first, so the copy has it.
 */
export async function duplicatePageAndOpen(siteId: string, pageId: string, beforeLeave?: () => Promise<unknown>, t: ContentT = englishContent): Promise<string | null> {
  try { await beforeLeave?.(); } catch (error) { return (error as Error).message || t('content.pages.actions.save_first'); }
  const response = await fetch(api(siteId, pageId, '/duplicate'), { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  if (!response.ok) return errorOf(response, t('content.pages.actions.duplicate_failed'));
  const { page } = await response.json() as { page: { id: string } };
  window.location.assign(`/app/sites/${encodeURIComponent(siteId)}/pages/${encodeURIComponent(page.id)}`);
  return null;
}

/** The settings themselves: address, publication date, duplicate and delete. */
function PageSettingsBody({ siteId, page, hasUnsaved, locked = false, listUrl, beforeLeave, onChanged }: { siteId: string; page: PageActionTarget; hasUnsaved?: boolean; locked?: boolean; listUrl?: string; beforeLeave?: () => Promise<unknown>; onChanged: (message: string, change: Partial<PageActionTarget>, saved?: Visibility) => void }) {
  const t = useContentT();
  const [error, setError] = useState('');
  const [copying, setCopying] = useState(false);
  const canCopy = page.source !== 'fields' && page.content_mode !== 'html';
  return <>
    {locked ? <p className="muted text-sm">{t('content.pages.actions.locked')}</p> : <PageAddressForm siteId={siteId} page={page} disabled={hasUnsaved} onSaved={(address, redirects, value) => onChanged(
      redirects.length ? t('content.pages.actions.address_changed_redirect', { address: address ?? '', from: redirects.map(rule => rule.from_path).join(', ') }) : t('content.pages.actions.address_changed', { address: address ?? '' }),
      { address, ...(page.source === 'path' ? { path: value } : { slug: value }) })} />}
    <PublicationDateForm siteId={siteId} page={page} onSaved={(value, visibility) => onChanged(value ? t('content.pages.actions.date_saved') : t('content.pages.actions.date_removed'), { date_published: value, ...(visibility ? { visibility } : {}) }, visibility)} />
    {!locked && <div className="page-actions__footer">
      {canCopy && <button type="button" className="btn btn--secondary btn--sm" disabled={copying} onClick={async () => {
        setError(''); setCopying(true);
        const result = await duplicatePageAndOpen(siteId, page.id, beforeLeave, t);
        if (result) { setError(result); setCopying(false); }
      }}>{copying ? t('content.pages.actions.duplicating') : t('content.pages.actions.duplicate_page')}</button>}
      <button type="button" className="btn btn--danger btn--sm" onClick={async () => { setError(''); const result = await deletePage(siteId, page, listUrl, t); if (result) setError(result); }}>{t('content.pages.actions.delete_page_more')}</button>
    </div>}
    {error && <p className="page-actions__error" role="alert">{error}</p>}
  </>;
}

/** The settings page of one page (pages/[pageId]/settings): each form saves by itself and the page stays open. */
function PageSettingsFormsCard({ siteId, page: initial, locked = false, listUrl }: { siteId: string; page: PageActionTarget; locked?: boolean; listUrl: string }) {
  const [page, setPage] = useState(initial);
  const [message, setMessage] = useState('');
  return <div className="card form-page">
    <style dangerouslySetInnerHTML={{ __html: CSS }} />
    <p className="page-actions__status" role="status" data-empty={message ? undefined : ''}>{message}</p>
    <PageSettingsBody siteId={siteId} page={page} locked={locked} listUrl={listUrl} onChanged={(text, change, saved) => {
      setMessage(text);
      setPage(current => ({ ...current, ...change }));
      announceSaved({ status: page.status, page_id: page.id, visibility: saved });
    }} />
  </div>;
}

/**
 * The Pages list's actions. Rows carry buttons with `data-page-duplicate` or
 * `data-page-delete` set to the page id; this island does what they say.
 */
function PageListActions({ siteId, pages }: { siteId: string; pages: PageActionTarget[] }) {
  const t = useContentT();
  // A refused duplicate or delete from a row.
  const [rowError, setRowError] = useState('');
  useEffect(() => {
    const onClick = (event: MouseEvent) => {
      const button = (event.target as HTMLElement | null)?.closest?.('[data-page-delete],[data-page-duplicate]') as HTMLElement | null;
      const page = button && pages.find(entry => entry.id === (button.dataset.pageDelete ?? button.dataset.pageDuplicate));
      if (!button || !page) return;
      event.preventDefault();
      if (button.dataset.pageDuplicate !== undefined) {
        if (button.getAttribute('aria-busy') === 'true') return;
        button.setAttribute('aria-busy', 'true');
        void duplicatePageAndOpen(siteId, page.id, undefined, t).then(error => { button.removeAttribute('aria-busy'); if (error) setRowError(error); });
      } else void deletePage(siteId, page, `${window.location.pathname}${window.location.search}`, t).then(error => { if (error) setRowError(error); });
    };
    document.addEventListener('click', onClick);
    document.documentElement.dataset.pageActionsReady = '';
    return () => document.removeEventListener('click', onClick);
  }, [pages, siteId, t]);
  return <>
    <style dangerouslySetInnerHTML={{ __html: CSS }} />
    {rowError && <p className="page-actions__error" role="alert">{rowError} <button type="button" className="btn btn--secondary btn--sm" onClick={() => setRowError('')}>{t('content.pages.actions.dismiss')}</button></p>}
  </>;
}

/** The islands a page mounts take the page's `labels`. */
export const PageSettingsForms = withContentLabels(PageSettingsFormsCard);
export default withContentLabels(PageListActions);

/**
 * Address, publication date, duplicate and delete for a page editor's
 * settings panel. Reads the page's address on mount.
 */
export function PageSettingsActions({ siteId, page, hasUnsaved = false, locked = false, beforeLeave }: { siteId: string; page: { id: string; title: string; status: string; date_published?: string | null; content_mode?: string; visibility?: SeenPage | null }; hasUnsaved?: boolean; locked?: boolean; beforeLeave?: () => Promise<unknown> }) {
  const t = useContentT();
  const [target, setTarget] = useState<PageActionTarget | null>(null);
  const [message, setMessage] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    fetch(api(siteId, page.id, '/address'), { signal: controller.signal })
      .then(response => response.ok ? response.json() : null)
      .then((info: Omit<PageActionTarget, 'id' | 'title' | 'status' | 'date_published'> | null) => {
        if (info) setTarget({ ...info, id: page.id, title: page.title, status: page.status, date_published: page.date_published ?? null, content_mode: page.content_mode });
      })
      .catch(() => {});
    return () => controller.abort();
  }, [siteId, page.id, page.title, page.status, page.date_published, page.content_mode]);
  if (!target) return null;
  const shown: PageActionTarget = { ...target, visibility: page.visibility };
  return <section className="page-settings-actions" aria-label={t('content.pages.actions.section_label')}>
    <style dangerouslySetInnerHTML={{ __html: CSS }} />
    {message && <p role="status">{message}</p>}
    <PageSettingsBody siteId={siteId} page={shown} hasUnsaved={hasUnsaved} locked={locked} beforeLeave={beforeLeave} onChanged={text => {
      setMessage(text);
      // The editor holds the old slug: reload so its next save keeps the new one.
      announceSavedOnNextPage({ settings: true });
      window.setTimeout(() => window.location.reload(), 600);
    }} />
  </section>;
}
