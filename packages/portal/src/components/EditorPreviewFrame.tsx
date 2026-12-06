// Read-only editor preview of a page, scaled to fit its panel like the page
// editor's canvas: a device width wider than the panel is shrunk with a CSS
// transform, so the page's own media queries see the chosen width. Used by
// the header, footer, global block and page-template editor, whose trees only
// render as part of a page.

import { useEffect, useRef, useState } from 'react';
import { breakpointPreviewWidth, resolveBreakpointWidths, type Breakpoint, type ResponsiveBreakpoints } from '@typeroll/shared';
import { editorCanvasSandbox } from '../lib/editor-canvas-frame';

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

export default function EditorPreviewFrame({ previewUrl, previewOrigin, title, activeBp, responsiveBreakpoints, revision }: Props) {
  const panelRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    const element = panelRef.current;
    if (!element || typeof ResizeObserver === 'undefined') return;
    const measure = () => setSize({ w: element.clientWidth, h: element.clientHeight });
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    measure();
    return () => observer.disconnect();
  }, []);
  useEffect(() => setLoading(true), [revision]);

  const width = breakpointPreviewWidth(activeBp, resolveBreakpointWidths(responsiveBreakpoints));
  const numericWidth = typeof width === 'number' ? width : null;
  const scale = numericWidth && size.w > 0 ? Math.min(1, size.w / numericWidth) : 1;
  const frameWidth = numericWidth ? `${numericWidth}px` : '100%';
  const frameHeight = numericWidth && size.h > 0 ? `${size.h / scale}px` : '100%';

  return (
    <div ref={panelRef} className="editor-preview-frame">
      <div className="editor-preview-frame__page" style={{
        width: frameWidth, height: frameHeight,
        transform: scale < 1 ? `scale(${scale})` : undefined,
      }}>
        {/* A new frame per revision: reloading inside the sandbox can drop the session cookie. */}
        <iframe
          key={revision}
          src={editorPreviewSrc(previewUrl)}
          title={title}
          sandbox={editorCanvasSandbox(previewOrigin)}
          aria-busy={loading}
          onLoad={() => setLoading(false)}
        />
      </div>
    </div>
  );
}
