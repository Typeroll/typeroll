import { pagesRedirectsFile } from '@typeroll/shared';
import { createShareFallbackPlan } from '../../../../../scripts/fixtures/static-publication/share-fallback.mjs';

/** Optional optimization; malformed or exhausted plans retain fully prepared local fallbacks. */
export function freezeShareMediaFallback(publication: any) {
  if (!publication.media_manifest) return;
  const { share_fallback: _previous, ...manifest } = publication.media_manifest;
  publication.media_manifest = manifest;
  try {
    const redirects = pagesRedirectsFile(publication.redirects ?? [], publication.settings ?? {}, publication.site ?? {},
      { bulkOverflow: publication.bulk_redirects_enabled === true });
    const plan = createShareFallbackPlan(manifest, redirects);
    if (plan) publication.media_manifest = { ...manifest, share_fallback: plan };
  } catch { /* Ordinary publication validation still owns invalid redirects. */ }
}
