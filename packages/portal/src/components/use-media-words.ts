// The media area's words for a React component (lib/media/media-words.ts).
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import type { Labels } from '../i18n/client';
import { loadMediaWords, mediaWordsFor, setMediaWords, type MediaTranslator } from '../lib/media/media-words';

/** A message with elements in the place of its `{name}` marks: `withNodes(t('…'), { link: <a>…</a> })`. */
export function withNodes(message: string, nodes: Readonly<Record<string, ReactNode>>): ReactNode[] {
  return message.split(/(\{[a-z][a-z0-9_]*\})/i).map((part) => {
    const name = /^\{(.+)\}$/.exec(part)?.[1];
    return name && Object.hasOwn(nodes, name) ? nodes[name] : part;
  });
}

/**
 * The component's translator. With `labels` from its page it is translated
 * from the first render. Without them (a field embedded in another area's
 * form) it starts in English and follows the page's language once those words
 * are fetched. The dialogs it opens get the same words.
 */
export function useMediaWords(labels?: Labels | null): MediaTranslator {
  const [fetched, setFetched] = useState<Labels | null>(null);
  useEffect(() => {
    if (labels) { setMediaWords(labels); return; }
    let cancelled = false;
    void loadMediaWords().then((found) => { if (found && !cancelled) setFetched(found); });
    return () => { cancelled = true; };
  }, [labels]);
  return useMemo(() => mediaWordsFor(labels ?? fetched), [labels, fetched]);
}
