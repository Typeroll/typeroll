// Small helpers for the publishing screens' words (content area, group `publish`).
import { Fragment, createElement, type ReactNode } from 'react';
import type { InterfaceLanguage } from '@typeroll/shared';
import { englishContent, type ContentT } from './content-i18n';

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
