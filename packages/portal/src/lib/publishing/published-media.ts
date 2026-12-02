import { paths } from '@typeroll/shared';
import { getStore } from '../datastore';
import { mapPublicationParts } from './parallel';
import { MEDIA_VARIANT_SLOTS, CURRENT_RASTER_TYPES, mediaRecipe, mediaVariantSuffix, validPreparedImageReceipt } from '../../../../../scripts/fixtures/static-publication/media-recipe.mjs';

type ManifestEntry = { id: string; sha256: string; cdn_url: string; public_path: string; media_recipe?: string; source_key?: string; source_generation?: string; source_account_id?: string; source_bucket?: string; aliases: Array<{ url: string }> };

/**
 * Record a live publication on its media records.
 *
 * Every address the publication served joins `source_aliases`, so content that
 * still names it is rewritten to the file's current address next time. For the
 * main version, `published_url` and `published_path` name the address this
 * publication serves the file at; files it did not publish get null.
 */
export async function recordPublishedMedia(orgId: string, siteId: string, entries: ManifestEntry[], options: { main: boolean }): Promise<void> {
  const store = getStore();
  const published = new Set<string>();
  const hydrate: any[] = [];
  await mapPublicationParts<ManifestEntry, void>(entries, async entry => {
    published.add(entry.id);
    const mediaPath = `${paths.media(orgId, siteId)}/${entry.id}`;
    const aliases = [entry.cdn_url, ...entry.aliases.map(alias => alias.url)];
    for (const slot of MEDIA_VARIANT_SLOTS) for (const format of ['webp', 'avif']) aliases.push(entry.cdn_url + mediaVariantSuffix(slot, entry.sha256, format, mediaRecipe(entry)));
    const record = await store.getDoc<any>(mediaPath);
    if (!record) return;
    const missing = aliases.some(alias => !(record.source_aliases ?? []).includes(alias));
    const moved = options.main && (record.published_url !== entry.cdn_url || record.published_path !== entry.public_path);
    const sameStorage = record.sha256 === entry.sha256 && record.storage?.provider === 'organization_r2' && record.storage.state === 'ready' &&
      record.storage.key === entry.source_key && record.storage.generation === entry.source_generation && record.storage.account_id === entry.source_account_id && record.storage.bucket === entry.source_bucket;
    const knownRecipe = !record.preparation || ['v1', 'v2', 'v3'].includes(record.preparation.recipe);
    const v3 = mediaRecipe(entry) === 'v3' && CURRENT_RASTER_TYPES.includes(record.mime_type) && sameStorage && knownRecipe;
    const prepared = v3 && (record.preparation?.state !== 'ready' || record.preparation?.recipe !== 'v3' || record.preparation?.source_sha256 !== entry.sha256);
    const metadata = v3 && !validPreparedImageReceipt(record.prepared_image, entry.sha256, 'v3', record.mime_type);
    if (!missing && !moved && !prepared) { if (metadata) hydrate.push(record); return; }
    // Bytes replaced since this publication was prepared belong to the next one.
    const updated = await store.compareAndUpdateDoc<any>(mediaPath,
      current => current.sha256 === entry.sha256 && JSON.stringify(current.source_aliases) === JSON.stringify(record.source_aliases) &&
        (!prepared || JSON.stringify(current.storage) === JSON.stringify(record.storage) &&
          (!current.preparation || ['v1', 'v2', 'v3'].includes(current.preparation.recipe))), {
        ...(missing ? { source_aliases: [...new Set([...(record.source_aliases ?? []), ...aliases])] } : {}),
        ...(moved ? { published_url: entry.cdn_url, published_path: entry.public_path } : {}),
        ...(prepared ? { preparation_pending: false, preparation: { state: 'ready', recipe: 'v3', source_sha256: entry.sha256 } } : {}),
      });
    // compareAndUpdateDoc returns the pre-write record on both stores.
    if (updated && (prepared || metadata)) hydrate.push({ ...updated,
      ...(prepared ? { preparation: { state: 'ready', recipe: 'v3', source_sha256: entry.sha256 } } : {}) });
  });
  if (hydrate.length) {
    const { runMaintenance } = await import('../runtime/background-tasks');
    const { hydratePreparedWidths } = await import('./media-storage');
    await runMaintenance(() => hydratePreparedWidths(orgId, siteId, hydrate), 'prepared image metadata will be retried on the next preview');
  }
  if (!options.main) return;
  const stale = (await store.listDocs<any>(paths.media(orgId, siteId)))
    .filter(record => !published.has(record.id) && (record.published_url != null || record.published_path != null));
  await mapPublicationParts<any, void>(stale, async record => {
    await store.compareAndUpdateDoc<any>(`${paths.media(orgId, siteId)}/${record.id}`,
      current => current.published_url === record.published_url, { published_url: null, published_path: null });
  });
}
