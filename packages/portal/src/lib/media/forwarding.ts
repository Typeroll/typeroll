// Deleting a media file and pointing it elsewhere.
//
// A delete may carry two independent choices (POST …/media/{id}/delete):
//
// - usages: every reference to the deleted file (pages, partials, menus,
//   settings: all content the publication renders) shows another library file
//   or an address instead, at preview and publication. Saved content is not
//   rewritten; lib/media/replacement.ts resolves it in memory, as a library
//   replacement does, and keeps editorial alt text.
// - forward: from the next publication the file's old public addresses answer
//   301 to another file's public address or to a given address, so old links
//   and bookmarks keep working.
//
// Both are kept on the deletion tombstone (`media_removals/{id}`, see
// public-copies.ts), which every delete already writes and never removes: the
// media record itself is deleted, so the file leaves the library, search and
// picker like any deleted file and can never be selected again.
//
// Where an old address is served decides how it is forwarded:
//
// - On the website host (media served with the site, `delivery: static`,
//   version previews, hosted sites, and older `/media/...` addresses): a site
//   redirect frozen into the publication, so `_redirects` serves it (and the
//   existing Bulk Redirect overflow when Pages capacity is exceeded).
// - On a media host (the organization's shared host or a site media host,
//   both R2 custom domains on the public bucket): R2 cannot answer a redirect
//   itself, so the publication stages Cloudflare Bulk Redirect items for those
//   exact URLs in the hosting account's managed list, beside its overflow
//   items, and verifies them once. That needs the hosting account's Bulk
//   Redirect access and the media host's zone in that account. Where that is
//   missing, the address is not forwarded and the publication says so.

import { logSkipped } from '../runtime/error-log';
import { createHash } from 'node:crypto';
import { paths, type Media, type Redirect } from '@typeroll/shared';
import { getStore } from '../datastore';
import { ConnectionError } from '../publishing/connections';
import { getOrganizationDomains, publicMediaPath, type DomainConfiguration } from '../publishing/domain-config';
import { siteMediaPrefix } from '../media-keys';
import { privateMediaReferences } from './readiness';
import { identityBases, identityPublicPaths, identityUrls, mediaRemovalPath, scopeFromDomains, urlsForKey, validMediaId,
  type CopyScope, type MediaIdentity, type MediaPointer, type MediaRemovalRecord } from './public-copies';
import { resolvedMedia } from './replacement';

export type { MediaPointer } from './public-copies';

export interface MediaDeleteOptions { forward: MediaPointer | null; usages: MediaPointer | null }

const MAX_POINTER_URL = 2048;
/** Old addresses forwarded per deleted file; more are reported, not forwarded. */
export const MAX_FORWARD_SOURCES = 100;

const invalid = (message: string, code: string) => new ConnectionError(message, 400, code);

/** An address a deleted file may point to: absolute http(s) without credentials, or a website path. */
export function validPointerUrl(value: unknown): value is string {
  if (typeof value !== 'string' || !value || value.length > MAX_POINTER_URL || /[\s\x00-\x1f\x7f\\]/.test(value)) return false;
  // A private Typeroll address never publishes; point at the library file instead.
  if (privateMediaReferences(value).length) return false;
  if (value.startsWith('/')) return !value.startsWith('//');
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) && !!url.hostname && !url.username && !url.password;
  } catch { return false; }
}

function parsePointer(value: unknown, field: 'forward' | 'usages'): MediaPointer | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'object' || Array.isArray(value)) throw invalid(`${field} must be { "media_id": "…" }, { "url": "…" } or null.`, 'invalid_media_pointer');
  const keys = Object.keys(value);
  if (keys.length !== 1 || !['media_id', 'url'].includes(keys[0]!)) throw invalid(`${field} must name exactly one of media_id or url.`, 'invalid_media_pointer');
  const entry = value as Record<string, unknown>;
  if ('media_id' in entry) {
    if (!validMediaId(entry.media_id)) throw invalid(`${field}.media_id must be a media ID from this site.`, 'invalid_media_id');
    return { media_id: entry.media_id };
  }
  if (!validPointerUrl(entry.url)) {
    throw invalid(`${field}.url must be an absolute http(s) address without credentials, or a path on the website starting with "/" (at most ${MAX_POINTER_URL} characters).`, 'invalid_url');
  }
  return { url: entry.url };
}

/** The JSON body of POST …/media/{id}/delete. An absent or empty body is a plain delete. */
export function parseMediaDeleteOptions(body: unknown): MediaDeleteOptions {
  if (body === undefined || body === null) return { forward: null, usages: null };
  if (typeof body !== 'object' || Array.isArray(body)) throw invalid('Expected a JSON object with optional forward and usages.', 'invalid_delete_options');
  const unknown = Object.keys(body).filter(key => !['forward', 'usages'].includes(key));
  if (unknown.length) throw invalid(`Unknown field(s): ${unknown.join(', ')}. Expected forward and usages.`, 'invalid_delete_options');
  const input = body as Record<string, unknown>;
  return { forward: parsePointer(input.forward, 'forward'), usages: parsePointer(input.usages, 'usages') };
}

export const usagesPointer = (removal: Pick<MediaRemovalRecord, 'replacement_media_id' | 'replacement_url'>): MediaPointer | null =>
  removal.replacement_media_id ? { media_id: removal.replacement_media_id } : removal.replacement_url ? { url: removal.replacement_url } : null;

/** The tombstone fields a delete with options records. */
export function pointerFields(options: MediaDeleteOptions, now: string): Partial<MediaRemovalRecord> {
  if (!options.forward && !options.usages) return {};
  return {
    deleted_at: now,
    replacement_media_id: options.usages && 'media_id' in options.usages ? options.usages.media_id : null,
    replacement_url: options.usages && 'url' in options.usages ? options.usages.url : null,
    forward_to: options.forward,
    points_to: options.usages && options.forward ? 'usages_forward' : options.usages ? 'usages' : 'forward',
  };
}

const ready = (media: Media) => media.storage?.state === 'ready' && /^[a-f0-9]{64}$/.test(media.sha256 ?? '');

/**
 * Targets must be other ready files of this site whose library replacements do
 * not lead back to the file being deleted. `records` is the site's library.
 */
export function validateDeleteTargets(sourceId: string, options: MediaDeleteOptions, records: Media[]) {
  const all = new Map(records.map(record => [record.id, record]));
  for (const [field, pointer] of [['forward', options.forward], ['usages', options.usages]] as const) {
    if (!pointer || !('media_id' in pointer)) continue;
    if (pointer.media_id === sourceId) throw new ConnectionError(`Choose another file for ${field}: a file cannot point to itself.`, 409, 'media_replacement_cycle');
    const target = all.get(pointer.media_id);
    if (!target) throw new ConnectionError(`The file chosen for ${field} was not found on this site.`, 404, 'media_not_found');
    const seen = new Set<string>();
    for (let item: Media | undefined = target; item?.replacement_media_id; item = all.get(item.replacement_media_id)) {
      if (item.replacement_media_id === sourceId || seen.has(item.id)) throw new ConnectionError(`The file chosen for ${field} is shown as the file being deleted. Choose another file.`, 409, 'media_replacement_cycle');
      seen.add(item.id);
    }
    if (!ready(resolvedMedia(target, all))) throw new ConnectionError(`Finish uploading the file chosen for ${field} first.`, 409, 'media_replacement_not_ready');
  }
}

const removalsPath = (orgId: string, siteId: string) => `${paths.site(orgId, siteId)}/media_removals`;

/** Tombstones of deleted files that point elsewhere (usages, forwarding or both). */
export async function removalPointers(orgId: string, siteId: string): Promise<MediaRemovalRecord[]> {
  return getStore().listDocs<MediaRemovalRecord>(removalsPath(orgId, siteId), { filters: [{ field: 'points_to', op: '>', value: '' }] });
}

/**
 * Deleted files that point at `mediaId`. Deleting it would leave them pointing
 * at nothing, unless the delete points it elsewhere in the same way: their
 * usages then follow its usages, their forwarding its forwarding.
 */
export async function assertNoDanglingPointers(orgId: string, siteId: string, mediaId: string, options: MediaDeleteOptions) {
  const dependents = (await removalPointers(orgId, siteId)).filter(removal => removal.replacement_media_id === mediaId ||
    (removal.forward_to && 'media_id' in removal.forward_to && removal.forward_to.media_id === mediaId));
  const usages = dependents.filter(removal => removal.replacement_media_id === mediaId);
  const forwards = dependents.filter(removal => removal.forward_to && 'media_id' in removal.forward_to && removal.forward_to.media_id === mediaId);
  const name = (removal: MediaRemovalRecord) => `${removal.identity.filename ?? removal.media_id} (${removal.media_id})`;
  if (usages.length && !options.usages) {
    throw new ConnectionError(`Deleted files are shown as this one wherever they were used: ${usages.map(name).join(', ')}. Choose what to show instead (usages) when deleting it.`, 409, 'media_replacement_in_use',
      { pointing_media: usages.map(removal => removal.media_id) });
  }
  if (forwards.length && !options.forward) {
    throw new ConnectionError(`The old addresses of deleted files forward to this one: ${forwards.map(name).join(', ')}. Choose where to forward (forward) when deleting it.`, 409, 'media_replacement_in_use',
      { pointing_media: forwards.map(removal => removal.media_id) });
  }
}

export type ResolvedPointer = { kind: 'media'; media: Media } | { kind: 'url'; url: string } | null;

/**
 * Follow a pointer to a library file or an address: through library
 * replacements, and through the same choice of a deleted file it names.
 * Null when it ends at a deleted file that made no such choice.
 */
export function resolvePointer(pointer: MediaPointer, field: 'usages' | 'forward', library: Map<string, Media>, removals: Map<string, MediaRemovalRecord>, seen = new Set<string>()): ResolvedPointer {
  if ('url' in pointer) return { kind: 'url', url: pointer.url };
  const id = pointer.media_id;
  if (seen.has(id)) throw new ConnectionError('Deleted media files point at each other in a cycle.', 409, 'media_replacement_cycle');
  seen.add(id);
  const record = library.get(id);
  if (record) return { kind: 'media', media: resolvedMedia(record, library) };
  const removal = removals.get(id);
  const next = removal ? (field === 'usages' ? usagesPointer(removal) : removal.forward_to ?? null) : null;
  return next ? resolvePointer(next, field, library, removals, seen) : null;
}

/** Library files the forwarding of deleted files leads to: a publication publishes them even when no page uses them. */
export function forwardTargetIds(removals: MediaRemovalRecord[], library: Map<string, Media>): Set<string> {
  const tombs = new Map(removals.map(removal => [removal.media_id, removal]));
  const ids = new Set<string>();
  for (const removal of removals) {
    if (!removal.forward_to) continue;
    try {
      const target = resolvePointer(removal.forward_to, 'forward', library, tombs, new Set([removal.media_id]));
      if (target?.kind === 'media' && ready(target.media)) ids.add(target.media.id);
    } catch { /* Reported when the redirects are planned. */ }
  }
  return ids;
}

/**
 * At publication, references to a deleted file that forwards but whose usages
 * were left alone keep its last public address, which redirects; never a
 * private Typeroll address, which cannot publish. A file that was never
 * published has no such address: its references are left empty (no file).
 */
export function forwardedPrivateReferences(serialized: string, removals: MediaRemovalRecord[], find: (text: string, urls: string[]) => Set<string>) {
  const replacements = new Map<string, string>();
  const warnings: string[] = [];
  for (const removal of removals) {
    if (!removal.forward_to || usagesPointer(removal)) continue;
    const privateAliases = identityUrls(removal.identity).filter(url => privateMediaReferences(url).length);
    const found = [...find(serialized, privateAliases)];
    if (!found.length) continue;
    const old = removal.identity.published_url && /^https?:\/\//.test(removal.identity.published_url) ? removal.identity.published_url : '';
    for (const url of found) replacements.set(url, old);
    const name = `${removal.identity.filename ?? removal.media_id} (${removal.media_id})`;
    warnings.push(old
      ? `Content still uses the deleted file ${name}. It keeps the file's old address ${old}, which forwards to the chosen address where this publication can redirect it.`
      : `Content still uses the deleted file ${name}, which was never published. Those references were left empty (no file).`);
  }
  return { replacements, warnings };
}

/** A private library address with its origin and query, as it appears in saved content. */
const PRIVATE_ADDRESS = /(?:https?:\/\/[^\s"'<>\\/]+)?\/api\/sites\/([a-zA-Z0-9_%.-]+)\/media\/([a-zA-Z0-9_%.-]+)\/content(?:\?[^\s"'<>\\#)]*)?(?=[#\s"'<>),\]\\]|$)/g;

/**
 * Private addresses of this site's deleted files that nothing points
 * elsewhere. A deleted file does not stop a publication: its references are
 * left empty (no file) and a warning names it, so it can be replaced under
 * Media → Deleted files. Only files with a deletion record count; any other
 * unknown private address still refuses (media_reference_unresolved).
 */
export async function deletedFileReferences(orgId: string, siteId: string, serialized: string, library: { has(id: string): boolean }) {
  const found = new Map<string, string[]>();
  for (const match of serialized.matchAll(PRIVATE_ADDRESS)) {
    let site: string, media: string;
    try { site = decodeURIComponent(match[1]); media = decodeURIComponent(match[2]); } catch { continue; }
    if (site !== siteId || library.has(media)) continue;
    found.set(media, [...(found.get(media) ?? []), match[0]]);
  }
  const replacements = new Map<string, string>();
  const warnings: string[] = [];
  const ids = new Set<string>();
  const store = getStore();
  for (const [media, urls] of found) {
    const removal = validMediaId(media) ? await store.getDoc<MediaRemovalRecord>(mediaRemovalPath(orgId, siteId, media)) : null;
    if (!removal) continue;
    ids.add(media);
    for (const url of urls) replacements.set(url, '');
    warnings.push(`Content still uses the deleted file ${removal.identity?.filename ?? media} (${media}). It is left out where it was used; replace it under Media → Deleted files to show another file there.`);
  }
  return { replacements, warnings, ids };
}

export interface ForwardHostRedirect { media_id: string; host: string; from_path: string; to_path: string; status_code: 301 }
export interface MediaForwardPlan {
  /** Site redirects on the website host, frozen into the publication's redirects. */
  website: Array<Redirect & { media_id: string }>;
  /** Exact URLs on media hosts, staged as Cloudflare Bulk Redirect items by a Pages publication. */
  hosts: ForwardHostRedirect[];
  warnings: string[];
}

/** Where a deleted file's old addresses are: on a website host, on a media host, or elsewhere (not ours to redirect). */
export function forwardSources(identity: MediaIdentity, scope: CopyScope, websiteHosts: Set<string>, staticMedia?: { host: string; prefix: string } | null) {
  const urls = new Set<string>();
  for (const url of identityUrls(identity)) if (/^https?:\/\//.test(url)) urls.add(url);
  for (const base of identityBases(identity, scope)) for (const url of urlsForKey(base, scope)) urls.add(url);
  if (staticMedia) for (const path of identityPublicPaths(identity)) urls.add(`https://${staticMedia.host}${staticMedia.prefix}${path}`);
  const website: URL[] = [], media: URL[] = [];
  for (const raw of urls) {
    let url: URL;
    try { url = new URL(raw); } catch { continue; }
    if (url.username || url.password || url.port || url.search || url.hash) continue;
    // Pattern characters would widen a redirect beyond this one file.
    try { publicMediaPath(url.pathname); } catch { continue; }
    if (/[*:]/.test(decodeURIComponent(url.pathname))) continue;
    if (websiteHosts.has(url.hostname)) website.push(url);
    else if (scope.hosts.has(url.hostname)) media.push(url);
  }
  const unique = (list: URL[]) => [...new Map(list.map(url => [url.href, url])).values()];
  return { website: unique(website), media: unique(media) };
}

const ruleId = (from: string) => `media-forward-${createHash('sha256').update(from).digest('hex').slice(0, 32)}`;

/**
 * The redirects that forward deleted files in this publication. `manifest` is
 * the publication's media manifest: a target file's address is its public URL
 * there. `mediaHosts` says whether this publication can forward media host
 * addresses ('redirect'), leaves them to another publication ('skip', a
 * version preview: the main publication owns them), or cannot (a reason,
 * reported as a warning).
 */
export function planMediaForwards(input: {
  removals: MediaRemovalRecord[]; library: Media[]; manifest: any | null; websiteHost: string; scope: CopyScope;
  mediaHosts: 'redirect' | 'skip' | { unsupported: string }; authored?: Array<Pick<Redirect, 'from_path'>>;
}): MediaForwardPlan {
  const plan: MediaForwardPlan = { website: [], hosts: [], warnings: [] };
  const forwarding = input.removals.filter(removal => removal.forward_to);
  if (!forwarding.length) return plan;
  const library = new Map(input.library.map(item => [item.id, item]));
  const tombs = new Map(input.removals.map(removal => [removal.media_id, removal]));
  const entries = new Map<string, any>((input.manifest?.entries ?? []).map((entry: any) => [entry.id, entry]));
  // Addresses this publication serves a file at are never redirected.
  const live = new Set<string>((input.manifest?.entries ?? []).flatMap((entry: any) => [entry.cdn_url, ...(entry.aliases ?? []).map((alias: any) => alias.url)]).filter(Boolean));
  const manifest = input.manifest;
  const staticMedia = manifest && (manifest.delivery === 'static' || manifest.media_host === manifest.website_host) ? { host: input.websiteHost, prefix: manifest.media_path_prefix ?? '/media' } : null;
  const authored = new Set((input.authored ?? []).map(rule => rule.from_path));
  const websiteSeen = new Set<string>(), hostSeen = new Set<string>();
  const unsupported = new Map<string, string[]>();
  for (const removal of forwarding) {
    const name = `${removal.identity.filename ?? removal.media_id} (${removal.media_id})`;
    let target: ResolvedPointer;
    try { target = resolvePointer(removal.forward_to!, 'forward', library, tombs, new Set([removal.media_id])); }
    catch (error) { plan.warnings.push(`The deleted file ${name} was not forwarded: ${error instanceof Error ? error.message : 'its target could not be resolved'}`); continue; }
    if (!target) { plan.warnings.push(`The deleted file ${name} was not forwarded: the file it forwards to was deleted without forwarding.`); continue; }
    let absolute: string, relative: string;
    if (target.kind === 'media') {
      const entry = entries.get(target.media.id);
      if (!entry?.cdn_url) { plan.warnings.push(`The deleted file ${name} was not forwarded: the file it forwards to (${target.media.id}) is not part of this publication.`); continue; }
      absolute = relative = entry.cdn_url;
    } else if (target.url.startsWith('/')) {
      absolute = `https://${input.websiteHost}${target.url}`; relative = target.url;
    } else absolute = relative = target.url;
    const sources = forwardSources(removal.identity, input.scope, new Set([input.websiteHost]), staticMedia);
    const all = [...sources.website.map(url => ({ url, website: true })), ...sources.media.map(url => ({ url, website: false }))]
      .filter(source => !live.has(source.url.href) && source.url.href !== absolute);
    if (all.length > MAX_FORWARD_SOURCES) plan.warnings.push(`The deleted file ${name} has ${all.length} old addresses; only the first ${MAX_FORWARD_SOURCES} are forwarded.`);
    for (const { url, website } of all.slice(0, MAX_FORWARD_SOURCES)) {
      if (website) {
        if (authored.has(url.pathname) || websiteSeen.has(url.pathname)) continue;
        websiteSeen.add(url.pathname);
        plan.website.push({ id: ruleId(url.pathname), media_id: removal.media_id, from_path: url.pathname, to_path: relative, status_code: 301 } as Redirect & { media_id: string });
      } else if (input.mediaHosts === 'redirect') {
        if (hostSeen.has(url.href)) continue;
        hostSeen.add(url.href);
        plan.hosts.push({ media_id: removal.media_id, host: url.hostname, from_path: url.pathname, to_path: absolute, status_code: 301 });
      } else if (input.mediaHosts !== 'skip') {
        unsupported.set(url.hostname, [...unsupported.get(url.hostname) ?? [], url.href]);
      }
    }
  }
  const reason = typeof input.mediaHosts === 'object' ? input.mediaHosts.unsupported : '';
  for (const [host, urls] of unsupported) plan.warnings.push(unforwardedWarning(host, urls, reason));
  return plan;
}

export function unforwardedWarning(host: string, urls: string[], reason: string): string {
  return `${urls.length} old address(es) of deleted files on the media host ${host} are not forwarded and answer 404 (not found): ${reason} First: ${urls.slice(0, 3).join(', ')}.`;
}

/** Plan a publication's forwarding from the stored tombstones (one indexed read when nothing forwards). */
export async function mediaForwardRedirects(orgId: string, siteId: string, input: {
  manifest: any | null; websiteHost: string; domains: Pick<DomainConfiguration, 'desired' | 'active' | 'published' | 'media_aliases'>;
  mediaHosts: 'redirect' | 'skip' | { unsupported: string }; authored?: Array<Pick<Redirect, 'from_path'>>;
}): Promise<MediaForwardPlan> {
  const removals = await removalPointers(orgId, siteId);
  if (!removals.some(removal => removal.forward_to)) return { website: [], hosts: [], warnings: [] };
  const [library, organization, prefix] = await Promise.all([getStore().listDocs<Media>(paths.media(orgId, siteId)), getOrganizationDomains(orgId), siteMediaPrefix(orgId, siteId)]);
  return planMediaForwards({ removals, library, manifest: input.manifest, websiteHost: input.websiteHost, scope: scopeFromDomains(prefix, organization, input.domains),
    mediaHosts: input.mediaHosts, authored: input.authored });
}

/** Replaceable in offline tests: Bulk Redirect access and the zone of a media host in the hosting account. */
export const mediaForwardRuntime = {
  access: async (orgId: string, groupId: string) => (await import('../publishing/cloudflare-capabilities')).cloudflareCapabilityAccess(orgId, groupId, 'bulk_redirects'),
  zone: async (orgId: string, groupId: string, account: string, host: string) => {
    const [{ cloudflareClient }, { findPublishingZone }] = await Promise.all([import('../publishing/cloudflare-oauth'), import('../publishing/domain-provider')]);
    return findPublishingZone(await cloudflareClient(orgId, fetch, undefined, groupId), account, host);
  },
  /** An API token's access is only known when used: reading the account's lists at least proves list access. */
  lists: async (orgId: string, groupId: string, account: string) => {
    const { cloudflareClient } = await import('../publishing/cloudflare-oauth');
    await (await cloudflareClient(orgId, fetch, undefined, groupId))(`/accounts/${account}/rules/lists`);
  },
};

/** The frozen media host forwards of a snapshot, as Bulk Redirect plan rules on their own hosts. */
export function mediaForwardBulkRules(snapshot: any): Array<{ from_path: string; to_path: string; status_code: 301; host: string }> {
  const rules: any[] = Array.isArray(snapshot?.media_forward_host_redirects) ? snapshot.media_forward_host_redirects : [];
  return rules.filter(rule => typeof rule?.host === 'string' && /^[a-z0-9.-]+$/.test(rule.host) && typeof rule.from_path === 'string' && rule.from_path.startsWith('/') &&
    typeof rule.to_path === 'string' && /^https?:\/\//.test(rule.to_path) && rule.status_code === 301)
    .map(rule => ({ from_path: rule.from_path, to_path: rule.to_path, status_code: 301 as const, host: rule.host }));
}

/**
 * Which media hosts a Pages publication can forward through the hosting
 * account's Bulk Redirects: the account must allow Bulk Redirects and hold the
 * host's zone (an account-level list only applies to its own zones). Rules on
 * other hosts are dropped with a warning; the publication goes on.
 */
export async function supportedForwardHosts(orgId: string, groupId: string, account: string, rules: ForwardHostRedirect[]): Promise<{ rules: ForwardHostRedirect[]; warnings: string[] }> {
  if (!rules.length) return { rules, warnings: [] };
  const hosts = [...new Set(rules.map(rule => rule.host))];
  const reasons = new Map<string, string>();
  let access: string;
  try { access = await mediaForwardRuntime.access(orgId, groupId); } catch (error) { logSkipped('forwarding/supportedForwardHosts/access', error); access = 'missing'; }
  if (access === 'unknown') {
    try { await mediaForwardRuntime.lists(orgId, groupId, account); } catch (error) { logSkipped('forwarding/supportedForwardHosts/lists', error); access = 'missing'; }
  }
  for (const host of hosts) {
    if (access === 'missing') { reasons.set(host, 'the hosting account’s Cloudflare connection does not allow Bulk Redirects. Approve Bulk Redirect access in Publishing → Cloudflare, then publish again.'); continue; }
    try { await mediaForwardRuntime.zone(orgId, groupId, account, host); }
    catch (error) { logSkipped('forwarding/supportedForwardHosts/zone', error); reasons.set(host, `its zone is not an active zone in the hosting account’s Cloudflare account, whose Bulk Redirects forward media addresses (for example external DNS management, or a media domain in another Cloudflare account). Forward these addresses at the provider that serves ${host}.`); }
  }
  const warnings = [...reasons].map(([host, reason]) => unforwardedWarning(host, rules.filter(rule => rule.host === host).map(rule => `https://${host}${rule.from_path}`), reason));
  return { rules: rules.filter(rule => !reasons.has(rule.host)), warnings };
}
