// Stored pictures whose file cannot be read, found before a build.
//
// The build engine reads every picture and refuses the whole publication for
// one it cannot. Pictures stored since uploads check for damage are whole;
// older ones, and those that background preparation could not decode
// (preparation.ts marks them `unreadable`), are named here with where they are
// used, so a person can replace them. Nothing is skipped: a publication never
// leaves such a picture out by itself.

import { findReferences } from '../../../../../scripts/fixtures/static-publication/references.mjs';
import { MEDIA_RECIPE_VERSION } from '../../../../../scripts/fixtures/static-publication/media-recipe.mjs';
import { paths, type Media } from '@typeroll/shared';
import { getStore } from '../datastore';
import { ConnectionError } from '../publishing/connections';
import { ignoreError, logSkipped } from '../runtime/error-log';
import { checksImageContent } from './image-content';
import { unreadablePicture } from './readiness';

type StoredMedia = Media & { id: string };

/** Where a picture is used. `settings` and `site_fields` have no id of their own. */
export interface PictureUse { kind: 'page' | 'partial' | 'template' | 'settings' | 'site_fields'; id: string; title: string }
export interface UnreadablePicture { media_id: string; filename: string; reason: string; used_by: PictureUse[]; used_by_total: number }

/** Pictures and uses that one answer lists; the totals count all of them. */
const MAX_LISTED = 50, MAX_USES = 20;
const REASON = 'The file cannot be read. It is probably damaged or incomplete.';
/** Pictures not looked at yet that one publication reads, together, and for how long. The build reads the rest. */
const MAX_EXAMINED = 500, EXAMINE_MS = 15_000, PARALLEL = 6;

/** Records that these exact bytes cannot be read. */
export async function markUnreadable(orgId: string, siteId: string, mediaId: string, sha256: string): Promise<void> {
  await getStore().compareAndUpdateDoc<Media>(`${paths.media(orgId, siteId)}/${mediaId}`, value => value.sha256 === sha256,
    { preparation_pending: false, unreadable_picture: true, preparation: { state: 'unreadable', source_sha256: sha256, recipe: MEDIA_RECIPE_VERSION } });
}

/** Every address content may use for a stored picture. */
const addresses = (item: Media): string[] => [item.cdn_url, item.published_url, ...(item.source_aliases ?? []), ...(item.variants ?? []).map(variant => variant.cdn_url)].filter((url): url is string => typeof url === 'string' && url !== '');

type Content = Record<string, any>;
/** What in the content shows a picture under any of these addresses. */
export function pictureUses(content: Content, urls: readonly string[]): PictureUse[] {
  if (!urls.length) return [];
  const shows = (value: unknown) => value !== undefined && value !== null && findReferences(JSON.stringify(value), [...urls]).size > 0;
  const named = (kind: PictureUse['kind'], items: Content[] | undefined): PictureUse[] => (items ?? []).filter(shows).map(item => ({ kind, id: String(item.id), title: String(item.title || item.name || item.label || item.id) }));
  return [...named('page', content.pages), ...named('partial', content.partials), ...named('template', content.pageTemplates),
    ...(shows(content.settings) ? [{ kind: 'settings' as const, id: 'settings', title: 'Site settings' }] : []), ...(shows(content.siteFields) ? [{ kind: 'site_fields' as const, id: 'site_fields', title: 'Site fields' }] : [])];
}

const describe = (item: StoredMedia, content: Content, extra: readonly string[] = []): UnreadablePicture => {
  const uses = pictureUses(content, [...addresses(item), ...extra]);
  return { media_id: item.id, filename: item.filename, reason: REASON, used_by: uses.slice(0, MAX_USES), used_by_total: uses.length };
};

/** What a person is told: which picture, where, and what to do. */
export function unreadableMessage(pictures: readonly UnreadablePicture[], total = pictures.length): string {
  const [first] = pictures;
  const where = first!.used_by.length ? `, used in ${first!.used_by.slice(0, 3).map(use => `“${use.title}”`).join(', ')}${first!.used_by_total > 3 ? ` and ${first!.used_by_total - 3} more` : ''},` : '';
  return `The site was not published: the picture ${first!.filename}${where} cannot be read. Its file is probably damaged or incomplete.${total > 1 ? ` ${total - 1} more ${total === 2 ? 'picture has' : 'pictures have'} the same problem.` : ''} Upload the picture again or choose another one, save, and publish again. The live site has not changed.`;
}

export const unreadableError = (pictures: UnreadablePicture[]): ConnectionError => new ConnectionError(unreadableMessage(pictures), 409, 'media_unreadable',
  { unreadable_media: pictures.slice(0, MAX_LISTED), unreadable_media_total: pictures.length });

/** Looks at pictures nobody has read yet. A file that cannot be fetched now is left to the build. */
async function examine(orgId: string, siteId: string, items: StoredMedia[], record: boolean): Promise<Set<string>> {
  const damaged = new Set<string>();
  if (!items.length) return damaged;
  const { checkStoredPicture, storageClient } = await import('../publishing/media-storage');
  const client = await storageClient(orgId, items[0]!.storage!);
  const deadline = Date.now() + EXAMINE_MS, queue = items.slice(0, MAX_EXAMINED);
  const work = async () => {
    for (let item = queue.shift(); item && Date.now() < deadline; item = queue.shift()) {
      try {
        await checkStoredPicture(client, item, undefined, item.size_bytes!);
        if (record) await getStore().compareAndUpdateDoc<Media>(`${paths.media(orgId, siteId)}/${item.id}`, value => value.sha256 === item!.sha256, { picture_checked: item.sha256 });
      } catch (error) {
        if (!(error instanceof ConnectionError) || !['media_damaged', 'media_not_an_image'].includes(error.code ?? '')) { logSkipped('unreadable-pictures/examine', error); continue; }
        damaged.add(item.id);
        if (record) await markUnreadable(orgId, siteId, item.id, item.sha256!).catch(ignoreError('unreadable-pictures/markUnreadable'));
      }
    }
  };
  try { await Promise.all(Array.from({ length: PARALLEL }, work)); } finally { client.destroy(); }
  return damaged;
}

/** Whether nobody has read these bytes: neither background preparation nor an upload or publication that checked them. */
const unexamined = (item: StoredMedia): boolean => checksImageContent(item.mime_type) && item.storage?.state === 'ready' && /^[a-f0-9]{64}$/.test(item.sha256 ?? '') && (item.size_bytes ?? 0) > 0
  && item.picture_checked !== item.sha256 && !(item.preparation?.source_sha256 === item.sha256);

/**
 * Stops a publication (a dry run too) for pictures it uses that cannot be
 * read. All of them at once, so they can be replaced in one go.
 */
export async function assertReadablePictures(orgId: string, siteId: string, media: StoredMedia[], content: Content, options: { dryRun?: boolean } = {}): Promise<void> {
  const damaged = await examine(orgId, siteId, media.filter(unexamined), !options.dryRun).catch(error => { logSkipped('unreadable-pictures/assertReadablePictures', error); return new Set<string>(); });
  const unreadable = media.filter(item => damaged.has(item.id) || unreadablePicture(item));
  if (unreadable.length) throw unreadableError(unreadable.map(item => describe(item, content)));
}

/** Known unreadable pictures that the saved content uses, for the plan before a publication. Reads the content only when there are any. */
export async function unreadableInUse(orgId: string, siteId: string, versionId: string): Promise<UnreadablePicture[]> {
  const marked = (await getStore().listDocs<Media>(paths.media(orgId, siteId), { filters: [{ field: 'unreadable_picture', op: '==', value: true }] })).filter(unreadablePicture) as StoredMedia[];
  if (!marked.length) return [];
  const { resolvePublicationVersion } = await import('../publishing/publication-version');
  const content = await resolvePublicationVersion(orgId, siteId, versionId) as Content;
  return marked.map(item => describe(item, content)).filter(picture => picture.used_by.length);
}

/**
 * The same answer for a build that stopped at a picture nobody had found
 * before: the picture is marked for the next publication, and named.
 */
export async function unreadableInBuild(args: { orgId: string; siteId: string }, task: Parameters<typeof import('./preparation').unreadableMedia>[0], publication: () => Promise<Content>): Promise<UnreadablePicture | null> {
  if (task?.status !== 'failed' || !task.error_code?.startsWith('media_')) return null;
  try {
    const { unreadableMedia } = await import('./preparation');
    const frozen = await publication(), entries: Content[] = frozen.media_manifest?.entries ?? [];
    const id = unreadableMedia(task, entries as Array<{ id: string }>), entry = entries.find(item => item.id === id);
    if (!id || !entry) return null;
    await markUnreadable(args.orgId, args.siteId, id, String(entry.sha256)).catch(ignoreError('unreadable-pictures/unreadableInBuild'));
    const stored = await getStore().getDoc<Media>(`${paths.media(args.orgId, args.siteId)}/${id}`);
    const mapped = (frozen.reference_mapping?.media as Array<[string, string]> | undefined ?? []).filter(([, url]) => url === entry.cdn_url).map(([url]) => url);
    return describe({ ...(stored ?? { cdn_url: '' }), id, filename: stored?.filename ?? String(entry.filename ?? entry.public_path?.split('/').pop() ?? id) } as StoredMedia, frozen,
      [entry.cdn_url, ...mapped, ...(entry.aliases ?? []).map((alias: { url: string }) => alias.url)].filter((url): url is string => typeof url === 'string'));
  } catch (error) { logSkipped('unreadable-pictures/unreadableInBuild', error); return null; }
}
