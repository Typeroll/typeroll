// Moving a site's own media hosts to another Organization's storage together
// with their zone (a site transfer with `move_domain`, mode zone_moves).
//
// A media host such as media.example.com is an R2 custom domain: Cloudflare
// serves it only from a bucket in the zone's own account. When the zone moves,
// everything that host answers must therefore be in the receiver's public
// bucket: images, share copies, live list files, live images and the files apps
// keep current (.ics, .csv, .vcf). Keys stay the same, because a site's
// namespace `media/<media_id>/` belongs to the site and moves with it.
//
//   copy     while nothing has switched, the whole namespace is copied, object
//            by object, each checked against the MD5 storage answers for it;
//   mirror   from before the first copy, every write or removal of a live file
//            goes to the sender's bucket first and then to the receiver's
//            (live-files.ts, `live_files/moving`), so both answer the same
//            whichever of them serves;
//   sync     before the approval, after activation, at every proof and at the
//            hand-over the live files of both buckets are compared and what a
//            failed mirror write left behind is brought over;
//   attach   the hosts are registered on the receiver's bucket with the pending
//            zone, or right after activation when Cloudflare refuses that;
//   prove    a new object, written only to the receiver's bucket, is read
//            through the host: only that bucket can answer it.
//
// Order that makes the sync safe against a save at the same moment: a save
// writes the sender's bucket first and the receiver's second. The sync reads
// the sender's object again after writing the receiver's, and repeats when it
// changed meanwhile, so an older version never stays on top of a newer one.

import { createHash, randomUUID } from 'node:crypto';
import { getStore } from '../datastore';
import { DeleteObjectCommand, GetObjectCommand, HeadObjectCommand, PutObjectCommand, S3ServiceError, type S3Client } from '../net/s3';
import { sweepPrefix, SweepRefused } from '../net/s3-batch';
import { siteSweepPrefixes } from '../media/site-media-sweep';
import { getConnection, ConnectionError } from './connections';
import { liveStatePath, publicBucketClient } from './live-files';
import { mapPublicationParts } from './parallel';
import { ensurePublicMediaCors } from './public-media-cors';
import { ProviderError, type ProviderClient } from './providers.mjs';

export interface Bucket { org_id: string; account_id: string; bucket: string }
/** `rooted`: the Organization's shared media host, which serves the whole bucket; a site's own host has a path rule. */
export interface MovingMediaHost { host: string; rooted: boolean }
export interface MediaMove {
  hosts: MovingMediaHost[];
  source: Bucket;
  target: Bucket;
  /** `media/<media_id>` in both buckets. */
  prefix: string;
  cursor: string | null;
  checked: number;
  copied: number;
  bytes: number;
  copied_at: string | null;
  /** The hosts were registered on the receiver's bucket by this move (only from approval on). */
  attached?: boolean;
  /** When the live files of both buckets were last found equal. */
  synced_at?: string | null;
}
/** What `live_files/moving` holds while live files are written to both buckets. */
export interface LiveMirror { transfer_id: string; org_id: string; account_id: string; bucket: string; key_prefix: string }

/** Objects one scheduled step looks at, and the bytes after which it stops. */
export const MEDIA_MOVE_BATCH = 150;
const MEDIA_MOVE_BYTES = 128 * 1024 * 1024;
const CONCURRENCY = 6;

/** Replaced in tests: the storage client of a bucket, and the public web. */
export const mediaMoveRuntime = {
  client: async (bucket: Bucket): Promise<Pick<S3Client, 'send' | 'listObjects'>> => {
    const connection = await getConnection(bucket.org_id, 'cloudflare');
    const known = [connection.cloudflare?.public_bucket, connection.cloudflare?.bucket];
    const client = connection.cloudflare?.account_id === bucket.account_id && known.includes(bucket.bucket) ? publicBucketClient(bucket.org_id, connection, bucket.bucket) : null;
    if (!client) throw new ConnectionError(`The media storage ${bucket.bucket} is not connected any more. Reconnect it in Publishing, then try again.`, 409, 'media_storage_unavailable', { organization_id: bucket.org_id });
    return client;
  },
  fetch: ((input: string, init?: RequestInit) => fetch(input, init)) as typeof fetch,
};

const MD5 = /^[0-9a-f]{32}$/;
const quoted = (etag: string | undefined | null) => String(etag ?? '').replace(/^W\//, '').replace(/"/g, '').toLowerCase();
const isMissing = (error: unknown) => error instanceof S3ServiceError && error.$metadata.httpStatusCode === 404;
/** A file that changes in place. Everything else in the namespace is named after its content. */
const changesInPlace = (move: MediaMove, key: string) => key.startsWith(`${move.prefix}/live/`) && !key.startsWith(`${move.prefix}/live/images/`);
/** The ETag is the MD5 of an object written in one request; one written in parts has another, so then the size decides for a file named after its content. */
const sameContent = (move: MediaMove, key: string, from: string, to: string) => from === to || (!changesInPlace(move, key) && !(MD5.test(from) && MD5.test(to)));

async function head(client: Pick<S3Client, 'send'>, bucket: string, key: string): Promise<{ etag: string; size: number } | null> {
  try {
    const found = await client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
    return { etag: quoted(found.ETag), size: Number(found.ContentLength ?? 0) };
  } catch (error) { if (isMissing(error)) return null; throw error; }
}

/** Send one object to the receiver's bucket and check what arrived. False when the sender no longer has it. */
async function copyObject(move: MediaMove, from: Pick<S3Client, 'send'>, to: Pick<S3Client, 'send'>, key: string): Promise<{ bytes: number } | null> {
  for (let attempt = 0; attempt < 5; attempt++) {
    let object;
    try { object = await from.send(new GetObjectCommand({ Bucket: move.source.bucket, Key: key })); }
    catch (error) {
      if (!isMissing(error)) throw error;
      await to.send(new DeleteObjectCommand({ Bucket: move.target.bucket, Key: key }));
      return null;
    }
    if (!object.Body) throw new ConnectionError(`The media file ${key} could not be read from ${move.source.bucket}.`, 503, 'media_source_unavailable');
    const md5 = createHash('md5');
    let bytes = 0;
    const body = (object.Body as ReadableStream<Uint8Array>).pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) { md5.update(chunk); bytes += chunk.byteLength; controller.enqueue(chunk); },
    }));
    const saved = await to.send(new PutObjectCommand({ Bucket: move.target.bucket, Key: key, Body: body, ...(object.ContentLength !== undefined ? { ContentLength: object.ContentLength } : {}),
      ...(object.ContentType ? { ContentType: object.ContentType } : {}), ...(object.CacheControl ? { CacheControl: object.CacheControl } : {}),
      ...(object.ContentDisposition ? { ContentDisposition: object.ContentDisposition } : {}) }));
    const digest = md5.digest('hex'), etag = quoted(saved.ETag);
    if ((object.ContentLength !== undefined && object.ContentLength !== bytes) || (MD5.test(etag) ? etag !== digest : (await head(to, move.target.bucket, key))?.size !== bytes)) {
      // Not left there: the next attempt would find a file of the right size.
      await to.send(new DeleteObjectCommand({ Bucket: move.target.bucket, Key: key }));
      throw new ConnectionError(`The media file ${key} did not arrive unchanged in ${move.target.bucket}. The copy continues on the next attempt.`, 503, 'media_copy_unverified');
    }
    if (!changesInPlace(move, key)) return { bytes };
    // Saved again while it was copied: the newer version must be the one that stays.
    const now = await head(from, move.source.bucket, key);
    if (now && now.etag === quoted(object.ETag)) return { bytes };
  }
  throw new ConnectionError(`${key} kept changing while it was copied. The copy continues on the next attempt.`, 503, 'media_copy_unverified');
}

/** The next part of the copy. Objects already there with the same content are left as they are. */
export async function copyMediaBatch(move: MediaMove): Promise<MediaMove & { done: boolean }> {
  const [from, to] = await Promise.all([mediaMoveRuntime.client(move.source), mediaMoveRuntime.client(move.target)]);
  const page = await from.listObjects(move.source.bucket, `${move.prefix}/`, { continuationToken: move.cursor, maxKeys: MEDIA_MOVE_BATCH });
  let copied = 0, bytes = 0, checked = 0, full = false;
  const groups: typeof page.objects[] = [];
  for (let i = 0; i < page.objects.length; i += CONCURRENCY) groups.push(page.objects.slice(i, i + CONCURRENCY));
  for (const group of groups) {
    // Past the byte budget the next step lists the same page again and passes over what is there.
    if (bytes >= MEDIA_MOVE_BYTES) { full = true; break; }
    await Promise.all(group.map(async object => {
      const there = await head(to, move.target.bucket, object.key);
      const same = there && there.size === object.size && sameContent(move, object.key, quoted(object.etag), there.etag);
      if (!same) { const result = await copyObject(move, from, to, object.key); if (result) { copied++; bytes += result.bytes; } }
      checked++;
    }));
  }
  return { ...move, cursor: full ? move.cursor : page.next, checked: move.checked + (full ? 0 : checked), copied: move.copied + copied, bytes: move.bytes + bytes, done: !full && !page.next };
}

/** Bring the receiver's live files level with the sender's. Returns what a failed mirror write had left behind. */
export async function syncLiveFiles(move: MediaMove): Promise<{ copied: string[]; removed: string[] }> {
  const [from, to] = await Promise.all([mediaMoveRuntime.client(move.source), mediaMoveRuntime.client(move.target)]);
  const list = async (client: Pick<S3Client, 'listObjects'>, bucket: string) => {
    const found = new Map<string, { size: number; etag: string }>();
    let next: string | null = null;
    do {
      const page: Awaited<ReturnType<S3Client['listObjects']>> = await client.listObjects(bucket, `${move.prefix}/live/`, { continuationToken: next });
      for (const object of page.objects) found.set(object.key, { size: object.size, etag: quoted(object.etag) });
      next = page.next;
    } while (next);
    return found;
  };
  // The receiver's first: a save writes the sender's first, so a file listed only there was removed, never just added.
  const there = await list(to, move.target.bucket), here = await list(from, move.source.bucket);
  const copied: string[] = [], removed: string[] = [];
  const wanted = [...here].filter(([key, object]) => { const other = there.get(key); return !other || other.size !== object.size || !sameContent(move, key, object.etag, other.etag); }).map(([key]) => key);
  await mapPublicationParts(wanted, async key => { if (await copyObject(move, from, to, key)) copied.push(key); }, CONCURRENCY);
  for (const key of [...there.keys()].filter(key => !here.has(key))) {
    if (await head(from, move.source.bucket, key)) continue;
    await to.send(new DeleteObjectCommand({ Bucket: move.target.bucket, Key: key }));
    // Written again in the same moment.
    if (await head(from, move.source.bucket, key)) await copyObject(move, from, to, key); else removed.push(key);
  }
  return { copied: copied.sort(), removed: removed.sort() };
}

/** From now on live files are written to both buckets. */
export const startLiveMirror = (orgId: string, siteId: string, transferId: string, move: MediaMove) => getStore().setDoc(liveStatePath(orgId, siteId, 'moving'),
  { transfer_id: transferId, org_id: move.target.org_id, account_id: move.target.account_id, bucket: move.target.bucket, key_prefix: `${move.prefix}/live` } satisfies LiveMirror as unknown as Record<string, unknown>);
export const stopLiveMirror = (orgId: string, siteId: string) => getStore().deleteDoc(liveStatePath(orgId, siteId, 'moving'));

const domainsRoute = (bucket: Bucket) => `/accounts/${bucket.account_id}/r2/buckets/${bucket.bucket}/domains/custom`;

/** Register the hosts on the receiver's bucket for the moving zone. False when Cloudflare refuses that for now. */
export async function attachMediaHosts(provider: ProviderClient, move: MediaMove, zoneId: string): Promise<boolean> {
  await ensurePublicMediaCors(provider, move.target.account_id, move.target.bucket);
  for (const { host } of move.hosts) {
    const route = `${domainsRoute(move.target)}/${encodeURIComponent(host)}`;
    let current = await provider(route, { missing: true });
    if (!current) {
      try { await provider(domainsRoute(move.target), { method: 'POST', body: { domain: host, enabled: true, zoneId, minTLS: '1.2' } }); }
      catch (error) { if (error instanceof ProviderError && error.status >= 400 && error.status < 500 && error.status !== 429) return false; throw error; }
      current = await provider(route, { missing: true });
    }
    if (current?.zoneId && current.zoneId !== zoneId) throw new ConnectionError(`${host} is already connected to ${move.target.bucket} for another zone in the receiving account. Remove it in Cloudflare → R2 → ${move.target.bucket} → Settings → Custom Domains, then try again.`, 409, 'media_domain_conflict');
    if (current && current.enabled === false) throw new ConnectionError(`${host} is connected to ${move.target.bucket} but turned off. Turn it on in Cloudflare → R2 → ${move.target.bucket} → Settings → Custom Domains, then try again.`, 409, 'media_domain_conflict');
  }
  return true;
}

export async function detachMediaHosts(provider: ProviderClient, move: Pick<MediaMove, 'hosts'>, bucket: Bucket): Promise<void> {
  for (const { host } of move.hosts) await provider(`${domainsRoute(bucket)}/${encodeURIComponent(host)}`, { method: 'DELETE', missing: true });
}

export interface MediaHostProof { host: string; ok: boolean; message: string }

/**
 * Whether each host is served from this bucket now. Both buckets hold the same
 * files, so a file only this one has is written under a name never asked for
 * before, read through the host and removed again.
 */
export async function proveMediaHosts(provider: ProviderClient, move: Pick<MediaMove, 'hosts' | 'target' | 'prefix'>): Promise<MediaHostProof[]> {
  const client = await mediaMoveRuntime.client(move.target);
  const token = randomUUID(), key = `${move.prefix}/move-check/${token}.txt`;
  await client.send(new PutObjectCommand({ Bucket: move.target.bucket, Key: key, Body: token, ContentType: 'text/plain; charset=utf-8', CacheControl: 'no-store' }));
  try {
    return await Promise.all(move.hosts.map(async ({ host, rooted }): Promise<MediaHostProof> => {
      const domain = await provider(`${domainsRoute(move.target)}/${encodeURIComponent(host)}`, { missing: true });
      const status = domain ? `${domain.status?.ownership ?? 'unknown'}, certificate ${domain.status?.ssl ?? 'unknown'}` : 'not connected';
      let answer = 'nothing';
      try {
        const response = await mediaMoveRuntime.fetch(`https://${host}/${rooted ? key : key.slice(move.prefix.length + 1)}`, { redirect: 'manual', cache: 'no-store', signal: AbortSignal.timeout(10_000) });
        const text = response.ok ? (await response.text()).trim() : (await response.body?.cancel(), '');
        answer = response.ok && text !== token ? 'other content' : `HTTP ${response.status}`;
        if (text === token) return { host, ok: true, message: `${host} is served from the receiver's storage.` };
      } catch (error) { answer = error instanceof Error ? error.message.slice(0, 120) : 'nothing'; }
      return { host, ok: false, message: `${host} is not served from the receiver's storage yet (Cloudflare: ${status}; it answered ${answer}).` };
    }));
  } finally { await client.send(new DeleteObjectCommand({ Bucket: move.target.bucket, Key: key })).catch(() => {}); }
}

/** Remove the copies a given-up move made. True when nothing is left. */
export async function removeMediaCopies(move: MediaMove): Promise<boolean> {
  const prefix = siteSweepPrefixes(move.prefix.slice('media/'.length)).public;
  const client = await mediaMoveRuntime.client(move.target);
  try {
    for (let round = 0; round < 10; round++) if ((await sweepPrefix(client as never, move.target.bucket, prefix, { maxKeys: 5000 })).empty) return true;
  } catch (error) { if (!(error instanceof SweepRefused)) throw error; }
  return false;
}
