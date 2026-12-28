// "Review changes" overlay — the trust layer of the buffer model. Shows
// the SAVED page and the DRAFT side by side (same preview renderer the
// editor uses; ?embed=1 overlays working copies, ?embed=1&saved=1
// renders the saved baseline) plus the structured diff from
// /pages/{id}/changes. This is how a human audits what an agent
// (or a colleague, or past-them) left in the
// draft before hitting Save.

import { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { CORE_BLOCK_TYPES, type BlockChange } from '@typeroll/shared';
import { englishContent, useContentT, type ContentT } from './content-i18n';
import { blockLabels, type BlockLabelTable } from '../i18n/block-labels';
import { editorCanvasSandbox, isEditorCanvasMessage, useEditorCanvasId } from '../lib/editor-canvas-frame';

interface Props {
  siteId: string;
  pageId: string;
  changesUrl?: string;
  /** Plain preview URL (saved view). The draft view appends embed=1. */
  previewUrl: string;
  previewOrigin?: string | null;
  onClose: () => void;
  /** The built-in block types' words in the person's interface language; English without it. */
  blockLabels?: BlockLabelTable | null;
}

interface Summary {
  has_working_copy: boolean;
  meta_changed: string[];
  block_changes: BlockChange[];
}

export const KIND_LABEL: Record<BlockChange['kind'], { label: string; color: string }> = {
  added: { label: 'Added', color: '#22c55e' },
  changed: { label: 'Changed', color: '#eab308' },
  moved: { label: 'Moved', color: '#818cf8' },
  removed: { label: 'Removed', color: '#f87171' },
};

const CORE_TYPES = new Map(CORE_BLOCK_TYPES.map(type => [type.id, type]));

/** One change as a chip reads it: "Changed: Heading (Subtitle)", with the block's own name when it has one. */
const KIND_KEY = { added: 'content.publish.review.added', changed: 'content.publish.review.changed', moved: 'content.publish.review.moved', removed: 'content.publish.review.removed' } as const;

export function changeLabel(change: BlockChange, t: ContentT = englishContent, labels?: BlockLabelTable | null): string {
  const type = blockLabels(labels).type(CORE_TYPES.get(change.type));
  const what = change.name || type?.label || change.type.replace(/^core\//, '');
  const fields = change.kind === 'changed' && change.fields?.length
    ? ` (${change.fields.map(field => field === 'name' ? t('content.common.name') : type?.schema?.find(entry => entry.name === field)?.label ?? field).join(', ')})` : '';
  return `${t(KIND_KEY[change.kind])}: ${what}${fields}`;
}

export default function ReviewChanges({ siteId, pageId, previewUrl, previewOrigin, onClose, changesUrl, blockLabels: labelTable }: Props) {
  const t = useContentT();
  const [summary, setSummary] = useState<Summary | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Phones show one version at a time: two stacked page renders would show only their headers.
  const [shown, setShown] = useState<'saved' | 'draft'>('draft');
  const leftRef = useRef<HTMLIFrameElement>(null);
  const rightRef = useRef<HTMLIFrameElement>(null);

  useEffect(() => {
    let cancelled = false;
    fetch(changesUrl ?? `/api/sites/${siteId}/pages/${pageId}/changes`)
      .then(async (r) => {
        if (!r.ok) throw new Error(t('content.publish.review.load_failed', { status: r.status }));
        return r.json() as Promise<Summary>;
      })
      .then((s) => { if (!cancelled) setSummary(s); })
      .catch((e) => { if (!cancelled) setError((e as Error).message); });
    return () => { cancelled = true; };
  }, [siteId, pageId, changesUrl]);

  const leftCanvasId = useEditorCanvasId('review-saved');
  const rightCanvasId = useEditorCanvasId('review-draft');

  // Scroll sync through the opaque-origin bridge. A mirrored scroll produces
  // its own event, so expected values suppress the echo.
  useEffect(() => {
    let expectedLeft: number | null = null;
    let expectedRight: number | null = null;
    const send = (frame: HTMLIFrameElement | null, canvasId: string | null, y: number): void => {
      if (!canvasId) return;
      frame?.contentWindow?.postMessage({
        channel: 'typeroll.editor-canvas', version: 1, canvas_id: canvasId, action: 'scroll', scroll_y: y,
      }, previewOrigin || '*');
    };
    const receive = (event: MessageEvent) => {
      const fromLeft = isEditorCanvasMessage(event, leftRef.current, leftCanvasId, previewOrigin);
      if (!fromLeft && !isEditorCanvasMessage(event, rightRef.current, rightCanvasId, previewOrigin)) return;
      const data = event.data as Record<string, unknown>;
      if (data.type !== 'scroll' || typeof data.scroll_y !== 'number') return;
      if (fromLeft) {
        if (expectedLeft !== null && Math.abs(expectedLeft - data.scroll_y) < 1) { expectedLeft = null; return; }
        expectedRight = data.scroll_y; send(rightRef.current, rightCanvasId, data.scroll_y);
      } else {
        if (expectedRight !== null && Math.abs(expectedRight - data.scroll_y) < 1) { expectedRight = null; return; }
        expectedLeft = data.scroll_y; send(leftRef.current, leftCanvasId, data.scroll_y);
      }
    };
    window.addEventListener('message', receive);
    return () => window.removeEventListener('message', receive);
  }, [leftCanvasId, rightCanvasId, previewOrigin]);

  // A modal dialog keeps Tab inside, makes the editor behind it inert and gives focus back when it closes.
  const dialogRef = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const opener = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
    if (typeof dialog.showModal === 'function') { try { dialog.showModal(); } catch { dialog.setAttribute('open', ''); } } else dialog.setAttribute('open', '');
    return () => {
      if (dialog.open) dialog.close?.();
      const target = opener?.isConnected ? opener : document.querySelector<HTMLElement>('.block-editor, .html-editor');
      target?.focus({ preventScroll: true });
    };
  }, []);

  const frameUrl = (query: string, canvasId: string) => previewUrl + (previewUrl.includes('?') ? '&' : '?') + `${query}&canvas=${encodeURIComponent(canvasId)}`;
  const changes = summary?.block_changes ?? [];

  return (
    <dialog ref={dialogRef} className="review-changes" style={overlay} aria-label={t('content.publish.review.title')}
      onCancel={(event) => { event.preventDefault(); onClose(); }}
      // Escape and the editor's own shortcuts stay out of the editor behind the dialog.
      onKeyDown={(event) => event.stopPropagation()}>
      <header className="review-changes__header" style={header}>
        <strong style={{ fontSize: '0.95rem' }}>{t('content.publish.review.title')}</strong>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', minWidth: 0, flex: 1 }}>
          {error && <span role="alert" style={{ color: '#f87171', fontSize: '.8rem' }}>{error}</span>}
          {summary && !summary.has_working_copy && (
            <span style={{ opacity: 0.7, fontSize: '.8rem' }}>{t('content.publish.review.none')}</span>
          )}
          {summary?.meta_changed.map((f) => (
            <span key={`m-${f}`} style={chip('#38bdf8')}>{t('content.publish.review.page_settings', { field: f.replaceAll('_', ' ') })}</span>
          ))}
          {changes.map((c, i) => (
            <span key={i} style={chip(KIND_LABEL[c.kind].color)} title={c.fields?.join(', ')}>
              {changeLabel(c, t, labelTable)}
            </span>
          ))}
        </div>
        <button type="button" onClick={onClose} style={closeBtn} title={t('content.publish.review.close_title')} aria-label={t('content.common.close')} autoFocus>
          <X size={16} aria-hidden="true" />
        </button>
      </header>
      <div className="review-changes__switch" role="group" aria-label={t('content.publish.review.version_to_show')}>
        <button type="button" aria-pressed={shown === 'saved'} onClick={() => setShown('saved')}>{t('content.common.saved')}</button>
        <button type="button" aria-pressed={shown === 'draft'} onClick={() => setShown('draft')}>{t('content.common.unsaved_changes')}</button>
      </div>
      <div className="review-changes__panes" style={panes} data-shown={shown}>
        <div style={pane} className="review-changes__pane--saved">
          <div style={paneLabel}>{t('content.common.saved')}</div>
          {leftCanvasId && <iframe ref={leftRef} src={frameUrl('embed=1&saved=1', leftCanvasId)} sandbox={editorCanvasSandbox(previewOrigin)} title={t('content.publish.review.saved_version')} style={frame} />}
        </div>
        <div style={pane} className="review-changes__pane--draft">
          <div style={{ ...paneLabel, color: '#fbbf24' }}>{t('content.publish.review.with_unsaved')}</div>
          {rightCanvasId && <iframe ref={rightRef} src={frameUrl('embed=1', rightCanvasId)} sandbox={editorCanvasSandbox(previewOrigin)} title={t('content.publish.review.unsaved_version')} style={frame} />}
        </div>
      </div>
      <style>{`
        .review-changes__header > strong, .review-changes__header > button { flex-shrink: 0; }
        .review-changes__switch { display: none; }
        @media (max-width: 700px) {
          .review-changes { height: 100dvh; }
          .review-changes__header { flex-wrap: wrap; }
          .review-changes__header > div { order: 3; flex-basis: 100% !important; max-height: 20dvh; overflow: auto; }
          .review-changes__header > button { margin-left: auto; min-width: 44px; min-height: 44px; }
          .review-changes__switch { display: flex; gap: 6px; padding: 6px 0.75rem; background: #18181b; border-bottom: 1px solid #2a2a30; }
          .review-changes__switch button { flex: 1; min-height: 44px; border-radius: 6px; cursor: pointer; font: inherit; font-size: 0.875rem; color: #d4d4d8; background: #1f1f23; border: 1px solid #34343a; }
          .review-changes__switch button[aria-pressed="true"] { color: #fff; background: #4f46e5; border-color: #4f46e5; }
          .review-changes__panes > div { min-height: 0; }
          .review-changes__panes[data-shown="saved"] .review-changes__pane--draft,
          .review-changes__panes[data-shown="draft"] .review-changes__pane--saved { display: none !important; }
        }
      `}</style>
    </dialog>
  );
}

const overlay: React.CSSProperties = {
  position: 'fixed', inset: 0, zIndex: 1000, background: '#111114',
  width: '100%', height: '100%', maxWidth: 'none', maxHeight: 'none', margin: 0, padding: 0, border: 0, color: '#fafafa',
  display: 'flex', flexDirection: 'column',
};
const header: React.CSSProperties = {
  display: 'flex', alignItems: 'center', gap: 12, padding: '0.5rem 0.75rem',
  borderBottom: '1px solid #2a2a30', color: '#fafafa', background: '#18181b',
};
const chip = (color: string): React.CSSProperties => ({
  display: 'inline-flex', alignItems: 'center', padding: '0.1rem 0.5rem',
  borderRadius: 999, fontSize: '.72rem', border: `1px solid ${color}`,
  color, whiteSpace: 'nowrap',
});
const closeBtn: React.CSSProperties = {
  display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
  width: 30, height: 30, borderRadius: 6, cursor: 'pointer',
  background: '#1f1f23', color: '#d4d4d8', border: '1px solid #2a2a30',
};
const panes: React.CSSProperties = { display: 'flex', flex: 1, minHeight: 0, gap: 1, background: '#2a2a30' };
const pane: React.CSSProperties = {
  flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', background: '#111114',
};
const paneLabel: React.CSSProperties = {
  padding: '0.3rem 0.6rem', fontSize: '.72rem', textTransform: 'uppercase',
  letterSpacing: '0.05em', color: '#a1a1aa', background: '#18181b',
};
const frame: React.CSSProperties = { flex: 1, border: 'none', background: '#fff', width: '100%' };
