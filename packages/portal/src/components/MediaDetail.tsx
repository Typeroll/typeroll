import { useEffect, useState } from 'react';
import { announceSaved } from './saved-notice';
import { mediaKind, MediaThumb, mediaThumbStyles } from './MediaThumb';
import { X, Copy, Trash2, ExternalLink } from 'lucide-react';
import { publicMediaUrl } from '../lib/media/presentation';
import type { Media } from '@typeroll/shared';
import { mediaReadiness } from '../lib/media/readiness';
import { createMediaVariant, deleteMediaFile } from '../lib/media/media-actions';
import { openMediaPicker } from '../lib/media/media-picker-dialog';

interface Props {
  siteId: string;
  item: Media;
  onClose: () => void;
  onUpdated: (next: Media) => void;
  onDeleted: () => void;
  /** A variant made from this file was saved. */
  onCreated?: (created: Media) => void;
  /** Publishing a PDF is a Site admin action, like a deploy; the route enforces it too. */
  canPublishFiles?: boolean;
}

type Status = 'idle' | 'saving' | 'saved' | 'error';

function bytes(n?: number): string {
  if (!n) return '—';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} kB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

export default function MediaDetail({ siteId, item, onClose, onUpdated, onDeleted, onCreated, canPublishFiles = false }: Props) {
  const [draft, setDraft] = useState<Media>(item);
  const [status, setStatus] = useState<Status>('idle');
  const [error, setError] = useState<string | null>(null);
  // A variant or delete dialog is open over the drawer; Escape and clicks belong to it.
  const [busy, setBusy] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [publicationError, setPublicationError] = useState('');

  // Keep draft in sync if the parent passes a different item (clicking another
  // thumbnail without closing the drawer first).
  useEffect(() => {
    setDraft(item);
    setStatus('idle');
    setError(null);
    setPublicationError('');
  }, [item.id]);

  // Esc closes.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape' && !busy) onClose();
    }
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose, busy, publishing]);

  function patch<K extends keyof Media>(key: K, value: Media[K]) {
    setDraft((d) => ({ ...d, [key]: value }));
  }

  async function save() {
    setStatus('saving');
    setError(null);
    try {
      const res = await fetch(`/api/sites/${siteId}/media/${item.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          filename: draft.filename,
          ...(draft.public_path !== item.public_path ? { public_path: draft.public_path?.trim() || null } : {}),
          alt_text: draft.alt_text ?? '',
          title: draft.title ?? '',
          caption: draft.caption ?? '',
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? 'Save failed');
      setStatus('saved');
      onUpdated(draft);
      announceSaved();
      window.setTimeout(() => setStatus('idle'), 1200);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Save failed');
      setStatus('error');
    }
  }

  async function publishFile() {
    setPublishing(true); setPublicationError('');
    try {
      const response = await fetch(`/api/sites/${encodeURIComponent(siteId)}/media/${encodeURIComponent(item.id)}/publish`, { method: 'POST' });
      const result = await response.json();
      // Even an unsuccessful verification may have made a public copy. Refresh
      // its pending state so the panel never calls that file private.
      const refreshed = await fetch(`/api/sites/${encodeURIComponent(siteId)}/media/${encodeURIComponent(item.id)}`).catch(() => null);
      if (refreshed?.ok) {
        const next: Media = await refreshed.json();
        setDraft(current => ({ ...current, file_publication: next.file_publication, source_aliases: next.source_aliases }));
        onUpdated(next);
      }
      if (!response.ok) throw new Error(result.error || 'The PDF could not be published.');
      if (!refreshed?.ok) throw new Error('The file was published. Close and reopen its details to see its public link.');
    } catch (error) { setPublicationError(error instanceof Error ? error.message : 'The PDF could not be published.'); }
    finally { setPublishing(false); }
  }

  // Shows where the file is used first, and offers another file in its place.
  async function destroy() {
    setError(null); setBusy(true);
    try {
      const outcome = await deleteMediaFile({ siteId, item,
        pickReplacement: async (kind) => (await openMediaPicker({ siteId, kinds: [kind], title: 'Choose the file to show instead', manage: false }))?.[0] ?? null });
      if (!outcome) return;
      if ('deleted' in outcome && outcome.warnings.length) window.alert(`Deleted "${item.filename}".\n\n${outcome.warnings.join('\n\n')}`);
      onDeleted();
    } finally { setBusy(false); }
  }

  async function variant() {
    setError(null); setBusy(true);
    try {
      const created = await createMediaVariant({ siteId, item: draft });
      if (created) onCreated?.(created);
    } finally { setBusy(false); }
  }

  function copy(value: string) {
    navigator.clipboard?.writeText(value);
  }

  const publicUrl = publicMediaUrl(item);
  const readiness = mediaReadiness(item);
  const ready = readiness.selectable;
  const kind = mediaKind(item);
  const isImage = kind === 'image';
  const dimensions =
    draft.width && draft.height ? `${draft.width} × ${draft.height} px` : '—';

  return (
    <>
      <div className="mdetail__backdrop" onClick={() => !busy && !publishing && onClose()} aria-hidden />
      <aside className="mdetail" role="dialog" aria-label={`Media: ${item.filename}`}>
        <header className="mdetail__head">
          <button type="button" className="mdetail__close" onClick={onClose} aria-label="Close" disabled={busy || publishing}>
            <X size={18} />
          </button>
          <div className="mdetail__head-meta">
            <div className="mdetail__head-status">
              {status === 'saving' ? 'Saving…' :
               status === 'saved' ? <span style={{ color: 'var(--color-success)' }}>Saved</span> :
               status === 'error' ? <span style={{ color: 'var(--color-danger)' }}>{error}</span> :
               'Edit details'}
            </div>
          </div>
        </header>

        <div className={`mdetail__preview${kind === 'pdf' || !ready ? ' mdetail__preview--file' : ''}`}>
          {!ready ? <p role={readiness.state === 'failed' ? 'alert' : 'status'}>{readiness.message}</p> : isImage ? (
            <img
              src={item.cdn_url}
              alt={draft.alt_text ?? draft.filename}
              onLoad={(e) => {
                const img = e.currentTarget;
                if (!draft.width && img.naturalWidth) {
                  patch('width', img.naturalWidth);
                  patch('height', img.naturalHeight);
                }
              }}
            />
          ) : kind === 'video' ? (
            <video
              src={item.cdn_url}
              controls
              playsInline
              preload="metadata"
              aria-label={draft.title || draft.filename}
              onLoadedMetadata={(e) => {
                const video = e.currentTarget;
                if (!draft.width && video.videoWidth) {
                  patch('width', video.videoWidth);
                  patch('height', video.videoHeight);
                }
              }}
            />
          ) : kind === 'audio' ? (
            <div className="mdetail__nonimage"><MediaThumb item={item} size={96} /><audio src={item.cdn_url} controls preload="metadata" style={{ marginTop: 12, width: '100%' }} /></div>
          ) : (
            <div className="mdetail__nonimage">
              <div style={{ width: 96 }}><MediaThumb item={item} size={96} /></div>
              <div style={{ marginTop: 8, fontWeight: 500 }}>{item.mime_type ?? 'file'}</div>
              <a href={item.cdn_url} target="_blank" rel="noopener" style={{ marginTop: 8 }}>Preview {kind === 'pdf' ? 'the PDF' : 'the file'}</a>
            </div>
          )}
        </div>

        <div className="mdetail__body">
          <section className="mdetail__section">
            <div className="mdetail__label">{publicUrl ? 'Public' : item.file_publication?.state === 'pending' ? 'Public copy awaiting verification' : 'Private'}</div>
            {publicUrl ? <>
              <div className="mdetail__url">
                <code title={publicUrl}>{publicUrl}</code>
                <button type="button" onClick={() => copy(publicUrl)} title="Copy public URL" aria-label="Copy public URL" className="mdetail__icon-btn"><Copy size={14} /></button>
                <a href={publicUrl} target="_blank" rel="noopener noreferrer" title="Open public file" aria-label="Open public file" className="mdetail__icon-btn"><ExternalLink size={14} /></a>
              </div>
              <p className="mdetail__hint">Anyone with this link can open the file without signing in. This link stays available until the file is deleted.</p>
            </> : <>
              <p className="mdetail__hint">{!ready ? 'No verified file is available for preview or selection.' : item.file_publication?.state === 'pending' ? 'The copy may already be public. Retry publication to verify its address before sharing it.' : 'Preview is available to signed-in site members. It is not a public sharing link.'}</p>
              {kind === 'pdf' && canPublishFiles && <>
                <button type="button" className="btn" onClick={publishFile} disabled={publishing || busy || !ready || status === 'saving'}>{publishing ? 'Publishing and verifying…' : 'Publish PDF'}</button>
                <p className="mdetail__hint">Makes this PDF public on your organization’s media domain. No website build or image preparation is needed.</p>
              </>}
              {kind === 'pdf' && !canPublishFiles && ready && <p className="mdetail__hint">A Site administrator can publish this PDF.</p>}
              {kind !== 'pdf' && ready && <p className="mdetail__hint">Publish a page that uses this file to make it public.</p>}
            </>}
            {publicationError && <p role="alert" className="mdetail__hint">{publicationError}</p>}
            {ready && <a href={item.cdn_url} target="_blank" rel="noopener noreferrer">Open private preview</a>}
          </section>
          <section className="mdetail__section">
            <label className="mdetail__label" htmlFor="md-filename">Filename</label>
            <input
              id="md-filename"
              type="text"
              value={draft.filename}
              onChange={(e) => patch('filename', e.target.value)}
              className="mdetail__input"
            />
            <p className="mdetail__hint">Displayed in the library. Existing public links do not change.</p>
          </section>

          <section className="mdetail__section">
            <label className="mdetail__label" htmlFor="md-public-path">Public path</label>
            <input id="md-public-path" type="text" value={draft.public_path ?? ''}
              onChange={(e) => patch('public_path', e.target.value)} placeholder="/photo.jpg" className="mdetail__input" />
            <p className="mdetail__hint">Leave blank to use the filename in the root. Folders are optional. Changes apply when you publish; older public links keep working.</p>
          </section>

          <section className="mdetail__section">
            <label className="mdetail__label" htmlFor="md-alt">Alt text <span className="mdetail__tag">SEO + a11y</span></label>
            <textarea
              id="md-alt"
              rows={2}
              value={draft.alt_text ?? ''}
              onChange={(e) => patch('alt_text', e.target.value)}
              placeholder={kind === 'video' ? 'Describe what happens in the video, for screen readers and search engines.' : kind === 'image' ? "Describe what's in the image, for screen readers and search engines." : 'Describe the file, for screen readers and search engines.'}
              className="mdetail__input"
            />
          </section>

          <section className="mdetail__section">
            <label className="mdetail__label" htmlFor="md-title">Title</label>
            <input
              id="md-title"
              type="text"
              value={draft.title ?? ''}
              onChange={(e) => patch('title', e.target.value)}
              placeholder="Optional — shown on hover and in some lightboxes."
              className="mdetail__input"
            />
          </section>

          <section className="mdetail__section">
            <label className="mdetail__label" htmlFor="md-caption">Caption</label>
            <textarea
              id="md-caption"
              rows={2}
              value={draft.caption ?? ''}
              onChange={(e) => patch('caption', e.target.value)}
              placeholder="Optional — rendered under the image when the AI inserts it."
              className="mdetail__input"
            />
          </section>

          <section className="mdetail__section mdetail__meta">
            <dl>
              <div><dt>Dimensions</dt><dd>{dimensions}</dd></div>
              <div><dt>Size</dt><dd>{bytes(draft.size_bytes)}</dd></div>
              <div><dt>Type</dt><dd>{draft.mime_type ?? '—'}</dd></div>
              <div><dt>Uploaded</dt><dd>{draft.created_at ? new Date(draft.created_at).toLocaleString() : '—'}</dd></div>
            </dl>
          </section>

        </div>

        <footer className="mdetail__foot">
          <button type="button" className="btn btn--ghost btn--sm mdetail__delete" onClick={() => void destroy()} disabled={busy || publishing}>
            <Trash2 size={14} /> Delete…
          </button>
          {ready && <button type="button" className="btn btn--ghost btn--sm" onClick={() => void variant()} disabled={busy || publishing}>
            {isImage ? 'Create variant and crop…' : 'Create variant…'}
          </button>}
          <div style={{ flex: 1 }} />
          <button type="button" className="btn btn--secondary" onClick={onClose} disabled={busy || publishing}>Cancel</button>
          <button type="button" className="btn" onClick={save} disabled={status === 'saving' || busy || publishing}>
            {status === 'saving' ? 'Saving…' : 'Save'}
          </button>
        </footer>

        <style>{`${mediaThumbStyles}
          .mdetail__backdrop {
            position: fixed; inset: 0; z-index: 90;
            background: rgba(8,8,10,0.4);
            animation: md-fade-in 140ms ease;
          }
          @keyframes md-fade-in { from { opacity: 0 } to { opacity: 1 } }
          .mdetail {
            position: fixed; top: 0; right: 0; bottom: 0; z-index: 100;
            width: min(560px, 100vw); height: 100dvh; box-sizing: border-box;
            background: var(--color-surface);
            box-shadow: -24px 0 60px -12px rgba(0,0,0,0.25);
            display: flex; flex-direction: column;
            animation: md-slide-in 220ms cubic-bezier(.2,.7,.3,1);
          }
          @keyframes md-slide-in {
            from { transform: translateX(100%) }
            to   { transform: translateX(0) }
          }
          .mdetail__head {
            flex-shrink: 0;
            display: flex; align-items: center; gap: 0.75rem;
            padding: 0.9rem 1.1rem;
            border-bottom: 1px solid var(--color-border);
            background: var(--color-surface);
          }
          .mdetail__close {
            background: none; border: 0; padding: 0.25rem; cursor: pointer;
            color: var(--color-text-muted); border-radius: var(--radius-sm);
            display: inline-flex;
          }
          .mdetail__close:hover { color: var(--color-text); background: var(--color-bg); }
          .mdetail__head-meta { flex: 1; }
          .mdetail__head-status { font-size: 0.9rem; color: var(--color-text-muted); }
          .mdetail__preview {
            background: linear-gradient(135deg, #f3f4f6 25%, #e5e7eb 25%, #e5e7eb 50%, #f3f4f6 50%, #f3f4f6 75%, #e5e7eb 75%);
            background-size: 16px 16px;
            display: flex; align-items: center; justify-content: center;
            padding: 1rem;
            min-height: 240px;
            max-height: 40vh;
          }
          .mdetail__preview--file { min-height: 0; background: var(--color-bg); padding: 0.75rem; }
          .mdetail__preview--file .mdetail__nonimage > div:first-child { display: none; }
          .mdetail__preview video { display:block; max-width:100%; max-height:60vh; margin:0 auto; background:#000; }
          .mdetail__preview img {
            max-width: 100%; max-height: calc(40vh - 2rem);
            object-fit: contain;
            box-shadow: 0 4px 14px -4px rgba(0,0,0,0.18);
            border-radius: 4px;
            background: white;
          }
          .mdetail__nonimage { text-align: center; color: var(--color-text-muted); }
          .mdetail__body {
            flex: 1; min-height: 0; overflow-y: auto;
            padding: 1.25rem 1.1rem;
            display: flex; flex-direction: column; gap: 1.1rem;
          }
          .mdetail__section { display: flex; flex-direction: column; gap: 0.35rem; }
          .mdetail__label {
            font-size: 0.78rem; font-weight: 600;
            text-transform: uppercase; letter-spacing: 0.06em;
            color: var(--color-text-muted);
            display: inline-flex; align-items: center; gap: 0.5rem;
          }
          .mdetail__tag {
            font-size: 0.62rem; font-weight: 500; padding: 1px 5px;
            background: var(--color-bg); border: 1px solid var(--color-border);
            border-radius: 999px; color: var(--color-text-muted);
            letter-spacing: 0.04em;
          }
          .mdetail__input {
            width: 100%;
            padding: 0.5rem 0.7rem;
            border: 1px solid var(--color-border);
            border-radius: var(--radius-md);
            background: var(--color-bg);
            font: inherit; color: inherit;
            outline: none;
            transition: border-color 120ms ease;
          }
          .mdetail__input:focus { border-color: var(--color-primary); }
          .mdetail__hint {
            font-size: 0.78rem; color: var(--color-text-muted);
            margin: 0;
          }
          .mdetail__meta dl { margin: 0; display: grid; grid-template-columns: 1fr 1fr; gap: 0.5rem 1rem; }
          .mdetail__meta dt { font-size: 0.72rem; text-transform: uppercase; letter-spacing: 0.06em; color: var(--color-text-muted); margin-bottom: 2px; }
          .mdetail__meta dd { margin: 0; font-size: 0.88rem; font-weight: 500; }
          .mdetail__url {
            display: flex; align-items: center; gap: 0.4rem;
            border: 1px solid var(--color-border);
            border-radius: var(--radius-md);
            background: var(--color-bg);
            padding: 0.35rem 0.5rem;
          }
          .mdetail__url code {
            flex: 1; font-size: 0.76rem;
            overflow: hidden; white-space: nowrap; text-overflow: ellipsis;
            font-family: var(--font-mono);
          }
          .mdetail__icon-btn {
            background: none; border: 0; cursor: pointer;
            color: var(--color-text-muted);
            padding: 0.25rem; border-radius: var(--radius-sm);
            display: inline-flex;
          }
          .mdetail__icon-btn:hover { color: var(--color-text); background: var(--color-surface); text-decoration: none; }
          .mdetail__foot {
            flex-shrink: 0;
            display: flex; align-items: center; gap: 0.6rem;
            padding: 0.85rem 1.1rem;
            border-top: 1px solid var(--color-border);
            background: var(--color-surface);
          }
          .mdetail__delete {
            color: var(--color-danger);
          }
          .mdetail__delete:hover { background: color-mix(in srgb, var(--color-danger) 8%, transparent); }
          @media (max-width: 600px) {
            .mdetail__preview { max-height: 30vh; }
          }
        `}</style>
      </aside>
    </>
  );
}
