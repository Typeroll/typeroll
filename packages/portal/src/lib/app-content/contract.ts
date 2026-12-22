// The `content_sync` contract: an app reads a source the site's editors know
// (a league's fixtures, a booking system) and answers with what the source
// says, item by item (docs-site extensions/content-sources). It proposes no
// changes itself: Core compares the items with the site's records, so what an
// editor made or changed is protected here, for every app alike.

import { type ContentType, type ExtensionContentSync } from '@typeroll/shared';
import { appWarnings, plainText, type AppWarning } from '../app-records/load';

export const CONTENT_SYNC_LIMITS = { requestBytes: 8 * 1024 * 1024, responseBytes: 4 * 1024 * 1024 };
export const MAX_ITEMS = 1000;

/** What the source says about one record. A field that is absent means that it says nothing; null means that it says "empty". */
export interface SourceItem {
  /** The source's own id for it. The same item always has the same one. */
  source_id: string;
  /** The id a new record gets, so items of one answer can refer to each other. */
  record_id: string;
  content_type: string;
  title: string;
  fields: Record<string, unknown>;
  own_page?: false;
  /** A record on the site that the app thinks is the same. Core asks the editor. */
  same_as?: string;
  note?: string;
}
export interface SourceAnswer {
  items: SourceItem[];
  /** Fields that are only true together, such as a date and its time. */
  together: string[][];
  /** The source could not be read, or not trusted: nothing of the answer is used. */
  stopped: boolean;
  report: string;
  warnings: AppWarning[];
}

const RECORD_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const isObject = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

/** A secret the app was lent must not come back, whatever the reason: the answer is stored and shown. */
function assertNoSecret(value: unknown, secrets: readonly string[]): void {
  if (typeof value === 'string') { if (secrets.some(secret => value.includes(secret))) throw new Error('The answer held a secret of the app and was thrown away'); }
  else if (Array.isArray(value)) for (const item of value) assertNoSecret(item, secrets);
  else if (isObject(value)) for (const [key, item] of Object.entries(value)) { assertNoSecret(key, secrets); assertNoSecret(item, secrets); }
}

export function sourceAnswer(raw: Record<string, unknown>, expected: { types: readonly ContentType[]; secrets: readonly string[] }): SourceAnswer {
  // Two or three characters are found in any text; a key is longer.
  assertNoSecret(raw, expected.secrets.filter(secret => secret.length >= 6));
  const report = isObject(raw.report) ? raw.report : {};
  if (report.status !== 'ok' && report.status !== 'stopped') throw new Error('The answer must say whether the source could be read in report.status');
  const base = { report: plainText(report.text, 20_000), warnings: appWarnings(raw.warnings) };
  if (report.status === 'stopped') return { ...base, items: [], together: [], stopped: true };
  if (!Array.isArray(raw.items) || raw.items.length > MAX_ITEMS) throw new Error(`The answer must hold items, at most ${MAX_ITEMS}`);
  const types = new Set(expected.types.map(type => type.id)), sources = new Set<string>(), records = new Set<string>();
  const items = raw.items.map((entry): SourceItem => {
    const item = isObject(entry) ? entry : {}, id = item.source_id;
    if (typeof id !== 'string' || !id || id.length > 200) throw new Error('The answer has an item without a source_id');
    const about = `The answer's item ${id.slice(0, 60)}`;
    if (sources.has(id)) throw new Error(`${about} is there twice`);
    sources.add(id);
    if (typeof item.record_id !== 'string' || !RECORD_ID.test(item.record_id) || records.has(item.record_id)) throw new Error(`${about} needs a record_id of its own`);
    records.add(item.record_id);
    if (typeof item.content_type !== 'string' || !types.has(item.content_type)) throw new Error(`${about} is of a content type the settings do not name`);
    const title = plainText(item.title, 300).replace(/\n/g, ' ');
    if (!title || !isObject(item.fields)) throw new Error(`${about} needs a title and fields`);
    if (item.same_as !== undefined && item.same_as !== null && typeof item.same_as !== 'string') throw new Error(`${about} has an invalid same_as`);
    return { source_id: id, record_id: item.record_id, content_type: item.content_type, title, fields: item.fields, ...(item.own_page === false ? { own_page: false as const } : {}),
      ...(item.same_as ? { same_as: item.same_as as string } : {}), ...(plainText(item.note, 300) ? { note: plainText(item.note, 300) } : {}) };
  });
  const together = raw.together ?? [];
  if (!Array.isArray(together) || together.length > 50 || together.some(group => !Array.isArray(group) || group.some(name => typeof name !== 'string'))) throw new Error('The answer has an invalid together');
  return { ...base, items, together: together as string[][], stopped: false };
}

export const namedSecrets = (call: ExtensionContentSync): string[] => call.secrets ?? [];
