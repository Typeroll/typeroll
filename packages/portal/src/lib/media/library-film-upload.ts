// Browser side of a large film sent to the Media library
// (components/MediaLibrary.tsx; the server side is library-films.ts). No
// server imports: this module is bundled for the client. Every call takes its
// fetch as an argument, so it is tested offline.

import type { Media } from '@typeroll/shared';
import { CHAT_FILM_MAX_BYTES, CHAT_FILM_TYPES, uploadFilmParts, type FilmUploadTarget } from '../chat/client';
import { LIBRARY_MAX_BYTES, uploadContentType } from './library-upload';
import { englishMediaWords, mediaT, type MediaTranslator } from './media-words';

export interface FilmJob {
  id: string;
  state: 'queued' | 'running' | 'importing' | 'done' | 'failed';
  step?: string;
  /** 0 to 1. */
  progress?: number;
  error?: string;
  media?: Array<{ media_id: string; kind: string; format: string }>;
}

export type UploadRoute =
  /** The library's own upload, which also words the refusal of a file it cannot take. */
  | { route: 'library' }
  /** Sent to the film app and prepared there. */
  | { route: 'film'; contentType: string }
  /** `storage`: the library takes no uploads now, so nothing about the file itself would help. */
  | { route: 'refused'; reason: string; storage?: true };

/** The film type of a file, or null for anything else. A MOV counts by its name too: phones give it no type or another one. */
export function filmContentType(file: Pick<File, 'name' | 'type'>): string | null {
  if (/\.(mov|qt)$/i.test(file.name)) return 'video/quicktime';
  const type = uploadContentType(file);
  return CHAT_FILM_TYPES.includes(type) ? type : null;
}

/**
 * Where a chosen file goes. A film the library cannot take as it is (larger
 * than its limit, or a MOV) goes to the film app on a Site that takes films;
 * everything else, and every file on a Site that does not, goes to the
 * library's own upload. While the library's storage is not connected no file
 * goes anywhere: the refusal names the storage, never the file's size or type.
 */
export function libraryUploadRoute(file: Pick<File, 'name' | 'type' | 'size'>, takesFilms: boolean, storageMissing = false, t: MediaTranslator = englishMediaWords): UploadRoute {
  const contentType = filmContentType(file);
  if (storageMissing) return { route: 'refused', reason: storageRefusal(contentType !== null, t), storage: true };
  if (!takesFilms || !contentType) return { route: 'library' };
  if (contentType !== 'video/quicktime' && file.size <= LIBRARY_MAX_BYTES) return { route: 'library' };
  if (file.size > CHAT_FILM_MAX_BYTES) return { route: 'refused', reason: t('media.film.too_large') };
  return { route: 'film', contentType };
}

/** Why a file cannot be saved while the library's storage is not connected. */
export const storageRefusal = (film: boolean, t: MediaTranslator = englishMediaWords): string =>
  t(film ? 'media.film.storage_missing' : 'media.upload.storage_missing');

/**
 * Whether the library can save nothing now: its own upload status says so, or
 * the film app would take the film but the library it writes to takes no uploads.
 */
export const libraryStorageMissing = (uploadStatus: { enabled: boolean; unreachable?: boolean } | null, filmCode?: string): boolean =>
  (uploadStatus !== null && !uploadStatus.enabled && !uploadStatus.unreachable) || filmCode === 'film_storage_required';

const filmsUrl = (siteId: string, rest = '') => `/api/sites/${encodeURIComponent(siteId)}/media/films${rest}`;

async function answer<T>(response: Response, fallback: string): Promise<T> {
  const body = await response.json().catch(() => null) as (T & { error?: string }) | null;
  if (!response.ok || !body) throw new Error(body?.error || fallback);
  return body;
}

/** Whether this person can send a large film on this Site, and the Site's code for why not. Unavailable when it cannot be asked. */
export async function siteFilmAvailability(siteId: string, fetchImpl: typeof fetch = fetch): Promise<{ available: boolean; code?: string }> {
  try {
    const response = await fetchImpl(filmsUrl(siteId));
    if (!response.ok) return { available: false };
    const body = await response.json() as { available?: boolean; code?: unknown };
    if (body.available === true) return { available: true };
    return { available: false, ...(typeof body.code === 'string' ? { code: body.code } : {}) };
  } catch { return { available: false }; }
}

/** Whether this person can send a large film on this Site. False when it cannot be asked. */
export async function siteTakesFilms(siteId: string, fetchImpl: typeof fetch = fetch): Promise<boolean> {
  return (await siteFilmAvailability(siteId, fetchImpl)).available;
}

/** Send a film in parts (progress 0–100) and start its processing. Resolves with the job to follow. */
export async function sendLibraryFilm(siteId: string, file: File, contentType: string,
  options: { onProgress?: (percent: number) => void; signal?: AbortSignal; fetchImpl?: typeof fetch; sleep?: (ms: number) => Promise<void> } = {}): Promise<FilmJob> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const json = { 'Content-Type': 'application/json' };
  const { upload } = await answer<{ upload: FilmUploadTarget }>(await fetchImpl(filmsUrl(siteId), {
    method: 'POST', headers: json, body: JSON.stringify({ filename: file.name, content_type: contentType, size: file.size }), signal: options.signal,
  }), mediaT('media.film.upload_failed'));
  const sent = await uploadFilmParts(file, upload, { fetchImpl, sleep: options.sleep, onProgress: options.onProgress, signal: options.signal });
  return (await answer<{ job: FilmJob }>(await fetchImpl(filmsUrl(siteId, `/${encodeURIComponent(sent.upload_id)}/process`), { method: 'POST', headers: json, signal: options.signal }),
    mediaT('media.film.processing_not_started'))).job;
}

export async function readFilmJob(siteId: string, jobId: string, fetchImpl: typeof fetch = fetch): Promise<FilmJob> {
  return (await answer<{ job: FilmJob }>(await fetchImpl(filmsUrl(siteId, `/jobs/${encodeURIComponent(jobId)}`)), mediaT('media.film.status_unreadable'))).job;
}

/** The Site's films that are still being processed; none when they cannot be listed. */
export async function filmsInProgress(siteId: string, fetchImpl: typeof fetch = fetch): Promise<FilmJob[]> {
  try {
    const { jobs } = await answer<{ jobs: FilmJob[] }>(await fetchImpl(filmsUrl(siteId, '/jobs')), '');
    return jobs.filter(job => !filmJobEnded(job));
  } catch { return []; }
}

export const filmJobEnded = (job: Pick<FilmJob, 'state'>): boolean => job.state === 'done' || job.state === 'failed';

/** A job's progress as the upload list's bar shows it, 0–100. */
export const filmJobPercent = (job: Pick<FilmJob, 'state' | 'progress'>): number =>
  job.state === 'done' ? 100 : Math.round(Math.min(1, Math.max(0, job.progress ?? 0)) * 100);

/** How long to wait between reads of a job, and how many reads in a row may fail before the row says so. */
export const FILM_POLL_MS = 5000;
export const FILM_POLL_FAILURES = 6;

/**
 * Follow a job until it is done or failed, reporting each state. Reads that
 * fail are tried again; after several in a row the last error is thrown.
 */
export async function followFilmJob(siteId: string, start: FilmJob, options: {
  onChange?: (job: FilmJob) => void; stopped?: () => boolean; fetchImpl?: typeof fetch; sleep?: (ms: number) => Promise<void>;
} = {}): Promise<FilmJob | null> {
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)));
  let job = start, failures = 0;
  options.onChange?.(job);
  while (!filmJobEnded(job)) {
    await sleep(FILM_POLL_MS);
    if (options.stopped?.()) return null;
    try {
      job = await readFilmJob(siteId, job.id, options.fetchImpl);
      failures = 0;
      options.onChange?.(job);
    } catch (error) {
      if (++failures >= FILM_POLL_FAILURES) throw error instanceof Error ? error : new Error(mediaT('media.film.status_unreadable'));
    }
  }
  return job;
}

/** The library records of the files a finished job made; one that cannot be read is left for the next reload. */
export async function filmJobMedia(siteId: string, job: Pick<FilmJob, 'media'>, fetchImpl: typeof fetch = fetch): Promise<Media[]> {
  const records = await Promise.all((job.media ?? []).map(async ({ media_id }) => {
    try {
      const response = await fetchImpl(`/api/sites/${encodeURIComponent(siteId)}/media/${encodeURIComponent(media_id)}`);
      const media = response.ok ? await response.json() as Media : null;
      return media && media.id === media_id ? media : null;
    } catch { return null; }
  }));
  return records.filter((media): media is Media => media !== null);
}
