// Copy the exact built output of the live publication to a Pages project in
// another hosting account, without rebuilding it.
//
// The live publication's direct-upload receipt names every file with its
// SHA-256, size and the Pages content hash its deployment used. The bytes are
// read from the immutable deployment URL of the live publication
// (https://<id>.<project>.pages.dev), checked against the receipt, and handed
// to the target project's asset upload, in bounded batches. Nothing is kept:
// a batch's bytes exist only while it is uploaded. The receipt's control
// files (_headers, _redirects) travel in the deployment manifest itself.
//
// A byte that does not match the receipt stops the copy: the migration never
// deploys output that differs from what the live site serves.

import { createHash, randomUUID } from 'node:crypto';
import { DIRECT_RECEIPT, retainPagesAssets, type DirectReceipt } from '../builds/direct-upload.mjs';
import { withoutRedirects } from '../net/no-redirect.mjs';
import { ConnectionError } from './connections';
import { mapPublicationParts } from './parallel';
import type { ProviderClient } from './providers.mjs';

/** One uploadable file of the receipt and the route that serves it on the source deployment. */
export interface ArtifactEntry {
  name: string;
  /** Pages content hash (32 hex) from the deployment manifest. */
  hash: string;
  sha256: string;
  size: number;
  route: string;
  /** A not-found page is read through a missing route and answers 404. */
  status: 200 | 404;
}

/** Files per run, and raw bytes per run, so one scheduled delivery stays well within its lease. */
export const COPY_BATCH_FILES = 200;
export const COPY_BATCH_BYTES = 48 * 1024 * 1024;
/** Raw bytes per asset upload request (base64 grows them by a third; Pages accepts 50 MiB). */
const UPLOAD_REQUEST_BYTES = 30 * 1024 * 1024;
const UPLOAD_REQUEST_FILES = 1000;
const ASSETS_API = 'https://api.cloudflare.com/client/v4/pages/assets';

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

/**
 * The route each file answers on a Pages deployment, in the order of the
 * static checks: `x.html` at `/x`, `dir/index.html` at `/dir/`, other files at
 * their own path. A not-found page answers any missing route beneath its folder.
 */
export function artifactEntries(receipt: DirectReceipt, missingToken: string = randomUUID()): ArtifactEntry[] {
  const entries: ArtifactEntry[] = [];
  for (const [name, file] of Object.entries(receipt.files)) {
    if (name === '_headers' || name === '_redirects' || name === DIRECT_RECEIPT) continue;
    const hash = receipt.manifest['/' + name];
    if (!hash) throw new ConnectionError(`The publication receipt has no content hash for ${name}.`, 409, 'artifact_receipt_invalid');
    const notFound = name === '404.html' || name.endsWith('/404.html');
    const route = notFound
      ? `/${name.slice(0, -'404.html'.length)}__typeroll-migration-missing-${missingToken}`
      : '/' + (name.endsWith('.html') ? name.replace(/index\.html$/, '').replace(/\.html$/, '') : name);
    entries.push({ name, hash, sha256: file.sha256, size: file.size, route, status: notFound ? 404 : 200 });
  }
  return entries.sort((a, b) => a.name.localeCompare(b.name));
}

/** One entry per Pages content hash: identical files are uploaded once. */
export function uniqueByHash(entries: ArtifactEntry[]): ArtifactEntry[] {
  const seen = new Set<string>();
  return entries.filter(entry => !seen.has(entry.hash) && seen.add(entry.hash));
}

/** The target project's short-lived asset upload grant. */
export async function uploadGrant(client: ProviderClient, account: string, project: string): Promise<string> {
  const grant = await client(`/accounts/${account}/pages/projects/${project}/upload-token`);
  if (typeof grant?.jwt !== 'string' || !grant.jwt || grant.jwt.length > 16384) throw new ConnectionError('Cloudflare did not issue an asset upload grant for the new Pages project.', 502, 'artifact_upload_grant_missing');
  return grant.jwt;
}

async function assetsCall(fetchImpl: typeof fetch, jwt: string, path: 'check-missing' | 'upload', body: unknown): Promise<any> {
  let response: Response;
  try {
    response = await withoutRedirects(fetchImpl)(`${ASSETS_API}/${path}`, { method: 'POST', signal: AbortSignal.timeout(120_000),
      headers: { Authorization: `Bearer ${jwt}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  } catch {
    throw new ConnectionError('Cloudflare Pages asset upload could not be reached. The copy continues on the next attempt.', 503, 'artifact_upload_unavailable');
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new ConnectionError(`Cloudflare Pages refused the asset ${path === 'upload' ? 'upload' : 'check'} (HTTP ${response.status}).`, response.status >= 500 || response.status === 429 ? 503 : 502, 'artifact_upload_failed');
  }
  const result = await response.json().catch(() => null);
  if (result?.success !== true) throw new ConnectionError('Cloudflare Pages did not confirm the asset request.', 502, 'artifact_upload_failed');
  return result.result;
}

/** Hashes of this list the target project does not have yet. */
export async function missingAssets(fetchImpl: typeof fetch, jwt: string, hashes: string[]): Promise<Set<string>> {
  if (!hashes.length) return new Set();
  const result = await assetsCall(fetchImpl, jwt, 'check-missing', { hashes });
  if (!Array.isArray(result) || result.some(hash => !hashes.includes(hash))) throw new ConnectionError('Cloudflare Pages answered the asset check with unknown hashes.', 502, 'artifact_upload_failed');
  return new Set(result);
}

/** Read one file from the source deployment and prove it is the receipt's file. */
export async function readVerifiedFile(fetchImpl: typeof fetch, origin: string, entry: ArtifactEntry): Promise<{ bytes: Uint8Array; contentType: string }> {
  let response: Response;
  try {
    response = await fetchImpl(`${origin}${encodeURI(entry.route)}`, { method: 'GET', redirect: 'manual', signal: AbortSignal.timeout(60_000),
      headers: { 'Cache-Control': 'no-cache', 'User-Agent': 'Typeroll-Hosting-Migration/1.0' } });
  } catch {
    throw new ConnectionError(`The live deployment could not be read at ${entry.route}. The copy continues on the next attempt.`, 503, 'artifact_source_unavailable');
  }
  if (response.status !== entry.status) {
    await response.body?.cancel().catch(() => {});
    throw new ConnectionError(`The live deployment answers HTTP ${response.status} at ${entry.route} for ${entry.name}; the publication receipt expects HTTP ${entry.status}. Nothing was deployed. Publish the site again with current Core, then start the migration again.`, 409, 'artifact_copy_mismatch', { file: entry.name, route: entry.route });
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.length !== entry.size || sha256(bytes) !== entry.sha256) {
    throw new ConnectionError(`The live deployment serves different bytes for ${entry.name} than its publication receipt. Nothing was deployed. Publish the site again with current Core, then start the migration again.`, 409, 'artifact_copy_mismatch', { file: entry.name, route: entry.route });
  }
  const contentType = (response.headers.get('content-type') ?? '').split(';')[0].trim() || 'application/octet-stream';
  return { bytes, contentType };
}

/**
 * Copy the next batch of unique files from `cursor`. Returns the new cursor;
 * done when it reaches the end. Throws ConnectionError with
 * `artifact_copy_mismatch` (stop) or a 503 (retry later).
 */
export async function copyArtifactBatch(input: { unique: ArtifactEntry[]; cursor: number; sourceOrigin: string; jwt: string;
  publicFetch: typeof fetch; assetsFetch: typeof fetch; maxFiles?: number; maxBytes?: number }): Promise<{ cursor: number; uploaded: number; bytes: number; done: boolean }> {
  const maxFiles = input.maxFiles ?? COPY_BATCH_FILES, maxBytes = input.maxBytes ?? COPY_BATCH_BYTES;
  const batch: ArtifactEntry[] = [];
  let planned = 0;
  for (let index = input.cursor; index < input.unique.length && batch.length < maxFiles; index++) {
    const entry = input.unique[index];
    if (batch.length && planned + entry.size > maxBytes) break;
    batch.push(entry); planned += entry.size;
  }
  const missing = await missingAssets(input.assetsFetch, input.jwt, batch.map(entry => entry.hash));
  const wanted = batch.filter(entry => missing.has(entry.hash));
  const files = await mapPublicationParts(wanted, async entry => ({ entry, ...await readVerifiedFile(input.publicFetch, input.sourceOrigin, entry) }), 4);
  let request: typeof files = [], requestBytes = 0, bytes = 0;
  const flush = async () => {
    if (!request.length) return;
    await assetsCall(input.assetsFetch, input.jwt, 'upload', request.map(({ entry, bytes, contentType }) => ({
      key: entry.hash, value: Buffer.from(bytes).toString('base64'), metadata: { contentType }, base64: true })));
    request = []; requestBytes = 0;
  };
  for (const file of files) {
    if (request.length && (requestBytes + file.bytes.length > UPLOAD_REQUEST_BYTES || request.length >= UPLOAD_REQUEST_FILES)) await flush();
    request.push(file); requestBytes += file.bytes.length; bytes += file.bytes.length;
  }
  await flush();
  const cursor = input.cursor + batch.length;
  return { cursor, uploaded: wanted.length, bytes, done: cursor >= input.unique.length };
}

/** Refresh the target project's asset index, as the official uploader does after an upload. */
export async function retainCopiedAssets(receipt: DirectReceipt, jwt: string, fetchImpl: typeof fetch): Promise<boolean> {
  return retainPagesAssets(receipt, { jwt }, fetchImpl);
}
