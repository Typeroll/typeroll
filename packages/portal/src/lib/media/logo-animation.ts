// The SVG behind a Site logo's hover animation (shared logo-animation.ts).
//
// Previews and publications write that SVG into the page. Its markup is read
// from the stored file each time it is needed and passes the upload sanitizer
// here, so files uploaded before the feature existed work without a new
// upload, and nothing stored on a media record is ever written into a page:
//   - previews attach it to the media records they render from
//     (withLogoAnimations, used by render-preview.ts and preview-media.ts);
//   - a publication freezes it as `logo_animations`, by media id
//     (publicationLogoAnimations, used by publishing/media-manifest.ts), and
//     the build gives it to the renderer with the media.
// The renderer sanitizes it once more when it writes the page.

import { createHash } from 'node:crypto';
import { LOGO_ANIMATION_MAX_BYTES, paths, readLogoAnimation, type Media } from '@typeroll/shared';
import { GetObjectCommand } from '../net/s3';
import { getStore } from '../datastore';
import { ConnectionError } from '../publishing/connections';
import { logSkipped } from '../runtime/error-log';
import { isScriptableMediaType } from './file-types';
import { sanitizeSvg, SvgSanitizeError } from './svg-sanitize';
import { privateMediaReferences } from './readiness';

type StoredMedia = Media & { id: string };

export type LogoAnimationReport =
  | { usable: true; frames: number; width: number; height: number; size_bytes: number; notes: string[] }
  | { usable: false; code: string; reason: string };

/** An original this much larger than the limit cannot shrink below it by sanitizing. It is not downloaded. */
const MAX_READ_BYTES = 4 * 1024 * 1024;
const remembered = new Map<string, string>();
const REMEMBERED = 16;

const isSvg = (media: Media) => isScriptableMediaType(media.mime_type) || (!media.mime_type && /\.svg$/i.test(media.filename ?? ''));

/** The stored bytes of a media file, or null when they are not (yet) in private storage. */
async function storedBytes(orgId: string, media: StoredMedia): Promise<Uint8Array | null> {
  if (media.storage) {
    if (media.storage.state !== 'ready') return null;
    const { storageClient } = await import('../publishing/media-storage');
    const client = await storageClient(orgId, media.storage);
    try {
      const object = await client.send(new GetObjectCommand({ Bucket: media.storage.bucket, Key: media.storage.key }), { abortSignal: AbortSignal.timeout(15_000) });
      return object.Body ? await object.Body.transformToByteArray() : null;
    } finally { client.destroy(); }
  }
  // Platform storage serves its files from a public address.
  const { defaultPackageMediaIO } = await import('../packages/package-media');
  return defaultPackageMediaIO.read(orgId, '', media);
}

/** The file's sanitized markup. Throws SvgSanitizeError for a file that is no usable SVG, and what storage throws. */
async function sanitizedMarkup(orgId: string, media: StoredMedia): Promise<string | null> {
  const known = media.sha256 ? remembered.get(`${orgId}/${media.sha256}`) : undefined;
  if (known !== undefined) return known;
  const bytes = await storedBytes(orgId, media);
  if (!bytes) return null;
  const digest = createHash('sha256').update(bytes).digest('hex');
  if (media.sha256 && digest !== media.sha256) throw new Error('The stored file does not match its recorded hash.');
  const { svg } = sanitizeSvg(bytes);
  if (svg.length <= LOGO_ANIMATION_MAX_BYTES) {
    if (remembered.size >= REMEMBERED) remembered.delete(remembered.keys().next().value!);
    remembered.set(`${orgId}/${digest}`, svg);
  }
  return svg;
}

/** Whether a library file works as a Site logo's hover animation, and why not. */
export async function logoAnimationReport(orgId: string, media: StoredMedia): Promise<LogoAnimationReport & { svg?: string }> {
  const refuse = (code: string, reason: string): LogoAnimationReport => ({ usable: false, code, reason });
  if (!isSvg(media)) return refuse('not_svg', 'The file is not an SVG. Only an SVG with frames can be animated.');
  if ((media.size_bytes ?? 0) > MAX_READ_BYTES) return refuse('too_large', `The SVG is larger than ${LOGO_ANIMATION_MAX_BYTES / 1024} KB. An animated logo is part of every page that shows it. Simplify the shapes or use fewer frames.`);
  let svg: string | null;
  try { svg = await sanitizedMarkup(orgId, media); }
  catch (error) {
    if (error instanceof SvgSanitizeError) return refuse('invalid_svg', error.message);
    throw error;
  }
  if (svg === null) return refuse('not_ready', 'The file is still being uploaded.');
  const animation = readLogoAnimation(svg);
  if (!animation.ok) return refuse(animation.code, animation.reason);
  return { usable: true, frames: animation.frames, width: animation.width, height: animation.height, size_bytes: animation.bytes, notes: animation.notes, svg };
}

/** The report for an answer: never the markup itself. */
export async function publicLogoAnimationReport(orgId: string, media: StoredMedia): Promise<LogoAnimationReport> {
  try {
    const { svg: _svg, ...report } = await logoAnimationReport(orgId, media) as LogoAnimationReport & { svg?: string };
    return report;
  } catch (error) {
    logSkipped('logo-animation/publicLogoAnimationReport', error);
    return { usable: false, code: 'unavailable', reason: 'The file could not be read from storage right now. Try again.' };
  }
}

/**
 * The media records with the animation markup of the files in `urls`, for a
 * preview. A file that cannot be used or read now is left without: the
 * preview then shows the ordinary logo, as the published page would.
 */
export async function withLogoAnimations<T extends StoredMedia>(orgId: string, media: T[], urls: readonly string[]): Promise<T[]> {
  const wanted = new Set(urls);
  return Promise.all(media.map(async item => {
    const { logo_animation_svg: _stored, ...record } = item;
    if (!wanted.has(item.cdn_url)) return record as T;
    const report = await logoAnimationReport(orgId, item).catch(error => { logSkipped('logo-animation/withLogoAnimations', error); return null; });
    return (report?.usable && report.svg ? { ...record, logo_animation_svg: report.svg } : record) as T;
  }));
}

/** The records of the files a rendered document's logos name, with their markup. Reads only those files. */
export async function previewLogoAnimations(orgId: string, siteId: string, urls: readonly string[]): Promise<StoredMedia[]> {
  const records = await Promise.all(urls.map(url => libraryFile(orgId, siteId, url).catch(error => { logSkipped('logo-animation/previewLogoAnimations', error); return null; })));
  return withLogoAnimations(orgId, records.filter((record): record is StoredMedia => record !== null), urls);
}

/** The library file at an address of this site: its private one, or a public one of platform storage. */
async function libraryFile(orgId: string, siteId: string, address: string): Promise<StoredMedia | null> {
  const [reference] = privateMediaReferences(address);
  if (reference) return reference.siteId === siteId ? getStore().getDoc<StoredMedia>(`${paths.media(orgId, siteId)}/${reference.mediaId}`) : null;
  return (await getStore().listDocs<StoredMedia>(paths.media(orgId, siteId), { filters: [{ field: 'cdn_url', op: '==', value: address }] }))[0] ?? null;
}

// ─── Publications ────────────────────────────────────────────────────────

/** Every value a block's `hover_animation` holds in the content, wherever the block sits. */
export function logoAnimationValues(content: Record<string, unknown>): string[] {
  const values = new Set<string>();
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) { for (const item of value) visit(item); return; }
    if (!value || typeof value !== 'object') return;
    for (const [key, item] of Object.entries(value)) {
      if (key === 'hover_animation') { if (typeof item === 'string' && item.trim()) values.add(item.trim()); } else visit(item);
    }
  };
  for (const kind of ['partials', 'pages', 'pageTemplates', 'blockTypes']) for (const record of (content[kind] as unknown[] | undefined) ?? []) {
    if (JSON.stringify(record).includes('"hover_animation"')) visit(record);
  }
  return [...values];
}

/** Files read for a logo whose animation comes from a custom block's own setting, which names it elsewhere. */
const MAX_CANDIDATES = 40;

/**
 * The markup a publication freezes, by media id, and a warning for each logo
 * whose file does not play. `media` are the referenced library files and
 * `publishedId` the id a file is published under (the same file imported
 * twice is published once). Storage that does not answer stops the
 * publication for a retry: a page must not lose its animation by accident.
 */
export async function publicationLogoAnimations(orgId: string, content: Record<string, unknown>, media: StoredMedia[], addresses: (item: StoredMedia) => string[], publishedId: (item: StoredMedia) => string | undefined): Promise<{ animations: Record<string, string> | null; warnings: string[] }> {
  const values = logoAnimationValues(content), warnings: string[] = [], animations: Record<string, string> = {};
  if (!values.length) return { animations: null, warnings };
  const report = async (item: StoredMedia) => {
    try { return await logoAnimationReport(orgId, item); }
    catch (error) {
      if (error instanceof ConnectionError) throw error;
      throw new ConnectionError(`The logo animation ${item.filename} could not be read from storage: ${error instanceof Error ? error.message : 'no answer'} The publication continues when storage answers.`, 503, 'media_storage_unavailable');
    }
  };
  const keep = (item: StoredMedia, svg: string) => { const id = publishedId(item); if (id) animations[id] = svg; };
  for (const value of values.filter(value => !value.includes('{{'))) {
    const item = media.find(candidate => addresses(candidate).includes(value));
    if (!item) { warnings.push('A Site logo has a hover animation that is not in the media library, so the ordinary logo is shown. Choose an SVG from the library in the Site logo block.'); continue; }
    const result = await report(item);
    if (result.usable) keep(item, result.svg!);
    else warnings.push(`The hover animation ${item.filename} of the Site logo does not play, and the ordinary logo is shown. ${result.reason}`);
  }
  if (values.some(value => value.includes('{{'))) {
    for (const item of media.filter(candidate => isSvg(candidate) && (candidate.size_bytes ?? 0) <= LOGO_ANIMATION_MAX_BYTES).slice(0, MAX_CANDIDATES)) {
      const result = await report(item);
      if (result.usable) keep(item, result.svg!);
    }
  }
  return { animations: Object.keys(animations).length ? animations : null, warnings: [...new Set(warnings)] };
}

// ─── Write warnings ──────────────────────────────────────────────────────

/** Why a block's `hover_animation` value will not play, or null. Bindings are resolved when the page renders. */
export async function logoAnimationValueProblem(orgId: string, siteId: string, value: unknown): Promise<string | null> {
  if (typeof value !== 'string' || !value.trim() || value.includes('{{')) return null;
  const item = await libraryFile(orgId, siteId, value.trim());
  if (!item) return 'The file is not in this site\'s media library. Upload the SVG and choose it there.';
  const report = await publicLogoAnimationReport(orgId, item);
  return report.usable || report.code === 'unavailable' ? null : report.reason;
}

