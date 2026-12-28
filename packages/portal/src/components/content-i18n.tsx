// The content screens' own words in the person's interface language (area
// `content`: catalogs/<language>/content.json). A page hands the component it
// mounts `labels` (contentPage().labels() in lib/content-labels); that
// component is exported through withContentLabels(), and it and everything
// under it reads its words with useContentT(). Without labels, and outside a
// mounted component, the words are English as before.
import { createContext, createElement, useContext, useMemo, type ComponentType, type ReactNode } from 'react';
import type { InterfaceLanguage } from '@typeroll/shared';
import english from '../i18n/catalogs/en/content.json' with { type: 'json' };
import { clientTranslator, type ClientTranslator, type Labels } from '../i18n/client';
import { SharedLabels } from '../i18n/model-words';

type CatalogKey = keyof typeof english;
/** A key of the content catalog; a plural text is asked for by its base key (`key.one` / `key.other`). */
export type ContentKey = CatalogKey | (CatalogKey extends infer Key ? Key extends `${infer Base}.${'zero' | 'one' | 'two' | 'few' | 'many' | 'other'}` ? Base : never : never);
export type ContentT = ClientTranslator<ContentKey>;
export type ContentLabels = Labels;

/** The translator for the given labels; English without them. For code outside React (models, helpers) that is handed `t`. */
export function contentTranslator(labels?: Labels | null): ContentT {
  return clientTranslator<ContentKey>(english, labels);
}

/** English, for a helper's default `t` parameter. */
export const englishContent: ContentT = contentTranslator();

const Context = createContext<{ t: ContentT; language: InterfaceLanguage }>({ t: englishContent, language: 'en' });

export function ContentLabelsProvider({ labels, children }: { labels?: Labels | null; children?: ReactNode }) {
  const value = useMemo(() => ({ t: contentTranslator(labels), language: labels?.language ?? 'en' as InterfaceLanguage }), [labels]);
  // The raw labels too, for shared components under this one that read words of another area (i18n/model-words).
  return createElement(SharedLabels.Provider, { value: labels ?? null }, createElement(Context.Provider, { value }, children));
}

/** The content area's translator inside a mounted component. */
export function useContentT(): ContentT {
  return useContext(Context).t;
}

/** The person's interface language, for Intl date and number formats the screen writes itself. */
export function useContentLanguage(): InterfaceLanguage {
  return useContext(Context).language;
}

/** A component a page mounts: takes the page's `labels` and gives them to everything it renders. */
export function withContentLabels<Props extends object>(Component: ComponentType<Props>): ComponentType<Props & { labels?: Labels | null }> {
  function Labelled({ labels, ...props }: Props & { labels?: Labels | null }) {
    return createElement(ContentLabelsProvider, { labels }, createElement(Component, props as unknown as Props));
  }
  Labelled.displayName = `ContentLabels(${Component.displayName ?? Component.name ?? 'Component'})`;
  return Labelled;
}
