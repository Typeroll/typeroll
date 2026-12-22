// Which saved version of a page a live file or a publication holds.

import { createHash } from 'node:crypto';
import { PAGE_BODY_FIELDS, type Page, type PageSummary } from '@typeroll/shared';

type Saved = Partial<Page> | Partial<PageSummary>;

/** Fields of a page that say when it was or will be changed, not what it shows. */
const NOT_SHOWN = new Set<string>(['id', 'date_updated', 'publish_at', 'unpublish_at', ...PAGE_BODY_FIELDS]);

const canonical = (value: unknown): unknown => Array.isArray(value) ? value.map(canonical)
  : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined).sort(([a], [b]) => a < b ? -1 : 1).map(([key, entry]) => [key, canonical(entry)]))
    : value;
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex').slice(0, 12);

/**
 * When the page was last written. `date_updated` is the editorial date, which
 * a merged branch, a schedule and some migrations leave as it was, so every
 * write also stamps `_saved_at`. '' for a page that was imported without dates.
 */
export function savedAt(page: Saved): string {
  const stamps = [page.date_updated, (page as { _saved_at?: string })._saved_at].filter((value): value is string => typeof value === 'string' && value !== '');
  return stamps.reduce((latest, value) => value > latest ? value : latest, '');
}

/** What the record holds apart from its body, the same from a full page and from a summary. */
export const recordContent = (page: Saved): string => digest(Object.fromEntries(Object.entries(page).filter(([name]) => !name.startsWith('_') && !NOT_SHOWN.has(name))));

/** One saved version of a record. A change of the body alone shows in its dates. */
export const recordStamp = (page: Saved): string => `${recordContent(page)}.${digest(savedAt(page))}`;
