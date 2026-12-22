// Live files: small public JSON files a site keeps outside its publication
// (live snippets and live site fields), written the moment they are saved.
//
// Where they go. Published media is served from the organization's public
// R2 bucket (customer-owned publishing): the customer's build engine writes
// the immutable media objects there, under the site's anonymous namespace
// `media/<media_id>/`, and a media host serves the bucket:
//   - a site media host (media.<site domain>) maps `/<path>` to
//     `media/<media_id>/<path>` with a URL Rewrite Rule;
//   - the organization's shared media host serves the bucket root, so
//     `/media/<media_id>/<path>`.
// Live files use the same bucket and host, at `media/<media_id>/live/<name>.json`,
// so they reach visitors through the routing the site's images already use.
// Unlike media they change in place, so Core writes them itself with the
// connection's R2 keys (never through a build grant), with a short cache.
// A site whose media stays on its website host (no media host, a hosted site)
// has no place a file can change without a publication: liveBaseUrl answers
// null and snippets show the value of the latest publication.
//
// The browser reads the files from the site's own pages on another host, so
// the public bucket gets one CORS rule per site for GET and HEAD from that
// site's addresses. Portal previews never fetch them (render-preview:
// previewLiveContent): they render live content as saved and are sandboxed
// into an opaque origin, so the portal is not one of those addresses. The rule is merged into the bucket's existing rules,
// refreshed when the site's addresses change (checked before every write)
// and when the organization's media storage is prepared or connected.
//
// A site that moves to another Organization with its domain (site-transfer):
// - while its media host moves with the zone, every write and removal goes to
//   the sender's bucket first and then to the receiver's (`moving`), so both
//   answer the same whichever serves (media-host-move.ts);
// - once the site is the receiver's and until the receiver has published it,
//   visitors still read the pages the sender published, and with them the
//   addresses in those pages. `moved` says which those are, so a save reaches
//   them also when the files are still in the sender's bucket.
// The read-only rule for all media (public-media-cors.ts) stays first in the
// policy and answers for every origin; these rules are kept beside it.

import { fallBack, ignoreError, logSkipped } from '../runtime/error-log';
import { createHash } from 'node:crypto';
import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand, S3Client } from '../net/s3';
import { EXTENSION_LIVE_FILE_TYPES, MAIN_VERSION_ID, paths, usesCustomerPublishing, type Site, type SiteVersion } from '@typeroll/shared';
import { getStore } from '../datastore';
import { siteMediaPrefix } from '../media-keys';
import { r2Endpoint } from '../r2-endpoint';
import { publishingRuntimeOrigins } from './runtime-origins';
import { getConnection, openCredentials, type Connection } from './connections';
import { activePublicationDomains, getOrganizationDomains, getSiteDomains } from './domain-config';
import type { CloudflareCredentials } from './cloudflare-connection';
import type { LiveMirror } from './media-host-move';
import { isOpenMigration } from './hosting-migration-guard';

/** The page shows its own content while it asks, so a browser never needs an expired copy. */
export const LIVE_FILE_CACHE_CONTROL = 'public, max-age=60';
/** The live file of a site's live fields. Snippet ids cannot start with `_`. */
export const LIVE_FIELDS_FILE = '_fields';
const NAME = /^(?:_fields|_list-[0-9a-f]{16}|[a-z0-9][a-z0-9_-]{0,63})$/;
/** A prepared copy of an image no publication serves yet, named after the bytes it was made from. */
const IMAGE_NAME = /^[0-9a-f]{16}\.(?:w\d{3,4}|original)\.webp$/;
const LIVE_IMAGE_MAX_BYTES = 5 * 1024 * 1024;

export type LiveUnavailableReason = 'site_not_found' | 'hosted_site' | 'media_storage_not_ready' | 'no_media_host';

export type LiveTarget =
  | { available: true; base_url: string; host: string; account_id: string; bucket: string; key_prefix: string;
      /** The Organization whose connection reaches the bucket, when it is not the site's own. */
      org_id?: string;
      /** The bucket every write goes to as well while the media host moves. */
      mirror?: LiveMirror }
  | { available: false; reason: LiveUnavailableReason; message: string };

export type LiveWriteResult =
  | { published: true; url: string; warning?: string }
  | { published: false; reason: string; code: LiveUnavailableReason | 'write_failed'; /** `reason` without what to do about it. */ problem?: string };

const MESSAGES: Record<LiveUnavailableReason, string> = {
  site_not_found: 'The site was not found.',
  hosted_site: 'Hosted sites keep their media with the site, so live content changes at the next publication.',
  media_storage_not_ready: 'The organization\'s R2 media storage is not ready. Live content changes at the next publication until media storage is set up in Publishing.',
  no_media_host: 'The site has no media host, so live content changes at the next publication. Set a media host in Publishing to update it without publishing.',
};

const unavailable = (reason: LiveUnavailableReason): LiveTarget => ({ available: false, reason, message: MESSAGES[reason] });

function liveName(name: string): string {
  if (!NAME.test(name)) throw new Error(`Invalid live file name ${name}`);
  return name;
}

/**
 * Where this site's live files are published, or why they cannot be. Uses
 * the media hosts the site's publications serve images from.
 */
export async function liveFilesTarget(orgId: string, siteId: string, options: {
  /** Where the next publication of this Organization reads them, whatever the pages now online use. */
  own?: boolean } = {}): Promise<LiveTarget> {
  const site = await getStore().getDoc<Site>(paths.site(orgId, siteId));
  if (!site) return unavailable('site_not_found');
  if (!usesCustomerPublishing(site)) return unavailable('hosted_site');
  if (!options.own && Array.isArray((site as { transferred_from?: unknown }).transferred_from)) {
    const moved = await movedLiveContent(orgId, siteId);
    if (moved?.live) return { available: true, ...moved.live };
  }
  const mirror = isOpenMigration(site.hosting_migration) ? await getStore().getDoc<LiveMirror>(liveStatePath(orgId, siteId, 'moving')) : null;
  const connection = await getConnection(orgId, 'cloudflare');
  if (connection.status !== 'connected' || !connection.cloudflare?.public_bucket || !connection.cloudflare.account_id) return unavailable('media_storage_not_ready');
  const [domains, organization] = await Promise.all([getSiteDomains(orgId, siteId), getOrganizationDomains(orgId)]);
  const hosts = activePublicationDomains(domains).desired;
  const prefix = await siteMediaPrefix(orgId, siteId);
  const own = hosts.media_host && hosts.media_host !== hosts.website_host ? hosts.media_host : null;
  const host = own ?? organization.media_host;
  if (!host) return unavailable('no_media_host');
  const path = own ? '/live' : `/${prefix}/live`;
  return { available: true, base_url: `https://${host}${path}`, host, account_id: connection.cloudflare.account_id, bucket: connection.cloudflare.public_bucket, key_prefix: `${prefix}/live`, ...(mirror ? { mirror } : {}) };
}

/**
 * The public URL prefix of this site's live files (`<base>/<snippet id>.json`
 * and `<base>/_fields.json`), or null when the site has nowhere to serve
 * them; its snippets then show the value of the latest publication.
 */
export async function liveBaseUrl(orgId: string, siteId: string): Promise<string | null> {
  const target = await liveFilesTarget(orgId, siteId, { own: true });
  return target.available ? target.base_url : null;
}

/** What the pages now online read, for a site that arrived with its domain and has not been published here yet. */
export interface MovedLiveContent {
  /** The sender's last publication: the design its live lists are written with (live-lists.ts). */
  publication: { publication_id: string; snapshot_job_id: string; snapshot_chunks: number; snapshot_digest: string; snapshot_format?: 1 | 2 } | null;
  live: { base_url: string; host: string; org_id: string; account_id: string; bucket: string; key_prefix: string } | null;
}
export async function movedLiveContent(orgId: string, siteId: string): Promise<MovedLiveContent | null> {
  const store = getStore();
  const moved = await store.getDoc<MovedLiveContent>(liveStatePath(orgId, siteId, 'moved'));
  if (!moved) return null;
  const main = await store.getDoc<{ last_publication?: unknown }>(`${paths.site(orgId, siteId)}/publishing_targets/${MAIN_VERSION_ID}`);
  return main?.last_publication ? null : moved;
}

/** Writes to the target's bucket and then, while its media host moves, to the other one. A failure of either is thrown. */
async function onEachBucket(orgId: string, target: AvailableTarget, work: (client: S3Client, bucket: string, keyPrefix: string) => Promise<void>): Promise<boolean> {
  const owner = target.org_id ?? orgId, client = r2Client(owner, await getConnection(owner, 'cloudflare'), target.bucket);
  if (!client) return false;
  try { await work(client, target.bucket, target.key_prefix); } finally { client.destroy(); }
  const mirror = target.mirror;
  if (!mirror) return true;
  const second = r2Client(mirror.org_id, await getConnection(mirror.org_id, 'cloudflare'), mirror.bucket);
  if (!second) throw new Error('the storage the site is moving to is not connected');
  try { await work(second, mirror.bucket, mirror.key_prefix); } finally { second.destroy(); }
  return true;
}

export const publicBucketClient = (orgId: string, connection: Connection, bucket: string): S3Client | null => r2Client(orgId, connection, bucket);

function r2Client(orgId: string, connection: Connection, bucket: string): S3Client | null {
  if (!connection.media_ready || !connection.encrypted_credentials || !connection.cloudflare) return null;
  const credentials = openCredentials<CloudflareCredentials>(orgId, 'cloudflare', connection.encrypted_credentials);
  if (!credentials.access_key_id || !credentials.secret_access_key || !/^[a-f0-9]{32}$/.test(connection.cloudflare.account_id)) return null;
  return new S3Client({ region: 'auto', endpoint: r2Endpoint(connection.cloudflare.account_id, bucket),
    credentials: { accessKeyId: credentials.access_key_id, secretAccessKey: credentials.secret_access_key },
    forcePathStyle: true, maxAttempts: 2 });
}

function errorText(error: unknown): string {
  return error instanceof Error && error.message ? error.message.slice(0, 200) : 'unknown error';
}

/** Writes `<name>.json`. A failure is returned, never thrown: the save that asked for it has already succeeded. */
export async function publishLiveFile(orgId: string, siteId: string, name: string, json: unknown, options: { fetchImpl?: typeof fetch } = {}): Promise<LiveWriteResult> {
  const file = liveName(name);
  let target: LiveTarget;
  try { target = await liveFilesTarget(orgId, siteId); }
  catch (error) { return { published: false, code: 'write_failed', reason: `The live file could not be written: ${errorText(error)}` }; }
  if (!target.available) return { published: false, code: target.reason, reason: target.message };
  const owner = target.org_id ?? orgId, connection = await getConnection(owner, 'cloudflare');
  const client = r2Client(owner, connection, target.bucket);
  if (!client) return { published: false, code: 'media_storage_not_ready', reason: MESSAGES.media_storage_not_ready };
  client.destroy();
  let warning: string | undefined;
  // The pages the sender published are allowed already.
  if (owner === orgId) try { await ensureLiveCors(orgId, siteId, { fetchImpl: options.fetchImpl }); }
  catch (error) {
    console.warn(`[live-files] site ${siteId}: CORS rule not updated`, errorText(error));
    warning = 'The live file was written, but the media bucket\'s CORS rule for this site could not be updated, so pages may keep showing the published value. Check the Cloudflare connection in Publishing.';
  }
  try {
    const body = JSON.stringify(json);
    await onEachBucket(orgId, target, async (storage, bucket, prefix) => { await storage.send(new PutObjectCommand({ Bucket: bucket, Key: `${prefix}/${file}.json`, Body: body,
      ContentType: 'application/json; charset=utf-8', CacheControl: LIVE_FILE_CACHE_CONTROL }), { abortSignal: AbortSignal.timeout(15_000) }); });
  } catch (error) {
    console.warn(`[live-files] site ${siteId}: ${file}.json not written`, errorText(error));
    const problem = `The live file could not be written to the media bucket (${errorText(error)}).`;
    return { published: false, code: 'write_failed', problem, reason: `${problem} The saved content shows at the next publication; save again to retry.` };
  }
  await getStore().setDoc(liveStatePath(orgId, siteId, 'files'), { ...(await liveFiles(orgId, siteId)), [file]: new Date().toISOString() }).catch(ignoreError('live-files/publishLiveFile/setDoc'));
  return { published: true, url: `${target.base_url}/${file}.json`, ...(warning ? { warning } : {}) };
}

/** Removes `<name>.json`; a missing file or unavailable storage is not an error. */
export async function deleteLiveFile(orgId: string, siteId: string, name: string): Promise<{ deleted: boolean; reason?: string }> {
  const file = liveName(name);
  const target = await liveFilesTarget(orgId, siteId).catch(fallBack('live-files/deleteLiveFile/liveFilesTarget', null));
  if (!target?.available) return { deleted: false, reason: target ? target.message : 'The live file target could not be read.' };
  try {
    if (!await onEachBucket(orgId, target, async (storage, bucket, prefix) => { await storage.send(new DeleteObjectCommand({ Bucket: bucket, Key: `${prefix}/${file}.json` }), { abortSignal: AbortSignal.timeout(15_000) }); })) return { deleted: false, reason: MESSAGES.media_storage_not_ready };
  } catch (error) {
    return { deleted: false, reason: `The live file could not be removed (${errorText(error)}).` };
  }
  const { [file]: _removed, ...rest } = await liveFiles(orgId, siteId);
  await getStore().setDoc(liveStatePath(orgId, siteId, 'files'), rest).catch(ignoreError('live-files/deleteLiveFile/setDoc'));
  return { deleted: true };
}

/** Where `name` is served, once written with publishLiveImage. */
export const liveImageUrl = (baseUrl: string, name: string) => `${baseUrl}/images/${name}`;

/**
 * Copies a prepared (resized, metadata-free) WebP from the private bucket to
 * the site's live files. Originals are never copied.
 */
export async function publishLiveImage(orgId: string, siteId: string, name: string, sourceKey: string): Promise<string | null> {
  if (!IMAGE_NAME.test(name) || !/^private\/[^\s]+\/prepared\/v\d+\/[0-9a-f]{64}\/(?:w\d{3,4}|original)\.webp$/.test(sourceKey)) throw new Error('Invalid live image');
  const target = await liveFilesTarget(orgId, siteId);
  if (!target.available) return null;
  const connection = await getConnection(orgId, 'cloudflare');
  const source = connection.cloudflare?.bucket;
  const reader = source ? r2Client(orgId, connection, source) : null;
  try {
    if (!reader) return null;
    const object = await reader.send(new GetObjectCommand({ Bucket: source!, Key: sourceKey }), { abortSignal: AbortSignal.timeout(15_000) });
    if (!object.Body || (object.ContentLength ?? 0) > LIVE_IMAGE_MAX_BYTES) { await object.Body?.cancel?.().catch(() => {}); return null; }
    const bytes = await object.Body.transformToByteArray();
    if (!bytes.length || bytes.length > LIVE_IMAGE_MAX_BYTES) return null;
    if (!await onEachBucket(orgId, target, async (storage, bucket, prefix) => { await storage.send(new PutObjectCommand({ Bucket: bucket, Key: `${prefix}/images/${name}`, Body: bytes,
      ContentType: 'image/webp', CacheControl: 'public, max-age=31536000, immutable' }), { abortSignal: AbortSignal.timeout(15_000) }); })) return null;
    return liveImageUrl(target.base_url, name);
  } catch (error) {
    console.warn(`[live-files] site ${siteId}: image ${name} not written`, errorText(error));
    return null;
  } finally { reader?.destroy(); }
}

/** Removes a live image; a missing file or unavailable storage is not an error. */
export async function deleteLiveImage(orgId: string, siteId: string, name: string): Promise<boolean> {
  if (!IMAGE_NAME.test(name)) throw new Error('Invalid live image');
  const target = await liveFilesTarget(orgId, siteId).catch(fallBack('live-files/deleteLiveImage/liveFilesTarget', null));
  if (!target?.available) return false;
  try { return await onEachBucket(orgId, target, async (storage, bucket, prefix) => { await storage.send(new DeleteObjectCommand({ Bucket: bucket, Key: `${prefix}/images/${name}` }), { abortSignal: AbortSignal.timeout(15_000) }); }); }
  catch (error) { logSkipped('live-files/deleteLiveImage/send', error); return false; }
}

/**
 * A file an app returned (lib/app-files), at `live/<name>`. Its extensions are
 * apart from the `.json` Core writes itself, so an app's name can never take
 * the place of a snippet, a list or the site fields.
 */
export const APP_FILE_NAME = new RegExp(`^[a-z0-9][a-z0-9_-]{0,79}\\.(${Object.keys(EXTENSION_LIVE_FILE_TYPES).join('|')})$`);

type AvailableTarget = Extract<LiveTarget, { available: true }>;
/** Where a file is stored. The same for two host names of one bucket, which need no second copy. */
export const liveStorageKey = (target: AvailableTarget): string => `${target.account_id}/${target.bucket}/${target.key_prefix}`;

/** Writes one app file with the content type of its extension, never one the app chose. Null when it is written. */
export async function publishAppFile(orgId: string, target: AvailableTarget, name: string, body: string): Promise<string | null> {
  const extension = APP_FILE_NAME.exec(name)?.[1];
  if (!extension) throw new Error('Invalid app file name');
  try {
    const written = await onEachBucket(orgId, target, async (storage, bucket, prefix) => { await storage.send(new PutObjectCommand({ Bucket: bucket, Key: `${prefix}/${name}`, Body: body,
      ContentType: EXTENSION_LIVE_FILE_TYPES[extension]!, ContentDisposition: `inline; filename="${name}"`, CacheControl: LIVE_FILE_CACHE_CONTROL }), { abortSignal: AbortSignal.timeout(15_000) }); });
    return written ? null : MESSAGES.media_storage_not_ready;
  } catch (error) {
    logSkipped('live-files/publishAppFile/send', error);
    return `${name} could not be written to the media storage.`;
  }
}

/** Removes app files. Returns the names that are still there; without a place for live files there is nothing to remove. */
export async function deleteAppFiles(orgId: string, target: LiveTarget, names: readonly string[]): Promise<string[]> {
  if (!target.available || !names.length) return [];
  if (names.some(name => !APP_FILE_NAME.test(name))) throw new Error('Invalid app file name');
  const left: string[] = [];
  for (const name of names) {
    try { if (!await onEachBucket(orgId, target, async (storage, bucket, prefix) => { await storage.send(new DeleteObjectCommand({ Bucket: bucket, Key: `${prefix}/${name}` }), { abortSignal: AbortSignal.timeout(15_000) }); })) left.push(name); }
    catch (error) { logSkipped('live-files/deleteAppFiles/send', error); left.push(name); }
  }
  return left;
}

// ─── CORS ─────────────────────────────────────────────────────────────────

export function liveStatePath(orgId: string, siteId: string, doc: 'cors' | 'files' | 'lists' | 'apps' | 'moving' | 'moved'): string {
  return `${paths.site(orgId, siteId)}/live_files/${doc}`;
}

async function liveFiles(orgId: string, siteId: string): Promise<Record<string, string>> {
  const { id: _id, ...files } = (await getStore().getDoc<Record<string, string>>(liveStatePath(orgId, siteId, 'files'))) ?? { id: '' };
  return files as Record<string, string>;
}

/** The CORS rule id of one site in the organization's public bucket. */
export function liveCorsRuleId(siteId: string): string {
  return `typeroll-live-${createHash('sha256').update(siteId).digest('hex').slice(0, 16)}`;
}

function origin(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    const url = new URL(raw.includes('://') ? raw : `https://${raw}`);
    if (url.username || url.password) return null;
    if (url.protocol === 'https:' || (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) return url.origin;
  } catch { /* an invalid stored address is left out */ }
  return null;
}

/**
 * The addresses the site's pages are served from: its verified publication
 * origins, its website hosts (current and switching) and the deploy
 * addresses of its versions. Not the portal, and never `null`: portal
 * previews render live content themselves and fetch no live files.
 */
export async function liveSiteOrigins(orgId: string, siteId: string): Promise<string[]> {
  const store = getStore();
  const [site, verified, domains, versions] = await Promise.all([
    store.getDoc<Site>(paths.site(orgId, siteId)), publishingRuntimeOrigins(orgId, siteId), getSiteDomains(orgId, siteId),
    store.listDocs<SiteVersion>(paths.versions(orgId, siteId)),
  ]);
  const candidates = [
    ...verified, site?.domain, site?.staging_url, site?.hosting_config?.fallback_subdomain,
    domains.desired.website_host, domains.active?.website_host, domains.published?.hosts.website_host,
    ...versions.filter((version) => version.id !== MAIN_VERSION_ID).map((version) => version.deploy_url),
  ];
  return [...new Set(candidates.map(origin).filter((value): value is string => Boolean(value)))].sort();
}

type Provider = (route: string, options?: { method?: string; body?: unknown; missing?: boolean }) => Promise<any>;
interface CorsRule { id?: string; allowed?: { origins?: string[]; methods?: string[]; headers?: string[] }; exposeHeaders?: string[]; maxAgeSeconds?: number }

function liveCorsRule(siteId: string, origins: string[]): CorsRule {
  return { id: liveCorsRuleId(siteId), allowed: { origins, methods: ['GET', 'HEAD'] }, maxAgeSeconds: 3600 };
}

/** Merges rules into the bucket's CORS policy, keeping every other rule as it is. */
async function putCorsRules(provider: Provider, accountId: string, bucket: string, rules: CorsRule[]): Promise<void> {
  const route = `/accounts/${accountId}/r2/buckets/${bucket}/cors`;
  const current = await provider(route, { missing: true });
  const ids = new Set(rules.map((rule) => rule.id));
  const existing: CorsRule[] = (current?.rules ?? []).filter((rule: CorsRule) => !ids.has(rule.id));
  await provider(route, { method: 'PUT', body: { rules: [...existing, ...rules.filter((rule) => rule.allowed?.origins?.length)] } });
}

/**
 * Makes sure the public bucket lets this site's addresses read its live
 * files. Reads the recorded rule first and calls Cloudflare only when the
 * addresses or the bucket changed (or with `force`).
 */
export async function ensureLiveCors(orgId: string, siteId: string, options: { force?: boolean; fetchImpl?: typeof fetch; provider?: Provider } = {}): Promise<boolean> {
  const target = await liveFilesTarget(orgId, siteId);
  if (!target.available || (target.org_id ?? orgId) !== orgId) return false;
  const origins = await liveSiteOrigins(orgId, siteId);
  const state = await getStore().getDoc<{ bucket?: string; origins?: string[] }>(liveStatePath(orgId, siteId, 'cors'));
  if (!options.force && state?.bucket === target.bucket && JSON.stringify(state.origins ?? []) === JSON.stringify(origins)) return false;
  const provider = options.provider ?? await (await import('./cloudflare-oauth')).cloudflareClient(orgId, options.fetchImpl ?? fetch);
  await putCorsRules(provider, target.account_id, target.bucket, [liveCorsRule(siteId, origins)]);
  await getStore().setDoc(liveStatePath(orgId, siteId, 'cors'), { bucket: target.bucket, origins, applied_at: new Date().toISOString() });
  return true;
}

/**
 * Applies the live CORS rule of every site that has live content, in one
 * update of the bucket's policy. Run when media storage is prepared, so a
 * reconnected or recreated bucket serves live files again.
 */
export async function refreshOrganizationLiveCors(orgId: string, provider: Provider): Promise<number> {
  const sites = await getStore().listDocs<Site>(paths.sites(orgId));
  const rules: CorsRule[] = [];
  let target: Extract<LiveTarget, { available: true }> | null = null;
  for (const site of sites) {
    if (!(await hasLiveContent(orgId, site.id))) continue;
    const siteTarget = await liveFilesTarget(orgId, site.id);
    // A site that arrived with its domain may still write to the bucket of the Organization it came from.
    if (!siteTarget.available || (siteTarget.org_id ?? orgId) !== orgId) continue;
    target = siteTarget;
    const origins = await liveSiteOrigins(orgId, site.id);
    rules.push(liveCorsRule(site.id, origins));
    await getStore().setDoc(liveStatePath(orgId, site.id, 'cors'), { bucket: siteTarget.bucket, origins, applied_at: new Date().toISOString() });
  }
  if (!target || !rules.length) return 0;
  await putCorsRules(provider, target.account_id, target.bucket, rules);
  return rules.length;
}

/** True when the site has snippets or has published a live file. */
export async function hasLiveContent(orgId: string, siteId: string): Promise<boolean> {
  if ((await getStore().listDocs(paths.snippets(orgId, siteId), { limit: 1 })).length) return true;
  return Object.keys(await liveFiles(orgId, siteId)).length > 0;
}
