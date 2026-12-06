import type { Media } from '@typeroll/shared';
import { mediaReadiness } from './readiness';
import { thumbnailSource } from './thumbnail-source';
import { mediaKind, type MediaKind } from './media-search';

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
  /** Closes the picker without a choice. */
  signal?: AbortSignal;
}

const KIND_LABELS: Record<MediaKind, string> = { image: 'Images', video: 'Videos', pdf: 'PDFs', audio: 'Audio', other: 'Other files' };
const KIND_NOUNS: Record<MediaKind, string> = { image: 'an image', video: 'a video', pdf: 'a PDF', audio: 'a sound file', other: 'a file' };
const DEBOUNCE_MS = 250;
const THUMB = 240;

const CSS = `
.tr-mp{border:0;padding:0;border-radius:14px;width:min(64rem,calc(100vw - 2rem));max-width:none;max-height:calc(100vh - 2rem);height:min(44rem,calc(100vh - 2rem));
  box-shadow:0 24px 64px rgb(0 0 0/.25);background:#fff;color:#18181b;font:14px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;overflow:hidden}
.tr-mp[open]{display:grid;grid-template-rows:auto auto 1fr auto}
.tr-mp::backdrop{background:rgb(24 24 27/.45)}
.tr-mp *{box-sizing:border-box}
.tr-mp [hidden]{display:none!important}
.tr-mp__head,.tr-mp__bar,.tr-mp__foot{display:flex;gap:.5rem;align-items:center;padding:.75rem 1rem}
.tr-mp__head{justify-content:space-between;border-bottom:1px solid #e4e4e7}
.tr-mp__head h2{font-size:1.0625rem;margin:0;color:inherit}
.tr-mp__bar{flex-wrap:wrap}
.tr-mp__search{flex:1 1 14rem;min-width:0;font:inherit;color:inherit;background:#fff;border:1px solid #d4d4d8;border-radius:8px;padding:.4375rem .625rem}
.tr-mp button{font:inherit;font-size:.875rem;border:1px solid #d4d4d8;background:#fff;color:inherit;border-radius:8px;padding:.375rem .75rem;cursor:pointer}
.tr-mp button:hover:not(:disabled){background:#f4f4f5}
.tr-mp button:disabled{opacity:.5;cursor:default}
.tr-mp :focus-visible{outline:2px solid #4f46e5;outline-offset:2px}
.tr-mp__primary{background:#18181b!important;border-color:#18181b!important;color:#fff!important;font-weight:600}
.tr-mp__kinds{display:inline-flex;flex-wrap:wrap;gap:2px;padding:2px;background:#f4f4f5;border-radius:10px}
.tr-mp__kinds button{border:0;background:transparent;padding:.3125rem .75rem}
.tr-mp__kinds button[aria-pressed=true]{background:#fff;box-shadow:0 1px 2px rgb(0 0 0/.12);font-weight:600}
.tr-mp__body{overflow:auto;padding:.25rem 1rem 1rem;min-height:0}
.tr-mp__grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(8.5rem,1fr));gap:.75rem;list-style:none;margin:0;padding:0}
.tr-mp__tile{position:relative;display:grid;gap:.25rem;width:100%;padding:.375rem!important;text-align:start;border-radius:10px!important}
.tr-mp__tile[aria-selected=true]{border-color:#18181b!important;box-shadow:0 0 0 2px #18181b}
.tr-mp__tile[aria-disabled=true]{opacity:.5;cursor:not-allowed}
.tr-mp__thumb{position:relative;width:100%;aspect-ratio:1;border-radius:6px;background:#f4f4f5;display:grid;place-items:center;overflow:hidden;color:#52525b;font-weight:600;font-size:.75rem;letter-spacing:.04em}
.tr-mp__thumb img,.tr-mp__thumb video{width:100%;height:100%;object-fit:cover;display:block}
.tr-mp__thumb--graphic img{object-fit:contain;padding:10%}
.tr-mp__thumb--pdf{color:#b91c1c;background:#fef2f2}
.tr-mp__thumb--audio{color:#6d28d9;background:#f5f3ff}
.tr-mp__play{position:absolute;inset-inline-end:6px;inset-block-end:6px;display:grid;place-items:center;width:22px;height:22px;border-radius:999px;background:rgb(0 0 0/.6);color:#fff;font-size:10px}
.tr-mp__name{font-size:.75rem;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.tr-mp__meta{font-size:.6875rem;color:#71717a;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.tr-mp__mark{position:absolute;top:.625rem;left:.625rem;font-size:.6875rem;font-weight:600;background:#18181b;color:#fff;border-radius:999px;padding:.0625rem .5rem}
.tr-mp__check{position:absolute;top:.625rem;right:.625rem;width:1.375rem;height:1.375rem;border-radius:999px;background:#18181b;color:#fff;display:none;place-items:center;font-size:.8125rem}
.tr-mp__tile[aria-selected=true] .tr-mp__check{display:grid}
.tr-mp__status{color:#52525b;font-size:.875rem;margin:.75rem 0 0}
.tr-mp__more{display:block;margin:1rem auto 0}
.tr-mp__foot{justify-content:flex-end;border-top:1px solid #e4e4e7}
.tr-mp__count{margin-inline-end:auto;color:#52525b;font-size:.875rem}
`;

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = '') => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
};
const button = (text: string, className = '') => { const node = el('button', className, text); node.type = 'button'; return node; };
const extension = (item: Media) => (/\.([a-z0-9]{1,5})$/i.exec(item.filename ?? '')?.[1] ?? item.mime_type?.split('/')[1] ?? 'file').toUpperCase();
const sizeText = (bytes: number | undefined) => !bytes ? '' : bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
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
  if (!document.getElementById('tr-mp-css')) {
    const style = el('style'); style.id = 'tr-mp-css'; style.textContent = CSS; document.head.append(style);
  }
  const multiple = options.multiple === true;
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
  search.type = 'search'; search.placeholder = 'Search by name, title, alt text or caption';
  search.setAttribute('aria-label', 'Search the media library'); search.autocomplete = 'off';
  const bar = el('div', 'tr-mp__bar'); bar.append(search);
  let kind: MediaKind | '' = kinds.length === 1 ? kinds[0]! : '';
  if (kinds.length !== 1) {
    const group = el('div', 'tr-mp__kinds');
    group.setAttribute('role', 'group'); group.setAttribute('aria-label', 'Kind of file');
    const offered = kinds.length ? kinds : ['image', 'video', 'pdf', 'audio', 'other'] as MediaKind[];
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
  const status = el('p', 'tr-mp__status'); status.setAttribute('role', 'status');
  const more = button('Show more', 'tr-mp__more'); more.hidden = true;
  const body = el('div', 'tr-mp__body'); body.append(grid, status, more);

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
    const meta = [item.width && item.height ? `${item.width} × ${item.height}` : '', sizeText(item.size_bytes)].filter(Boolean).join(' · ');
    tile.append(thumbnail(item), el('span', 'tr-mp__name', label), el('span', 'tr-mp__meta', readiness.selectable ? meta || extension(item) : readiness.state === 'failed' ? 'Unavailable' : 'Not ready yet'));
    const mark = Object.hasOwn(marks, item.id) ? String(marks[item.id]).slice(0, 24) : '';
    if (mark) tile.append(el('span', 'tr-mp__mark', mark));
    if (multiple) tile.append(el('span', 'tr-mp__check', '✓'));
    tile.setAttribute('aria-label', [label, mark, readiness.selectable ? '' : readiness.state === 'failed' ? 'unavailable' : 'not ready yet'].filter(Boolean).join(', '));
    if (!readiness.selectable) { tile.setAttribute('aria-disabled', 'true'); if (readiness.message) tile.title = readiness.message; }
    if (mediaKind(item) === 'video') {
      const video = tile.querySelector('video');
      const play = () => { if (video) void video.play().catch(() => {}); };
      const stop = () => { if (video) { video.pause(); video.currentTime = 0.5; } };
      tile.addEventListener('mouseenter', play); tile.addEventListener('mouseleave', stop);
      tile.addEventListener('focus', play); tile.addEventListener('blur', stop);
    }
    tile.addEventListener('click', () => choose(item, tile));
    li.append(tile);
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
      status.textContent = items.length ? '' : search.value.trim() ? 'Nothing matches. Try other words.' : 'There are no files here yet. Upload one first.';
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
    settle(value);
    if (dialog.open) dialog.close();
    dialog.remove();
    opener?.focus?.();
  };
  function choose(item: Media, tile: HTMLButtonElement) {
    const readiness = mediaReadiness(item);
    if (!readiness.selectable) { status.textContent = readiness.message ?? `${mediaLabel(item)} cannot be chosen yet.`; return; }
    if (!multiple) return finish([item]);
    if (chosen.has(item.id)) chosen.delete(item.id); else chosen.set(item.id, item);
    tile.setAttribute('aria-selected', String(chosen.has(item.id)));
    updateCount();
  }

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
  body.addEventListener('scroll', () => { if (body.scrollTop + body.clientHeight >= body.scrollHeight - 200) void load(false); });
  close.addEventListener('click', () => finish(null));
  cancel.addEventListener('click', () => finish(null));
  confirm.addEventListener('click', () => finish([...items.filter(item => chosen.has(item.id)), ...[...chosen.values()].filter(item => !items.includes(item))]));
  dialog.addEventListener('cancel', (event) => { event.preventDefault(); finish(null); });
  options.signal?.addEventListener('abort', () => finish(null), { once: true });

  const opener = document.activeElement as HTMLElement | null;
  document.body.append(dialog);
  if (typeof dialog.showModal === 'function') dialog.showModal(); else dialog.setAttribute('open', '');
  search.focus();
  updateCount();
  void load(true);
  return result;
}
