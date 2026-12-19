// Image and file fields, checked where content is written.
//
// A field stores the address of its file. Agents know an uploaded file by its
// media id as well, and an id saved as the value published a broken image.
// Every content write passes through here: a media id of this Site becomes the
// file's address, and a new value that can be neither is refused with the
// field's path. A value the document already held is left alone, so older
// content stays editable (an id in it is still replaced when its file exists).

import { isMediaAddress, mapBlockMediaFields, mapMediaFields, paths, type Block, type BlockType, type FieldDefinition, type Media, type MediaFieldValue } from '@typeroll/shared';
import { getStore } from '../datastore';
import { mediaReadiness, privateMediaReferences } from './readiness';
import { validMediaId } from './public-copies';

type Ctx = { orgId: string; siteId: string };

export interface MediaFieldIssue {
  status: 400 | 409;
  code: 'invalid_field_value' | 'media_not_ready';
  message: string;
  details: Record<string, unknown>;
}

/** Page and Site settings that hold an image but are no schema field. */
export const PAGE_IMAGE_FIELDS: FieldDefinition[] = [{ name: 'og_image', type: 'image', label: 'Sharing image' }];
export const SETTINGS_IMAGE_FIELDS: FieldDefinition[] = [
  ...['logo', 'favicon', 'apple_touch_icon', 'icon_192', 'default_og_image'].map(name => ({ name, type: 'image' as const, label: name })),
  { name: 'organization', type: 'object', label: 'Organization', fields: [{ name: 'logo', type: 'image', label: 'Logo' }] },
];

function strings(value: unknown, found = new Set<string>()): Set<string> {
  if (typeof value === 'string') found.add(value);
  else if (Array.isArray(value)) for (const item of value) strings(item, found);
  else if (value && typeof value === 'object') for (const item of Object.values(value)) strings(item, found);
  return found;
}

/**
 * Whether a write holds a string that is no address and is new, or long
 * enough to be a media id. Anything else needs no schema to be read.
 */
export function mayHoldMediaIds(value: unknown, previous?: unknown): boolean {
  const before = strings(previous);
  for (const text of strings(value)) if (!isMediaAddress(text) && (!before.has(text) || (text.length >= 15 && validMediaId(text)))) return true;
  return false;
}

function notAnAddress(entry: MediaFieldValue): MediaFieldIssue {
  const shown = JSON.stringify(entry.value.length > 60 ? `${entry.value.slice(0, 57)}...` : entry.value);
  return { status: 400, code: 'invalid_field_value',
    message: `${entry.path} is ${shown}, which is neither ${entry.type === 'image' ? 'an image' : 'a file'} in this Site's media library nor an address. Use the file's cdn_url or media_id from the media library, or a complete URL. Nothing was written.`,
    details: { path: entry.path, value: entry.value } };
}

function wrongKind(entry: MediaFieldValue, media: Media): MediaFieldIssue {
  return { status: 400, code: 'invalid_field_value',
    message: `${entry.path} must be an image, but ${media.filename} is ${media.mime_type}. Choose an image from the media library. Nothing was written.`,
    details: { path: entry.path, media_id: media.id, content_type: media.mime_type } };
}

/**
 * `map` walks the written values with the visitor it is given (mapMediaFields
 * or mapBlockMediaFields). Returns the values to store, or why they cannot be.
 */
export async function resolveMediaValues<T>(ctx: Ctx, map: (visit: (entry: MediaFieldValue) => string) => T, previous?: unknown): Promise<{ value: T } | { issue: MediaFieldIssue }> {
  const entries: MediaFieldValue[] = [];
  const unchanged = map(entry => { if (entry.value.trim()) entries.push(entry); return entry.value; });
  if (!entries.length) return { value: unchanged };
  const before = strings(previous);
  const addresses = new Map<string, string>();
  const records = new Map<string, Media | null>();
  const read = async (id: string) => {
    if (!records.has(id)) {
      const media = validMediaId(id) ? await getStore().getDoc<Media>(`${paths.media(ctx.orgId, ctx.siteId)}/${id}`) : null;
      records.set(id, media ? { ...media, id } : null);
    }
    return records.get(id)!;
  };
  for (const entry of entries) {
    const known = before.has(entry.value);
    if (isMediaAddress(entry.value)) {
      // A new library address in an image field must be an image; whether its
      // file is ready is mediaReferenceIssue's question.
      const reference = !known && entry.type === 'image' ? privateMediaReferences(entry.value).find(ref => ref.siteId === ctx.siteId) : undefined;
      const media = reference ? await read(reference.mediaId) : null;
      if (media?.mime_type && !media.mime_type.startsWith('image/')) return { issue: wrongKind(entry, media) };
      continue;
    }
    const id = entry.value.trim();
    const media = await read(id);
    if (!media) { if (known) continue; return { issue: notAnAddress(entry) }; }
    if (entry.type === 'image' && media.mime_type && !media.mime_type.startsWith('image/')) { if (known) continue; return { issue: wrongKind(entry, media) }; }
    const readiness = mediaReadiness(media);
    if (!readiness.selectable || !media.cdn_url) {
      if (known) continue;
      return { issue: { status: 409, code: 'media_not_ready',
        message: `Media ${id} is not available for selection. Wait for a verified import or upload, or choose a replacement from this site's media library.`,
        details: { media_id: id, state: readiness.selectable ? 'pending' : readiness.state } } };
    }
    addresses.set(entry.value, media.cdn_url);
  }
  return { value: addresses.size ? map(entry => addresses.get(entry.value) ?? entry.value) : unchanged };
}

/** Resolves the image and file values of named fields, e.g. a Page's `fields`. */
export function resolveMediaFields(ctx: Ctx, definitions: readonly FieldDefinition[], data: Record<string, unknown>, previous?: unknown, path = '') {
  return resolveMediaValues(ctx, visit => mapMediaFields(definitions, data, visit, path), previous);
}

/** Resolves the image and file values of a block tree. */
export function resolveMediaBlocks(ctx: Ctx, blocks: Block[], registry: ReadonlyMap<string, BlockType>, previous?: unknown, root = 'blocks') {
  return resolveMediaValues(ctx, visit => mapBlockMediaFields(blocks, registry, visit, root), previous);
}

/** The parts of a Page or global block write that hold images, resolved in one pass. */
export async function resolveContentMedia<T extends Record<string, unknown>>(
  ctx: Ctx & { versionId: string }, update: T, previous: unknown,
  schema: { fields: () => Promise<readonly FieldDefinition[]>; registry: () => Promise<ReadonlyMap<string, BlockType>> },
): Promise<{ value: T } | { issue: MediaFieldIssue }> {
  let next = update;
  if (typeof update.og_image === 'string') {
    const result = await resolveMediaFields(ctx, PAGE_IMAGE_FIELDS, { og_image: update.og_image }, previous);
    if ('issue' in result) return result;
    if (result.value.og_image !== update.og_image) next = { ...next, og_image: result.value.og_image };
  }
  const fields = update.fields;
  if (fields && typeof fields === 'object' && !Array.isArray(fields) && (mayHoldMediaIds(fields, previous) || privateMediaReferences(fields).length)) {
    const result = await resolveMediaFields(ctx, await schema.fields(), fields as Record<string, unknown>, previous, 'fields');
    if ('issue' in result) return result;
    if (result.value !== fields) next = { ...next, fields: result.value };
  }
  if (Array.isArray(update.blocks) && (mayHoldMediaIds(update.blocks, previous) || privateMediaReferences(update.blocks).length)) {
    const result = await resolveMediaBlocks(ctx, update.blocks as Block[], await schema.registry(), previous);
    if ('issue' in result) return result;
    if (result.value !== update.blocks) next = { ...next, blocks: result.value };
  }
  return { value: next };
}

