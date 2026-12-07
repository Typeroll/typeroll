// Page actions in the browser: change the address, set the publication date,
// duplicate and delete. The Pages list opens them in a dialog
// (PageListActions); the page editors can embed PageSettingsActions.

import { useEffect, useId, useRef, useState } from 'react';
import { slugError, type PageAddressSource } from '../lib/page-address';
import { confirmInPage, type ConfirmationText } from './publishConfirmation';
import { announceSavedOnNextPage } from './saved-notice';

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
}

const api = (siteId: string, pageId: string, tail = '') => `/api/sites/${encodeURIComponent(siteId)}/pages/${encodeURIComponent(pageId)}${tail}`;
const visible = (status: string) => status === 'published' || status === 'unlisted';

async function errorOf(response: Response, fallback: string): Promise<string> {
  const body = await response.json().catch(() => ({})) as { error?: string };
  return body.error ?? fallback;
}

/** What deleting a page does, for the confirmation. */
export function deleteConfirmation(page: Pick<PageActionTarget, 'title' | 'status' | 'address'>): ConfirmationText {
  const name = page.title || 'this page';
  const live = visible(page.status);
  return {
    title: `Delete “${name}”?`,
    body: [
      'The page, its unsaved changes and its revision history are removed from Typeroll. This cannot be undone.',
      live
        ? `The live website keeps showing it until the next publication. After that, ${page.address ?? 'its address'} shows “Page not found” and links to it from menus and other pages stop working. To send visitors to another page instead, add a redirect under Redirects.`
        : 'It is not published, so visitors of the live website are not affected.',
    ],
    confirmLabel: 'Delete page',
    live,
  };
}

/** Delete after the in-page confirmation, then open the Pages list with a notice. */
export async function deletePage(siteId: string, page: PageActionTarget): Promise<string | null> {
  if (!(await confirmInPage(deleteConfirmation(page)))) return null;
  const response = await fetch(api(siteId, page.id), { method: 'DELETE' });
  if (!response.ok) return errorOf(response, 'Could not delete the page.');
  announceSavedOnNextPage({ action: 'deleted', status: page.status });
  window.location.assign(`/app/sites/${encodeURIComponent(siteId)}/pages`);
  return '';
}

export function PageAddressForm({ siteId, page, disabled = false, onSaved }: { siteId: string; page: PageActionTarget; disabled?: boolean; onSaved: (address: string | null, redirects: Array<{ from_path: string; to_path: string }>, value: string) => void }) {
  const id = useId();
  const byPath = page.source === 'path';
  const [value, setValue] = useState(byPath ? page.path ?? page.address ?? '' : page.slug);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  if (page.source === 'home') return <p className="muted text-sm">This is the homepage. Its address is always <code>/</code>.</p>;
  if (page.source === 'none') return <p className="muted text-sm">This {page.content_type_label.toLowerCase()} has no page of its own, so it has no address. It appears in lists only.</p>;
  if (page.source === 'fields') return <p className="muted text-sm">The address <code>{page.address}</code> is built from this {page.content_type_label.toLowerCase()}’s fields with the pattern <code>{page.route_template}</code>. Change those fields in the editor to change it.</p>;
  const trimmed = value.trim();
  const local = byPath ? (trimmed.startsWith('/') && trimmed.length > 1 ? null : 'Enter a path that starts with /, such as /about/team.') : slugError(trimmed);
  const next = byPath ? trimmed : page.pattern?.replace('{slug}', trimmed || '…') ?? `/${trimmed}`;
  const unchanged = byPath ? trimmed === (page.path ?? page.address) : trimmed === page.slug;
  const shownError = error || (trimmed && !unchanged ? local ?? '' : '');
  async function save(event: Event) {
    event.preventDefault();
    if (local) { setError(local); return; }
    setBusy(true); setError('');
    try {
      const response = await fetch(api(siteId, page.id, '/address'), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(byPath ? { path: trimmed } : { slug: trimmed }) });
      if (!response.ok) { setError(await errorOf(response, 'Could not change the address.')); return; }
      const result = await response.json() as { address: string | null; auto_redirects?: Array<{ from_path: string; to_path: string }> };
      onSaved(result.address, result.auto_redirects ?? [], trimmed);
    } finally { setBusy(false); }
  }
  return <form className="page-actions__form" onSubmit={event => void save(event as unknown as Event)} noValidate>
    <label htmlFor={`${id}-address`}>{byPath ? 'Path' : 'Slug'}</label>
    <input id={`${id}-address`} name={byPath ? 'path' : 'slug'} value={value} disabled={disabled || busy} autoComplete="off" autoCapitalize="none" spellCheck={false}
      aria-invalid={shownError ? 'true' : undefined} aria-describedby={`${id}-address-help${shownError ? ` ${id}-address-error` : ''}`}
      onChange={event => { setValue((event.target as HTMLInputElement).value); setError(''); }} />
    {shownError && <p id={`${id}-address-error`} className="page-actions__error" role="alert">{shownError}</p>}
    <p id={`${id}-address-help`} className="muted text-sm">
      {unchanged ? <>Address: <code>{page.address}</code></> : <>New address: <code>{next}</code></>}
      {!byPath && <> · Lowercase letters, digits and hyphens.</>}
    </p>
    <p className="muted text-sm">When you change it, Typeroll adds a permanent redirect (301) from <code>{page.address}</code> to the new address, so links and search results keep working. The live website changes at the next publication.</p>
    {disabled && <p className="muted text-sm">Save or discard your changes before changing the address.</p>}
    <button type="submit" className="btn btn--sm" disabled={disabled || busy || unchanged || !!local}>{busy ? 'Saving…' : 'Change address'}</button>
  </form>;
}

/** The date part of a stored date, as the site shows it (UTC). */
const dateOnly = (value: string | null | undefined) => (value ?? '').slice(0, 10);

export function PublicationDateForm({ siteId, page, onSaved }: { siteId: string; page: PageActionTarget; onSaved: (value: string | null) => void }) {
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
      if (!response.ok) { setError(await errorOf(response, 'Could not save the publication date.')); return; }
      setValue(next);
      onSaved(date_published ?? null);
    } finally { setBusy(false); }
  }
  return <form className="page-actions__form" onSubmit={event => { event.preventDefault(); void save(value); }}>
    <label htmlFor={`${id}-date`}>Publication date</label>
    <input id={`${id}-date`} type="date" value={value} disabled={busy} aria-describedby={`${id}-date-help`} aria-invalid={error ? 'true' : undefined}
      onChange={event => { setValue((event.target as HTMLInputElement).value); setError(''); }} />
    {error && <p className="page-actions__error" role="alert">{error}</p>}
    <p id={`${id}-date-help`} className="muted text-sm">Shown by date blocks and used by lists sorted by publication date. Set automatically the first time the page is published. The live website changes at the next publication.</p>
    <div className="page-actions__row">
      <button type="submit" className="btn btn--sm" disabled={busy || value === stored}>{busy ? 'Saving…' : 'Save date'}</button>
      {stored && <button type="button" className="btn btn--secondary btn--sm" disabled={busy} onClick={() => void save('')}>Remove date</button>}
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
.page-actions__row { display:flex; flex-wrap:wrap; gap:.5rem; }
.page-actions__dialog { border:0; padding:0; margin:auto; border-radius:var(--radius-lg,12px); width:min(32rem,calc(100vw - 2rem)); max-height:calc(100dvh - 2rem); overflow:auto; background:var(--color-surface); color:var(--color-text); box-shadow:0 24px 64px rgb(0 0 0/.25); }
.page-actions__dialog::backdrop { background:rgb(24 24 27/.45); }
.page-actions__box { padding:1.25rem; }
.page-actions__box h2 { font-size:1.125rem; margin:0 0 .25rem; overflow-wrap:anywhere; }
.page-actions__box > p { margin:0 0 1rem; }
.page-actions__footer { display:flex; flex-wrap:wrap; justify-content:space-between; gap:.5rem; border-top:1px solid var(--color-border); padding-top:1rem; }
@media (pointer:coarse) { .page-actions__form .btn, .page-actions__footer .btn { min-height:44px; } }
`;

/**
 * Duplicate as a draft and open the copy. `beforeLeave` lets an editor save
 * what is still waiting to autosave first, so the copy has it.
 */
export async function duplicatePageAndOpen(siteId: string, pageId: string, beforeLeave?: () => Promise<unknown>): Promise<string | null> {
  try { await beforeLeave?.(); } catch (error) { return (error as Error).message || 'Save your changes first.'; }
  const response = await fetch(api(siteId, pageId, '/duplicate'), { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  if (!response.ok) return errorOf(response, 'Could not duplicate the page.');
  const { page } = await response.json() as { page: { id: string } };
  window.location.assign(`/app/sites/${encodeURIComponent(siteId)}/pages/${encodeURIComponent(page.id)}`);
  return null;
}

/** The settings dialog body: address, publication date, duplicate and delete. */
function PageSettingsBody({ siteId, page, hasUnsaved, locked = false, beforeLeave, onChanged }: { siteId: string; page: PageActionTarget; hasUnsaved?: boolean; locked?: boolean; beforeLeave?: () => Promise<unknown>; onChanged: (message: string, change: Partial<PageActionTarget>) => void }) {
  const [error, setError] = useState('');
  const [copying, setCopying] = useState(false);
  const canCopy = page.source !== 'fields';
  return <>
    {locked ? <p className="muted text-sm">This site’s structure is locked: its pages keep their addresses, and pages cannot be duplicated or deleted. You can set the publication date.</p> : <PageAddressForm siteId={siteId} page={page} disabled={hasUnsaved} onSaved={(address, redirects, value) => onChanged(
      redirects.length ? `The address is now ${address}. A redirect from ${redirects.map(rule => rule.from_path).join(', ')} was added.` : `The address is now ${address}.`,
      { address, ...(page.source === 'path' ? { path: value } : { slug: value }) })} />}
    <PublicationDateForm siteId={siteId} page={page} onSaved={value => onChanged(value ? 'Publication date saved.' : 'Publication date removed.', { date_published: value })} />
    {!locked && <div className="page-actions__footer">
      {canCopy && <button type="button" className="btn btn--secondary btn--sm" disabled={copying} onClick={async () => {
        setError(''); setCopying(true);
        const result = await duplicatePageAndOpen(siteId, page.id, beforeLeave);
        if (result) { setError(result); setCopying(false); }
      }}>{copying ? 'Duplicating…' : 'Duplicate page'}</button>}
      <button type="button" className="btn btn--danger btn--sm" onClick={async () => { setError(''); const result = await deletePage(siteId, page); if (result) setError(result); }}>Delete page…</button>
    </div>}
    {error && <p className="page-actions__error" role="alert">{error}</p>}
  </>;
}

/**
 * The Pages list's actions. Rows carry buttons with `data-page-settings` or
 * `data-page-delete` set to the page id; this island opens the matching
 * dialog or confirmation.
 */
export default function PageListActions({ siteId, pages, locked = false }: { siteId: string; pages: PageActionTarget[]; locked?: boolean }) {
  const [openId, setOpenId] = useState<string | null>(null);
  // What changed while the dialog is open, until the list reloads.
  const [changes, setChanges] = useState<Record<string, Partial<PageActionTarget>>>({});
  const [message, setMessage] = useState('');
  // A refused duplicate or delete from a row.
  const [rowError, setRowError] = useState('');
  const dialog = useRef<HTMLDialogElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const titleId = useId();
  useEffect(() => {
    const onClick = (event: MouseEvent) => {
      const button = (event.target as HTMLElement | null)?.closest?.('[data-page-settings],[data-page-delete],[data-page-duplicate]') as HTMLElement | null;
      if (!button) return;
      const page = pages.find(entry => entry.id === (button.dataset.pageSettings ?? button.dataset.pageDelete ?? button.dataset.pageDuplicate));
      if (!page) return;
      event.preventDefault();
      opener.current = button;
      if (button.dataset.pageDuplicate !== undefined) {
        if (button.getAttribute('aria-busy') === 'true') return;
        button.setAttribute('aria-busy', 'true');
        void duplicatePageAndOpen(siteId, page.id).then(error => { button.removeAttribute('aria-busy'); if (error) setRowError(error); });
      } else if (button.dataset.pageDelete !== undefined) void deletePage(siteId, page).then(error => { if (error) setRowError(error); });
      else { setMessage(''); setOpenId(page.id); }
    };
    document.addEventListener('click', onClick);
    document.documentElement.dataset.pageActionsReady = '';
    return () => document.removeEventListener('click', onClick);
  }, [pages, siteId]);
  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    if (openId && !element.open) {
      if (typeof element.showModal === 'function') element.showModal(); else element.setAttribute('open', '');
    }
  }, [openId]);
  const close = (changed: boolean) => {
    dialog.current?.close?.();
    setOpenId(null);
    if (changed) window.location.reload();
    else opener.current?.focus?.();
  };
  const listed = pages.find(entry => entry.id === openId);
  const page = listed && { ...listed, ...changes[listed.id] };
  return <>
    <style dangerouslySetInnerHTML={{ __html: CSS }} />
    {rowError && <p className="page-actions__error" role="alert">{rowError} <button type="button" className="btn btn--secondary btn--sm" onClick={() => setRowError('')}>Dismiss</button></p>}
    {page && <dialog ref={dialog} className="page-actions__dialog" aria-labelledby={titleId}
      onCancel={event => { event.preventDefault(); close(!!message); }}
      onClick={event => { if (event.target === dialog.current) close(!!message); }}>
      <div className="page-actions__box">
        <h2 id={titleId}>Page settings: {page.title || '(untitled)'}</h2>
        <p className="muted text-sm">{page.content_type_label}{page.address ? <> · <code>{page.address}</code></> : null}</p>
        {message && <p role="status" className="page-actions__status">{message}</p>}
        <PageSettingsBody siteId={siteId} page={page} locked={locked} onChanged={(text, change) => {
          setMessage(text);
          setChanges(current => ({ ...current, [page.id]: { ...current[page.id], ...change } }));
          announceSavedOnNextPage({ settings: true });
        }} />
        <div className="page-actions__row" style={{ justifyContent: 'flex-end', marginTop: '1rem' }}>
          <button type="button" className="btn btn--secondary" onClick={() => close(!!message)}>{message ? 'Done' : 'Close'}</button>
        </div>
      </div>
    </dialog>}
  </>;
}

/**
 * Address, publication date, duplicate and delete for a page editor's
 * settings panel. Reads the page's address on mount.
 */
export function PageSettingsActions({ siteId, page, hasUnsaved = false, locked = false, beforeLeave }: { siteId: string; page: { id: string; title: string; status: string; date_published?: string | null }; hasUnsaved?: boolean; locked?: boolean; beforeLeave?: () => Promise<unknown> }) {
  const [target, setTarget] = useState<PageActionTarget | null>(null);
  const [message, setMessage] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    fetch(api(siteId, page.id, '/address'), { signal: controller.signal })
      .then(response => response.ok ? response.json() : null)
      .then((info: Omit<PageActionTarget, 'id' | 'title' | 'status' | 'date_published'> | null) => {
        if (info) setTarget({ ...info, id: page.id, title: page.title, status: page.status, date_published: page.date_published ?? null });
      })
      .catch(() => {});
    return () => controller.abort();
  }, [siteId, page.id, page.title, page.status, page.date_published]);
  if (!target) return null;
  return <section className="page-settings-actions" aria-label="Address and page actions">
    <style dangerouslySetInnerHTML={{ __html: CSS }} />
    {message && <p role="status">{message}</p>}
    <PageSettingsBody siteId={siteId} page={target} hasUnsaved={hasUnsaved} locked={locked} beforeLeave={beforeLeave} onChanged={text => {
      setMessage(text);
      // The editor holds the old slug: reload so its next save keeps the new one.
      announceSavedOnNextPage({ settings: true });
      window.setTimeout(() => window.location.reload(), 600);
    }} />
  </section>;
}
