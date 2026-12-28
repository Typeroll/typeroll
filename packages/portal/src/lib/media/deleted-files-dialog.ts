import type { Media } from '@typeroll/shared';
import { button, el, modal } from './dialog-kit';
import { replaceDeletedFile, siteUrl, type DeleteOutcome } from './media-actions';
import type { MediaKind } from './media-search';
import { mediaLocale, mediaT } from './media-words';

/** A file deleted from the library, kept so it can be replaced later. */
export interface DeletedMedia extends Pick<Media, 'id' | 'filename' | 'mime_type' | 'cdn_url'> {
  kind?: MediaKind;
  deleted_at?: string;
  references_total?: number;
  had_public_address?: boolean;
  forward?: { media_id?: string; url?: string; filename?: string } | null;
  usages?: { media_id?: string; url?: string; filename?: string } | null;
}

const targetText = (target: DeletedMedia['forward']) => target ? target.filename || target.url || target.media_id || '' : '';

/**
 * The site's deleted files, newest first. Each can be replaced: its old address forwarded and the places
 * that use it pointed at a new file, another file or an address.
 * Resolves with the replacements made (empty when none).
 */
export async function openDeletedFiles({ siteId, signal, pickReplacement }: { siteId: string; signal?: AbortSignal; pickReplacement?: (kind: MediaKind) => Promise<Media | null> }): Promise<DeleteOutcome[]> {
  const dialog = el('dialog', 'tr-mp tr-mp--form tr-del');
  const titleId = `tr-mp-title-${Math.random().toString(36).slice(2, 8)}`;
  dialog.setAttribute('aria-labelledby', titleId);
  const heading = el('h2', '', mediaT('media.library.deleted_files')); heading.id = titleId;
  const close = button(mediaT('media.close'));
  const head = el('div', 'tr-mp__head'); head.append(heading, close);
  const body = el('div', 'tr-mp__body');
  const intro = el('p', 'tr-mp__note', mediaT('media.deleted.intro'));
  const status = el('p', 'tr-mp__status'); status.setAttribute('role', 'status');
  const list = el('ul', 'tr-del__deleted');
  const more = button(mediaT('media.show_more'), 'tr-mp__more'); more.hidden = true;
  const panel = el('div', 'tr-mp__up'); panel.append(intro, status, list, more);
  body.append(panel);
  dialog.append(head, body);
  const done: DeleteOutcome[] = [];
  const { result, settle } = modal<DeleteOutcome[]>(dialog, done, signal);
  close.addEventListener('click', () => settle(done));

  let cursor: string | null = null;
  const row = (file: DeletedMedia) => {
    const li = el('li', 'tr-del__row');
    const info = el('div');
    const when = file.deleted_at ? new Date(file.deleted_at).toLocaleDateString(mediaLocale()) : '';
    const facts = [when && mediaT('media.deleted.when', { date: when }), file.references_total ? mediaT('media.deleted.still_used', { count: file.references_total }) : mediaT('media.deleted.not_used'),
      file.forward ? mediaT('media.deleted.forwarded_to', { target: targetText(file.forward) }) : '', file.usages ? mediaT('media.deleted.shows', { target: targetText(file.usages) }) : ''].filter(Boolean).join(' · ');
    info.append(el('strong', '', file.filename ?? file.id), el('small', '', facts));
    const replace = button(mediaT('media.replace_more'));
    replace.addEventListener('click', async () => {
      const outcome = await replaceDeletedFile({ siteId, item: file as Media, signal, pickReplacement, hadAddress: file.had_public_address });
      if (!outcome) { replace.focus(); return; }
      done.push(outcome);
      status.textContent = `${file.filename ? mediaT('media.deleted.replaced_named', { filename: file.filename }) : mediaT('media.deleted.replaced')}${outcome.publication ? ` ${mediaT('media.publication_started')}` : ''}${outcome.warnings.length ? ` ${outcome.warnings.join(' ')}` : ''}`;
      void load(true, true);
    });
    li.append(info, replace);
    return li;
  };
  async function load(reset: boolean, quiet = false) {
    if (!quiet) status.textContent = reset ? mediaT('media.loading') : mediaT('media.loading_more');
    more.disabled = true;
    try {
      const query = !reset && cursor ? `?${new URLSearchParams({ cursor })}` : '';
      const response = await fetch(siteUrl(siteId, `/deleted${query}`), { credentials: 'same-origin', cache: 'no-store' });
      if (!response.ok) throw new Error();
      const page = await response.json() as { media: DeletedMedia[]; next_cursor?: string | null };
      if (reset) list.replaceChildren();
      list.append(...page.media.map(row));
      cursor = page.next_cursor ?? null;
      if (!quiet) status.textContent = list.childElementCount ? '' : mediaT('media.deleted.none');
    } catch {
      status.textContent = mediaT('media.deleted.load_failed');
    } finally { more.disabled = false; more.hidden = !cursor; }
  }
  more.addEventListener('click', () => void load(false));
  void load(true);
  return result;
}
