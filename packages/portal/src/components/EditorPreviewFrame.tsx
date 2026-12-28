// Read-only editor preview of a page, scaled to fit its panel like the page
// editor's canvas: a device width wider than the panel is shrunk with a CSS
// transform, so the page's own media queries see the chosen width. Used by
// the header, footer, global block and page-template editor, whose trees only
// render as part of a page.
//
// A new revision loads in a second, hidden frame while the current one stays
// on screen, and is swapped in once it has loaded (as the page editor's
// canvas does), so a save never blanks the preview.

import { useEffect, useRef, useState } from 'react';
import { breakpointPreviewWidth, resolveBreakpointWidths, type Breakpoint, type ResponsiveBreakpoints } from '@typeroll/shared';
import { editorCanvasSandbox } from '../lib/editor-canvas-frame';
import { useContentT } from './content-i18n';

interface Props {
  /** The editor preview route of the page (lib/site-urls pagePreviewUrl). */
  previewUrl: string;
  /** The isolated canvas origin, when the deployment has one. */
  previewOrigin?: string | null;
  title: string;
  activeBp: Breakpoint;
  responsiveBreakpoints?: ResponsiveBreakpoints | null;
  /** Changing it loads the page again, e.g. after a save. */
  revision: number;
}

export function editorPreviewSrc(previewUrl: string): string {
  // embed=1: the editor canvas view without the preview banner, scripts off.
  return previewUrl + (previewUrl.includes('?') ? '&' : '?') + 'embed=1';
}

/** The frame on screen and the one loading behind it, by revision. */
export interface PreviewFrames { shown: number; pending: number | null; shownLoaded: boolean }

/** A new revision: replaces a frame that has not loaded yet, else loads behind the one on screen. */
export function requestPreviewRevision(frames: PreviewFrames, revision: number): PreviewFrames {
  if (revision === frames.shown || revision === frames.pending) return frames;
  if (!frames.shownLoaded) return { shown: revision, pending: null, shownLoaded: false };
  return { ...frames, pending: revision };
}

/** A frame finished loading: the one on screen is ready, or the pending one takes its place. */
export function previewFrameLoaded(frames: PreviewFrames, revision: number): PreviewFrames {
  if (revision === frames.shown) return frames.shownLoaded ? frames : { ...frames, shownLoaded: true };
  if (revision === frames.pending) return { shown: revision, pending: null, shownLoaded: true };
  return frames;
}

export default function EditorPreviewFrame({ previewUrl, previewOrigin, title, activeBp, responsiveBreakpoints, revision }: Props) {
  const t = useContentT();
  const panelRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [frames, setFrames] = useState<PreviewFrames>({ shown: revision, pending: null, shownLoaded: false });
  useEffect(() => {
    const element = panelRef.current;
    if (!element || typeof ResizeObserver === 'undefined') return;
    const measure = () => setSize({ w: element.clientWidth, h: element.clientHeight });
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    measure();
    return () => observer.disconnect();
  }, []);
  // A newer revision asked for while one loads replaces it behind the frame on screen.
  useEffect(() => setFrames((current) => requestPreviewRevision(current, revision)), [revision]);
  const loading = !frames.shownLoaded || frames.pending !== null;

  const width = breakpointPreviewWidth(activeBp, resolveBreakpointWidths(responsiveBreakpoints));
  const numericWidth = typeof width === 'number' ? width : null;
  const scale = numericWidth && size.w > 0 ? Math.min(1, size.w / numericWidth) : 1;
  const frameWidth = numericWidth ? `${numericWidth}px` : '100%';
  const frameHeight = numericWidth && size.h > 0 ? `${size.h / scale}px` : '100%';

  return (
    <div ref={panelRef} className="editor-preview-frame">
      {loading && <p className="block-editor__canvas-status" aria-hidden="true">{t(frames.shownLoaded ? 'content.editor.canvas.updating' : 'content.editor.canvas.loading')}</p>}
      <div className="editor-preview-frame__page" style={{
        width: frameWidth, height: frameHeight,
        transform: scale < 1 ? `scale(${scale})` : undefined,
      }}>
        {/* A new frame per revision: reloading inside the sandbox can drop the session cookie. */}
        {[frames.shown, frames.pending].map((frameRevision) => {
          if (frameRevision === null) return null;
          const onScreen = frameRevision === frames.shown;
          return <iframe
            key={frameRevision}
            src={editorPreviewSrc(previewUrl)}
            title={onScreen ? title : t('content.editor.canvas.frame_updating', { title })}
            sandbox={editorCanvasSandbox(previewOrigin)}
            aria-busy={loading}
            aria-hidden={onScreen ? undefined : true}
            tabIndex={onScreen ? undefined : -1}
            data-pending={onScreen ? undefined : 'true'}
            onLoad={() => setFrames((current) => previewFrameLoaded(current, frameRevision))}
          />;
        })}
      </div>
    </div>
  );
}
