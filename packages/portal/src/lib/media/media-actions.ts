import type { Media } from '@typeroll/shared';
import { button, el, modal } from './dialog-kit';
import { mediaKind, type MediaKind } from './media-search';
import { thumbnailSource } from './thumbnail-source';
import { mediaReadiness } from './readiness';

/**
 * What can be done to one library file, shared by its details screen
 * (media-detail-dialog.ts): the fields that describe it, and deleting it
 * with a warning for the pages that use it and the choice to show another
 * file there instead.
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

/** Where the deleted file's usages or its old address lead: another library file, or an address. */
export type DeleteTarget = Media | string;
export interface DeleteOutcome { deleted: true; warnings: string[]; forward?: DeleteTarget; usages?: DeleteTarget }

const KIND_WORDS: Record<string, string> = { page: 'Page', partial: 'Partial', menu: 'Menu', settings: 'Site settings' };
const targetBody = (target: DeleteTarget) => typeof target === 'string' ? { url: target } : { media_id: target.id };
/** An absolute http(s) address or a path on the site. */
export function forwardAddress(value: string): string | null {
  const text = value.trim();
  if (/^\/(?!\/)\S*$/.test(text)) return text;
  try { const url = new URL(text); return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password ? url.href : null; } catch { return null; }
}
let choosers = 0;

/** A library file (chosen in the picker, where a new one can be uploaded) or an address. */
function targetChooser(item: Media, pick: ((kind: MediaKind) => Promise<Media | null>) | undefined, changed: () => void) {
  const name = `tr-mp-target-${++choosers}`;
  const box = el('div', 'tr-mp__targets');
  let mode: 'media' | 'url' = pick ? 'media' : 'url';
  let media: Media | null = null;
  const url = el('input'); url.type = 'url'; url.placeholder = 'https://… or /path'; url.spellcheck = false; url.setAttribute('autocapitalize', 'off');
  url.setAttribute('aria-label', 'Address');
  const choose = button('Choose a file…', 'tr-mp__pick');
  const option = (value: 'media' | 'url', text: string, extra: HTMLElement) => {
    const wrap = el('label', 'tr-mp__choice');
    const radio = el('input'); radio.type = 'radio'; radio.name = name; radio.value = value; radio.checked = value === mode;
    radio.addEventListener('change', () => { mode = value; changed(); if (value === 'url') url.focus(); });
    wrap.append(radio, el('span', '', text), extra);
    return wrap;
  };
  if (pick) {
    choose.addEventListener('click', async () => {
      const chosen = await pick(mediaKind(item));
      if (chosen && chosen.id !== item.id) { media = chosen; mode = 'media'; choose.textContent = `${label(chosen)} · Change`; (box.querySelector('input[value="media"]') as HTMLInputElement).checked = true; }
      changed();
    });
    box.append(option('media', 'A file in the library (upload a new one there if you like)', choose));
  }
  box.append(option('url', 'An address', url));
  url.addEventListener('input', () => { if (mode !== 'url') { mode = 'url'; (box.querySelector('input[value="url"]') as HTMLInputElement).checked = true; } changed(); });
  return {
    element: box,
    value: (): DeleteTarget | null => mode === 'media' ? media : forwardAddress(url.value),
    problem: () => mode === 'media' ? (media ? '' : 'Choose a file.') : url.value.trim() && !forwardAddress(url.value) ? 'Enter an address that starts with https:// or /.' : forwardAddress(url.value) ? '' : 'Enter an address.',
  };
}

/** Whether the file has had a public address that links and bookmarks may use. */
const published = (item: Media) => Boolean(item.published_url || item.public_path_allocation || item.public_path_history?.length || item.file_publication);

/**
 * Deletes a file after showing where it is used. The person can forward its
 * old public address to another file or address, and make the places that
 * use it show another file or address instead (by default where it is
 * forwarded). Resolves with what happened, or null when cancelled.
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

  let forwardOn = false;
  let usagesMode: 'forward' | 'other' | 'leave' = 'leave';
  let forward: ReturnType<typeof targetChooser> | null = null;
  let other: ReturnType<typeof targetChooser> | null = null;
  let used = false;
  let checked = false;
  const update = () => {
    if (!checked) return;
    const forwardSame = details.querySelector<HTMLElement>('.tr-mp__same');
    if (forwardSame) forwardSame.hidden = !forwardOn;
    if (!forwardOn && usagesMode === 'forward') {
      usagesMode = 'other';
      const radio = details.querySelector<HTMLInputElement>('input[data-usages="other"]'); if (radio) radio.checked = true;
    }
    if (forward) forward.element.hidden = !forwardOn;
    if (other) other.element.hidden = usagesMode !== 'other';
    const problem = (forwardOn && forward?.problem()) || (used && usagesMode === 'other' && other?.problem()) || '';
    confirm.disabled = Boolean(problem);
    confirm.title = problem;
  };

  try {
    const response = await fetch(siteUrl(siteId, `/${encodeURIComponent(item.id)}/references`), { credentials: 'same-origin' });
    if (!response.ok) throw new Error();
    const references = await response.json() as References;
    if (references.replaced_media.length) {
      status.textContent = `This file is shown in place of ${references.replaced_media.map(other => other.filename || other.id).join(', ')}. It cannot be deleted while it stands in for them.`;
      status.className = 'tr-mp__problem';
      return result;
    }
    used = references.content_total > 0;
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

    if (published(item)) {
      const group = el('fieldset', 'tr-mp__group');
      group.append(el('legend', '', 'Its address'));
      const toggle = el('label', 'tr-mp__check-row');
      const box = el('input'); box.type = 'checkbox';
      box.addEventListener('change', () => {
        forwardOn = box.checked;
        if (forwardOn && used && usagesMode === 'other' && !other?.value()) { usagesMode = 'forward'; const radio = details.querySelector<HTMLInputElement>('input[data-usages="forward"]'); if (radio) radio.checked = true; }
        update();
      });
      toggle.append(box, el('span', '', 'Forward visitors who open its address, from old links or bookmarks, to:'));
      forward = targetChooser(item, pickReplacement, update);
      group.append(toggle, forward.element, el('small', '', 'From the next publication. Without forwarding, its address stops working.'));
      details.append(group);
    }

    if (used) {
      const group = el('fieldset', 'tr-mp__group');
      group.append(el('legend', '', 'The places that use it show'));
      const name = `tr-mp-usages-${++choosers}`;
      const option = (value: typeof usagesMode, text: string, className = '') => {
        const wrap = el('label', `tr-mp__choice ${className}`.trim());
        const radio = el('input'); radio.type = 'radio'; radio.name = name; radio.dataset.usages = value;
        radio.addEventListener('change', () => { usagesMode = value; update(); });
        wrap.append(radio, el('span', '', text));
        return wrap;
      };
      other = targetChooser(item, pickReplacement, update);
      const otherOption = option('other', 'Another file or address');
      otherOption.append(other.element);
      group.append(option('forward', 'The same as its address is forwarded to', 'tr-mp__same'), otherOption,
        option('leave', 'Nothing: they show a missing file'), el('small', '', 'From the next publication. Saved pages keep their text and alt text.'));
      details.append(group);
      usagesMode = 'other';
      group.querySelector<HTMLInputElement>('input[data-usages="other"]')!.checked = true;
    }
    checked = true;
    update();
  } catch {
    status.textContent = 'Where it is used could not be checked. Pages that use it show a missing file after the next publication.';
    confirm.disabled = false;
  }

  ui.form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (confirm.disabled) return;
    const forwardTo = forwardOn ? forward?.value() ?? undefined : undefined;
    const usagesTo = !used ? undefined : usagesMode === 'forward' ? forwardTo : usagesMode === 'other' ? other?.value() ?? undefined : undefined;
    confirm.disabled = true; ui.problem.hidden = true; ui.dialog.dataset.busy = '1';
    try {
      const body = { ...(forwardTo ? { forward: targetBody(forwardTo) } : {}), ...(usagesTo ? { usages: targetBody(usagesTo) } : {}) };
      const response = Object.keys(body).length
        ? await fetch(siteUrl(siteId, `/${encodeURIComponent(item.id)}/delete`), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
        : await fetch(siteUrl(siteId, `/${encodeURIComponent(item.id)}`), { method: 'DELETE' });
      if (!response.ok && response.status !== 207) throw new Error(await errorText(response, 'The file could not be deleted.'));
      const data = await response.json().catch(() => ({})) as { warnings?: unknown };
      const warnings = (Array.isArray(data.warnings) ? data.warnings : []).filter((note): note is string => typeof note === 'string');
      if (response.status === 207 && !warnings.length) warnings.push('Some copies of this file were not removed yet. Retry with remove_published_media_copies for this media id.');
      settle({ deleted: true, warnings, ...(forwardTo ? { forward: forwardTo } : {}), ...(usagesTo ? { usages: usagesTo } : {}) });
    } catch (error) {
      ui.problem.textContent = error instanceof Error ? error.message : 'The file could not be deleted.'; ui.problem.hidden = false;
      confirm.disabled = false; delete ui.dialog.dataset.busy;
    }
  });
  return result;
}
