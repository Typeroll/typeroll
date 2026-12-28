import { applyMediaReplacements } from '../media/replacement';
import { deletedFileReferences, forwardedPrivateReferences, forwardTargetIds, removalPointers } from '../media/forwarding';
import { findReferences, replaceReferences } from '../../../../../scripts/fixtures/static-publication/references.mjs';
import { MEDIA_RECIPE_VERSION, mediaRecipe, legacyPreparedSource, registeredVariantAliases, generatedVariantSourcesFor, validPreparedImageReceipt, shareBackground, CURRENT_RASTER_TYPES } from '../../../../../scripts/fixtures/static-publication/media-recipe.mjs';
import { withoutRemovedPageRedirects } from './removed-page-redirects';
import { focalPointOf, paths, type Media, type Redirect } from '@typeroll/shared';
import { createHash } from 'node:crypto';
import { getStore } from '../datastore';
import { getConnection, ConnectionError } from './connections';
import { getSiteDomains, getOrganizationDomains, markOrganizationMediaHostUsed, publicMediaPath, type DomainConfiguration } from './domain-config';
import { siteMediaPrefix } from '../media-keys';
import { allowedMediaExtensions, isScriptableMediaType, mediaNameMatchesType, mediaTypeEssence, passiveTypeForName, SVG_MEDIA_TYPE } from '../media/file-types';
import type { ImportingMedia } from '../media/import-retry';
import { privateMediaReferences } from '../media/readiness';
import { publicationHeicWarnings } from '../media/image-content';
import { assertReadablePictures } from '../media/unreadable-pictures';
import { publicationLogoAnimations } from '../media/logo-animation';
import { allocatePublicMediaPaths, wordpressMediaPath } from '../media/public-path';
export { privateMediaReferences } from '../media/readiness';

type MarkedMedia = Media & { svg_sanitized?: { sha256?: string } };

/** A referenced file whose bytes will not reach organization storage without someone acting. */
export interface MissingMedia { media_id: string; filename: string; source_host: string | null; code: string; reason: string }
/** `missing_media` lists at most this many files; `missing_media_total` always counts them all. */
export const MISSING_MEDIA_LIST_LIMIT = 100;
/** Up to this many accepted missing files get a warning each; more get one summary. */
const MISSING_MEDIA_WARNING_LIMIT = 20;

/** Only the host of a source address: the full URL may carry a token. */
export function sourceHost(url: unknown): string | null {
  if (typeof url !== 'string' || !url) return null;
  try { return new URL(url).host || null; } catch { return null; }
}
/** Addresses in a recorded failure are reduced to their host for the same reason. */
export const hostOnly = (text: string) => text.replace(/\bhttps?:\/\/[^\s"'`<>)]+/g, url => sourceHost(url) ?? '[address]').slice(0, 500);

/**
 * Classifies referenced media that is not ready in the connected organization
 * storage. It is missing when nothing will copy it without someone acting:
 * - `migration_failed`: the media migration set the copy aside after its
 *   attempts (or the automatic import retries) were used up, or the source or
 *   file was refused. A retry from Publishing clears the flag.
 * - `import_rejected`: the imported source was rejected (for example an SVG
 *   that is not a usable image).
 * - no stored copy (`storage`, `r2_key`) and no pending import exists that
 *   could provide the bytes.
 * Everything else is still on its way (an upload, a copy the migration has not
 * made yet, or a pending import waiting for its next retry) and returns null.
 * The same rule as `importStatus()` in lib/media/import-retry.ts.
 */
export function missingMediaReason(media: Media): { code: string; reason: string } | null {
  const item = media as ImportingMedia;
  if (item.migration_failed) return { code: item.migration_error?.code || item.import_error_code || 'media_transfer_unavailable',
    reason: hostOnly(item.migration_error?.message || item.import_error || 'Copying the file to organization storage failed and was set aside.') };
  if (item.import_rejected) return { code: item.import_error_code || 'media_svg_invalid', reason: hostOnly(item.import_error || 'The imported file was rejected.') };
  if (!item.storage && !item.r2_key && !(item.import_pending && item.source_url)) return { code: 'media_file_missing', reason: 'No stored copy of this file exists.' };
  return null;
}
/** Only SVG bytes written by the sanitizer may be published (lib/media/svg-media.ts). */
const sanitizedSvg = (item: MarkedMedia | undefined, sha256: string | undefined) => !!item && !!sha256 && item.svg_sanitized?.sha256 === sha256;

/**
 * Static hosts serve a file with the Content-Type of its extension. A path
 * whose extension does not belong to the media type gets the type's canonical
 * extension appended (references are rewritten to the new URL), and a type
 * this server does not publish is served as application/octet-stream.
 */
export function publishableMediaPath(relative: string, mimeType: string | undefined): { path: string; mime_type: string; renamed: boolean } {
  const allowed = allowedMediaExtensions(mimeType);
  if (!allowed.length) {
    // Missing or unknown type: keep a name the host already serves as a passive type, otherwise serve a download.
    const inferred = passiveTypeForName(relative);
    return inferred ? { path: relative, mime_type: inferred, renamed: false } : publishableMediaPath(relative, 'application/octet-stream');
  }
  if (mediaNameMatchesType(relative, mimeType)) return { path: relative, mime_type: mimeType!, renamed: false };
  return { path: `${relative}.${allowed[0]}`, mime_type: mimeType!, renamed: true };
}

/** Retained (older) manifests keep only entries that are still safe to serve. */
function safeRetainedEntry(entry: any): boolean {
  if (typeof entry?.public_path !== 'string') return false;
  const type = allowedMediaExtensions(entry.mime_type).length ? entry.mime_type : passiveTypeForName(entry.public_path);
  if (!type || !mediaNameMatchesType(entry.public_path, type)) return false;
  return mediaTypeEssence(entry.mime_type) !== SVG_MEDIA_TYPE || entry.svg_sanitized === true;
}

function assertPublicMediaReferences(content: unknown) {
  const unresolved = privateMediaReferences(content);
  if (unresolved.length) throw new ConnectionError(`Cannot publish: ${unresolved.length} image or file reference(s) still use a private Typeroll address. Re-select or re-import media ${unresolved[0].mediaId} from this site's Media library, then try again.`, 409, 'media_reference_unresolved');
}

export function replacePublicationReferences<T>(value: T, replacements: Map<string, string>): T {
  return replaceReferences(value, replacements);
}

/** Complete registered variant matrices, bound to verified dimensions of these exact source bytes. */
export function generatedVariantSources(item: Media) {
  if (!item.sha256 || item.preparation?.state !== 'ready' || item.preparation.source_sha256 !== item.sha256) return [];
  const prepared = validPreparedImageReceipt(item.prepared_image, item.sha256, 'v3', item.mime_type) ? item.prepared_image! : null;
  return generatedVariantSourcesFor(registeredVariantAliases(item), item.sha256,
    prepared?.source_width ?? (item.preparation.recipe === 'v2' ? item.prepared_width : undefined), prepared?.width);
}

/** Image bytes and temporary credentials are excluded; Git contains identity, hashes and public routing only. */
export async function publicationMediaManifest<T extends Record<string, any>>(orgId: string, siteId: string, content: T, websiteHost: string, previousPublication?: Record<string, any>, options: { deferReferences?: boolean; domains?: DomainConfiguration; dryRun?: boolean; acceptMissingMedia?: boolean } = {}) {
  const [all, connection, storedDomains, organization, prefix, removals] = await Promise.all([
    getStore().listDocs<Media>(paths.media(orgId, siteId)), getConnection(orgId, 'cloudflare'), getSiteDomains(orgId, siteId),
    getOrganizationDomains(orgId), siteMediaPrefix(orgId, siteId), removalPointers(orgId, siteId),
  ]);
  const domains = options.domains ?? storedDomains;
  const stored = new Map<string, MarkedMedia>(all.map(item => [item.id, item]));
  const libraryIds = [...stored.keys()];
  const fromPrevious = Boolean(previousPublication?.media_manifest);
  // A domain-only rebuild preserves its frozen publication; normal builds resolve
  // current library replacements before discovering references and dependencies.
  // Deleted files whose usages point elsewhere resolve here too (lib/media/forwarding.ts).
  const forwardWarnings: string[] = [];
  if (!fromPrevious) {
    content = applyMediaReplacements(content, all, removals);
    // A deleted file that forwards, with its usages left alone, keeps its old public address.
    const kept = forwardedPrivateReferences(JSON.stringify(authoredMediaContent(content)), removals, findReferences);
    if (kept.replacements.size) { content = replacePublicationReferences(content, kept.replacements); forwardWarnings.push(...kept.warnings); }
  }
  // Other deleted files are left out with a warning; they never stop a publication.
  const dropped = await deletedFileReferences(orgId, siteId, JSON.stringify(authoredMediaContent(content)), stored);
  if (dropped.replacements.size) { content = replacePublicationReferences(content, dropped.replacements); forwardWarnings.push(...dropped.warnings); }
  // Files that deleted files forward to are published even when no page uses them.
  const forwarded = fromPrevious ? new Set<string>() : forwardTargetIds(removals, stored);
  /** Deleted files whose old addresses forward: content may keep those addresses (selectRetainedMedia). */
  const forwardedMediaIds = removals.filter(removal => removal.forward_to).map(removal => removal.media_id);
  if (previousPublication?.media_manifest) {
    all.splice(0, all.length, ...previousPublication.media_manifest.entries.map((entry: any) => ({ ...entry,
      public_path: entry.public_path.slice(previousPublication.media_manifest.media_host === organization.media_host ? prefix.length + 1 : (previousPublication.media_manifest.media_path_prefix ?? '').length),
      storage: { provider: 'organization_r2', state: 'ready', account_id: previousPublication.media_manifest.account_id, bucket: previousPublication.media_manifest.original_bucket, key: entry.source_key },
      source_aliases: [entry.cdn_url.replace(previousPublication.site_url, `https://${websiteHost}`), entry.cdn_url, ...entry.aliases.map((alias: any) => alias.url)],
    })));
  }
  const authored = authoredMediaContent(content);
  const serialized = JSON.stringify([authored, replacePublicationReferences(authored, new Map(content.reference_mapping?.media ?? []))]);
  const references = (item: Media) => [item.cdn_url, ...(item.source_aliases ?? []), ...(item.variants ?? []).map(variant => variant.cdn_url)].filter(Boolean);
  const found = findReferences(serialized, all.flatMap(references));
  let media = all.filter(item => references(item).some(url => found.has(url)) || forwarded.has(item.id));
  if (fromPrevious) {
    // A domain-only rebuild cannot copy a file deleted since: it is left out, and its old address answers 404.
    const deleted = media.filter(item => !stored.has(item.id));
    for (const item of deleted) if (!dropped.ids.has(item.id)) forwardWarnings.push(`Content still uses the deleted file ${item.filename ?? item.id} (${item.id}). It is not published again, so its old address shows no file; replace it under Media → Deleted files.`);
    if (deleted.length) media = media.filter(item => stored.has(item.id));
  }
  if (!media.length) { assertPublicMediaReferences(authored); return { content, media: [], sourceMedia: [], libraryIds, forwardedMediaIds, warnings: forwardWarnings, logoAnimations: null, manifest: null }; }
  if (!connection.cloudflare?.public_bucket || !connection.media_ready) throw new ConnectionError('Complete private and public R2 storage setup in Publishing.', 409, 'media_storage_required');
  const organizationHost = organization.media_host;
  // Images are served from the organization's public R2 bucket on a media
  // host, so a Pages deployment carries only pages however large the library
  // is. The customer's build engine writes them there directly. A site's own
  // media host (for example media.<site domain>) serves the same bucket through
  // a path rule; without it the organization's shared host does. Only without
  // any media host, or on a version branch, do images stay on the website.
  const ownHost = domains.desired.media_host;
  const host = ownHost
    ? (content.git_branch && content.git_branch !== 'main' ? websiteHost : ownHost)
    : organizationHost || websiteHost;
  if (!host) throw new ConnectionError('Set a media host in Publishing before deploying images.', 409, 'media_domain_required');
  const sharedHost = host === organizationHost;
  const delivery = sharedHost || host !== websiteHost ? 'r2' : 'static';
  const publicPrefix = sharedHost ? `/${prefix}` : domains.desired.media_path_prefix || (host === websiteHost ? '/media' : '');
  const replacements = new Map<string, string>();
  const pathsSeen = new Set<string>();
  // HEIC is published as it is, but most browsers cannot show it (lib/media/image-content.ts).
  const warnings: string[] = [...forwardWarnings, ...publicationHeicWarnings(media)];
  // The one media preflight of a publication (dry runs included): every
  // referenced file must be ready in the connected organization storage.
  const missing: Array<MissingMedia & { item: MarkedMedia }> = [];
  let pending = 0;
  for (const item of media) {
    if (item.storage?.provider === 'organization_r2' && item.storage.state === 'ready' && /^[a-f0-9]{64}$/.test(item.sha256 ?? '') &&
        item.storage.account_id === connection.cloudflare!.account_id && item.storage.bucket === connection.cloudflare!.bucket) continue;
    const failure = fromPrevious ? null : missingMediaReason(item);
    if (failure) missing.push({ media_id: item.id, filename: item.filename, source_host: sourceHost((item as ImportingMedia).source_url), ...failure, item });
    else pending++;
  }
  const stillCopying = pending ? ` ${pending} more referenced media file(s) are still uploading or migrating.` : '';
  if (missing.length && options.acceptMissingMedia !== true) {
    const first = missing[0];
    throw new ConnectionError(`Cannot publish: ${missing.length} referenced media file(s) are missing from this site's media storage because their copy failed and was set aside (first: ${first.media_id} ${first.filename}, ${first.code}).${stillCopying} ` +
      'Retry the media migration in Publishing or import those files again, or publish with accept_missing_media: true to leave their references empty. missing_media lists the files.', 409, 'media_missing',
    { missing_media: missing.slice(0, MISSING_MEDIA_LIST_LIMIT).map(({ item: _item, ...entry }) => entry), missing_media_total: missing.length });
  }
  if (pending) throw new ConnectionError(`${pending} referenced media file(s) are still uploading or migrating to your R2 account. Wait for media setup to finish, then deploy again.`, 409, 'media_migration_pending');
  if (missing.length) {
    // Accepted: the files are left out like an unsafe SVG. Never publish a
    // private Typeroll address; an empty reference renders as no file.
    for (const { item } of missing) {
      for (const url of references(item)) replacements.set(url, '');
      media.splice(media.indexOf(item), 1);
    }
    const left = 'References to it were left empty because this publication accepts missing media (accept_missing_media).';
    if (missing.length <= MISSING_MEDIA_WARNING_LIMIT) {
      for (const entry of missing) warnings.push(`Media ${entry.media_id} (${entry.filename}) was not published: it is missing from this site's media storage (${entry.code}). ${left}`);
    } else {
      const ids = missing.slice(0, MISSING_MEDIA_LIST_LIMIT).map(entry => entry.media_id).join(', ');
      warnings.push(`${missing.length} media files were not published because they are missing from this site's media storage: ${ids}${missing.length > MISSING_MEDIA_LIST_LIMIT ? `, and ${missing.length - MISSING_MEDIA_LIST_LIMIT} more` : ''}. References to them were left empty because this publication accepts missing media (accept_missing_media).`);
    }
  }
  // Every picture the build must read, before a build is started for it.
  if (!fromPrevious) await assertReadablePictures(orgId, siteId, media, authoredMediaContent(content), { dryRun: options.dryRun });
  // SVG stored before sanitizing existed is sanitized now, before anything is
  // published. (A passive type under an .svg name is renamed below instead.)
  // A dry run checks the same files in memory and writes nothing.
  const unsanitized = fromPrevious ? [] : media.filter(item => isScriptableMediaType(item.mime_type) && !sanitizedSvg(stored.get(item.id), item.sha256));
  const rejected = new Map<string, string>();
  if (unsanitized.length) {
    const { resanitizeStoredSvgMedia } = await import('../media/svg-media');
    const report = await resanitizeStoredSvgMedia(orgId, siteId, { apply: !options.dryRun, mediaIds: unsanitized.map(item => item.id) });
    for (const entry of report.rejected) rejected.set(entry.media_id, entry.error);
    for (const entry of report.skipped) rejected.set(entry.media_id, entry.reason);
    if (options.dryRun) {
      // Nothing was written: a file the sanitizer accepts counts as publishable.
      for (const item of unsanitized) if (!rejected.has(item.id)) stored.set(item.id, { ...item, svg_sanitized: { sha256: item.sha256 } });
    } else {
      for (const item of unsanitized) {
        const fresh = await getStore().getDoc<MarkedMedia>(`${paths.media(orgId, siteId)}/${item.id}`);
        if (fresh) { stored.set(item.id, fresh); media.splice(media.indexOf(item), 1, fresh); }
      }
    }
  }
  // Media that cannot be published safely is left out of this publication.
  const excluded = new Set<string>();
  for (const item of media) {
    if (!isScriptableMediaType(item.mime_type) || sanitizedSvg(stored.get(item.id), item.sha256)) continue;
    // Entries of a frozen publication carry the flag this builder recorded.
    if (fromPrevious && (item as { svg_sanitized?: unknown }).svg_sanitized === true) continue;
    // A domain change rebuilds the last publication exactly, so it cannot drop a file.
    if (fromPrevious) throw new ConnectionError(`Cannot prepare the domain change: the last publication contains the SVG ${item.filename}, stored before SVG files were sanitized. Publish the site once before changing domains, then prepare the domain change again.`, 409, 'media_svg_unsanitized');
    excluded.add(item.id);
    const reason = rejected.get(item.id);
    warnings.push(`Media ${item.id} (${item.filename}) was not published: the SVG could not be made safe${reason ? ` (${reason.replace(/\.$/, '')})` : ''}. References to it were left empty. Export it again as a plain SVG, upload it and select the new file.`);
  }
  for (const item of media.filter(candidate => excluded.has(candidate.id))) {
    // Never publish a private Typeroll address; an empty reference renders as no file.
    for (const url of references(item)) replacements.set(url, '');
    media.splice(media.indexOf(item), 1);
  }
  const shareSources = shareImageSourceUrls(content);
  const logoSources = siteLogoSourceUrls(content);
  const repairedNames = new Set(media.filter(item => publishableMediaPath(item.public_path || `/${item.filename}`, item.mime_type).renamed).map(item => item.id));
  if (!fromPrevious) {
    const names = await allocatePublicMediaPaths(orgId, siteId, media, all, { dryRun: options.dryRun });
    media.splice(0, media.length, ...media.map(item => names.get(item.id)!));
  }
  const byPath = new Map<string, any>();
  const entries = media.map(item => {
    if (!item.storage) throw new ConnectionError('Media storage changed during publishing. Deploy again.', 409, 'media_migration_pending');
    const chosen = publicMediaPath(item.public_path!);
    const svg = isScriptableMediaType(item.mime_type);
    const safe = publishableMediaPath(chosen, svg ? SVG_MEDIA_TYPE : item.mime_type);
    if (safe.renamed || repairedNames.has(item.id)) warnings.push(`Media ${item.id} (${item.filename}) is published at ${safe.path} because its name did not match its type ${mediaTypeEssence(item.mime_type) || 'unknown'}.`);
    const relative = safe.path;
    const publicPath = publicMediaPath(`${publicPrefix}${relative}`);
    const taken = byPath.get(publicPath);
    if (taken && taken.sha256 === item.sha256 && taken.mime_type === safe.mime_type) {
      // The same file imported twice (two folders, AT-14): publish it once and point both records at it.
      for (const url of references(item)) replacements.set(url, taken.cdn_url);
      if (references(item).some(url => shareSources.has(url))) taken.share_source = true;
      if (references(item).some(url => logoSources.has(url))) taken.logo_source = true;
      warnings.push(`Media ${item.id} (${item.filename}) is the same file as ${taken.id} and is published once at ${publicPath}.`);
      return null;
    }
    if (taken || pathsSeen.has(publicPath)) throw new ConnectionError(`Media ${taken?.id ?? 'files'} and ${item.id} are different files with the same public path ${publicPath}. Choose distinct paths before publishing.`, 409, 'media_path_collision');
    pathsSeen.add(publicPath);
    const url = new URL(`https://${host}${publicPath}`).href;
    const publicKey = `${prefix}${sharedHost ? relative : publicPath}`;
    const aliases: Array<{ url: string; key: string }> = fromPrevious ? [...((item as any).aliases ?? [])] : [];
    const organizationUrl = organizationHost && new URL(`https://${organizationHost}/${prefix}${relative}`).href;
    if (organizationUrl && !aliases.some(alias => alias.url === organizationUrl)) aliases.push({ url: organizationUrl, key: `${prefix}${relative}` });
    for (const retained of [...domains.media_aliases, ...(domains.active ? [domains.active] : [])]) {
      const retainedHost = retained.media_host || organizationHost;
      if (!retainedHost || retainedHost === retained.website_host) continue;
      const retainedPath = retainedHost === organizationHost ? `/${prefix}${relative}` : `${retained.media_path_prefix}${relative}`;
      const key = retainedHost === organizationHost ? `${prefix}${relative}` : `${prefix}${retainedPath}`;
      const retainedUrl = `https://${retainedHost}${retainedPath}`;
      if (!aliases.some(alias => alias.url === retainedUrl)) aliases.push({ url: retainedUrl, key });
    }
    // Renaming safe bytes is not a redirect: keep their previously public
    // hash addresses and assigned names as verified static copies.
    const oldPaths = new Set((item.public_path_history ?? []).filter(old => old.sha256 === item.sha256).map(old => old.path));
    const legacyUrls: string[] = [];
    const knownHosts = new Set([host, organizationHost, websiteHost, ...domains.media_aliases.flatMap(old => [old.media_host, old.website_host]), domains.active?.media_host].filter(Boolean));
    for (const address of [item.published_url, ...item.source_aliases ?? []]) {
      try {
        const parsed = new URL(address!);
        if (parsed.username || parsed.password || parsed.search || parsed.hash || !knownHosts.has(parsed.hostname)) continue;
        const legacy = /\/([a-f0-9]{16}-[^/]+)$/.exec(decodeURIComponent(parsed.pathname));
        // source_aliases includes responsive/share copies for reference lookup.
        // Their bytes differ from the original, even when the extension matches.
        // Keep them in the lookup, never in the list promoted as original bytes.
        const derivative = /\.(?:v\d+\.(?:w\d+|original)|share-s\d+\.(?:photo|card)|logo-l\d+\.w\d+|mid-m\d+\.w\d+)\.([a-f0-9]{16})(?:\.[a-f0-9]{6})?\.(?:webp|avif|jpg|png)$/.exec(legacy?.[1] ?? '');
        if (derivative?.[1] === item.sha256!.slice(0, 16)) continue;
        if (legacy?.[1].startsWith(`${item.sha256!.slice(0, 16)}-`) && mediaNameMatchesType(legacy[1], item.mime_type)) {
          oldPaths.add(`/${legacy[1]}`); legacyUrls.push(parsed.href);
        }
      } catch { /* Private/editor and foreign source addresses are not public aliases. */ }
    }
    for (const oldPath of oldPaths) {
      publicMediaPath(oldPath);
      if (oldPath === relative) continue;
      const url = new URL(`https://${host}${publicPrefix}${oldPath}`).href, key = `${prefix}${sharedHost ? oldPath : `${publicPrefix}${oldPath}`}`;
      if (!aliases.some(alias => alias.url === url)) aliases.push({ url, key });
    }
    replacements.set(item.cdn_url, url);
    // A recorded generated srcset must keep its role until verified prepared
    // dimensions exist. Collapsing every width into the original corrupts its
    // descriptors and makes a later token-aware reconciliation impossible.
    const generated = /\.(?:v2|v3)\.(?:w320|w640|w1024|w1920|original)\.([a-f0-9]{16})\.(?:webp|avif)$/;
    for (const alias of item.source_aliases ?? []) if (generated.exec(alias)?.[1] !== item.sha256?.slice(0, 16)) replacements.set(alias, url);
    // Existing responsive URLs remain valid aliases; the current build regenerates its own variant list.
    for (const variant of item.variants ?? []) if (generated.exec(variant.cdn_url)?.[1] !== item.sha256?.slice(0, 16)) replacements.set(variant.cdn_url, url);
    const entry: Record<string, any> = { id: item.id, filename: item.filename, mime_type: safe.mime_type, alt_text: item.alt_text, title: item.title, caption: item.caption,
      ...(focalPointOf(item.focal_point) ? { focal_point: focalPointOf(item.focal_point) } : {}), ...(item.use_original === true ? { use_original: true } : {}),
      cdn_url: url, variants: [], media_recipe: MEDIA_RECIPE_VERSION, generated_variant_sources: generatedVariantSources(item), registered_variant_aliases: registeredVariantAliases(item),
      ...(legacyPreparedSource(item) ? { legacy_prepared_source: legacyPreparedSource(item) } : {}), source_key: item.storage.key, source_generation: item.storage.generation,
      source_account_id: item.storage.account_id, source_bucket: item.storage.bucket, sha256: item.sha256, size_bytes: item.size_bytes,
      public_key: publicKey, public_path: publicPath, aliases, ...(svg ? { svg_sanitized: true } : {}),
      ...(legacyUrls.length ? { legacy_urls: legacyUrls } : {}),
      ...((wordpressMediaPath((item as ImportingMedia).source_url) ?? (item as any).wordpress_upload)
        ? { wordpress_upload: { ...(wordpressMediaPath((item as ImportingMedia).source_url) ?? (item as any).wordpress_upload),
          ...(item.wordpress_upload_prefix ? { declared: true } : {}) } } : {}),
      // The build's media stage sees no pages, so it learns here which files a page may share.
      ...(references(item).some(url => shareSources.has(url)) ? { share_source: true } : {}),
      // A site logo gets small logo variants (render version 37); the build learns here which file it is.
      ...(references(item).some(url => logoSources.has(url)) ? { logo_source: true } : {}),
      // An image the recipe prepares may get a 768 px mid variant; the build decides once it has read the width.
      // One always shown as its original file lists no variants, so it gets none.
      ...(CURRENT_RASTER_TYPES.includes(safe.mime_type) && item.use_original !== true ? { mid_source: true } : {}) };
    byPath.set(publicPath, entry);
    return entry;
  }).filter((entry): entry is Record<string, any> => entry !== null);
  // A Site logo's hover animation: its SVG is frozen beside the media list, by published id. A domain change keeps the last publication's.
  const logoAnimations = fromPrevious ? { animations: null, warnings: [] } : await publicationLogoAnimations(orgId, content, media, references,
    item => entries.find(entry => entry.cdn_url === replacements.get(item.cdn_url))?.id);
  warnings.push(...logoAnimations.warnings);
  for (const warning of warnings) console.warn(`[media-manifest] site ${siteId}: ${warning}`);
  for (const [alias, previousTarget] of previousPublication?.reference_mapping?.media ?? []) {
    const nextTarget = replacements.get(previousTarget);
    if (nextTarget) replacements.set(alias, nextTarget);
  }
  const publicContent = options.deferReferences
    ? { ...content, reference_mapping: { format: 1, media: [...replacements], website_origins: [] } }
    : replacePublicationReferences(content, replacements);
  if (options.deferReferences) {
    // Validate exact references, not only media IDs: another host can contain
    // the same private path without being a registered source alias.
    const authored = authoredMediaContent(content);
    if (privateMediaReferences(authored).length) assertPublicMediaReferences(replacePublicationReferences(authored, replacements));
  } else assertPublicMediaReferences(authoredMediaContent(publicContent));
  await markOrganizationMediaHostUsed(orgId, organization);
  return { content: publicContent, media: entries, sourceMedia: media, libraryIds, forwardedMediaIds, warnings, logoAnimations: logoAnimations.animations,
    manifest: { delivery, media_recipe: MEDIA_RECIPE_VERSION, account_id: connection.cloudflare.account_id, original_bucket: connection.cloudflare.bucket, public_bucket: connection.cloudflare.public_bucket,
      media_host: host, website_host: websiteHost, dns_mode: domains.dns_mode, media_path_prefix: publicPrefix, site_prefix: prefix,
      // Share copies on a media host are keyed by their card background, so their exact objects can be granted before the build.
      ...(entries.some(entry => entry.share_source) ? { share_background: shareBackground(content.settings?.colors?.background) } : {}), entries } };
}

/** Saved inputs, excluding generated history that must never keep its own files alive. */
export function authoredMediaContent(publication: Record<string, any>): Record<string, any> {
  const { media: _media, media_manifest: _manifest, retained_media_manifests: _retained,
    source_impact_snapshot: _impact, reference_mapping: _mapping, media_replacement_redirects: _replacement,
    media_host_redirects: _host, media_path_redirects: _paths, media_redirect_omissions: _omitted, media_forward_redirects: _forward,
    media_forward_host_redirects: _forwardHosts, removed_page_redirects: _removed, ...content } = publication;
  const generated = new Set([...(_replacement ?? []), ...(_host ?? []), ...(_paths ?? []), ...(_forward ?? [])].map(rule => rule.id));
  return { ...content, redirects: withoutRemovedPageRedirects([...(content.redirects ?? []), ...(_omitted ?? [])]).filter((rule: any) => !generated.has(rule.id)) };
}

/**
 * Old snapshots are routing history, not a second media library. Keep aliases
 * only for media the saved publication still uses. A deleted, unused file is
 * omitted before grants, batches and totals are frozen; a real dangling saved
 * reference fails explicitly without weakening missing-media or byte checks.
 */
export function selectRetainedMedia(previous: any[], current: any, content: Record<string, any>, libraryIds: string[], forwardedIds: Iterable<string> = []) {
  const forwarded = new Set(forwardedIds);
  const library = new Set(libraryIds), used = new Set<string>((current?.entries ?? []).map((entry: any) => entry.id));
  const saved = authoredMediaContent(content);
  // Mapped source URLs can predate the retained CDN address. Only mappings
  // actually used by saved content count; the mapping table itself is history.
  const authored = JSON.stringify([saved, replacePublicationReferences(saved, new Map(content.reference_mapping?.media ?? []))]);
  const urls = (entry: any) => [entry.cdn_url, entry.public_path, ...(entry.aliases ?? []).map((alias: any) => alias.url),
    ...(entry.variants ?? []).map((variant: any) => variant.cdn_url)].filter((url): url is string => typeof url === 'string' && !!url);
  const entries = previous.flatMap(manifest => manifest.entries ?? []);
  const found = findReferences(authored, entries.flatMap(urls));
  const privateIds = new Set(privateMediaReferences(authored).map(ref => ref.mediaId));
  const deleted = new Set<string>(), unused = new Set<string>(), stillUsed = new Map<string, string>();
  const manifests = previous.map(manifest => ({ ...manifest, entries: (manifest.entries ?? []).filter((entry: any) => {
    const referenced = privateIds.has(entry.id) || authored.includes(JSON.stringify(entry.id)) || urls(entry).some(url => found.has(url));
    if (!library.has(entry.id)) {
      // A deleted file that forwards: its old address is a redirect now, not a file to keep.
      // Any other deleted file is left out; its old address shows no file (a warning names it).
      if (referenced && !forwarded.has(entry.id)) stillUsed.set(entry.id, entry.public_path);
      deleted.add(entry.id); return false;
    }
    if (used.has(entry.id) || referenced) return true;
    unused.add(entry.id); return false;
  }) })).filter(manifest => manifest.entries.length);
  const warnings = [...stillUsed].map(([id, path]) => `Content still uses the deleted file ${id} at ${path}. It is no longer published, so that address shows no file; replace it under Media → Deleted files.`);
  if (deleted.size > stillUsed.size || unused.size) warnings.push(`Skipped obsolete media from publication history: ${deleted.size - stillUsed.size} deleted and ${unused.size} unused file(s). No saved content references the omitted files.`);
  return { manifests, warnings, deleted: deleted.size, unused: unused.size };
}

/** Keep old public routes without preparing identical current files a second time. */
export function retainDistinctMediaManifests(previous: any[], current: any): any[] {
  const namespace = (manifest: any) => JSON.stringify([mediaRecipe(manifest), ...['account_id', 'original_bucket', 'public_bucket', 'site_prefix', 'delivery', 'media_host', 'website_host', 'media_path_prefix'].map(field => manifest[field] ?? null)]);
  const identity = (entry: any) => JSON.stringify([entry.id, entry.source_key, entry.sha256, entry.public_key, entry.public_path]);
  const known = new Map<string, Map<string, Set<string>>>();
  const add = (manifest: any, entry: any) => {
    const target = namespace(manifest), files = known.get(target) ?? new Map<string, Set<string>>();
    const key = identity(entry), aliases = files.get(key) ?? new Set<string>();
    for (const alias of entry.aliases ?? []) aliases.add(JSON.stringify([alias.url, alias.key]));
    files.set(key, aliases); known.set(target, files);
  };
  for (const entry of current?.entries ?? []) add(current, entry);
  const retained = [];
  for (const manifest of previous) {
    // Entries from before extension and SVG checks existed are not served again.
    const entries = manifest.entries.filter(safeRetainedEntry).filter((entry: any) => {
      const aliases = known.get(namespace(manifest))?.get(identity(entry));
      const covered = aliases && (entry.aliases ?? []).every((alias: any) => aliases.has(JSON.stringify([alias.url, alias.key])));
      add(manifest, entry);
      return !covered;
    });
    if (entries.length) retained.push({ ...manifest, entries });
  }
  return retained;
}

/**
 * When a publication serves its images from a media host — the organization's
 * shared host or the site's own — images that earlier publications served from
 * the website (`/media/...`) move there too: the build writes each one to its
 * storage key, where earlier builds already put an identical copy, and one
 * redirect per website media path sends old addresses to it. No image is
 * copied into the Pages deployment again. Manifests without a website media
 * path stay static.
 *
 * Both hosts address the same key: the shared host as `/<site_prefix>/<path>`,
 * a site media host as `/<path>`, which its path rule maps to the same key.
 */
export function moveWebsiteMediaToMediaHost(retained: any[], current: any): { retained: any[]; redirects: Array<Redirect & { media_path_prefix: string }> } {
  const prefix = current?.site_prefix;
  const host = current?.media_host;
  const hostPath = current?.media_path_prefix;
  const sharedHost = hostPath === `/${prefix}`;
  const siteHost = hostPath === '' && host !== current?.website_host;
  if (current?.delivery !== 'r2' || !prefix || !host || !(sharedHost || siteHost)) return { retained, redirects: [] };
  const sameStorage = (manifest: any) => ['account_id', 'original_bucket', 'public_bucket', 'site_prefix'].every(field => manifest[field] === current[field]);
  const moved = new Set<string>();
  const result = retained.map(manifest => {
    if (manifest.static_path_prefix) { moved.add(manifest.static_path_prefix); return manifest; }
    const websiteServed = manifest.delivery === 'static' || manifest.media_host === manifest.website_host;
    const pathPrefix = manifest.media_path_prefix;
    if (!websiteServed || !sameStorage(manifest) || !pathPrefix || pathPrefix === '/' || /[*:?#\s]/.test(pathPrefix)) return manifest;
    if (!manifest.entries.every((entry: any) => typeof entry.public_path === 'string' && entry.public_path.startsWith(`${pathPrefix}/`))) return manifest;
    moved.add(pathPrefix);
    return { ...manifest, delivery: 'r2', media_host: host, static_path_prefix: pathPrefix,
      entries: manifest.entries.map((entry: any) => {
        const relative = entry.public_path.slice(pathPrefix.length);
        const alias = { url: `https://${host}${hostPath}${relative}`, key: `${prefix}${relative}` };
        const aliases = entry.aliases ?? [];
        return aliases.some((candidate: any) => candidate.key === alias.key && candidate.url === alias.url) ? entry : { ...entry, aliases: [...aliases, alias] };
      }) };
  });
  const redirects = [...moved].sort().map(pathPrefix => ({
    id: `media-host-${createHash('sha256').update(pathPrefix).digest('hex').slice(0, 32)}`, media_path_prefix: pathPrefix,
    from_path: `${pathPrefix}/*`, to_path: `https://${host}${hostPath}/:splat`, status_code: 301,
  }) as Redirect & { media_path_prefix: string });
  return { retained: result, redirects };
}

/**
 * Point rules that end on a website media path straight at the media host.
 * Once `/media/*` redirects to the media host, an authored rule such as
 * `/wp-content/uploads/x.jpg` → `/media/x.jpg` would answer 301 → 301 (AT-08).
 * Only the frozen copy changes; the stored rules keep their authored target.
 */
export function collapseMediaHostChains<T extends Redirect>(redirects: T[], hostRules: Array<Redirect & { media_path_prefix: string }>, websiteHost: string): T[] {
  if (!hostRules.length) return redirects;
  const hostRuleIds = new Set(hostRules.map(rule => rule.id));
  const websiteOrigin = `https://${websiteHost}`;
  return redirects.map(rule => {
    if (hostRuleIds.has(rule.id)) return rule;
    const target = rule.to_path.startsWith(`${websiteOrigin}/`) ? rule.to_path.slice(websiteOrigin.length) : rule.to_path;
    if (!target.startsWith('/') || target.startsWith('//')) return rule;
    const hostRule = hostRules.find(candidate => target.startsWith(`${candidate.media_path_prefix}/`));
    if (!hostRule) return rule;
    const rest = target.slice(hostRule.media_path_prefix.length + 1);
    return { ...rule, to_path: hostRule.to_path.replace(/:splat$/, rest) };
  });
}

/** Replace retired unsafe bytes with a redirect to the same media record's safe output.
 * Do not retain an unsanitized SVG, infer replacements from filenames, or exempt
 * genuinely deleted files from public verification.
 */
export function replacedMediaRedirects(previous: any[], current: any, existing: Redirect[] = [], retained: Array<Redirect & { media_id: string }> = []): Array<Redirect & { media_id: string }> {
  const staticManifests = [...previous.filter(manifest => manifest.delivery === 'static' || manifest.media_host === manifest.website_host),
    ...(current?.delivery === 'static' ? [current] : [])];
  const output = staticManifests.flatMap(manifest => (manifest.entries ?? []).filter(safeRetainedEntry));
  const entries = new Map<string, any>(output.map((entry: any) => [entry.id, entry]));
  const occupied = new Set<string>(output.map((entry: any) => entry.public_path));
  const redirects = new Map<string, Redirect & { media_id: string }>();
  const retired = [...previous.flatMap(manifest => (manifest.entries ?? []).filter((entry: any) => !safeRetainedEntry(entry))),
    ...retained.map(rule => ({ id: rule.media_id, public_path: rule.from_path }))];
  for (const entry of retired) {
    const replacement = entries.get(entry.id);
    if (!replacement || !safeRetainedEntry(replacement)) continue;
    const from = publicMediaPath(entry.public_path), to = publicMediaPath(replacement.public_path);
    if (from === to) continue; // Current bytes are verified at this unchanged path.
    if (/[*:]/.test(decodeURIComponent(from) + decodeURIComponent(to)))
      throw new ConnectionError('A media replacement path contains redirect pattern characters. Choose a literal public path before publishing.', 409, 'media_redirect_conflict');
    if (occupied.has(from)) throw new ConnectionError('An older media address conflicts with another current file.', 409, 'media_path_collision');
    const authored = existing.find(rule => rule.from_path === from);
    if (authored && (authored.to_path !== to || authored.status_code !== 301))
      throw new ConnectionError(`The redirect at ${from} conflicts with the safe replacement for this media file. Remove or update that redirect before publishing.`, 409, 'media_redirect_conflict');
    if (redirects.has(from) && redirects.get(from)!.to_path !== to)
      throw new ConnectionError('Two older media records claim the same public address.', 409, 'media_redirect_conflict');
    redirects.set(from, { id: `media-replacement-${createHash('sha256').update(from).digest('hex').slice(0, 32)}`, media_id: entry.id, from_path: from, to_path: to, status_code: 301 } as Redirect & { media_id: string });
  }
  return [...redirects.values()].sort((a, b) => a.from_path.localeCompare(b.from_path));
}

/** Every URL a page or the site can select as its share image (og:image), as the site template chooses it. */
function shareImageSourceUrls(content: Record<string, any>): Set<string> {
  const sources = new Set<string>();
  const add = (value: unknown) => { if (typeof value === 'string' && value.trim()) sources.add(value.trim()); };
  add(content.settings?.default_og_image);
  add(content.settings?.logo);
  const mapped = new Map<string, string[]>();
  for (const type of content.contentTypes ?? content.content_types ?? []) {
    const fields = Object.entries(type?.schema_field_map ?? {}).filter(([, property]) => property === 'image').map(([field]) => field);
    if (fields.length) mapped.set(type.id, fields);
  }
  for (const page of content.pages ?? []) {
    add(page?.og_image);
    for (const field of mapped.get(page?.content_type ?? 'page') ?? []) add(page?.fields?.[field]);
  }
  return sources;
}

/**
 * The images a site logo shows: the site's logo setting, and the image a Site
 * logo block in a header or footer sets for its own background.
 */
function siteLogoSourceUrls(content: Record<string, any>): Set<string> {
  const sources = new Set<string>();
  const add = (value: unknown) => { if (typeof value === 'string' && value.trim()) sources.add(value.trim()); };
  add(content.settings?.logo);
  const visit = (value: unknown, depth: number): void => {
    if (!value || typeof value !== 'object' || depth > 32) return;
    if (Array.isArray(value)) { for (const item of value) visit(item, depth + 1); return; }
    const block = value as Record<string, any>;
    if (block.type === 'template/site_logo') {
      add(block.data?.image);
      for (const override of Object.values(block.responsive ?? {})) add((override as any)?.data_overrides?.image);
    }
    for (const child of [block.children, block.slots, block.blocks]) visit(child, depth + 1);
  };
  for (const partial of content.partials ?? []) visit(partial?.blocks, 0);
  return sources;
}
