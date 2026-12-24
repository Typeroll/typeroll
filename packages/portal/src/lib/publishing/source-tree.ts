import { ConnectionError } from './connections';
import { pagesRedirectsFile } from '@typeroll/shared';
import { createHash } from 'node:crypto';
import { compactStableJsonParts, publicationContentEntries, publicationContentFiles, stableJson } from '../../../../../scripts/fixtures/static-publication/content.mjs';
import { BUILD_PROTOCOL, MAX_LARGE_SOURCE_BYTES, MAX_LARGE_SOURCE_FILES } from '../builds/contract.mjs';
import { writeSourceParts, type SourcePartsResult } from '../builds/source-parts';
import { mapPublicationParts } from './parallel';
import { digest } from './providers.mjs';
import { getStore } from '../datastore';
import { joinOwn, RequestOwned } from '../runtime/request-owned';
import { rendererSourceDigest } from '../../../../site-template/src/lib/publication-render-identity.mjs';

interface PublicationTemplate { format: string; version: string; files: Record<string, string> }
const templates = new Map<string, PublicationTemplate>();
/** This release's renderer digest once it has been read, and the reads still running, each joined only by its own request. */
let rendererIdentity: string | undefined;
const readingRendererIdentity = new RequestOwned<'current', Promise<string>>();

/**
 * Reads this release's frozen renderer (scripts/build-static-publication-template.mjs).
 * The Worker registers a loader that reads its static asset through ASSETS;
 * local tooling falls back to the file in the repository.
 */
let loadBundledTemplate: () => Promise<string> = async () => {
  const fs = await import('node:fs/promises');
  const path = await import('node:path');
  return fs.readFile(process.env.TYPEROLL_PUBLICATION_TEMPLATE || path.resolve(process.cwd(), '../../publication-template.json'), 'utf8');
};

export function setPublicationTemplateLoader(loader: () => Promise<string>): void {
  loadBundledTemplate = loader; rendererIdentity = undefined; readingRendererIdentity.clear();
}

/** Keep each renderer immutable across process restarts and later Core upgrades. */
async function templateFor(coreCommit: string): Promise<PublicationTemplate> {
  if (!/^[a-f0-9]{40}$/.test(coreCommit)) throw new Error('An immutable Core source commit is required');
  if (templates.has(coreCommit)) return templates.get(coreCommit)!;
  const store = getStore();
  const root = `publishing_templates/${coreCommit}`;
  let metadata = await store.getDoc<{ count: number; digest: string }>(root);
  if (!metadata) {
    // Only the Worker release built from this commit can store its renderer. During a gradual
    // rollout another release can pick up the next step of a job the new one froze (moveria-de,
    // 2026-11-11): that is a passing condition, and the runner waits and retries it.
    if (coreCommit !== process.env.TYPEROLL_SOURCE_SHA) throw new ConnectionError('The original publication renderer is unavailable on this Typeroll release, usually while Typeroll is being updated. Retry publishing in a few minutes; the live site is unchanged.', 503, 'publication_renderer_unavailable', { retryable: true });
    const text = await loadBundledTemplate();
    const count = Math.ceil(text.length / 120000);
    if (count > 200) throw new Error('Publication renderer exceeds the template limit');
    await mapPublicationParts(Array.from({ length: count }, (_, i) => i), index => store.createDocIfMissing(`${root}/chunks/${index}`, { data: text.slice(index * 120000, (index + 1) * 120000) }));
    await store.createDocIfMissing(root, { count, digest: digest(text) });
    metadata = (await store.getDoc<{ count: number; digest: string }>(root))!;
  }
  if (!Number.isSafeInteger(metadata.count) || metadata.count < 1 || metadata.count > 200) throw new Error('Invalid frozen renderer');
  const parts = await mapPublicationParts(Array.from({ length: metadata.count }, (_, i) => i), async index => {
    const chunk = await store.getDoc<{ data: string }>(`${root}/chunks/${index}`);
    if (!chunk) throw new Error('Frozen renderer is incomplete');
    return chunk.data;
  });
  const text = parts.join('');
  if (digest(text) !== metadata.digest) throw new Error('Frozen renderer failed integrity verification');
  const template = JSON.parse(text) as PublicationTemplate;
  if (template.format !== 'typeroll-publication-template' || !template.files?.['package-lock.json'] || !template.files?.['scripts/build.mjs']) throw new Error('A frozen Core publication template is required');
  templates.set(coreCommit, template);
  return template;
}

/**
 * Store this release's renderer before a publication frozen with it is
 * saved. Every later step reads the renderer by commit from the datastore, so
 * any Worker release, including an older one still serving part of a gradual
 * rollout, can continue the job. Before, the renderer was stored on first use,
 * after the source was already frozen.
 */
export async function freezePublicationRenderer(coreCommit: string): Promise<void> {
  await templateFor(coreCommit);
}

/** The redirects a Pages build accepts; the dry-run path reaches this before pushing any source or starting a build. */
function assertPublicationRedirects(publication: any) {
  try { pagesRedirectsFile(publication.redirects ?? [], publication.settings, publication.site, { bulkOverflow: publication.bulk_redirects_enabled === true }); }
  catch (error) { throw new ConnectionError(error instanceof Error ? error.message : 'Invalid publication redirects.', 409, 'publication_redirect_limit'); }
}

/** publication-manifest.json: the digest of every other file, sorted by name. */
const manifestText = (digests: Iterable<[string, string]>) =>
  `${JSON.stringify({ format_version: 1, files: Object.fromEntries([...digests].sort(([a], [b]) => a < b ? -1 : 1)) }, null, 2)}\n`;

/** No package resolution or Astro build runs on the CMS publication request. */
export async function publicationSourceTree(publication: any): Promise<Record<string, string>> {
  assertPublicationRedirects(publication);
  const template = await templateFor(publication.core_commit);
  const content = template.files['scripts/content.mjs'] ? publicationContentFiles(publication) : { 'publication.json': stableJson(publication) };
  const files = { ...template.files, ...content };
  return { ...files, 'publication-manifest.json': manifestText(Object.entries(files).map(([name, content]) => [name, digest(content)])) };
}

/** The frozen renderer's own files, for checks that do not need the publication's content. */
export async function publicationTemplateFiles(publication: any): Promise<Record<string, string>> {
  return (await templateFor(publication.core_commit)).files;
}

/** Whether a frozen renderer reads media split out of publication.json (content.mjs restorePublicationMedia, Core 0.3.134). */
export const readsSplitMedia = (files: Record<string, string>) => files['scripts/content.mjs']?.includes('export async function restorePublicationMedia(') === true;

/**
 * The exact size and file count of encodeSource(publicationSourceTree(publication)),
 * worked out one file at a time: publication.json, which holds every media entry
 * twice, is measured in pieces (compactStableJsonParts) and never held whole.
 * A publication too large for the engine is refused with this before anything
 * is built in memory.
 */
export async function measurePublicationSource(publication: any): Promise<{ bytes: number; files: number; largest: Array<{ name: string; bytes: number }> }> {
  assertPublicationRedirects(publication);
  const template = await templateFor(publication.core_commit);
  const sizes = new Map<string, { escaped: number; digest: string }>();
  const record = (name: string, text: string) => sizes.set(name, { escaped: Buffer.byteLength(JSON.stringify(text)), digest: digest(text) });
  for (const [name, text] of Object.entries(template.files)) record(name, text);
  if (template.files['scripts/content.mjs']) {
    const content = publicationContentEntries(publication, { deferMetadata: true });
    let step = content.next();
    for (; !step.done; step = content.next()) record(...step.value);
    const hash = createHash('sha256');
    let escaped = 2;
    for (const piece of compactStableJsonParts(step.value)) { hash.update(piece); escaped += Buffer.byteLength(JSON.stringify(piece)) - 2; }
    sizes.set('publication.json', { escaped, digest: hash.digest('hex') });
  } else record('publication.json', stableJson(publication));
  record('publication-manifest.json', manifestText([...sizes].map(([name, size]) => [name, size.digest])));
  let bytes = Buffer.byteLength(JSON.stringify({ protocol: BUILD_PROTOCOL, files: {} })) + sizes.size - 1;
  for (const [name, size] of sizes) bytes += Buffer.byteLength(JSON.stringify(name)) + 1 + size.escaped;
  const largest = [...sizes].sort((a, b) => b[1].escaped - a[1].escaped).slice(0, 3).map(([name, size]) => ({ name, bytes: size.escaped - 2 }));
  return { bytes, files: sizes.size, largest };
}

/**
 * Write the build source of a frozen publication as content-addressed parts
 * (contract.mjs `source_parts`) through `put`, file by file: the renderer's
 * files, then the content files, then the manifest. With a renderer that reads
 * it, media leave publication.json for `content/media/` pages (`split`).
 */
export async function writePublicationSourceParts(publication: any, put: (digest: string, bytes: Buffer) => Promise<'written' | 'reused'>): Promise<SourcePartsResult & { split: boolean }> {
  assertPublicationRedirects(publication);
  const template = await templateFor(publication.core_commit);
  const split = readsSplitMedia(template.files);
  function* entries(): Generator<[string, string]> {
    yield* Object.entries(template.files);
    if (template.files['scripts/content.mjs']) yield* publicationContentEntries(publication, { splitMedia: split });
    else yield ['publication.json', stableJson(publication)];
  }
  return { ...await writeSourceParts(entries(), put, { trailer: digests => [['publication-manifest.json', manifestText(digests)]] }), split };
}

/**
 * The size check of a dry run, without holding the source: a publication over
 * the single-file limit of current engines (MAX_LARGE_SOURCE_BYTES and
 * MAX_LARGE_SOURCE_FILES) is checked as the parts source it would be built from.
 */
export async function assertPublicationSourceSize(publication: any): Promise<void> {
  const measured = await measurePublicationSource(publication);
  if (measured.bytes <= MAX_LARGE_SOURCE_BYTES && measured.files <= MAX_LARGE_SOURCE_FILES) return;
  await writePublicationSourceParts(publication, async () => 'reused');
}

/** Read-only identity of this release's renderer; does not freeze a template or start a build. */
export function currentPublicationRendererDigest(): Promise<string> {
  if (rendererIdentity !== undefined) return Promise.resolve(rendererIdentity);
  return joinOwn(readingRendererIdentity, 'current', async () => {
    const load = loadBundledTemplate;
    const template = JSON.parse(await load()) as PublicationTemplate;
    if (template.format !== 'typeroll-publication-template' || !template.files?.['scripts/build.mjs'] || !template.files['package-lock.json'])
      throw new Error('Invalid bundled publication renderer');
    const identity = rendererSourceDigest(Object.fromEntries(Object.entries(template.files).map(([name, value]) => [name, digest(value)])));
    // Kept only once read, and only while the loader it was read with is still the one in use.
    if (loadBundledTemplate === load) rendererIdentity = identity;
    return identity;
  });
}

/** Immutable historical renderer identity, without creating a missing historical template. */
export async function publicationRendererDigest(coreCommit: string): Promise<string> {
  if (coreCommit === process.env.TYPEROLL_SOURCE_SHA) return currentPublicationRendererDigest();
  const template = await templateFor(coreCommit);
  return rendererSourceDigest(Object.fromEntries(Object.entries(template.files).map(([name, value]) => [name, digest(value)])));
}
