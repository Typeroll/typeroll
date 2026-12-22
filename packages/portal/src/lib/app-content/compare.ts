// Compares what a source says with the records of the site. Pure, and the only
// place that decides what is new, what changed and what an editor did.
//
// The rules an editor can rely on:
//   - a record that is not linked to the source is never proposed for change.
//     When the app thinks it is the same, the editor is asked once;
//   - a value an editor changed stays. It is told apart by what the source
//     said last (`SourceLink.seen`): a value that is neither that nor what the
//     source says now was written by someone here;
//   - what the editor turned down is not proposed again while the source says
//     the same, and a record the editor deleted is proposed once;
//   - an item that is missing from an answer means nothing.

import { createHash } from 'node:crypto';
import { refFields, refIds, type ContentType, type Page } from '@typeroll/shared';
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
  /** The id other items of the source use for it, when its record has another one. */
  asked_id?: string;
  /** Values the editor turned down, per field. They return when the source says something else. */
  declined?: Record<string, string>;
  /** The whole item, turned down while the site has no record of it. */
  turned_down?: string;
  /** It never had a record here: only the answer is remembered. */
  never_added?: true;
  /** What the app said about it last. */
  note?: string;
  by: string;
  at: string;
}

export type ProposalKind = 'new' | 'changed' | 'question' | 'removed';
export interface ProposedField { name: string; label: string; yours: unknown; theirs: unknown; /** An editor changed it here, so it stays. */ stays?: true; /** The editor turned this value down. */ declined?: true }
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

/** Something the editor said no to, for as long as the source says the same. */
export interface DeclinedItem { source_id: string; record_id: string; content_type: string; title: string; kind: 'changed' | 'new' | 'removed'; fields: ProposedField[] }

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

/** What a source says about an item, as one value. */
export const itemDigest = (item: SourceItem): string => seenDigest(seenValues(item));
export const seenDigest = (seen: Record<string, string>): string => stableDigest(seen);

const references = (item: Pick<SourceItem, 'fields'>, type: Pick<ContentType, 'fields'>) => refFields(type).flatMap(({ field }) => refIds(item.fields[field.name]).map(id => ({ field, id })));

/** Which record stands for an id that items of the source use for each other. */
export const recordAliases = (links: Iterable<SourceLink>): Map<string, string> => new Map([...links].flatMap(link => link.asked_id && !link.never_added ? [[link.asked_id, link.record_id] as const] : []));
/** The item with its references pointing at the records that stand for them here. */
export function withAliases(item: SourceItem, type: Pick<ContentType, 'fields'>, aliases: ReadonlyMap<string, string>): SourceItem {
  if (!references(item, type).some(({ id }) => aliases.has(id))) return item;
  const names = new Set(refFields(type).map(({ field }) => field.name)), swap = (value: unknown): unknown => typeof value === 'string' ? aliases.get(value) ?? value : Array.isArray(value) ? value.map(swap) : value;
  return { ...item, fields: Object.fromEntries(Object.entries(item.fields).map(([name, value]) => [name, names.has(name) ? swap(value) : value])) };
}

/** A record is added after the ones it points to, also when the app names it first. */
export function inOrder<T extends { item: SourceItem }>(entries: readonly T[], types: ReadonlyMap<string, Pick<ContentType, 'fields'>>): T[] {
  const byId = new Map(entries.map(entry => [entry.item.record_id, entry])), done = new Set<T>(), out: T[] = [];
  const visit = (entry: T, above: ReadonlySet<T>) => {
    if (done.has(entry) || above.has(entry)) return;
    const inside = new Set([...above, entry]), type = types.get(entry.item.content_type);
    if (type) for (const { id } of references(entry.item, type)) { const other = byId.get(id); if (other) visit(other, inside); }
    done.add(entry); out.push(entry);
  };
  for (const entry of entries) visit(entry, new Set());
  return out;
}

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
  declined: DeclinedItem[];
  unchanged: number;
  /** Links whose memory moves on: the record already says what the source says. */
  seen: SourceLink[];
}

export function compareWithSite({ items, together, pages, links, types }: CompareInput): Comparison {
  const result: Comparison = { proposals: [], kept: [], declined: [], unchanged: 0, seen: [] };
  const linked = new Set([...links.values()].filter(link => !link.keep_mine).map(link => link.record_id));
  const aliases = recordAliases(links.values());
  for (const raw of items) {
    const link = links.get(raw.source_id), type = types.get(raw.content_type)!, item = withAliases(raw, type, aliases);
    let known = link;
    const learn = (change: Partial<SourceLink>) => { known = { ...known!, ...change }; };
    const remember = () => { if (known !== link) result.seen.push(known!); };
    const label = (name: string) => name === '$title' ? 'Title' : type.fields.find(field => field.name === name)?.label || name;
    const all: Array<[string, unknown]> = [['$title', item.title], ...Object.entries(item.fields)];
    const propose = (kind: ProposalKind, page: Page | null, fields: ProposedField[]) => {
      const expect = page ? heldValues(item, page) : {};
      const record_id = page?.id ?? link?.record_id ?? item.record_id;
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
    if ((link.note ?? '') !== (item.note ?? '')) learn({ note: item.note });
    if (!page) {
      const fields = values(null).filter(field => !empty(field.theirs)), kind = link.never_added ? 'new' : 'removed';
      if (link.turned_down === itemDigest(item)) result.declined.push({ source_id: item.source_id, record_id: link.record_id, content_type: item.content_type, title: item.title, kind, fields });
      else {
        propose(kind, null, fields);
        // Asked once about a deleted record. Without a yes, that is a no.
        if (kind === 'removed') learn({ turned_down: itemDigest(item) });
      }
      remember();
      continue;
    }
    if ((page.content_type ?? 'page') !== item.content_type) continue;

    const differing = values(page).filter(field => !sameValue(field.yours, field.theirs));
    const edited = new Set(differing.filter(({ name, yours }) => link.seen[name] === undefined ? !empty(yours) : valueDigest(yours) !== link.seen[name]).map(field => field.name));
    // Half of a moved date, or of a result, is wrong: one of them kept keeps them all.
    for (const group of together) if (group.some(name => edited.has(keyOf(name)))) for (const name of group) edited.add(keyOf(name));
    // A new value for one of them is a new value for all.
    const turnedDown = new Set(differing.filter(({ name, theirs }) => link.declined?.[name] === valueDigest(theirs)).map(field => field.name));
    for (const group of together) if (group.some(name => differing.some(field => field.name === keyOf(name)) && !turnedDown.has(keyOf(name)))) for (const name of group) turnedDown.delete(keyOf(name));
    const fields = differing.map(field => edited.has(field.name) ? { ...field, stays: true as const } : turnedDown.has(field.name) ? { ...field, declined: true as const } : field);
    const agreed = all.filter(([name]) => !differing.some(field => field.name === name)).map(([name, value]) => [name, valueDigest(value)] as const);
    if (agreed.some(([name, digest]) => link.seen[name] !== digest)) learn({ seen: { ...link.seen, ...Object.fromEntries(agreed) } });
    const stays = fields.filter(field => field.stays), declined = fields.filter(field => field.declined);
    if (fields.some(field => !field.stays && !field.declined)) propose('changed', page, fields);
    else {
      if (stays.length) result.kept.push({ record_id: page.id, content_type: item.content_type, title: page.title, fields: stays });
      if (declined.length) result.declined.push({ source_id: item.source_id, record_id: page.id, content_type: item.content_type, title: page.title, kind: 'changed', fields: declined });
      if (!fields.length) result.unchanged++;
    }
    remember();
  }
  return result;
}

/** The part of a proposal that is written: what the editor changed or turned down stays out. */
export function acceptedValues(proposal: Proposal): { title?: string; fields: Record<string, unknown> } {
  const write = proposal.fields.filter(field => !field.stays && !field.declined), title = write.find(field => field.name === '$title');
  return { ...(title ? { title: String(title.theirs) } : {}), fields: Object.fromEntries(write.filter(field => field.name !== '$title').map(field => [field.name, empty(field.theirs) && field.theirs !== false ? null : field.theirs])) };
}
