// Small helpers for the publishing screens' words (content area, group `publish`).
import { Fragment, createElement, useMemo, type ReactNode } from 'react';
import type { InterfaceLanguage } from '@typeroll/shared';
import { englishContent, useContentLanguage, useContentT, type ContentKey, type ContentT } from './content-i18n';
import { ENGLISH as ENGLISH_CORE, type CoreKey, type CoreT } from './publishing-text';
import { visibilityTranslator, type VisibilityTranslator } from '../lib/visibility';

/**
 * A translated sentence with elements in it: each `{name}` left in `text` is
 * replaced by the node of that name, so a language may place it anywhere.
 */
export function rich(text: string, nodes: Readonly<Record<string, ReactNode>>): ReactNode {
  const parts = text.split(/\{([a-z][a-z0-9_]*)\}/gi);
  return createElement(Fragment, null, ...parts.map((part, index) => (index % 2 === 1 ? (part in nodes ? createElement(Fragment, { key: index }, nodes[part]) : `{${part}}`) : part)));
}

/** The locale for dates the screen writes itself: the browser's own for English, as before. */
export const dateLocale = (language: InterfaceLanguage): string | undefined => (language === 'en' ? undefined : language);

/** How long ago, in short: "just now", "5 min ago", "3 h ago", "2 d ago", then the date. */
export function timeAgo(iso: string, t: ContentT = englishContent, language: InterfaceLanguage = 'en', options: { dateAfterDays?: number; floor?: boolean } = {}): string {
  const at = Date.parse(iso);
  if (!at) return iso;
  const diff = Date.now() - at;
  const round = options.floor ? Math.floor : Math.round;
  const minutes = round(diff / 60_000);
  if (minutes < 1) return t('content.publish.time.just_now');
  if (minutes < 60) return t('content.publish.time.minutes_ago', { n: minutes });
  const hours = options.floor ? Math.floor(diff / 3_600_000) : Math.round(minutes / 60);
  if (hours < 24) return t('content.publish.time.hours_ago', { n: hours });
  const days = options.floor ? Math.floor(diff / 86_400_000) : Math.round(hours / 24);
  if (options.dateAfterDays !== undefined && days >= options.dateAfterDays) return new Date(at).toLocaleDateString(dateLocale(language));
  return t('content.publish.time.days_ago', { n: days });
}

export interface PublishWords {
  /** The words the publishing controls share with the rest of the portal (`core.publish.`, `core.common.`). */
  core: CoreT;
  /** What visitors see (`system.visibility.`, lib/visibility.ts). */
  visibility: VisibilityTranslator;
  /** The locale for a time the component writes itself; the browser's own for English, as before. */
  locale: string | undefined;
}

const ENGLISH_VISIBILITY = visibilityTranslator();
const ENGLISH_WORDS: PublishWords = { core: ENGLISH_CORE, visibility: ENGLISH_VISIBILITY, locale: undefined };

/**
 * The shared words a content component needs beside its own: the publish question, the steps of a
 * publication and what visitors see. They come with the page's `labels` when the page asked for the
 * `publish` group (lib/content-labels.ts adds `core.publish.`, `core.common.` and `system.visibility.`
 * to it); a message the labels lack is read in English, never as a key.
 */
export function usePublishWords(): PublishWords {
  const t = useContentT(), language = useContentLanguage();
  return useMemo(() => {
    if (language === 'en') return ENGLISH_WORDS;
    // The labels' translator answers with the key itself for a message it was not given.
    const given = (key: string, values?: Readonly<Record<string, string | number>>): string | null => {
      const text = t(key as ContentKey, values);
      return text === key ? null : text;
    };
    return {
      core: (key: CoreKey, values) => given(key, values) ?? ENGLISH_CORE(key, values),
      visibility: (key, values) => given(key, values) ?? ENGLISH_VISIBILITY(key, values),
      locale: dateLocale(language),
    };
  }, [t, language]);
}
