import { useEffect, useRef } from 'react';
import { createPreviewRefreshQueue } from '../../lib/editor-preview-refresh';
import { onMediaChanged } from '../../lib/media/media-records';

export function usePreviewRefresh(refresh: () => void) {
  const callback = useRef(refresh); callback.current = refresh;
  const queue = useRef<ReturnType<typeof createPreviewRefreshQueue> | null>(null);
  if (!queue.current) queue.current = createPreviewRefreshQueue(() => callback.current());
  useEffect(() => () => queue.current?.dispose(), []);
  // A picture's details (its focal point, its alt text) show in the preview without a change to the page.
  useEffect(() => onMediaChanged(() => queue.current?.request()), []);
  return queue.current;
}
