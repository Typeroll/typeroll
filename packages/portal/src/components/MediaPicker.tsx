import { useEffect, useId, useState } from 'react';
import type { Media } from '@typeroll/shared';
import { mediaReadiness, privateMediaReferences } from '../lib/media/readiness';
import { finalizedMediaRecord, finalizeUpload, MediaFinalizeError, type UploadInfo } from '../lib/media/client-upload';
import { mediaKind, MediaThumb, mediaThumbStyles, thumbnailSource, type MediaKind } from './MediaThumb';
import { openMediaPicker } from '../lib/media/media-picker-dialog';

/** What a field takes: an image, a video, a sound, or any file. */
export type PickerKind = 'image' | 'video' | 'audio' | 'any';
const KINDS: Record<PickerKind, MediaKind[] | undefined> = { image: ['image'], video: ['video'], audio: ['audio'], any: undefined };
const ACCEPT: Record<PickerKind, string> = { image: 'image/*', video: 'video/mp4,video/webm', audio: '', any: 'image/*,application/pdf,video/mp4,video/webm' };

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
}

// Compact field used inside other forms (page editor inspector, block type
// preview data) to pick an image, a video or any file from the media library
// (the shared media picker), upload one, or type an address.
export default function MediaPicker({ value, onChange, siteId, id, label, theme = 'light', kind = 'image' }: Props) {
  const fallbackId = useId(), buttonId = id ?? `media-${fallbackId}`, addressId = `${buttonId}-address`, selectionId = `${buttonId}-selection`;
  const [open, setOpen] = useState(false);
  // Files this field has picked or uploaded, to show the chosen one.
  const [items, setItems] = useState<Media[]>([]);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [phase, setPhase] = useState<'uploading' | 'verifying'>('uploading');
  const [pendingUpload, setPendingUpload] = useState<UploadInfo | null>(null);
  const [canRetry, setCanRetry] = useState(false);
  const selected = items.find(item => item.cdn_url === value);
  const noun = kind === 'any' ? 'file' : kind;
  const action = `${value ? 'Change' : 'Choose'} ${noun}`;
  const addressLabel = label ? `${label} address` : `${kind === 'image' ? 'Image' : kind === 'video' ? 'Video' : 'File'} address`;

  // The chosen library file's own record, for its thumbnail and readiness.
  useEffect(() => {
    const [reference] = privateMediaReferences(value);
    if (!reference || reference.siteId !== siteId || items.some(item => item.cdn_url === value)) return;
    let cancelled = false;
    fetch(`/api/sites/${encodeURIComponent(siteId)}/media/${encodeURIComponent(reference.mediaId)}`)
      .then(response => response.ok ? response.json() as Promise<Media> : null)
      .then(item => { if (!cancelled && item?.id && item.cdn_url === value) setItems(current => [item, ...current.filter(other => other.id !== item.id)]); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [value, siteId]);

  async function choose() {
    setOpen(true); setError(null);
    try {
      const [item] = await openMediaPicker({ siteId, kinds: KINDS[kind], title: `${action} from the media library`, selected: value ? [value] : [] }) ?? [];
      if (!item) return;
      setItems(current => [item, ...current.filter(other => other.id !== item.id)]);
      onChange(item.cdn_url);
    } finally { setOpen(false); }
  }

  async function uploadFile(file: File) {
    setUploading(true);
    setPhase('uploading');
    setError(null);
    setCanRetry(false);
    setPendingUpload(null);
    try {
      const presign = await fetch(`/api/sites/${siteId}/media/upload-url`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ filename: file.name, contentType: file.type, size: file.size }),
      });
      const data = await presign.json();
      if (!presign.ok) throw new Error(data.error ?? 'Upload failed');
      const put = await fetch(data.uploadUrl, { method: 'PUT', body: file, headers: { 'Content-Type': file.type } });
      if (!put.ok) throw new Error(`Upload failed (${put.status})`);
      // Finalize verifies the file (and sanitizes SVG). A refused file is
      // removed again and its reason shown instead of a broken image.
      const info = { finalizeUrl: data.finalizeUrl, mediaId: data.mediaId };
      setPendingUpload(info); setPhase('verifying');
      await finishUpload(info);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Upload failed');
      setCanRetry(e instanceof MediaFinalizeError && e.retryable);
    } finally {
      setUploading(false);
    }
  }

  async function finishUpload(info: UploadInfo) {
    await finalizeUpload(siteId, info);
    const media = await finalizedMediaRecord(siteId, info);
    setItems(current => [media, ...current.filter(item => item.id !== media.id)]);
    onChange(media.cdn_url);
    setPendingUpload(null); setCanRetry(false); setOpen(false);
  }

  async function retryVerification() {
    if (!pendingUpload || !canRetry) return;
    setUploading(true); setPhase('verifying'); setError(null); setCanRetry(false);
    try { await finishUpload(pendingUpload); }
    catch (error) {
      setError(error instanceof Error ? error.message : 'Verification failed');
      setCanRetry(error instanceof MediaFinalizeError && error.retryable);
    } finally { setUploading(false); }
  }

  return (
    <div className={`media-picker media-picker--${theme}`}>
      <div className="media-picker__row">
        <button id={buttonId} type="button" className="media-picker__btn" 
          aria-label={id ? undefined : label ? `${label}: ${action}` : `${action}${selected ? `: ${selected.filename}` : ''}`}
          aria-describedby={value ? selectionId : undefined} aria-haspopup="dialog" disabled={uploading || open} onClick={() => void choose()}>
          {action}
        </button>
        {ACCEPT[kind] && <label className="media-picker__btn">
          {uploading ? phase === 'verifying' ? 'Verifying upload…' : 'Uploading…' : 'Upload'}
          <input
            type="file"
            aria-label={`Upload ${noun}`}
            accept={ACCEPT[kind]}
            className="media-picker__file"
            disabled={uploading}
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void uploadFile(f);
              e.target.value = '';
            }}
          />
        </label>}
        {value && <button type="button" className="media-picker__btn" disabled={uploading} onClick={() => onChange('')}>Remove</button>}
      </div>

      {kind === 'image' && <p className="media-picker__note">Upload your original image. Typeroll prepares smaller website versions automatically in the background or when you publish.</p>}
      {value && <div id={selectionId}><p className="media-picker__note">{selected?.filename ?? `Selected ${noun}`}</p><Selected value={value} items={items} kind={kind} /></div>}
      <details className="media-picker__advanced">
        <summary>Use a URL instead</summary>
        <label htmlFor={addressId}>{addressLabel}</label>
        <input id={addressId} aria-label={addressLabel} type="text" inputMode="url" value={value} disabled={uploading}
          onChange={(e) => onChange(e.target.value)} placeholder="https://…" className="media-picker__input" />
      </details>
      {canRetry && pendingUpload && <button type="button" className="media-picker__btn" disabled={uploading} onClick={() => void retryVerification()}>Retry verification</button>}
      {error && <p role="alert" className="media-picker__error">{error}</p>}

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
        .media-picker__note { margin: 0; font-size: .85rem; }
        .media-picker--light .media-picker__note { color: var(--color-text-muted); }
        .media-picker--dark .media-picker__note { color: #d4d4d8; }
        .media-picker__chosen { max-width: 100%; max-height: 120px; width: auto; border-radius: 6px; border: 1px solid #52525b; }
        .media-picker__file-chosen { display: flex; gap: .5rem; align-items: center; font-size: .8rem; }
        .media-picker__file-chosen .mthumb { width: 48px; }
        ${mediaThumbStyles}
      `}</style>
    </div>
  );
}

/** The chosen file: an image or a playable video, or the file's thumbnail and name. */
function Selected({ value, items, kind }: { value: string; items: Media[]; kind: PickerKind }) {
  const item = items.find((m) => m.cdn_url === value);
  if (item && !mediaReadiness(item).selectable) return <p className="media-picker__error" role="status">{mediaReadiness(item).message}</p>;
  const shown = item ? mediaKind(item) : kind === 'video' || /\.(mp4|webm|mov|m4v)(?:$|[?#])/i.test(value) ? 'video' : kind === 'image' || /\.(png|jpe?g|gif|webp|avif|svg)(?:$|[?#])/i.test(value) ? 'image' : 'other';
  if (shown === 'image') return <img className="media-picker__chosen" src={item ? thumbnailSource(item, 240) : value} alt="" />;
  if (shown === 'video') return <video className="media-picker__chosen" src={value} controls muted playsInline preload="metadata" />;
  return item ? <div className="media-picker__file-chosen"><MediaThumb item={item} size={48} /><span>{item.filename}</span></div> : null;
}
