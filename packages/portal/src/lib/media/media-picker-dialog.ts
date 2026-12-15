import { isOfficeDocumentType, type Media } from '@typeroll/shared';
import { mediaReadiness } from './readiness';
import { thumbnailSource } from './thumbnail-source';
import { mediaKind, type MediaKind } from './media-search';
import { button, el, injectMediaDialogStyles } from './dialog-kit';
import { openMediaDetail } from './media-detail-dialog';
import { MediaFinalizeError, type UploadInfo } from './client-upload';
import { describeLibraryFile, LIBRARY_ACCEPT, libraryFilename, sendToLibrary, uploadContentType, uploadProblem, verifyLibraryUpload } from './library-upload';
import { fileImageContentProblem, heicWarning } from './image-content';
import { prepareImageUpload } from './heic-conversion';

/**
 * The media picker: the site's media library in a dialog, searched on the
 * server as you type, filtered by kind, with more on scroll, one or several
 * files chosen by pointer or keyboard. Every place that picks a file uses it:
 * the editors' media fields and, through the admin SDK (`sdk.media.pick`), app
 * admins. Plain DOM, so it runs anywhere in the portal.
 */
export interface MediaPickerOptions {
  siteId: string;
  /** Heading of the dialog. */
  title?: string;
  /** The kinds to offer; more than one shows a filter. Every kind when omitted. */
  kinds?: readonly MediaKind[];
  /** Choose several files and confirm, instead of one click. */
  multiple?: boolean;
  /** Label of the confirm button when `multiple`. */
  confirmLabel?: string;
  /** Files already chosen, by id or library address. */
  selected?: readonly string[];
  /** A short label on some files' tiles, by media id (an app's "Print", say). */
  marks?: Readonly<Record<string, string>>;
  /** Offer uploading a file from this device (on by default for pictures, videos, PDFs and audio). */
  upload?: boolean;
  /** Open straight on uploading this file: name it, describe it, send it. */
  file?: File;
  /**
   * Clicking a file opens its details, where it can be chosen, edited,
   * replaced, deleted or made into a variant (on by default). Off, a click
   * chooses the file.
   */
  manage?: boolean;
  /** Closes the picker without a choice. */
  signal?: AbortSignal;
}

/** What the file input offers for each kind the library takes uploads of. */
const UPLOAD_ACCEPT: Partial<Record<MediaKind, string>> = LIBRARY_ACCEPT;

const KIND_LABELS: Record<MediaKind, string> = { image: 'Images', video: 'Videos', pdf: 'PDFs', document: 'Documents', audio: 'Audio', other: 'Other files' };
const KIND_NOUNS: Record<MediaKind, string> = { image: 'an image', video: 'a video', pdf: 'a PDF', document: 'a document', audio: 'a sound file', other: 'a file' };
const DEBOUNCE_MS = 250;
const THUMB = 240;


const extension = (item: Media) => (/\.([a-z0-9]{1,5})$/i.exec(item.filename ?? '')?.[1] ?? item.mime_type?.split('/')[1] ?? 'file').toUpperCase();
/** The words a tile shows and a screen reader reads. */
export const mediaLabel = (item: Pick<Media, 'title' | 'filename'>) => item.title || item.filename || 'Untitled file';

function thumbnail(item: Media): HTMLElement {
  const kind = mediaKind(item);
  const box = el('span', `tr-mp__thumb tr-mp__thumb--${kind}`);
  // An unverified file is never requested.
  if (!mediaReadiness(item).selectable) { box.textContent = 'PENDING'; return box; }
  if (kind === 'image') {
    if (/\.(png|svg|gif|ico)$/i.test(item.filename ?? '') || /svg|png|gif|icon/.test(item.mime_type ?? '')) box.classList.add('tr-mp__thumb--graphic');
    const image = el('img');
    image.src = thumbnailSource(item, THUMB); image.alt = ''; image.loading = 'lazy'; image.decoding = 'async';
    image.addEventListener('error', () => image.replaceWith(extension(item)));
    box.append(image);
  } else if (kind === 'video') {
    const video = el('video');
    // #t=0.5 shows a frame from the clip instead of a black first frame.
    video.src = `${item.cdn_url}#t=0.5`; video.muted = true; video.playsInline = true; video.preload = 'metadata';
    video.setAttribute('aria-hidden', 'true'); video.tabIndex = -1;
    box.append(video, el('span', 'tr-mp__play', '▶'));
  } else box.textContent = kind === 'pdf' ? 'PDF' : extension(item);
  return box;
}

/**
 * Opens the picker. Resolves with the chosen files, or null when it is closed
 * without a choice.
 */
export function openMediaPicker(options: MediaPickerOptions): Promise<Media[] | null> {
  return openDialog(options, false);
}

/**
 * Uploads one file through the picker's upload form, where it is named and
 * described first, without the library around it. Resolves with the new
 * library file, or null when the person cancels.
 */
export async function openMediaUpload(options: { siteId: string; file: File; title?: string; signal?: AbortSignal }): Promise<Media | null> {
  return (await openDialog({ ...options, upload: true }, true))?.[0] ?? null;
}

const fileNoun = (type: string) => type.startsWith('image/') ? 'an image' : type.startsWith('video/') ? 'a video' : type.startsWith('audio/') ? 'a sound file' : type === 'application/pdf' ? 'a PDF' : isOfficeDocumentType(type) ? 'a document' : 'a file';

function openDialog(options: MediaPickerOptions, uploadOnly: boolean): Promise<Media[] | null> {
  injectMediaDialogStyles();
  const multiple = options.multiple === true;
  const manage = options.manage !== false && !uploadOnly;
  const kinds = options.kinds?.length ? [...new Set(options.kinds)] : [];
  const chosen = new Map<string, Media>();
  const preselected = new Set(options.selected ?? []);
  const marks = options.marks ?? {};

  const dialog = el('dialog', 'tr-mp');
  const titleId = `tr-mp-title-${Math.random().toString(36).slice(2, 8)}`;
  dialog.setAttribute('aria-labelledby', titleId);
  const heading = el('h2', '', options.title ?? (kinds.length === 1 ? `Choose ${KIND_NOUNS[kinds[0]!]}` : multiple ? 'Choose files' : 'Choose a file'));
  heading.id = titleId;
  const close = button('Close');
  const head = el('div', 'tr-mp__head'); head.append(heading, close);

  const search = el('input', 'tr-mp__search');
  search.type = 'search'; search.placeholder = 'Search files';
  search.setAttribute('aria-label', 'Search the media library'); search.autocomplete = 'off';
  const bar = el('div', 'tr-mp__bar'); bar.append(search);
  let kind: MediaKind | '' = kinds.length === 1 ? kinds[0]! : '';
  if (kinds.length !== 1) {
    const group = el('div', 'tr-mp__kinds');
    group.setAttribute('role', 'group'); group.setAttribute('aria-label', 'Kind of file');
    const offered = kinds.length ? kinds : ['image', 'video', 'pdf', 'document', 'audio', 'other'] as MediaKind[];
    const choices: [MediaKind | '', string][] = [['', 'All'], ...offered.map((value): [MediaKind, string] => [value, KIND_LABELS[value]])];
    const buttons = choices.map(([value, label]) => {
      const node = button(label);
      node.setAttribute('aria-pressed', String(value === kind));
      node.addEventListener('click', () => {
        kind = value;
        for (const other of buttons) other.setAttribute('aria-pressed', String(other === node));
        void reload();
      });
      group.append(node);
      return node;
    });
    bar.append(group);
  }

  const grid = el('ul', 'tr-mp__grid');
  grid.setAttribute('role', 'listbox'); grid.setAttribute('aria-labelledby', titleId);
  if (multiple) grid.setAttribute('aria-multiselectable', 'true');
  const keysHelp = el('p', '', multiple ? 'Enter opens a file\'s details; Space chooses it or leaves it out.' : 'Enter opens a file\'s details; Space chooses it.');
  keysHelp.id = `${titleId}-keys`; keysHelp.hidden = true;
  if (manage) grid.setAttribute('aria-describedby', keysHelp.id);
  const status = el('p', 'tr-mp__status'); status.setAttribute('role', 'status');
  const more = button('Show more', 'tr-mp__more'); more.hidden = true;
  const library = el('div'); library.append(keysHelp, grid, status, more);
  const panel = el('form', 'tr-mp__up'); panel.hidden = true; panel.noValidate = true;
  const body = el('div', 'tr-mp__body'); body.append(library, panel);

  // Upload from this device: on a phone, the photo library, the camera or files.
  const uploadKinds = (kinds.length ? kinds : ['image', 'video', 'pdf', 'document', 'audio'] as MediaKind[]).filter(value => UPLOAD_ACCEPT[value]);
  const fileInput = el('input');
  fileInput.type = 'file'; fileInput.hidden = true; fileInput.tabIndex = -1;
  fileInput.accept = uploadKinds.map(value => UPLOAD_ACCEPT[value]).join(',');
  const uploadButton = button('Upload');
  uploadButton.setAttribute('aria-label', 'Upload from this device');
  if (options.upload !== false && uploadKinds.length && !uploadOnly) search.after(uploadButton, fileInput);

  const count = el('span', 'tr-mp__count');
  const cancel = button('Cancel');
  const confirm = button(options.confirmLabel ?? 'Choose', 'tr-mp__primary');
  const foot = el('div', 'tr-mp__foot'); foot.append(count, cancel, confirm); foot.hidden = !multiple;
  dialog.append(head, bar, body, foot);

  let items: Media[] = [];
  let cursor: string | null = null;
  let generation = 0;
  let loading = false;

  const updateCount = () => { count.textContent = chosen.size ? `${chosen.size} chosen` : ''; confirm.disabled = !chosen.size; };
  const tiles = () => [...grid.querySelectorAll<HTMLButtonElement>('.tr-mp__tile')];
  const rove = (target: HTMLButtonElement | undefined) => {
    if (!target) return;
    for (const tile of tiles()) tile.tabIndex = tile === target ? 0 : -1;
    target.focus();
  };
  const tileFor = (item: Media) => {
    const li = el('li'); li.setAttribute('role', 'none');
    const tile = button('', 'tr-mp__tile');
    tile.setAttribute('role', 'option'); tile.dataset.id = item.id; tile.tabIndex = -1;
    tile.setAttribute('aria-selected', String(chosen.has(item.id)));
    const readiness = mediaReadiness(item);
    const label = mediaLabel(item);
    const meta = item.width && item.height ? `${item.width} × ${item.height}` : '';
    tile.append(thumbnail(item), el('span', 'tr-mp__name', label), el('span', 'tr-mp__meta', readiness.selectable ? meta || extension(item) : readiness.state === 'failed' ? 'Unavailable' : 'Not ready yet'));
    const mark = Object.hasOwn(marks, item.id) ? String(marks[item.id]).slice(0, 24) : '';
    if (mark) tile.querySelector('.tr-mp__thumb')?.append(el('span', 'tr-mp__mark', mark));
    if (multiple && !manage) tile.append(el('span', 'tr-mp__check', '✓'));
    tile.setAttribute('aria-label', [label, mark, readiness.selectable ? '' : readiness.state === 'failed' ? 'unavailable' : 'not ready yet'].filter(Boolean).join(', '));
    if (!readiness.selectable) { tile.setAttribute('aria-disabled', 'true'); if (readiness.message) tile.title = readiness.message; }
    if (mediaKind(item) === 'video') {
      const video = tile.querySelector('video');
      const play = () => { if (video) void video.play().catch(() => {}); };
      const stop = () => { if (video) { video.pause(); video.currentTime = 0.5; } };
      tile.addEventListener('mouseenter', play); tile.addEventListener('mouseleave', stop);
      tile.addEventListener('focus', play); tile.addEventListener('blur', stop);
    }
    li.append(tile);
    if (!manage) { tile.addEventListener('click', () => choose(item, tile)); return li; }
    // A click opens the details; Space chooses, as does the round button when several can be chosen.
    li.className = 'tr-mp__item';
    tile.setAttribute('aria-haspopup', 'dialog');
    tile.addEventListener('click', () => void details(item));
    tile.addEventListener('keydown', (event) => { if (event.key === ' ') { event.preventDefault(); choose(item, tile); } });
    tile.addEventListener('keyup', (event) => { if (event.key === ' ') event.preventDefault(); });
    if (multiple) {
      const pick = button('✓', 'tr-mp__select');
      pick.tabIndex = -1; pick.setAttribute('aria-hidden', 'true');
      pick.setAttribute('aria-pressed', String(chosen.has(item.id)));
      pick.title = 'Choose'; pick.disabled = !readiness.selectable;
      pick.addEventListener('click', () => choose(item, tile));
      li.append(pick);
    }
    return li;
  };

  async function load(reset: boolean) {
    if (!reset && (loading || !cursor)) return;
    const mine = reset ? ++generation : generation;
    loading = true; more.disabled = true;
    status.textContent = reset ? 'Searching…' : 'Loading more…';
    const query = new URLSearchParams();
    if (search.value.trim()) query.set('q', search.value.trim());
    if (kind) query.set('type', kind); else if (kinds.length) query.set('type', kinds.join(','));
    if (!reset && cursor) query.set('cursor', cursor);
    try {
      const response = await fetch(`/api/sites/${encodeURIComponent(options.siteId)}/media/search${query.toString() ? `?${query}` : ''}`, { credentials: 'same-origin' });
      if (!response.ok) throw Error(String(response.status));
      const page = await response.json() as { media: Media[]; next_cursor: string | null };
      if (mine !== generation) return;
      if (reset) { items = []; grid.replaceChildren(); }
      for (const item of page.media) if ((preselected.has(item.id) || preselected.has(item.cdn_url)) && mediaReadiness(item).selectable) chosen.set(item.id, item);
      items.push(...page.media);
      grid.append(...page.media.map(tileFor));
      cursor = page.next_cursor;
      const first = tiles()[0];
      if (first && !tiles().some(tile => tile.tabIndex === 0)) first.tabIndex = 0;
      status.textContent = items.length ? '' : search.value.trim() ? 'Nothing matches. Try other words.' : uploadButton.isConnected ? 'There are no files here yet. Upload one from this device.' : 'There are no files here yet. Upload one in the media library first.';
      updateCount();
    } catch {
      if (mine === generation) status.textContent = 'The media library could not be loaded. Try again in a moment.';
    } finally {
      if (mine === generation) {
        loading = false; more.disabled = false; more.hidden = !cursor;
        // A page that does not fill the view asks for the next at once.
        if (cursor && dialog.isConnected && body.scrollHeight > 0 && body.scrollHeight <= body.clientHeight + 40) void load(false);
      }
    }
  }
  const reload = () => { cursor = null; loading = false; return load(true); };

  let settle!: (value: Media[] | null) => void;
  const result = new Promise<Media[] | null>((resolve) => { settle = resolve; });
  let done = false;
  const finish = (value: Media[] | null) => {
    if (done) return;
    done = true; generation++;
    sending?.abort();
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    settle(value);
    if (dialog.open) dialog.close();
    dialog.remove();
    opener?.focus?.();
  };
  // ── A file's details: choose, edit, replace, delete, make a variant ──────
  const tileOf = (id: string) => grid.querySelector<HTMLButtonElement>(`.tr-mp__tile[data-id="${CSS.escape(id)}"]`);
  const redraw = (item: Media) => {
    const at = items.findIndex(other => other.id === item.id);
    if (at >= 0) items[at] = item;
    if (chosen.has(item.id)) chosen.set(item.id, item);
    const old = tileOf(item.id)?.closest('li');
    if (old) { const fresh = tileFor(item); old.replaceWith(fresh); const tile = fresh.querySelector<HTMLButtonElement>('.tr-mp__tile'); if (tile) rove(tile); }
  };
  const forget = (id: string) => {
    items = items.filter(other => other.id !== id);
    chosen.delete(id); updateCount();
    const old = tileOf(id)?.closest('li');
    const next = old?.nextElementSibling?.querySelector<HTMLButtonElement>('.tr-mp__tile') ?? old?.previousElementSibling?.querySelector<HTMLButtonElement>('.tr-mp__tile');
    old?.remove();
    if (next) rove(next); else search.focus();
    if (!items.length) status.textContent = 'There are no more files here.';
  };
  const added = (item: Media) => {
    if (mediaReadiness(item).selectable) {
      if (!multiple) return finish([item]);
      chosen.set(item.id, item);
    }
    search.value = '';
    void reload().then(() => { if (!mediaReadiness(item).selectable) status.textContent = `${mediaLabel(item)} is saved. It can be chosen when it is ready.`; });
  };
  async function details(item: Media) {
    const outcome = await openMediaDetail({
      siteId: options.siteId, item, signal: options.signal,
      chooseLabel: multiple ? (chosen.has(item.id) ? 'Leave out' : 'Choose') : 'Choose',
      variantLabel: multiple ? 'Save variant' : 'Save and choose',
      pickReplacement: async (fileKind) => (await openMediaPicker({ siteId: options.siteId, kinds: [fileKind], title: 'Choose or upload the new file', manage: false }))?.[0] ?? null,
    });
    if (done) return;
    if (outcome.action === 'closed') { if (outcome.changed) redraw(outcome.item); else tileOf(item.id)?.focus(); return; }
    if (outcome.action === 'chosen') { if (outcome.item !== item) redraw(outcome.item); const tile = tileOf(item.id); if (tile) choose(outcome.item, tile); return; }
    if (outcome.action === 'created') { added(outcome.item); return; }
    forget(item.id);
    const shown = outcome.usages ? ` Pages that used it show ${typeof outcome.usages === 'string' ? outcome.usages : mediaLabel(outcome.usages)}.` : '';
    const publishing = outcome.publication ? ' The site is being built and published; follow it under Publish.' : '';
    status.textContent = `${mediaLabel(item)} is deleted.${shown}${publishing}${outcome.warnings.length ? ` ${outcome.warnings.join(' ')}` : ''}`;
  }

  function choose(item: Media, tile: HTMLButtonElement) {
    const readiness = mediaReadiness(item);
    if (!readiness.selectable) { status.textContent = readiness.message ?? `${mediaLabel(item)} cannot be chosen yet.`; return; }
    if (!multiple) return finish([item]);
    if (chosen.has(item.id)) chosen.delete(item.id); else chosen.set(item.id, item);
    tile.setAttribute('aria-selected', String(chosen.has(item.id)));
    tile.closest('li')?.querySelector('.tr-mp__select')?.setAttribute('aria-pressed', String(chosen.has(item.id)));
    updateCount();
  }

  const originalHeading = heading.textContent ?? '';
  let sending: AbortController | null = null;
  let previewUrl = '';
  const showLibrary = () => {
    sending?.abort(); sending = null;
    if (previewUrl) { URL.revokeObjectURL(previewUrl); previewUrl = ''; }
    panel.hidden = true; panel.replaceChildren();
    library.hidden = false; bar.hidden = false; foot.hidden = !multiple;
    heading.textContent = originalHeading;
  };

  /**
   * A chosen file. A HEIC picture becomes a JPEG first where the browser can
   * decode it (Safari); elsewhere it is described as chosen, with the HEIC warning.
   */
  async function describeChosen(file: File) {
    const prepared = await prepareImageUpload(file, undefined, () => {
      showLibrary();
      library.hidden = true; bar.hidden = true; foot.hidden = true; panel.hidden = false;
      const converting = el('p', 'tr-mp__note', 'Converting the HEIC picture to JPEG…'); converting.setAttribute('role', 'status');
      panel.replaceChildren(converting);
    });
    if (!done) describe(prepared.file, prepared.note);
  }

  /** The upload form for one file: what it is called, what it shows, and sending it. */
  function describe(file: File, note?: string) {
    showLibrary();
    library.hidden = true; bar.hidden = true; foot.hidden = true; panel.hidden = false;
    const type = uploadContentType(file);
    if (!uploadOnly) heading.textContent = `Upload ${fileNoun(type)}`;
    // A field that takes one kind says so here, next to the file, instead of taking a sound file as a picture.
    const fileKind = mediaKind({ mime_type: type, filename: file.name });
    const wrongKind = kinds.length && !kinds.includes(fileKind)
      ? `${file.name} is ${KIND_NOUNS[fileKind]}, and this asks for ${kinds.map(value => KIND_NOUNS[value]).join(' or ')}. Choose ${kinds.length === 1 ? KIND_NOUNS[kinds[0]!] : 'one of those'} instead.`
      : null;
    const problem = uploadProblem(file) ?? wrongKind;
    const suffix = /\.[a-z0-9]{1,5}$/i.exec(file.name)?.[0]?.toLowerCase() ?? '';
    const ids = (part: string) => `${titleId}-${part}`;

    const preview = el('div', 'tr-mp__preview');
    const label = suffix.slice(1).toUpperCase() || 'FILE';
    if (!problem && /^(image|video|audio)\//.test(type) && typeof URL.createObjectURL === 'function') {
      previewUrl = URL.createObjectURL(file);
      if (type.startsWith('image/')) {
        const image = el('img'); image.src = previewUrl; image.alt = '';
        image.addEventListener('error', () => image.replaceWith(label));
        preview.append(image);
      } else if (type.startsWith('audio/')) {
        const audio = el('audio'); audio.src = previewUrl; audio.controls = true; audio.preload = 'metadata';
        preview.append(label, audio);
      } else {
        const video = el('video'); video.src = previewUrl; video.controls = true; video.muted = true; video.playsInline = true; video.preload = 'metadata';
        preview.append(video);
      }
    } else preview.textContent = label;

    const nameField = el('div', 'tr-mp__field');
    const nameLabel = el('label', '', 'File name'); nameLabel.htmlFor = ids('name');
    const name = el('input'); name.id = ids('name'); name.type = 'text'; name.autocomplete = 'off'; name.spellcheck = false; name.maxLength = 200;
    name.setAttribute('autocapitalize', 'off'); name.setAttribute('aria-describedby', ids('name-help'));
    name.value = file.name.replace(/\.[a-z0-9]{1,5}$/i, '');
    const nameRow = el('div', 'tr-mp__name-row'); nameRow.append(name);
    if (suffix) nameRow.append(el('span', 'tr-mp__ext', suffix));
    const nameHelp = el('small', '', 'Part of the file\'s address. Phones call most photos “image”, so say what it shows.'); nameHelp.id = ids('name-help');
    nameField.append(nameLabel, nameRow, nameHelp);

    let alt: HTMLTextAreaElement | null = null;
    const fields: HTMLElement[] = [nameField];
    if (type.startsWith('image/')) {
      const altField = el('div', 'tr-mp__field');
      const altLabel = el('label', '', 'Alt text (optional)'); altLabel.htmlFor = ids('alt');
      alt = el('textarea'); alt.id = ids('alt'); alt.rows = 2; alt.setAttribute('aria-describedby', ids('alt-help'));
      const altHelp = el('small', '', 'Describe the picture for people who cannot see it. Leave it empty when the picture is only decoration.'); altHelp.id = ids('alt-help');
      altField.append(altLabel, alt, altHelp);
      fields.push(altField);
    }

    const problemBox = el('p', 'tr-mp__problem'); problemBox.setAttribute('role', 'alert');
    problemBox.hidden = !problem; problemBox.textContent = problem ?? '';
    const progressBox = el('div', 'tr-mp__progress'); progressBox.hidden = true;
    const progress = el('progress'); progress.max = 100;
    const progressText = el('span'); progressText.setAttribute('role', 'status');
    progressBox.append(progress, progressText);
    const back = button(uploadOnly ? 'Cancel' : 'Back');
    const skip = button('Continue without alt text'); skip.hidden = true;
    const send = el('button', 'tr-mp__primary', uploadOnly || multiple ? 'Upload' : 'Upload and choose'); send.type = 'submit';
    send.disabled = Boolean(problem);
    const actions = el('div', 'tr-mp__actions'); actions.append(back, skip, send);
    // HEIC uploads, but most visitors' browsers cannot show it: say so before it is sent.
    const heic = problem ? null : heicWarning({ type, name: file.name });
    const warningBox = el('p', 'tr-mp__warning', heic ?? ''); warningBox.setAttribute('role', 'note');
    // A HEIC picture this browser turned into a JPEG (describeChosen) says so.
    const noteBox = el('p', 'tr-mp__note', note ?? ''); noteBox.setAttribute('role', 'status');
    panel.replaceChildren(preview, ...(note ? [noteBox] : []), ...(heic ? [warningBox] : []), ...(problem ? [] : fields), problemBox, progressBox, actions);
    // A picture whose bytes are not image data is refused before it is sent (the server checks again).
    if (!problem) void fileImageContentProblem(file, type).then((found) => {
      if (!found || done || !problemBox.isConnected || sending) return;
      problemBox.textContent = found.message; problemBox.hidden = false; send.disabled = true;
      // Like any other refusal: no name or alt text to fill in for a file that cannot be sent.
      const typing = fields.some(field => field.contains(document.activeElement));
      for (const field of fields) field.hidden = true;
      if (typing) back.focus();
    });

    let pending: UploadInfo | null = null;
    let uploaded: Media | null = null;
    const busy = (on: boolean) => {
      name.disabled = on || Boolean(pending); if (alt) alt.disabled = on;
      send.disabled = on; skip.disabled = on;
    };
    const fail = (message: string, sendLabel: string) => {
      progressBox.hidden = true; busy(false);
      problemBox.textContent = message; problemBox.hidden = false;
      send.textContent = sendLabel;
    };
    const complete = (item: Media) => {
      if (uploadOnly) return finish([item]);
      if (mediaReadiness(item).selectable) {
        if (!multiple) return finish([item]);
        chosen.set(item.id, item);
      }
      showLibrary();
      search.value = '';
      void reload().then(() => { if (!mediaReadiness(item).selectable) status.textContent = `${mediaLabel(item)} is uploaded. It can be chosen when it is ready.`; });
      uploadButton.focus();
    };

    async function submit() {
      if (problem || send.disabled) return;
      const controller = new AbortController(); sending = controller;
      problemBox.hidden = true; skip.hidden = true; busy(true); progressBox.hidden = false;
      try {
        if (!uploaded) {
          if (!pending) {
            progress.value = 0; progressText.textContent = 'Uploading…';
            pending = await sendToLibrary(options.siteId, file, {
              filename: libraryFilename(name.value, file), signal: controller.signal,
              onProgress: (percent) => { progress.value = percent; progressText.textContent = `Uploading… ${Math.round(percent)} %`; },
            });
          }
          progress.removeAttribute('value'); progressText.textContent = 'Verifying upload…';
          uploaded = await verifyLibraryUpload(options.siteId, pending);
          pending = null;
        }
        const altText = alt?.value.trim() ?? '';
        if (altText && altText !== (uploaded.alt_text ?? '')) {
          progressText.textContent = 'Saving alt text…';
          await describeLibraryFile(options.siteId, uploaded.id, { alt_text: altText });
          uploaded = { ...uploaded, alt_text: altText };
        }
        complete(uploaded);
      } catch (error) {
        if (done || controller.signal.aborted) return;
        const message = error instanceof Error ? error.message : 'The upload failed.';
        if (uploaded) { fail(message, 'Try again'); skip.hidden = false; }
        else if (error instanceof MediaFinalizeError && !error.retryable) {
          // Refused and deleted again (an SVG that cannot be made safe, say).
          pending = null; fail(message, 'Upload'); send.disabled = true;
        } else if (pending) fail(`${message} The upload has been kept, so you can retry verification.`, 'Retry verification');
        else fail(message, 'Try again');
      } finally { if (sending === controller) sending = null; }
    }
    panel.onsubmit = (event) => { event.preventDefault(); void submit(); };
    back.addEventListener('click', () => uploadOnly ? finish(null) : (showLibrary(), uploadButton.focus()));
    skip.addEventListener('click', () => { if (uploaded) complete(uploaded); });
    if (!coarse) (problem ? back : name).focus();
  }
  uploadButton.addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', () => {
    const file = fileInput.files?.[0];
    fileInput.value = '';
    if (file) void describeChosen(file);
  });

  let timer: ReturnType<typeof setTimeout> | undefined;
  search.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => void reload(), DEBOUNCE_MS); });
  search.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') { event.preventDefault(); clearTimeout(timer); void reload(); }
    if (event.key === 'ArrowDown') { event.preventDefault(); rove(tiles()[0]); }
  });
  grid.addEventListener('keydown', (event) => {
    const all = tiles();
    const at = all.indexOf(document.activeElement as HTMLButtonElement);
    if (at < 0) return;
    const columns = Math.max(1, getComputedStyle(grid).gridTemplateColumns.split(' ').filter(Boolean).length);
    const step = ({ ArrowRight: 1, ArrowLeft: -1, ArrowDown: columns, ArrowUp: -columns, Home: -at, End: all.length - 1 - at } as Record<string, number>)[event.key];
    if (step === undefined) return;
    event.preventDefault();
    if (event.key === 'ArrowUp' && at < columns) { search.focus(); return; }
    rove(all[Math.max(0, Math.min(all.length - 1, at + step))]);
    if (event.key === 'End' || at + step >= all.length - columns) void load(false);
  });
  more.addEventListener('click', () => void load(false));
  body.addEventListener('scroll', () => { if (!library.hidden && body.scrollTop + body.clientHeight >= body.scrollHeight - 200) void load(false); });
  close.addEventListener('click', () => finish(null));
  cancel.addEventListener('click', () => finish(null));
  confirm.addEventListener('click', () => {
    // In library order, then chosen files not loaded now (an upload, or a file found by an earlier search).
    const listed = items.filter(item => chosen.has(item.id));
    const ids = new Set(listed.map(item => item.id));
    finish([...listed, ...[...chosen.values()].filter(item => !ids.has(item.id))]);
  });
  dialog.addEventListener('cancel', (event) => {
    event.preventDefault();
    // Escape in the upload form goes back to the library, not out of the picker.
    if (!panel.hidden && !uploadOnly) { showLibrary(); uploadButton.focus(); } else finish(null);
  });
  options.signal?.addEventListener('abort', () => finish(null), { once: true });

  const opener = document.activeElement as HTMLElement | null;
  // On a touch screen focusing the search would open the keyboard over the library.
  const coarse = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
  document.body.append(dialog);
  if (typeof dialog.showModal === 'function') dialog.showModal(); else dialog.setAttribute('open', '');
  updateCount();
  if (options.file) void describeChosen(options.file);
  else if (!coarse) search.focus();
  // Not the Close button, which would otherwise take the focus and its ring.
  if (coarse && !options.file) { heading.tabIndex = -1; heading.focus(); }
  if (!uploadOnly) void load(true);
  return result;
}
