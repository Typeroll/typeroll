import { useEffect, useId, useState } from 'react';
import type { Media } from '@typeroll/shared';
import { mediaReadiness, privateMediaReferences } from '../lib/media/readiness';
import { mediaKind, MediaThumb, mediaThumbStyles, thumbnailSource, type MediaKind } from './MediaThumb';
import { openMediaPicker } from '../lib/media/media-picker-dialog';
import { openMediaDetail } from '../lib/media/media-detail-dialog';
import { replaceDeletedFile } from '../lib/media/media-actions';
import { LIBRARY_ACCEPT, LIBRARY_ACCEPT_ALL } from '../lib/media/library-upload';
import { heicWarning } from '../lib/media/image-content';
import { knownMedia, mediaChanged, onMediaChanged, rememberMedia } from '../lib/media/media-records';
import { knownText, mediaT, type MediaTranslator } from '../lib/media/media-words';
import { useMediaWords } from './use-media-words';
import type { Labels } from '../i18n/client';

/** What a field takes: an image, a video, a sound, or any file. */
export type PickerKind = 'image' | 'video' | 'audio' | 'any';
const KINDS: Record<PickerKind, MediaKind[] | undefined> = { image: ['image'], video: ['video'], audio: ['audio'], any: undefined };
const ACCEPT: Record<PickerKind, string> = { image: LIBRARY_ACCEPT.image, video: LIBRARY_ACCEPT.video, audio: LIBRARY_ACCEPT.audio, any: LIBRARY_ACCEPT_ALL };

interface Props {
  value: string;
  onChange: (url: string) => void;
  siteId: string;
  /** Id for the primary choose button, so a field label can point at it. */
  id?: string;
  /** Accessible field name when no external label points at the choose button. */
  label?: string;
  /** `dark` for the editors' dark panels. */
  theme?: 'light' | 'dark';
  /** What the field takes; the library shows only that, or every kind with a filter for `any`. */
  kind?: PickerKind;
  /** Leave out the note about uploading originals, for a form that says it once for several fields. */
  uploadNote?: boolean;
  /** The field's words in the person's language (labelsFor(language, 'media.')). Without them it follows the page's language. */
  labels?: Labels | null;
}

/** What the field takes, as its words are keyed. */
const NOUN: Record<PickerKind, 'image' | 'video' | 'audio' | 'file'> = { image: 'image', video: 'video', audio: 'audio', any: 'file' };

// Compact field used inside other forms (page editor inspector, block type
// preview data) to pick an image, a video or any file from the media library
// (the shared media picker), upload one, or type an address.
export default function MediaPicker({ value, onChange, siteId, id, label, theme = 'light', kind = 'image', uploadNote = true, labels }: Props) {
  const t = useMediaWords(labels);
  const fallbackId = useId(), buttonId = id ?? `media-${fallbackId}`, addressId = `${buttonId}-address`, selectionId = `${buttonId}-selection`;
  const [open, setOpen] = useState(false);
  // Files this field has picked or uploaded, to show the chosen one.
  const [items, setItems] = useState<Media[]>([]);
  const [error, setError] = useState<string | null>(null);
  // The chosen file was deleted (kept so it can be replaced).
  const [deleted, setDeleted] = useState<(Media & { deleted_at?: string; had_public_address?: boolean }) | null>(null);
  const selected = items.find(item => item.cdn_url === value);
  const noun = NOUN[kind];
  const action = t(`media.picker.${value ? 'change' : 'choose'}.${noun}`);
  const fromLibrary = t(`media.picker.${value ? 'change' : 'choose'}_from_library.${noun}`);
  // A HEIC picture is chosen: most visitors' browsers cannot show it.
  const heic = value ? heicWarning(selected ?? { name: value.split(/[?#]/)[0] }) : null;
  const addressLabel = label ? t('media.picker.address_of', { label }) : t(`media.picker.address.${noun}`);

  // The chosen library file's own record, for its thumbnail and readiness.
  useEffect(() => {
    const [reference] = privateMediaReferences(value);
    if (!reference || reference.siteId !== siteId || items.some(item => item.cdn_url === value)) return;
    let cancelled = false;
    const base = `/api/sites/${encodeURIComponent(siteId)}/media/${encodeURIComponent(reference.mediaId)}`;
    fetch(base)
      .then(async response => {
        if (response.ok) return { item: await response.json() as Media, removed: null };
        if (response.status !== 404) return null;
        // A deleted file has no record; its references say whether it was kept.
        const references = await fetch(`${base}/references`).then(answer => answer.ok ? answer.json() as Promise<{ deleted?: boolean; deleted_at?: string; filename?: string | null; had_public_address?: boolean }> : null);
        return references?.deleted ? { item: null, removed: { id: reference.mediaId, filename: references.filename ?? undefined, cdn_url: value, deleted_at: references.deleted_at, had_public_address: references.had_public_address } as Media & { deleted_at?: string; had_public_address?: boolean } } : null;
      })
      .then(result => {
        if (cancelled || !result) return;
        if (result.removed) { setDeleted(result.removed); return; }
        const item = result.item;
        if (!item?.id || item.cdn_url !== value) return;
        rememberMedia(item);
        setItems(current => [item, ...current.filter(other => other.id !== item.id)]);
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [value, siteId]);

  useEffect(() => onMediaChanged(changed => setItems(current => current.map(other => other.id === changed.id ? changed : other))), []);

  // A deleted file: point its old address and the places that use it at a new file.
  async function replaceDeleted(item: NonNullable<typeof deleted>) {
    setOpen(true); setError(null);
    try {
      const outcome = await replaceDeletedFile({ siteId, item, hadAddress: item.had_public_address,
        pickReplacement: async (fileKind) => (await openMediaPicker({ siteId, kinds: [fileKind], title: mediaT('media.dialog.replacement_title'), manage: false }))?.[0] ?? null });
      if (!outcome) return;
      const next = outcome.usages;
      setDeleted(null);
      if (next && typeof next !== 'string') { setItems(current => [next, ...current.filter(other => other.id !== next.id)]); onChange(next.cdn_url); }
      else if (typeof next === 'string') onChange(next);
      if (outcome.warnings.length) setError(outcome.warnings.join(' '));
    } finally { setOpen(false); }
  }

  async function choose() {
    setOpen(true); setError(null);
    try {
      const [item] = await openMediaPicker({ siteId, kinds: KINDS[kind], title: fromLibrary, selected: value ? [value] : [] }) ?? [];
      if (!item) return;
      rememberMedia(item);
      setItems(current => [item, ...current.filter(other => other.id !== item.id)]);
      onChange(item.cdn_url);
    } finally { setOpen(false); }
  }

  // The chosen library file's details: its name and descriptions, a variant, replacing it.
  async function edit(item: Media) {
    setOpen(true); setError(null);
    try {
      const outcome = await openMediaDetail({ siteId, item: knownMedia(item.cdn_url) ?? item, variantLabel: mediaT('media.picker.save_and_use'),
        pickReplacement: async (kind) => (await openMediaPicker({ siteId, kinds: [kind], title: mediaT('media.dialog.replacement_title'), manage: false }))?.[0] ?? null });
      if (outcome.action === 'closed' && outcome.changed) mediaChanged(outcome.item);
      else if (outcome.action === 'created') { rememberMedia(outcome.item); setItems(current => [outcome.item, ...current]); onChange(outcome.item.cdn_url); }
      else if (outcome.action === 'deleted') {
        const next = outcome.usages;
        if (next && typeof next !== 'string') { setItems(current => [next, ...current.filter(other => other.id !== next.id)]); onChange(next.cdn_url); }
        else onChange(typeof next === 'string' ? next : '');
      }
    } finally { setOpen(false); }
  }

  // The picker's upload form names and describes the file before it is sent.
  async function upload(file: File) {
    setOpen(true); setError(null);
    try {
      const [item] = await openMediaPicker({ siteId, kinds: KINDS[kind], file, title: fromLibrary }) ?? [];
      if (!item) return;
      rememberMedia(item);
      setItems(current => [item, ...current.filter(other => other.id !== item.id)]);
      onChange(item.cdn_url);
    } catch (e) {
      setError(e instanceof Error ? e.message : mediaT('media.picker.upload_failed'));
    } finally { setOpen(false); }
  }

  return (
    <div className={`media-picker media-picker--${theme}`}>
      <div className="media-picker__row">
        <button id={buttonId} type="button" className="media-picker__btn" 
          aria-label={id ? undefined : label ? `${label}: ${action}` : `${action}${selected ? `: ${selected.filename}` : ''}`}
          aria-describedby={value ? selectionId : undefined} aria-haspopup="dialog" disabled={open} onClick={() => void choose()}>
          {action}
        </button>
        {ACCEPT[kind] && <label className="media-picker__btn">
          {t('media.upload')}
          <input
            type="file"
            aria-label={t(`media.picker.upload.${noun}`)}
            accept={ACCEPT[kind]}
            className="media-picker__file"
            disabled={open}
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void upload(f);
              e.target.value = '';
            }}
          />
        </label>}
        {selected && <button type="button" className="media-picker__btn" disabled={open} aria-label={t('media.picker.edit_file', { filename: selected.filename })} onClick={() => void edit(selected)}>{t('media.edit')}</button>}
        {value && <button type="button" className="media-picker__btn" disabled={open} onClick={() => onChange('')}>{t('media.picker.remove')}</button>}
      </div>
      {/* Right under this field's buttons, so a refused upload is explained where it was started. */}
      {error && <p role="alert" className="media-picker__error">{knownText(error, t)}</p>}

      {deleted && deleted.cdn_url === value && <p role="status" className="media-picker__error">{deleted.filename ? t('media.picker.deleted_named', { filename: deleted.filename }) : t('media.picker.deleted')} <button type="button" className="media-picker__btn" disabled={open} onClick={() => void replaceDeleted(deleted)}>{t('media.replace_more')}</button></p>}
      {kind === 'image' && uploadNote && <p className="media-picker__note">{t('media.picker.upload_note')}</p>}
      {value && <div id={selectionId}><p className="media-picker__note">{selected?.filename ?? t(`media.picker.selected.${noun}`)}</p><Selected value={value} items={items} kind={kind} t={t} /></div>}
      {heic && <p className="media-picker__warning" role="note">{knownText(heic, t)}</p>}
      <details className="media-picker__advanced">
        <summary>{t('media.picker.use_url')}</summary>
        <label htmlFor={addressId}>{addressLabel}</label>
        <input id={addressId} aria-label={addressLabel} type="text" inputMode="url" value={value}
          onChange={(e) => onChange(e.target.value)} placeholder="https://…" className="media-picker__input" />
      </details>

      <style>{`
        .media-picker { display: grid; gap: 6px; min-width: 0; }
        .media-picker__advanced { font-size: .8rem; }
        .media-picker__advanced summary { cursor: pointer; }
        .media-picker__advanced label { display: block; margin-top: .5rem; }
        .media-picker__advanced .media-picker__input { box-sizing: border-box; margin-top: .25rem; }
        .media-picker__row { display: flex; flex-wrap: wrap; gap: 6px; min-width: 0; }
        .media-picker__input { flex: 1; min-width: 0; width: 100%; padding: .4rem .6rem; border-radius: 6px; font-size: .85rem; }
        .media-picker--light .media-picker__input { background: #fff; color: var(--color-text); border: 1px solid var(--color-border); }
        .media-picker--dark .media-picker__input { background: #1f1f23; color: #fafafa; border: 1px solid #3a3a42; }
        .media-picker__btn { display: inline-flex; align-items: center; padding: .3rem .6rem; font-size: .8rem; border-radius: 5px; cursor: pointer; }
        .media-picker--light .media-picker__btn { background: #fff; color: var(--color-text); border: 1px solid var(--color-border); }
        .media-picker--dark .media-picker__btn { background: #27272a; color: #f4f4f5; border: 1px solid #52525b; }
        .media-picker__btn:focus-visible { outline: 2px solid #818cf8; outline-offset: 2px; }
        .media-picker__btn:focus-within { outline: 2px solid #818cf8; outline-offset: 2px; }
        .media-picker__file { position: absolute; width: 1px; height: 1px; opacity: 0; overflow: hidden; }
        .media-picker__preview { max-height: 80px; max-width: 100%; width: auto; border-radius: 6px; border: 1px solid #52525b; }
        .media-picker__error { margin: 0; font-size: .8rem; color: ${theme === 'dark' ? '#fca5a5' : '#b91c1c'}; }
        .media-picker__warning { margin: 0; padding: .4rem .55rem; border-radius: 6px; font-size: .8rem; line-height: 1.4; ${theme === 'dark' ? 'background: #422006; color: #fde68a; border: 1px solid #854d0e;' : 'background: #fffbeb; color: #92400e; border: 1px solid #fcd34d;'} }
        .media-picker__note { margin: 0; font-size: .85rem; }
        .media-picker--light .media-picker__note { color: var(--color-text-muted); }
        .media-picker--dark .media-picker__note { color: #d4d4d8; }
        .media-picker__chosen { max-width: 100%; max-height: 120px; width: auto; border-radius: 6px; border: 1px solid #52525b; }
        .media-picker__audio { width: 100%; }
        .media-picker__file-chosen { display: flex; gap: .5rem; align-items: center; font-size: .8rem; }
        .media-picker__file-chosen .mthumb { width: 48px; }
        ${mediaThumbStyles}
      `}</style>
    </div>
  );
}

/** The chosen file: an image or a playable video, or the file's thumbnail and name. */
function Selected({ value, items, kind, t }: { value: string; items: Media[]; kind: PickerKind; t: MediaTranslator }) {
  const item = items.find((m) => m.cdn_url === value);
  if (item && !mediaReadiness(item).selectable) return <p className="media-picker__error" role="status">{knownText(mediaReadiness(item).message, t)}</p>;
  const shown = item ? mediaKind(item) : kind === 'video' || /\.(mp4|webm|mov|m4v)(?:$|[?#])/i.test(value) ? 'video' : kind === 'image' || /\.(png|jpe?g|gif|webp|avif|svg)(?:$|[?#])/i.test(value) ? 'image' : kind === 'audio' || /\.(mp3|m4a|ogg|oga)(?:$|[?#])/i.test(value) ? 'audio' : 'other';
  if (shown === 'image') return <img className="media-picker__chosen" src={item ? thumbnailSource(item, 240) : value} alt="" />;
  if (shown === 'video') return <video className="media-picker__chosen" src={value} controls muted playsInline preload="metadata" />;
  if (shown === 'audio') return <audio className="media-picker__audio" src={value} controls preload="metadata" />;
  return item ? <div className="media-picker__file-chosen"><MediaThumb item={item} size={48} t={t} /><span>{item.filename}</span></div> : null;
}
