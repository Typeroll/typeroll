import { focalPointOf, type FocalPoint, type Media } from '@typeroll/shared';
import { focalPicker } from './focal-picker';
import { button, el, modal, touchScreen } from './dialog-kit';
import { cropEditor, exportCrop, type CropEditor } from './crop-editor';
import {
  baseOf, CROPPABLE, deleteMediaFile, type DeleteTarget, describeFields, errorText, extensionOf, field, fileBytes, label,
  nextVariantName, siteUrl, takenNames, WRITTEN,
} from './media-actions';
import { describeLibraryFile, sendToLibrary, uploadProblem, verifyLibraryUpload } from './library-upload';
import { mediaKind, type MediaKind } from './media-search';
import { mediaReadiness, unreadablePicture } from './readiness';
import { announceSaved } from '../../components/saved-notice';
import { thumbnailSource } from './thumbnail-source';
import { originalAddress, publicMediaUrl } from './presentation';
import type { LogoAnimationReport } from './logo-animation';
import { heicWarning } from './image-content';

/**
 * One library file's details: a preview in its own proportions, what it is,
 * its address to open or copy, and two tabs: Edit (its name, address and
 * descriptions; deleting it) and Create variant (a copy with
 * its own name, cropped when it is a picture). The picker and the media
 * library open it when a file is clicked.
 */
export interface MediaDetailOptions {
  siteId: string;
  item: Media;
  signal?: AbortSignal;
  /** A button that chooses the file and closes the details, such as the picker's "Choose". */
  chooseLabel?: string;
  /** Label of the button that saves a variant. */
  variantLabel?: string;
  /** Site administrators may publish a PDF or document on its own; the route checks it too. */
  canPublishFiles?: boolean;
  /** Picks a file to forward a deleted one to, or to show instead of it. */
  pickReplacement?: (kind: MediaKind) => Promise<Media | null>;
  /** The tab to open on. */
  tab?: 'edit' | 'variant';
}

/** How the details closed. `item` is the file as it is now, with any saved changes. */
export type MediaDetailOutcome =
  | { action: 'closed'; item: Media; changed: boolean }
  | { action: 'chosen'; item: Media }
  | { action: 'created'; item: Media; original: Media }
  | { action: 'deleted'; item: Media; warnings: string[]; forward?: DeleteTarget; usages?: DeleteTarget; publication?: { job_id: string } };

const sizeText = (bytes?: number) => !bytes ? '' : bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
const gcd = (a: number, b: number): number => b ? gcd(b, a % b) : a;
/** 3:2, 16:9, or 1.91:1 when the whole numbers would be long. */
export function aspectText(width: number, height: number): string {
  const d = gcd(width, height);
  return width / d <= 32 && height / d <= 32 ? `${width / d}:${height / d}` : `${(width / height).toFixed(2)}:1`;
}

/** The file in its own proportions, as large as the screen allows. */
function largePreview(item: Media): HTMLElement {
  const box = el('div', 'tr-md__preview');
  const kind = mediaKind(item);
  const readiness = mediaReadiness(item);
  if (item.width && item.height && (kind === 'image' || kind === 'video')) box.style.setProperty('--tr-md-aspect', `${item.width} / ${item.height}`);
  if (!readiness.selectable) {
    const note = el('p', '', readiness.message ?? 'This file is not ready yet.'); note.setAttribute('role', readiness.state === 'failed' ? 'alert' : 'status');
    box.classList.add('tr-md__preview--file'); box.append(note);
  } else if (kind === 'image') {
    const image = el('img'); image.src = thumbnailSource(item, 1600); image.alt = item.alt_text ?? '';
    if (/svg|png|gif|icon/.test(item.mime_type ?? '')) box.classList.add('tr-md__preview--graphic');
    // A HEIC picture (or a damaged file) shows no broken-image icon: say that this browser cannot show it.
    image.addEventListener('error', () => {
      box.classList.add('tr-md__preview--file');
      image.replaceWith(el('p', '', 'This browser cannot show this picture.'));
    }, { once: true });
    box.append(image);
  } else if (kind === 'video') {
    const video = el('video'); video.src = item.cdn_url; video.controls = true; video.playsInline = true; video.preload = 'metadata';
    video.setAttribute('aria-label', label(item));
    box.append(video);
  } else if (kind === 'audio') {
    const audio = el('audio'); audio.src = item.cdn_url; audio.controls = true; audio.preload = 'metadata';
    box.classList.add('tr-md__preview--file'); box.append(audio);
  } else {
    box.classList.add('tr-md__preview--file');
    box.append(el('span', 'tr-md__type', (extensionOf(item.filename ?? '').slice(1) || kind).toUpperCase()));
  }
  return box;
}

/** What keeps a file from working on the published site, for its details. */
export function mediaWarnings(item: Media): string[] {
  const warnings: string[] = [];
  const heic = heicWarning(item);
  if (heic) warnings.push(heic);
  else if (unreadablePicture(item)) {
    warnings.push('This picture’s file cannot be read, so the site cannot be published with it. It is probably damaged or incomplete. Open the original in an image app, export it as JPEG or PNG and replace the file here.');
  }
  return warnings;
}

function facts(item: Media): HTMLElement {
  const list = el('dl', 'tr-md__facts');
  const add = (term: string, value: string) => { if (!value) return; const row = el('div'); row.append(el('dt', '', term), el('dd', '', value)); list.append(row); };
  if (item.width && item.height) { add('Pixels', `${item.width} × ${item.height}`); add('Proportions', aspectText(item.width, item.height)); }
  add('Type', item.mime_type ?? '');
  add('Size', sizeText(item.size_bytes));
  if (item.created_at) add('Uploaded', new Date(item.created_at).toLocaleString());
  return list;
}

/** Opens a file's details. Resolves with what happened when they close. */
export function openMediaDetail(options: MediaDetailOptions): Promise<MediaDetailOutcome> {
  const { siteId, signal } = options;
  let item = options.item;
  let changed = false;
  const kind = mediaKind(item);

  const dialog = el('dialog', 'tr-mp tr-md');
  const titleId = `tr-md-title-${Math.random().toString(36).slice(2, 8)}`;
  dialog.setAttribute('aria-labelledby', titleId);
  const heading = el('h2', '', label(item)); heading.id = titleId;
  const close = button('Close');
  const head = el('div', 'tr-mp__head'); head.append(heading, close);

  const tabs = el('div', 'tr-mp__kinds tr-md__tabs'); tabs.setAttribute('role', 'tablist'); tabs.setAttribute('aria-label', 'What to do with the file');
  const bar = el('div', 'tr-mp__bar'); bar.append(tabs);
  const body = el('div', 'tr-mp__body');
  const status = el('p', 'tr-md__status'); status.setAttribute('role', 'status');
  dialog.append(head, bar, body);

  const { result, settle } = modal<MediaDetailOutcome>(dialog, { action: 'closed', item, changed: false }, signal);
  const finish = (outcome: MediaDetailOutcome) => { stop.abort(); settle(outcome); };
  // Saved details reach visitors with the next publication: say so once the screen closes (SavedNotice).
  const closed = () => { if (changed) announceSaved(); finish({ action: 'closed', item, changed }); };
  const stop = new AbortController();
  signal?.addEventListener('abort', () => stop.abort(), { once: true });
  close.addEventListener('click', closed);
  // Escape closes with what was saved, not a stale copy (modal's fallback).
  dialog.addEventListener('cancel', (event) => { event.preventDefault(); event.stopImmediatePropagation(); if (!dialog.dataset.busy) closed(); }, { capture: true });
  const busy = (on: boolean) => { if (on) dialog.dataset.busy = '1'; else delete dialog.dataset.busy; close.disabled = on; for (const tab of tabs.children) (tab as HTMLButtonElement).disabled = on; };

  // ── Edit ──────────────────────────────────────────────────────────────
  const edit = el('form', 'tr-md__panel'); edit.noValidate = true;
  const variant = el('form', 'tr-md__panel'); variant.noValidate = true;
  const ready = () => mediaReadiness(item).selectable;
  const panels: Array<[string, HTMLFormElement]> = [['Edit', edit], ...(ready() ? [['Create variant', variant] as [string, HTMLFormElement]] : [])];
  const tabButtons = panels.map(([text, panel], index) => {
    const tab = button(text); tab.setAttribute('role', 'tab'); tab.id = `${titleId}-tab-${index}`;
    panel.id = `${titleId}-panel-${index}`; panel.setAttribute('role', 'tabpanel'); panel.setAttribute('aria-labelledby', tab.id);
    tab.setAttribute('aria-controls', panel.id);
    tab.addEventListener('click', () => show(index));
    tab.addEventListener('keydown', (event) => {
      const step = ({ ArrowRight: 1, ArrowLeft: -1 } as Record<string, number>)[event.key];
      if (step) { event.preventDefault(); const next = (index + step + panels.length) % panels.length; show(next); tabButtons[next]?.focus(); }
    });
    tabs.append(tab);
    return tab;
  });
  if (panels.length < 2) bar.hidden = true;
  function show(index: number) {
    tabButtons.forEach((tab, at) => { tab.setAttribute('aria-selected', String(at === index)); tab.setAttribute('aria-pressed', String(at === index)); tab.tabIndex = at === index ? 0 : -1; });
    panels.forEach(([, panel], at) => { panel.hidden = at !== index; });
    if (panels[index]?.[1] === variant) startVariant();
  }

  const view = el('div', 'tr-md__view');
  const about = el('div', 'tr-md__about');
  const fieldsBox = el('div', 'tr-md__fields');
  const problem = el('p', 'tr-mp__problem'); problem.setAttribute('role', 'alert'); problem.hidden = true;
  const progress = el('div', 'tr-mp__progress'); progress.hidden = true;
  const progressBar = el('progress'); progressBar.max = 100;
  const progressText = el('span'); progressText.setAttribute('role', 'status');
  progress.append(progressBar, progressText);
  const remove = button('Delete…', 'tr-md__delete');
  const save = el('button', '', 'Save'); save.type = 'submit';
  const choose = options.chooseLabel ? button(options.chooseLabel, 'tr-mp__primary') : null;
  if (!choose) save.className = 'tr-mp__primary';
  const foot = el('div', 'tr-md__foot');
  const left = el('div', 'tr-md__group'); left.append(remove);
  const right = el('div', 'tr-md__group'); right.append(save, ...(choose ? [choose] : []));
  foot.append(left, right);
  view.append(about, fieldsBox);
  edit.append(view, status, problem, progress, foot);

  let fields = describeFields(item, { name: '', alt: '', title: '', caption: '' }, '', '');
  let publicPath = el('input');
  const drawAbout = () => {
    const address = publicMediaUrl(item);
    const readiness = mediaReadiness(item);
    const where = el('div', 'tr-md__address');
    const opened = address ?? (readiness.selectable ? new URL(item.cdn_url, location.origin).href : '');
    where.append(el('span', 'tr-md__label', address ? 'Public address' : item.file_publication?.state === 'pending' ? 'Public copy awaiting verification' : 'Private address'));
    if (opened) {
      const code = el('code', '', opened); code.title = opened;
      const open = el('a', 'tr-md__link', 'Open in new tab'); open.href = opened; open.target = '_blank'; open.rel = 'noopener noreferrer';
      const row = el('div', 'tr-md__row'); row.append(open);
      const copy = button('Copy address');
      copy.addEventListener('click', async () => {
        try { await navigator.clipboard.writeText(opened); status.textContent = 'The address is copied.'; }
        catch { status.textContent = 'The address could not be copied. Select it and copy it instead.'; }
      });
      row.append(copy);
      where.append(code, row);
    }
    const original = originalAddress(item);
    where.append(el('small', '', address && item.file_publication?.state === 'public' ? 'Anyone with this address can open the file without signing in. It stays available until the file is deleted.'
      : address ? 'This is the original file, open to anyone. CSS and other websites can use it. The address changes when the file gets another name or public path, or the site another media address.'
      : !readiness.selectable ? 'No verified file is available for preview or choosing.'
      : item.file_publication?.state === 'pending' ? 'The copy may already be public. Publish it again to verify its address before sharing it.'
      : kind === 'pdf' ? 'Only signed-in site members can open it. Publish the PDF to give it a public address.'
      : kind === 'document' ? 'Only signed-in site members can open it. Publish the file to give it a public address; visitors download it.'
      : `Only signed-in site members can open this address. ${original.original_url === null ? original.original_url_note : ''}`));
    if ((kind === 'pdf' || kind === 'document') && !address && readiness.selectable) {
      if (options.canPublishFiles) {
        const publish = button(kind === 'pdf' ? 'Publish PDF' : 'Publish file');
        publish.addEventListener('click', () => void publishFile(publish));
        where.append(publish);
      } else if (options.canPublishFiles === false) where.append(el('small', '', kind === 'pdf' ? 'A Site administrator with the publish permission can publish this PDF.' : 'A Site administrator with the publish permission can publish this file.'));
    }
    const warnings = mediaWarnings(item).map((text) => { const note = el('p', 'tr-mp__warning', text); note.setAttribute('role', 'note'); return note; });
    const details = facts(item);
    about.replaceChildren(largePreview(item), ...warnings, details, where);
    if (animation) details.append(animation);
  };
  // An SVG with frames can be the animation of the Site logo block; an ordinary SVG says nothing about it.
  let animation: HTMLElement | null = null;
  if (item.mime_type === 'image/svg+xml' && ready()) {
    void fetch(siteUrl(siteId, `/${encodeURIComponent(item.id)}/logo-animation`), { signal: stop.signal }).then(async response => {
      const report = response.ok ? await response.json() as LogoAnimationReport : null;
      if (!report || !report.usable && ['too_few_frames', 'unavailable'].includes(report.code)) return;
      animation = el('div'); animation.style.gridColumn = '1 / -1';
      animation.append(el('dt', '', 'Animated logo'), el('dd', '', report.usable ? `${report.frames} frames. Choose it as the animation in the Site logo block.` : `Cannot be used. ${report.reason}`));
      about.querySelector('.tr-md__facts')?.append(animation);
    }).catch(() => { /* Only extra information. */ });
  }
  // Smaller variants exist for photos and drawings in pixels only; an SVG is always its original.
  const original = el('input'); original.type = 'checkbox'; original.id = `${titleId}-original`; original.checked = item.use_original === true;
  const originalField = () => {
    const box = el('div', 'tr-mp__field tr-md__original');
    const row = el('label', 'tr-md__check'); row.htmlFor = original.id; row.append(original, el('span', '', 'Always show the original file'));
    const note = el('small', '', 'For a film strip or another picture that must keep its exact pixels. Pages then never use a smaller version, so visitors download the whole file.'); note.id = `${original.id}-help`;
    original.setAttribute('aria-describedby', note.id);
    box.append(row, note);
    return box;
  };
  original.addEventListener('change', () => dirty());
  // The spot every crop keeps. Null is none: the middle, or what a list or block chooses.
  let focal: FocalPoint | null = focalPointOf(item.focal_point);
  const focalField = () => {
    const box = el('div', 'tr-mp__field tr-md__focal'); box.setAttribute('role', 'group'); box.setAttribute('aria-label', 'Focal point');
    const crops = el('div', 'tr-md__crops'); crops.setAttribute('aria-hidden', 'true');
    const samples = (['16 / 9', '1 / 1', '4 / 5'] as const).map(ratio => {
      const image = el('img'); image.src = thumbnailSource(item, 320); image.alt = ''; image.style.aspectRatio = ratio; crops.append(image); return image;
    });
    const clear = button('Clear the focal point');
    const sync = () => {
      for (const image of samples) image.style.objectPosition = `${focal?.x ?? 50}% ${focal?.y ?? 50}%`;
      clear.hidden = !focal; dirty();
    };
    const move = (point: FocalPoint) => { focal = point; sync(); };
    const picker = focalPicker({ src: thumbnailSource(item, 1024), value: focal ?? { x: 50, y: 50 }, onMove: move, onPick: move });
    clear.addEventListener('click', () => { focal = null; picker.set({ x: 50, y: 50 }); sync(); });
    box.append(el('span', 'tr-md__label', 'Focal point'), el('small', '', 'Crops on the website keep this spot in view, in every list and on every screen.'), picker.element, crops, clear);
    return { box, sync };
  };
  const drawFields = () => {
    fields = describeFields(item, { name: baseOf(item.filename ?? ''), alt: item.alt_text ?? '', title: item.title ?? '', caption: item.caption ?? '' },
      'Shown in the library. A new name changes the file\'s public address from the next publication; the old address keeps working.', extensionOf(item.filename ?? ''));
    publicPath = el('input'); publicPath.value = item.public_path ?? ''; publicPath.placeholder = `/${item.filename ?? 'file'}`; publicPath.spellcheck = false;
    publicPath.setAttribute('autocapitalize', 'off');
    const [name, ...rest] = fields.nodes;
    fieldsBox.replaceChildren(name!, field('Public path (optional)', publicPath, 'Where the published file lives on the site. Leave it empty to use the file name. Older addresses keep working.'), ...rest);
    focal = focalPointOf(item.focal_point);
    original.checked = item.use_original === true;
    if (kind === 'image' && ready() && item.mime_type !== 'image/svg+xml') fieldsBox.append(originalField());
    if (kind === 'image' && ready()) { const own = focalField(); fieldsBox.prepend(own.box); own.sync(); }
    for (const control of [fields.name, fields.alt, fields.title, fields.caption, publicPath]) control.addEventListener('input', dirty);
    dirty();
  };
  const pending = (): Partial<Media> => {
    const changes: Partial<Media> = {};
    const filename = `${fields.name.value.trim().replace(/[\\/]+/g, '-')}${extensionOf(item.filename ?? '')}`;
    if (fields.name.value.trim() && filename !== item.filename) changes.filename = filename;
    if (publicPath.value.trim() !== (item.public_path ?? '')) (changes as Record<string, unknown>).public_path = publicPath.value.trim() || null;
    for (const [key, control] of [['alt_text', fields.alt], ['title', fields.title], ['caption', fields.caption]] as const)
      if (control.isConnected && control.value.trim() !== (item[key] ?? '')) changes[key] = control.value.trim();
    const stored = focalPointOf(item.focal_point);
    if (focal?.x !== stored?.x || focal?.y !== stored?.y) changes.focal_point = focal;
    if (original.isConnected && original.checked !== (item.use_original === true)) changes.use_original = original.checked;
    return changes;
  };
  function dirty() { save.disabled = !Object.keys(pending()).length || Boolean(dialog.dataset.busy); }
  const redraw = () => { heading.textContent = label(item); drawAbout(); drawFields(); };

  edit.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!fields.name.value.trim()) { problem.textContent = 'Enter a file name.'; problem.hidden = false; fields.name.focus(); return; }
    const changes = pending();
    if (!Object.keys(changes).length) return;
    busy(true); save.disabled = true; problem.hidden = true; status.textContent = 'Saving…';
    try {
      const response = await fetch(siteUrl(siteId, `/${encodeURIComponent(item.id)}`), { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(changes) });
      if (!response.ok) throw new Error(await errorText(response, 'The changes could not be saved.'));
      item = { ...item, ...changes, public_path: ('public_path' in changes ? changes.public_path : item.public_path) || undefined } as Media; changed = true;
      redraw(); status.textContent = 'Saved.';
    } catch (error) {
      status.textContent = ''; problem.textContent = error instanceof Error ? error.message : 'The changes could not be saved.'; problem.hidden = false;
    } finally { busy(false); dirty(); }
  });

  async function publishFile(trigger: HTMLButtonElement) {
    const noun = mediaKind(item) === 'pdf' ? 'PDF' : 'file';
    busy(true); trigger.disabled = true; problem.hidden = true; status.textContent = 'Publishing and verifying…';
    try {
      const response = await fetch(siteUrl(siteId, `/${encodeURIComponent(item.id)}/publish`), { method: 'POST' });
      const data = await response.json().catch(() => ({})) as { error?: string };
      // Even a failed verification may have made a public copy, so the file is read again.
      const refreshed = await fetch(siteUrl(siteId, `/${encodeURIComponent(item.id)}`)).catch(() => null);
      if (refreshed?.ok) { const next = await refreshed.json() as Media; item = { ...item, file_publication: next.file_publication, source_aliases: next.source_aliases }; changed = true; drawAbout(); }
      if (!response.ok) throw new Error(data.error || `The ${noun} could not be published.`);
      status.textContent = `The ${noun} is public.`;
    } catch (error) {
      status.textContent = ''; problem.textContent = error instanceof Error ? error.message : `The ${noun} could not be published.`; problem.hidden = false;
      trigger.disabled = false;
    } finally { busy(false); dirty(); }
  }

  remove.addEventListener('click', async () => {
    const outcome = await deleteMediaFile({ siteId, item, signal: stop.signal, pickReplacement: options.pickReplacement });
    if (!outcome) { remove.focus(); return; }
    finish({ action: 'deleted', item, ...outcome });
  });

  choose?.addEventListener('click', () => finish({ action: 'chosen', item }));
  if (choose && !ready()) { choose.disabled = true; choose.title = mediaReadiness(item).message ?? 'This file cannot be chosen yet.'; }

  // ── Create variant ────────────────────────────────────────────────────
  let variantStarted = false;
  function startVariant() {
    if (variantStarted) return;
    variantStarted = true;
    const type = (item.mime_type ?? '').toLowerCase();
    const croppable = CROPPABLE.test(type);
    const values = describeFields(item, { name: nextVariantName(item.filename ?? 'file'), alt: item.alt_text ?? '', title: item.title ?? '', caption: item.caption ?? '' },
      'The variant is a new file with this name; the original stays as it is.', croppable ? WRITTEN[type] ?? '.png' : extensionOf(item.filename ?? ''));
    const area = el('div', 'tr-mp__field');
    const loading = el('p', 'tr-mp__note', croppable ? 'Loading the picture…' : 'A copy of the file with its own name and descriptions.');
    area.append(loading);
    const vProblem = el('p', 'tr-mp__problem'); vProblem.setAttribute('role', 'alert'); vProblem.hidden = true;
    const vProgress = el('div', 'tr-mp__progress'); vProgress.hidden = true;
    const vBar = el('progress'); vBar.max = 100;
    const vText = el('span'); vText.setAttribute('role', 'status');
    vProgress.append(vBar, vText);
    const saveVariant = el('button', 'tr-mp__primary', options.variantLabel ?? 'Save variant'); saveVariant.type = 'submit';
    const actions = el('div', 'tr-mp__actions'); actions.append(saveVariant);
    const columns = el('div', 'tr-md__view tr-md__view--variant');
    const side = el('div', 'tr-md__fields'); side.append(...values.nodes);
    columns.append(area, side);
    variant.append(columns, vProblem, vProgress, actions);

    let source: Blob | null = null;
    let editor: CropEditor | null = null;
    let picture: ImageBitmap | null = null;
    saveVariant.disabled = croppable;
    const loaded = (async () => {
      if (!croppable) return;
      try {
        source = await fileBytes(item);
        picture = await createImageBitmap(source);
        editor = cropEditor(picture);
        area.replaceChildren(editor.element);
        saveVariant.disabled = false;
      } catch (error) {
        loading.textContent = error instanceof Error && error.message.startsWith('This file') ? error.message : 'This picture could not be opened for cropping.';
        loading.className = 'tr-mp__problem';
      }
    })();
    void (async () => {
      const taken = await takenNames(siteId, item.filename ?? '');
      if (taken.length && values.name.value === nextVariantName(item.filename ?? 'file')) values.name.value = nextVariantName(item.filename ?? 'file', taken);
    })();

    variant.addEventListener('submit', async (event) => {
      event.preventDefault();
      await loaded;
      if (saveVariant.disabled) return;
      const base = values.name.value.trim().replace(/[\\/]+/g, '-');
      if (!base) { vProblem.textContent = 'Enter a name for the variant.'; vProblem.hidden = false; values.name.focus(); return; }
      saveVariant.disabled = true; vProblem.hidden = true; busy(true);
      vProgress.hidden = false; vBar.removeAttribute('value');
      let stage = 'The variant could not be made.';
      try {
        let blob: Blob;
        if (croppable && picture && editor) {
          vText.textContent = 'Cropping…';
          blob = await exportCrop(picture, editor.crop(), WRITTEN[type] ? type : 'image/png', editor.exact());
        } else {
          vText.textContent = 'Copying…';
          blob = source ?? await fileBytes(item);
        }
        const suffix = croppable ? WRITTEN[blob.type] ?? '.png' : extensionOf(item.filename ?? '');
        const file = new File([blob], `${base}${suffix}`, { type: blob.type || item.mime_type || 'application/octet-stream' });
        const tooBig = uploadProblem(file);
        if (tooBig) throw new Error(tooBig);
        stage = 'The variant could not be uploaded.';
        const upload = await sendToLibrary(siteId, file, { signal: stop.signal, onProgress: (percent) => { vBar.value = percent; vText.textContent = `Uploading… ${Math.round(percent)} %`; } });
        vBar.removeAttribute('value'); vText.textContent = 'Verifying upload…';
        let created = await verifyLibraryUpload(siteId, upload);
        const described: Partial<Pick<Media, 'alt_text' | 'title' | 'caption'>> = {};
        for (const [key, control] of [['alt_text', values.alt], ['title', values.title], ['caption', values.caption]] as const)
          if (control.isConnected && control.value.trim()) described[key] = control.value.trim();
        if (Object.keys(described).length) {
          vText.textContent = 'Saving descriptions…';
          await describeLibraryFile(siteId, created.id, described).catch(() => {});
          created = { ...created, ...described };
        }
        busy(false);
        finish({ action: 'created', item: created, original: item });
      } catch (error) {
        busy(false);
        if (stop.signal.aborted) return;
        vProgress.hidden = true;
        vProblem.textContent = error instanceof Error && error.message ? error.message : stage; vProblem.hidden = false;
        saveVariant.disabled = false;
      }
    });
  }

  body.append(...panels.map(([, panel]) => panel));
  redraw();
  show(options.tab === 'variant' && panels.length > 1 ? 1 : 0);
  if (!touchScreen()) (choose ?? tabButtons[0])?.focus();
  return result;
}
