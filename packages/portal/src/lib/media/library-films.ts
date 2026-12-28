// A large film sent to the Media library.
//
// The library itself takes MP4 and WebM films up to 25 MB as they are. A
// larger film, or a MOV from a phone, is prepared by the Advanced Design app
// on a Site that has it: the caller opens an upload with the app, sends the
// file's parts straight to the app, and asks for the upload to be processed.
// The app then writes an MP4, a WebM and a poster into the library as
// ordinary media items. The original is not kept in the library.
//
// Every call to the app goes through its approved admin API as the caller
// (lib/chat/film.ts), which takes site administrators only. Nothing here
// belongs to a conversation: the portal's Media library and API clients (the
// mobile app) use it through the two route families under …/media/films.

import type { SharePermission, Site } from '@typeroll/shared';
import { paths } from '@typeroll/shared';
import { getStore } from '../datastore';
import { mediaUploadStatus } from './upload-status';
import { FILM_MAX_BYTES, FILM_TYPES, FilmUploadError, filmApp, openFilmUpload, parseFilmUpload, requestFilmApp, type FilmApp, type FilmPerson } from '../chat/film';
import { logError } from '../runtime/error-log';

/** What the film app's admin API offers a library film, by app. */
const LIBRARY_FILM_APPS: Readonly<Record<string, { jobs: string; recipe: string }>> = {
  'com.typeroll.advanced-design': { jobs: '/admin/advanced-design/jobs', recipe: 'optimize_video' },
};

export class LibraryFilmError extends Error {
  constructor(message: string, readonly status: number, readonly code: string) { super(message); this.name = 'LibraryFilmError'; }
}

/** Who asks, on which Site. `userId` names a person, or a key as `api-key:<prefix>`. */
export type LibraryFilmCaller = FilmPerson;

export type LibraryFilmJobState = 'queued' | 'running' | 'importing' | 'done' | 'failed';

export interface LibraryFilmJob {
  id: string;
  state: LibraryFilmJobState;
  /** What the app is doing now, in its own words. */
  step?: string;
  /** 0 to 1, when the app reports it. */
  progress?: number;
  /** Why a failed job failed. */
  error?: string;
  /** The uploads the job reads. */
  upload_ids: string[];
  created_at?: string;
  updated_at?: string;
  /** The files written to the Media library, once the job is done. */
  media?: Array<{ media_id: string; kind: string; format: string; width?: number; height?: number }>;
  /** A block that plays the film, once the job is done. */
  block?: Record<string, unknown>;
}

export interface LibraryFilmUpload { upload_id: string; part_size: number; parts: number; part_url: string; complete_url: string }

const ID = /^[a-f0-9-]{36}$/;
const STATES: readonly string[] = ['queued', 'running', 'importing', 'done', 'failed'];
const record = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;

/** Whether this caller could send a film on this Site, and why not. Asks the same question as every operation below. */
export async function libraryFilmAvailability(caller: Pick<LibraryFilmCaller, 'orgId' | 'siteId' | 'permission'>): Promise<{ available: true } | { available: false; code: 'film_admin_required' | 'film_app_required' | 'film_storage_required' }> {
  if (caller.permission !== 'admin') return { available: false, code: 'film_admin_required' };
  if (!await libraryFilmApp(caller.orgId, caller.siteId, caller.permission)) return { available: false, code: 'film_app_required' };
  return await libraryTakesUploads(caller.orgId, caller.siteId) ? { available: true } : { available: false, code: 'film_storage_required' };
}

/**
 * Whether the library the film's files are written to takes uploads now: the same answer as the library's own
 * upload status. Asked before a film is sent, so that nobody uploads and waits for a film that cannot be saved.
 */
async function libraryTakesUploads(orgId: string, siteId: string): Promise<boolean> {
  const site = await getStore().getDoc<Site>(paths.site(orgId, siteId));
  return !site || (await mediaUploadStatus(orgId, site)).enabled;
}

async function libraryFilmApp(orgId: string, siteId: string, permission: SharePermission): Promise<(FilmApp & { jobs: string; recipe: string }) | null> {
  const app = await filmApp(orgId, siteId, permission);
  const offers = app && LIBRARY_FILM_APPS[app.installation.extension_id];
  return app && offers ? { ...app, ...offers } : null;
}

async function requireFilmApp(caller: LibraryFilmCaller) {
  if (caller.permission !== 'admin') throw new LibraryFilmError('Sending a film to the library requires a Site administrator.', 403, 'film_admin_required');
  const app = await libraryFilmApp(caller.orgId, caller.siteId, caller.permission);
  if (!app) throw new LibraryFilmError('This Site does not take large films. It needs the Advanced Design app.', 409, 'film_app_required');
  return app;
}

/** The app's refusal in its own words; a failure of the app is ours to name. */
function refused(result: { status: number; data: unknown }, code: string, fallback: string): LibraryFilmError {
  const said = record(result.data)?.error;
  const client = result.status >= 400 && result.status < 500;
  return new LibraryFilmError(client && typeof said === 'string' && said ? said : fallback, client ? result.status : 502, code);
}

/** A job as the library's clients read it: its state and what it made, without the app's own bookkeeping. */
export function libraryFilmJob(value: unknown): LibraryFilmJob | null {
  const job = record(value);
  if (!job || typeof job.id !== 'string' || typeof job.state !== 'string' || !STATES.includes(job.state)) return null;
  const text = (name: string) => typeof job[name] === 'string' && job[name] ? { [name]: job[name] as string } : {};
  const size = (output: Record<string, unknown>, name: string) => typeof output[name] === 'number' ? { [name]: output[name] as number } : {};
  const done = job.state === 'done';
  const media = (Array.isArray(job.outputs) ? job.outputs : []).map(record)
    .filter((output): output is Record<string, unknown> => typeof output?.media_id === 'string' && !!output.media_id)
    .map(output => ({ media_id: output.media_id as string, kind: String(output.kind ?? ''), format: String(output.format ?? ''), ...size(output, 'width'), ...size(output, 'height') }));
  return {
    id: job.id,
    state: job.state as LibraryFilmJobState,
    ...text('step'),
    ...(typeof job.progress === 'number' && Number.isFinite(job.progress) ? { progress: Math.min(1, Math.max(0, job.progress)) } : {}),
    ...(job.state === 'failed' ? { error: typeof job.error === 'string' && job.error ? job.error : 'The film could not be processed.' } : {}),
    upload_ids: (Array.isArray(job.inputs) ? job.inputs : []).map(input => record(input)?.upload_id).filter((id): id is string => typeof id === 'string'),
    ...text('created_at'), ...text('updated_at'),
    ...(done ? { media } : {}),
    ...(done && record(job.block) ? { block: record(job.block)! } : {}),
  };
}

/** Open an upload for a film. The answer is where the file's parts go; nothing else of the app's is passed on. */
export async function openLibraryFilm(caller: LibraryFilmCaller, input: unknown): Promise<LibraryFilmUpload> {
  const app = await requireFilmApp(caller);
  if (!await libraryTakesUploads(caller.orgId, caller.siteId))
    throw new LibraryFilmError('The Media library cannot take uploads now, so the film could not be saved. Connect media storage first.', 409, 'film_storage_required');
  const { upload } = await openFilmUpload(app, caller, parseFilmUpload(input));
  const { upload_id, part_size, parts, part_url, complete_url } = upload;
  if (typeof upload_id !== 'string' || typeof part_size !== 'number' || typeof parts !== 'number' || typeof part_url !== 'string' || typeof complete_url !== 'string')
    throw new LibraryFilmError('The app could not take the film now.', 502, 'film_upload_refused');
  return { upload_id, part_size, parts, part_url, complete_url };
}

/**
 * Start processing a completed upload. The library gets the prepared files. Whether the original is kept is the
 * app's own setting for the Site (kept by default, in the Organization's own storage), so nothing is said here.
 */
export async function processLibraryFilm(caller: LibraryFilmCaller, uploadId: unknown): Promise<LibraryFilmJob> {
  if (typeof uploadId !== 'string' || !ID.test(uploadId)) throw new LibraryFilmError('Name the upload to process.', 400, 'film_upload_invalid');
  const app = await requireFilmApp(caller);
  const result = await requestFilmApp(app, caller, { method: 'POST', path: app.jobs, body: { recipe: app.recipe, inputs: [{ upload_id: uploadId }] } });
  const job = libraryFilmJob(record(result.data)?.job);
  if (result.status >= 400 || !job) throw refused(result, 'film_processing_refused', 'The film could not be processed now. Try again.');
  return job;
}

/** Which film a library file came from, on the media record itself (`film`), so a client shows one film as one item. */
export interface MediaFilm { id: string; role: 'poster' | 'rendition'; format: string; width?: number; height?: number }

/**
 * Mark the files of a finished job with their film. The app writes them as ordinary media items, so the
 * mark is set when the job is read as done; it is written once, and a file that was deleted is left alone.
 */
export async function markFilmMedia(caller: Pick<LibraryFilmCaller, 'orgId' | 'siteId'>, job: LibraryFilmJob): Promise<void> {
  if (job.state !== 'done' || !job.media?.length) return;
  const store = getStore();
  await Promise.all(job.media.map(async output => {
    try {
      const path = `${paths.media(caller.orgId, caller.siteId)}/${output.media_id}`;
      const current = await store.getDoc<{ film?: MediaFilm }>(path);
      if (!current || current.film?.id === job.id) return;
      const film: MediaFilm = { id: job.id, role: output.kind === 'video' ? 'rendition' : 'poster', format: output.format,
        ...(output.width ? { width: output.width } : {}), ...(output.height ? { height: output.height } : {}) };
      await store.updateDoc(path, { film });
    } catch (error) { logError('library-films/markFilmMedia', error); }
  }));
}

/** One job of this Site. */
export async function readLibraryFilmJob(caller: LibraryFilmCaller, jobId: unknown): Promise<LibraryFilmJob> {
  const missing = () => new LibraryFilmError('Film job not found.', 404, 'film_job_not_found');
  if (typeof jobId !== 'string' || !ID.test(jobId)) throw missing();
  const app = await requireFilmApp(caller);
  const result = await requestFilmApp(app, caller, { method: 'GET', path: app.jobs, query: { id: jobId } });
  if (result.status === 404) throw missing();
  const job = libraryFilmJob(record(result.data)?.job);
  if (result.status >= 400 || !job) throw refused(result, 'film_job_unavailable', 'The film\'s status could not be read now. Try again.');
  await markFilmMedia(caller, job);
  return job;
}

/** The Site's recent film jobs, newest first, as the app lists them (its other kinds of job are left out). */
export async function listLibraryFilmJobs(caller: LibraryFilmCaller): Promise<LibraryFilmJob[]> {
  const app = await requireFilmApp(caller);
  const result = await requestFilmApp(app, caller, { method: 'GET', path: app.jobs });
  const jobs = record(result.data)?.jobs;
  if (result.status >= 400 || !Array.isArray(jobs)) throw refused(result, 'film_job_unavailable', 'The films could not be listed now. Try again.');
  const films = jobs.filter(job => record(job)?.recipe === app.recipe).map(libraryFilmJob).filter((job): job is LibraryFilmJob => job !== null);
  // A list is read often: only recently finished jobs can still have unmarked files.
  const recent = Date.now() - 24 * 60 * 60 * 1000;
  await Promise.all(films.filter(job => Date.parse(job.updated_at ?? '') > recent).map(job => markFilmMedia(caller, job)));
  return films;
}

export interface LibraryFilmAnswer { status: number; body: Record<string, unknown> }

/** What both route families answer: the work's result, or its refusal as `{ error, code }`. */
export async function answerLibraryFilm(siteId: string, status: number, work: () => Promise<Record<string, unknown>>): Promise<LibraryFilmAnswer> {
  try {
    return { status, body: await work() };
  } catch (error) {
    if (error instanceof LibraryFilmError || error instanceof FilmUploadError) return { status: error.status, body: { error: error.message, code: error.code } };
    logError('library_film_failed', error, { site_id: siteId });
    return { status: 502, body: { error: 'The app could not be reached now. Try again.', code: 'film_app_unreachable' } };
  }
}

/** The limits a client checks before it opens an upload. */
export const LIBRARY_FILM_LIMITS = { max_bytes: FILM_MAX_BYTES, content_types: FILM_TYPES } as const;

/** The operations of the two route families, each with the status its success answers. */
export const libraryFilmRoutes = {
  availability: (caller: LibraryFilmCaller) => answerLibraryFilm(caller.siteId, 200, async () => ({ ...await libraryFilmAvailability(caller), ...LIBRARY_FILM_LIMITS })),
  open: (caller: LibraryFilmCaller, input: unknown) => answerLibraryFilm(caller.siteId, 201, async () => ({ upload: await openLibraryFilm(caller, input) })),
  process: (caller: LibraryFilmCaller, uploadId: unknown) => answerLibraryFilm(caller.siteId, 202, async () => ({ job: await processLibraryFilm(caller, uploadId) })),
  job: (caller: LibraryFilmCaller, jobId: unknown) => answerLibraryFilm(caller.siteId, 200, async () => ({ job: await readLibraryFilmJob(caller, jobId) })),
  jobs: (caller: LibraryFilmCaller) => answerLibraryFilm(caller.siteId, 200, async () => ({ jobs: await listLibraryFilmJobs(caller) })),
};
