// Words for the shared models and page scripts every area uses (i18n/shared/*.ts).
//
// Each model carries a small English table of its own keys and takes an
// optional translator that defaults to it, so a model never bundles a whole
// area catalog. The same keys live in the catalogs in every language: a page's
// translator, an area translator or words() over a component's `labels` all
// fit a model's `t`. No server imports.
import { createContext, useContext } from 'react';
import { clientTranslator, type ClientTranslator, type Labels } from './client';

type PluralBase<Key> = Key extends `${infer Base}.${'one' | 'other'}` ? Base : never;
/** A key of an English table, or the base of a plural pair in it. */
export type WordKey<English> = (keyof English & string) | PluralBase<keyof English & string>;
/** The translator a model takes for its own table. */
export type Words<English> = ClientTranslator<WordKey<English>>;

/** The translator of an English table for a component's `labels`; English without them. */
export function words<English extends Readonly<Record<string, string>>>(english: English, labels?: Labels | null): Words<English> {
  return clientTranslator<WordKey<English>>(english, labels);
}

/**
 * The labels a mounted component was given, for the shared components deep inside it (the CSS editor and
 * the Notebook lists inside the page editors) that read words outside their host's own area.
 */
export const SharedLabels = createContext<Labels | null>(null);

/** A shared component's labels: its own, or those of the component it is mounted in. */
export function useSharedLabels(labels?: Labels | null): Labels | null {
  const inherited = useContext(SharedLabels);
  return labels ?? inherited;
}

/** The labels a page wrote for its script as JSON in `data-labels` on `element`; null (English) without them. */
export function scriptLabels(element: Element | null | undefined): Labels | null {
  const raw = element?.getAttribute('data-labels');
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Labels;
    return parsed && typeof parsed.language === 'string' && parsed.messages && typeof parsed.messages === 'object' ? parsed : null;
  } catch {
    return null;
  }
}
