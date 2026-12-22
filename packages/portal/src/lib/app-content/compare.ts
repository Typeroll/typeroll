// Compares what a source says with the records of the site. Pure, and the only
// place that decides what is new, what changed and what an editor did.
//
// The rules an editor can rely on:
//   - a record that is not linked to the source is never proposed for change.
//     When the app thinks it is the same, the editor is asked once;
//   - a value an editor changed stays. It is told apart by what the source
//     said last (`SourceLink.seen`): a value that is neither that nor what the
//     source says now was written by someone here;
//   - a record the editor deleted does not come back by itself;
//   - an item that is missing from an answer means nothing.

import { createHash } from 'node:crypto';
import type { ContentType, Page } from '@typeroll/shared';
import { stableDigest } from '../publishing/build-derivation';
import type { SourceItem } from './contract';

/** What is remembered about one item of a source. */
export interface SourceLink {
  source_id: string;
  record_id: string;
  content_type: string;
  /** A digest of what the source last said, per field; `title` is the record's title. */
  seen: Record<string, string>;
  /** The editor keeps an own record for this item and is not asked again. */
  keep_mine?: true;
  by: string;
  at: string;
}

export type ProposalKind = 'new' | 'changed' | 'question' | 'removed';
export interface ProposedField { name: string; label: string; yours: unknown; theirs: unknown; /** An editor changed it here, so it stays. */ stays?: true }
export interface Proposal {
  /** Changes when what it proposes or what it rests on changes, so an answer to an old one finds nothing. */
  id: string;
  kind: ProposalKind;
  source_id: string;
  record_id: string;
  content_type: string;
  title: string;
  status: Page['status'] | null;
  fields: ProposedField[];
  note?: string;
  item: SourceItem;
  /** What every field the source speaks of held when it was compared. Anything else by now, and the proposal is outdated. */
  expect: Record<string, unknown>;
}
/** An item whose only differences are the editor's own. Nothing to decide; both values can be read. */
export interface KeptRecord { record_id: string; content_type: string; title: string; fields: ProposedField[] }

const TITLE = 'title';
/** The title is compared with the fields, under a name no field can have. */
const keyOf = (name: string) => name === TITLE ? '$title' : name;
const empty = (value: unknown) => value === undefined || value === null || value === '' || value === false || (Array.isArray(value) && value.length === 0);
const scalar = (value: unknown) => typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean';
const text = (value: unknown) => String(value).replace(/\s+/g, ' ').trim();
export function sameValue(a: unknown, b: unknown): boolean {
  if (empty(a) || empty(b)) return empty(a) && empty(b);
  return scalar(a) && scalar(b) ? text(a) === text(b) : stableDigest(a) === stableDigest(b);
}
export const valueDigest = (value: unknown): string => empty(value) ? '' : createHash('sha256').update(scalar(value) ? text(value) : stableDigest(value)).digest('hex').slice(0, 12);

/** What the record holds of everything the item speaks of, with the title under `$title`. */
export const heldValues = (item: SourceItem, page: Pick<Page, 'title' | 'fields'>): Record<string, unknown> =>
  ({ $title: page.title ?? null, ...Object.fromEntries(Object.keys(item.fields).map(name => [name, page.fields?.[name] ?? null])) });
/** Every value of the item as seen now. */
export const seenValues = (item: SourceItem): Record<string, string> => ({ $title: valueDigest(item.title), ...Object.fromEntries(Object.entries(item.fields).map(([name, value]) => [name, valueDigest(value)])) });

export interface CompareInput {
  items: readonly SourceItem[];
  together: readonly string[][];
  pages: ReadonlyMap<string, Page>;
  links: ReadonlyMap<string, SourceLink>;
  types: ReadonlyMap<string, ContentType>;
}
export interface Comparison {
  proposals: Proposal[];
  kept: KeptRecord[];
  unchanged: number;
  /** Links whose memory moves on: the record already says what the source says. */
  seen: SourceLink[];
}

export function compareWithSite({ items, together, pages, links, types }: CompareInput): Comparison {
  const result: Comparison = { proposals: [], kept: [], unchanged: 0, seen: [] };
  const linked = new Set([...links.values()].filter(link => !link.keep_mine).map(link => link.record_id));
  for (const item of items) {
    const link = links.get(item.source_id), type = types.get(item.content_type)!;
    const label = (name: string) => name === '$title' ? 'Title' : type.fields.find(field => field.name === name)?.label || name;
    const all: Array<[string, unknown]> = [['$title', item.title], ...Object.entries(item.fields)];
    const propose = (kind: ProposalKind, page: Page | null, fields: ProposedField[]) => {
      const expect = page ? heldValues(item, page) : {};
      const record_id = page?.id ?? item.record_id;
      result.proposals.push({ id: stableDigest({ kind, source: item.source_id, record: record_id, item, expect, stays: fields.filter(field => field.stays).map(field => field.name) }).slice(0, 20), kind,
        source_id: item.source_id, record_id, content_type: item.content_type, title: page?.title || item.title, status: page?.status ?? null, fields, ...(item.note ? { note: item.note } : {}), item, expect });
    };
    const values = (page: Page | null): ProposedField[] => all.map(([name, theirs]) => ({ name, label: label(name), yours: name === '$title' ? page?.title ?? null : page?.fields?.[name] ?? null, theirs }));

    if (link?.keep_mine) continue;
    if (!link) {
      const twin = pages.get(item.same_as ?? '') ?? pages.get(item.record_id);
      if (twin && !linked.has(twin.id) && (twin.content_type ?? 'page') === item.content_type) { propose('question', twin, values(twin).filter(field => !sameValue(field.yours, field.theirs))); continue; }
      // Its id is taken by something the item cannot be: nothing is guessed.
      if (pages.has(item.record_id)) continue;
      propose('new', null, values(null).filter(field => !empty(field.theirs)));
      continue;
    }
    const page = pages.get(link.record_id);
    if (!page) { propose('removed', null, values(null).filter(field => !empty(field.theirs))); continue; }
    if ((page.content_type ?? 'page') !== item.content_type) continue;

    const differing = values(page).filter(field => !sameValue(field.yours, field.theirs));
    const edited = new Set(differing.filter(({ name, yours }) => link.seen[name] === undefined ? !empty(yours) : valueDigest(yours) !== link.seen[name]).map(field => field.name));
    // Half of a moved date, or of a result, is wrong: one of them kept keeps them all.
    for (const group of together) if (group.some(name => edited.has(keyOf(name)))) for (const name of group) edited.add(keyOf(name));
    const fields = differing.map(field => edited.has(field.name) ? { ...field, stays: true as const } : field);
    const agreed = all.filter(([name]) => !differing.some(field => field.name === name)).map(([name, value]) => [name, valueDigest(value)] as const);
    if (agreed.some(([name, digest]) => link.seen[name] !== digest)) result.seen.push({ ...link, seen: { ...link.seen, ...Object.fromEntries(agreed) } });
    if (fields.some(field => !field.stays)) propose('changed', page, fields);
    else if (fields.length) result.kept.push({ record_id: page.id, content_type: item.content_type, title: page.title, fields });
    else result.unchanged++;
  }
  return result;
}

/** The part of a proposal that is written: what the editor changed stays out. */
export function acceptedValues(proposal: Proposal): { title?: string; fields: Record<string, unknown> } {
  const write = proposal.fields.filter(field => !field.stays), title = write.find(field => field.name === '$title');
  return { ...(title ? { title: String(title.theirs) } : {}), fields: Object.fromEntries(write.filter(field => field.name !== '$title').map(field => [field.name, empty(field.theirs) && field.theirs !== false ? null : field.theirs])) };
}
