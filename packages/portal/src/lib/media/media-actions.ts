import type { Media } from '@typeroll/shared';
import { button, el, modal } from './dialog-kit';
import { sendToLibrary, uploadProblem, verifyLibraryUpload } from './library-upload';
import { mediaKind, type MediaKind } from './media-search';
import { thumbnailSource } from './thumbnail-source';
import { mediaReadiness } from './readiness';

/**
 * What can be done to one library file, shared by its details screen
 * (media-detail-dialog.ts): the fields that describe it, replacing its
 * bytes, and deleting it with a warning for the pages that use it and the
 * choice to show another file there instead.
 */
export interface MediaActionOptions {
  siteId: string;
  item: Media;
  signal?: AbortSignal;
}

export const EXTENSION = /\.[a-z0-9]{1,5}$/i;
export const extensionOf = (name: string) => EXTENSION.exec(name)?.[0] ?? '';
export const baseOf = (name: string) => name.replace(EXTENSION, '');
export const label = (item: Pick<Media, 'title' | 'filename'>) => item.title || item.filename || 'Untitled file';
export const siteUrl = (siteId: string, rest = '') => `/api/sites/${encodeURIComponent(siteId)}/media${rest}`;
/** Pictures a browser can crop and write back in the same kind (not animation or vector graphics). */
export const CROPPABLE = /^image\/(jpeg|png|webp|avif|bmp)$/i;
export const WRITTEN: Record<string, string> = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp' };

/**
 * The name a variant gets: the number at the end of the name counts up
 * (`hall-2` → `hall-3`, `IMG_0042` → `IMG_0043`), otherwise `-2` is added,
 * and a name already in the library is skipped.
 */
export function nextVariantName(filename: string, taken: Iterable<string> = []): string {
  const used = new Set([...taken].map(name => baseOf(name).toLowerCase()));
  const base = baseOf(filename) || 'file';
  // A name that is only a number (a year, say) is not counted up.
  const match = /^(.*\D)(\d+)$/.exec(base);
  const prefix = match ? match[1]! : `${base}-`;
  let number = match ? Number(match[2]) : 1;
  const digits = match ? match[2]!.length : 1;
  let name: string;
  do { number++; name = `${prefix}${String(number).padStart(digits, '0')}`; } while (used.has(name.toLowerCase()));
  return name;
}

interface Shell {
  dialog: HTMLDialogElement;
  form: HTMLFormElement;
  heading: HTMLHeadingElement;
  problem: HTMLParagraphElement;
  progress: { box: HTMLDivElement; bar: HTMLProgressElement; text: HTMLSpanElement };
  actions: HTMLDivElement;
  close: HTMLButtonElement;
}

function shell(title: string): Shell {
  const dialog = el('dialog', 'tr-mp tr-mp--form');
  const titleId = `tr-mp-title-${Math.random().toString(36).slice(2, 8)}`;
  dialog.setAttribute('aria-labelledby', titleId);
  const heading = el('h2', '', title); heading.id = titleId;
  const close = button('Close');
  const head = el('div', 'tr-mp__head'); head.append(heading, close);
  const form = el('form', 'tr-mp__up'); form.noValidate = true;
  const body = el('div', 'tr-mp__body'); body.append(form);
  const problem = el('p', 'tr-mp__problem'); problem.setAttribute('role', 'alert'); problem.hidden = true;
  const box = el('div', 'tr-mp__progress'); box.hidden = true;
  const bar = el('progress'); bar.max = 100;
  const text = el('span'); text.setAttribute('role', 'status');
  box.append(bar, text);
  const actions = el('div', 'tr-mp__actions');
  dialog.append(head, body);
  return { dialog, form, heading, problem, progress: { box, bar, text }, actions, close };
}

export function preview(item: Media): HTMLElement {
  const box = el('div', 'tr-mp__preview');
  const kind = mediaKind(item);
  if (!mediaReadiness(item).selectable) box.textContent = 'Not ready yet';
  else if (kind === 'image') { const image = el('img'); image.src = thumbnailSource(item, 640); image.alt = ''; box.append(image); }
  else if (kind === 'video') { const video = el('video'); video.src = item.cdn_url; video.controls = true; video.muted = true; video.playsInline = true; video.preload = 'metadata'; box.append(video); }
  else box.textContent = (extensionOf(item.filename ?? '').slice(1) || kind).toUpperCase();
  return box;
}

let fieldCount = 0;
export function field(text: string, control: HTMLInputElement | HTMLTextAreaElement, help?: string, suffix?: string): HTMLElement {
  const id = `tr-mp-field-${++fieldCount}`;
  const wrap = el('div', 'tr-mp__field');
  const name = el('label', '', text); name.htmlFor = id; control.id = id;
  if (control instanceof HTMLInputElement) control.type = 'text';
  control.autocomplete = 'off';
  wrap.append(name);
  if (suffix !== undefined) { const row = el('div', 'tr-mp__name-row'); row.append(control); if (suffix) row.append(el('span', 'tr-mp__ext', suffix)); wrap.append(row); }
  else wrap.append(control);
  if (help) { const note = el('small', '', help); note.id = `${id}-help`; control.setAttribute('aria-describedby', note.id); wrap.append(note); }
  return wrap;
}

/** Filename (without its extension), alt text for pictures, title and caption. */
export function describeFields(item: Media, values: { name: string; alt: string; title: string; caption: string }, nameHelp: string, suffix: string) {
  const name = el('input'); name.value = values.name; name.spellcheck = false; name.maxLength = 200; name.setAttribute('autocapitalize', 'off');
  const alt = el('textarea'); alt.rows = 2; alt.value = values.alt;
  const title = el('input'); title.value = values.title; title.maxLength = 300;
  const caption = el('textarea'); caption.rows = 2; caption.value = values.caption;
  const nodes = [field('File name', name, nameHelp, suffix)];
  if (mediaKind(item) === 'image') nodes.push(field('Alt text', alt, 'Describe the picture for people who cannot see it. Leave it empty when the picture is only decoration.'));
  nodes.push(field('Title (optional)', title), field('Caption (optional)', caption, 'A description shown with the file where a block shows captions.'));
  return { nodes, name, alt, title, caption };
}

export async function errorText(response: Response, fallback: string): Promise<string> {
  const data = await response.json().catch(() => null) as { error?: unknown } | null;
  return typeof data?.error === 'string' ? data.error : fallback;
}

/** The file's bytes, read the way the browser reads the library (private files through their signed address). */
export async function fileBytes(item: Media): Promise<Blob> {
  const response = await fetch(item.cdn_url, { credentials: 'same-origin' }).catch(() => null);
  if (!response?.ok) throw new Error('This file could not be read here, so no variant can be made from it.');
  return response.blob();
}

/** Names already in the library that look like this file's, so a variant's name is new. */
export async function takenNames(siteId: string, filename: string): Promise<string[]> {
  const words = baseOf(filename).replace(/[-_ ]?\d+$/, '').trim();
  try {
    const response = await fetch(`${siteUrl(siteId, '/search')}?${new URLSearchParams(words ? { q: words } : {})}`, { credentials: 'same-origin' });
    if (!response.ok) return [];
    const page = await response.json() as { media?: Media[] };
    return (page.media ?? []).map(other => other.filename ?? '');
  } catch { return []; }
}

interface References {
  content: Array<{ kind: string; id: string; title?: string }>;
  content_total: number;
  redirects: Array<{ id: string; from_path: string; to_path: string }>;
  replaced_media: Array<{ id: string; filename?: string }>;
}

export type DeleteOutcome = { deleted: true; warnings: string[] } | { replacedBy: Media };

const KIND_WORDS: Record<string, string> = { page: 'Page', partial: 'Partial', menu: 'Menu', settings: 'Site settings' };

/**
 * Deletes a file after showing where it is used. When pages use it, the
 * person can show another file there instead (`pickReplacement`), which
 * keeps this one only as the forwarding entry, or delete it anyway.
 * Resolves with what happened, or null when cancelled.
 */
export async function deleteMediaFile({ siteId, item, signal, pickReplacement }: MediaActionOptions & { pickReplacement?: (kind: MediaKind) => Promise<Media | null> }): Promise<DeleteOutcome | null> {
  const ui = shell(`Delete ${label(item)}?`);
  const status = el('p', 'tr-mp__note', 'Checking where it is used…'); status.setAttribute('role', 'status');
  const details = el('div', 'tr-mp__field');
  const cancel = button('Cancel');
  const confirm = el('button', 'tr-mp__danger', 'Delete'); confirm.type = 'submit'; confirm.disabled = true;
  ui.actions.append(cancel, confirm);
  ui.form.append(preview(item), status, details, ui.problem, ui.actions);
  const { result, settle } = modal<DeleteOutcome | null>(ui.dialog, null, signal);
  ui.close.addEventListener('click', () => settle(null));
  cancel.addEventListener('click', () => settle(null));

  let replacement: Media | null = null;
  let choice: 'delete' | 'replace' = 'delete';
  try {
    const response = await fetch(siteUrl(siteId, `/${encodeURIComponent(item.id)}/references`), { credentials: 'same-origin' });
    if (!response.ok) throw new Error();
    const references = await response.json() as References;
    if (references.replaced_media.length) {
      status.textContent = `This file is shown in place of ${references.replaced_media.map(other => other.filename || other.id).join(', ')}. It cannot be deleted while it stands in for them.`;
      status.className = 'tr-mp__problem';
      return result;
    }
    const used = references.content_total > 0;
    status.textContent = used
      ? `It is used in ${references.content_total} ${references.content_total === 1 ? 'place' : 'places'}:`
      : 'It is not used on any page, partial or menu, or in the site settings.';
    if (used) {
      const list = el('ul', 'tr-mp__list');
      for (const place of references.content) list.append(el('li', '', `${KIND_WORDS[place.kind] ?? place.kind}: ${place.title || place.id}`));
      if (references.content_total > references.content.length) list.append(el('li', '', `and ${references.content_total - references.content.length} more`));
      details.append(list);
    }
    if (references.redirects.length) {
      details.append(el('p', 'tr-mp__note', `${references.redirects.length === 1 ? 'A redirect leads' : `${references.redirects.length} redirects lead`} to it; change ${references.redirects.length === 1 ? 'it' : 'them'} under Redirects afterwards:`));
      const list = el('ul', 'tr-mp__list');
      for (const rule of references.redirects.slice(0, 10)) list.append(el('li', '', `${rule.from_path} → ${rule.to_path}`));
      details.append(list);
    }
    if (used && pickReplacement) {
      const name = `tr-mp-delete-${Math.random().toString(36).slice(2, 8)}`;
      const option = (value: 'replace' | 'delete', text: string, help: string) => {
        const wrap = el('label', 'tr-mp__choice');
        const radio = el('input'); radio.type = 'radio'; radio.name = name; radio.value = value; radio.checked = value === 'replace';
        radio.addEventListener('change', () => { choice = value; update(); });
        wrap.append(radio, el('span', '', text), el('small', '', help));
        return wrap;
      };
      const replaceOption = option('replace', 'Show another file in its place', 'Those places show the file you choose from the next publication. This file leaves the library; it stays only as the forwarding entry.');
      const pick = button('Choose a file…', 'tr-mp__pick');
      pick.addEventListener('click', async () => {
        const chosen = await pickReplacement(mediaKind(item));
        if (chosen && chosen.id !== item.id) { replacement = chosen; pick.textContent = `Instead: ${label(chosen)} · Change`; }
        update();
      });
      replaceOption.append(pick);
      details.append(replaceOption, option('delete', 'Delete it anyway', 'Those places show a missing file after the next publication.'));
      choice = 'replace';
    } else if (used) details.append(el('p', 'tr-mp__note', 'Those places show a missing file after the next publication.'));
    const update = () => {
      confirm.textContent = choice === 'replace' ? 'Show it instead' : 'Delete';
      confirm.className = choice === 'replace' ? 'tr-mp__primary' : 'tr-mp__danger';
      confirm.disabled = choice === 'replace' && !replacement;
    };
    update();
  } catch {
    status.textContent = 'Where it is used could not be checked. Pages that use it show a missing file after the next publication.';
    confirm.disabled = false;
  }

  ui.form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (confirm.disabled) return;
    confirm.disabled = true; ui.problem.hidden = true; ui.dialog.dataset.busy = '1';
    try {
      if (choice === 'replace' && replacement) {
        const response = await fetch(siteUrl(siteId, `/${encodeURIComponent(item.id)}/replace`), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ replacement_media_id: replacement.id }) });
        if (!response.ok) throw new Error(await errorText(response, 'The other file could not be put in its place.'));
        return settle({ replacedBy: replacement });
      }
      const response = await fetch(siteUrl(siteId, `/${encodeURIComponent(item.id)}`), { method: 'DELETE' });
      if (!response.ok && response.status !== 207) throw new Error(await errorText(response, 'The file could not be deleted.'));
      const data = await response.json().catch(() => ({})) as { warnings?: unknown };
      const warnings = (Array.isArray(data.warnings) ? data.warnings : []).filter((note): note is string => typeof note === 'string');
      if (response.status === 207 && !warnings.length) warnings.push('Some copies of this file were not removed yet. Retry with remove_published_media_copies for this media id.');
      settle({ deleted: true, warnings });
    } catch (error) {
      ui.problem.textContent = error instanceof Error ? error.message : 'The file could not be deleted.'; ui.problem.hidden = false;
      confirm.disabled = false; delete ui.dialog.dataset.busy;
    }
  });
  return result;
}

/**
 * Replaces the file's bytes with `file` and keeps its id, name and
 * descriptions. The new bytes are uploaded as a temporary library file first,
 * then moved into this one. The next publication gives them a new public
 * address and points the pages there; the old address keeps the old bytes,
 * which browsers may keep for a year.
 */
export async function replaceMediaFile(siteId: string, item: Media, file: File, { signal, onProgress, onStage }: { signal?: AbortSignal; onProgress?: (percent: number) => void; onStage?: (text: string) => void } = {}): Promise<Media> {
  const problem = uploadProblem(file);
  if (problem) throw new Error(problem);
  if (item.mime_type && (file.type || '').toLowerCase() !== item.mime_type.toLowerCase())
    throw new Error(`Choose ${(extensionOf(item.filename ?? '').slice(1) || item.mime_type).toUpperCase()} file: a replacement is the same kind of file as the one it replaces, so its address keeps working.`);
  const upload = await sendToLibrary(siteId, file, { filename: item.filename, signal, onProgress });
  onStage?.('Verifying upload…');
  const temporary = await verifyLibraryUpload(siteId, upload);
  onStage?.('Replacing the file…');
  const response = await fetch(siteUrl(siteId, `/${encodeURIComponent(item.id)}/replace-file`), {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ upload_media_id: temporary.id }), signal,
  });
  if (!response.ok) {
    const message = await errorText(response, 'The file could not be replaced.');
    // The temporary copy is not wanted in the library.
    await fetch(siteUrl(siteId, `/${encodeURIComponent(temporary.id)}`), { method: 'DELETE' }).catch(() => {});
    throw new Error(message);
  }
  return await response.json() as Media;
}
