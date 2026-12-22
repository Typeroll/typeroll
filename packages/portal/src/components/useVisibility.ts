import { useCallback, useEffect, useRef, useState } from 'react';
import type { Visibility } from '../lib/visibility';
import { PUBLISHED_EVENT } from './saved-notice';

/** Sent when the outcome of a save is known, for the notice that spoke about it. */
export const VISIBILITY_EVENT = 'typeroll:visibility';
export interface VisibilityChange { page_id: string; visibility: Visibility }

/** How long after a save the outcome is asked for, in all about two and a half minutes. */
const DELAYS_MS = [1000, 2000, 3000, 5000, 10_000, 15_000, 20_000, 30_000, 30_000, 30_000];

/**
 * What visitors see of the page that is open. A save answers with it. While a
 * live file is being written the answer says so, and the outcome is read here.
 */
export function useVisibility(siteId: string, pageId: string, initial: Visibility | null) {
  const [visibility, setState] = useState<Visibility | null>(initial);
  const [retrying, setRetrying] = useState(false);
  const attempt = useRef(0);
  const url = `/api/sites/${siteId}/pages/${encodeURIComponent(pageId)}/visibility`;

  const set = useCallback((next: Visibility | null | undefined) => { attempt.current = 0; if (next) setState(next); }, []);
  const read = useCallback(async (method: 'GET' | 'POST', signal?: AbortSignal): Promise<boolean> => {
    try {
      const response = await fetch(url, { method, cache: 'no-store', signal });
      const body = response.ok ? await response.json() as { visibility?: Visibility } : null;
      if (signal?.aborted || !body?.visibility) return false;
      setState(body.visibility);
      if (body.visibility.settled) window.dispatchEvent(new CustomEvent<VisibilityChange>(VISIBILITY_EVENT, { detail: { page_id: pageId, visibility: body.visibility } }));
      return true;
    } catch { return false; }
  }, [url, pageId]);

  const unsettled = visibility !== null && !visibility.settled;
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!unsettled || attempt.current >= DELAYS_MS.length) return;
    const abort = new AbortController();
    const timer = setTimeout(() => { attempt.current++; void read('GET', abort.signal).then(() => { if (!abort.signal.aborted) setTick(value => value + 1); }); }, DELAYS_MS[attempt.current]);
    return () => { clearTimeout(timer); abort.abort(); };
  }, [unsettled, visibility, tick, read]);

  // A publication that finished while the page is open changes what waited for it.
  useEffect(() => {
    const published = () => { attempt.current = 0; void read('GET'); };
    window.addEventListener(PUBLISHED_EVENT, published);
    return () => window.removeEventListener(PUBLISHED_EVENT, published);
  }, [read]);

  const retry = useCallback(async () => { attempt.current = 0; setRetrying(true); try { await read('POST'); } finally { setRetrying(false); } }, [read]);
  return { visibility, setVisibility: set, retry, retrying };
}
