// A large film sent to the Media library (lib/media/library-films.ts): who may
// send one, and what is asked of the film app's admin API. The app is faked
// at requestApprovedAdmin; nothing reaches the network.

import { beforeEach, describe, expect, it, vi } from 'vitest';

const storage = vi.hoisted(() => ({ enabled: true }));
const library = vi.hoisted(() => ({ media: {} as Record<string, any>, updates: [] as Array<[string, any]> }));
vi.mock('../../lib/datastore', async importOriginal => ({ ...await importOriginal<object>(), getStore: () => ({
  getDoc: async (path: string) => path.includes('/media/') ? library.media[path.split('/').pop()!] ?? null : { id: 'site', publishing_mode: 'static' },
  updateDoc: async (path: string, patch: any) => { library.updates.push([path.split('/').pop()!, patch]); Object.assign(library.media[path.split('/').pop()!], patch); },
}) }));
const mocks = vi.hoisted(() => ({
  installations: [] as any[],
  version: null as any,
  approved: true,
  signed: vi.fn((..._args: any[]) => ({ token: 'synthetic-delegation' })),
  request: vi.fn(async (..._args: any[]): Promise<{ status: number; data: unknown }> => ({ status: 200, data: {} })),
}));
vi.mock('../../lib/app-records/load', () => ({ enabledInstallations: async () => mocks.installations.filter(installation => installation.status === 'enabled') }));
vi.mock('../../lib/extensions/resolution', () => ({ resolveExtensionVersion: async () => ({ version: mocks.version }) }));
vi.mock('../../lib/extensions/native-admin', () => ({ approvedNativeAdmin: async () => mocks.approved }));
vi.mock('../../lib/extensions/auth', async importOriginal => ({ ...await importOriginal<object>(), signDelegatedExtensionToken: mocks.signed, extensionIssuer: () => 'https://cms.example.org' }));
vi.mock('../../lib/media/upload-status', () => ({ mediaUploadStatus: async () => ({ enabled: storage.enabled }) }));
vi.mock('../../lib/extensions/admin-request', async importOriginal => ({ ...await importOriginal<object>(), requestApprovedAdmin: mocks.request }));

import { createHash } from 'node:crypto';
import {
  answerLibraryFilm, libraryFilmAvailability, libraryFilmJob, libraryFilmRoutes, listLibraryFilmJobs, openLibraryFilm, processLibraryFilm, readLibraryFilmJob,
} from '../../lib/media/library-films';

const UPLOAD = '11111111-2222-3333-4444-555555555555';
const JOB = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
const admin = { userId: 'user-1', orgId: 'org', siteId: 'site', permission: 'admin' as const };
const editor = { ...admin, permission: 'write' as const };
const film = { filename: 'tour.mov', content_type: 'video/quicktime', size: 900_000_000 };
const opened = {
  upload_id: UPLOAD, part_size: 8_388_608, parts: 108,
  part_url: `https://apps.example.org/v1/advanced-design/uploads/${UPLOAD}/parts/{n}?t=synthetic`,
  complete_url: `https://apps.example.org/v1/advanced-design/uploads/${UPLOAD}/complete?t=synthetic`,
};
const appJob = (over: Record<string, unknown> = {}): Record<string, any> => ({
  id: JOB, binding: 'internal-binding', org_id: 'org', site_id: 'site', recipe: 'optimize_video', options: { remove_audio: false }, inputs: [{ upload_id: UPLOAD }],
  state: 'queued', progress: 0, created_at: '2026-06-01T12:00:00.000Z', updated_at: '2026-06-01T12:00:00.000Z', ...over,
});
const finished = appJob({
  state: 'done', step: 'Done', progress: 1, container_stopped: true,
  outputs: [
    { path: 'video-1920.mp4', kind: 'video', format: 'mp4', width: 1920, height: 1080, size: 9_000_000, media_id: 'm-mp4', cdn_url: 'https://media.example.org/video-1920.mp4' },
    { path: 'video-1920.webm', kind: 'video', format: 'webm', width: 1920, height: 1080, media_id: 'm-webm' },
    { path: 'poster.jpg', kind: 'poster', format: 'jpeg', width: 1920, media_id: 'm-poster' },
    { path: 'scratch.bin', kind: 'video', format: 'mp4' },
  ],
  block: { type: 'core/video', video_url: 'https://media.example.org/video-1920.mp4' },
});

beforeEach(() => {
  vi.clearAllMocks();
  library.media = {}; library.updates = [];
  mocks.installations = [{
    id: 'install-ad', status: 'enabled', extension_id: 'com.typeroll.advanced-design', developer_org_id: 'typeroll', owner_org_id: 'org', site_id: 'site',
    granted_scopes: ['content:read', 'content:write'],
  }];
  mocks.version = { version: '2.3.0', manifest: { admin: { pages: [{ id: 'settings', minimum_permission: 'admin', native: { api_base_url: 'https://apps.example.org/v1' } }] } } };
  mocks.approved = true;
});

const refusal = async (work: Promise<unknown>) => work.then(() => { throw new Error('It was accepted.'); }, error => ({ status: error.status, code: error.code }));

describe('who may send a film', () => {
  it('is a Site administrator on a Site with the app', async () => {
    expect(await libraryFilmAvailability(admin)).toEqual({ available: true });
    expect(await libraryFilmAvailability(editor)).toEqual({ available: false, code: 'film_admin_required' });
    mocks.installations = [];
    expect(await libraryFilmAvailability(admin)).toEqual({ available: false, code: 'film_app_required' });
    // Whoever is not an administrator is told that, with or without the app.
    expect(await libraryFilmAvailability(editor)).toEqual({ available: false, code: 'film_admin_required' });
  });

  it('is refused before anything is sent when the library cannot take uploads', async () => {
    storage.enabled = false;
    try {
      expect(await libraryFilmAvailability(admin)).toEqual({ available: false, code: 'film_storage_required' });
      expect(await refusal(openLibraryFilm(admin, film))).toEqual({ status: 409, code: 'film_storage_required' });
      expect(mocks.request).not.toHaveBeenCalled();
      // A film already sent can still be followed.
      mocks.request.mockResolvedValueOnce({ status: 200, data: { job: appJob() } });
      expect((await readLibraryFilmJob(admin, JOB)).id).toBe(JOB);
    } finally { storage.enabled = true; }
  });

  it('refuses every operation the same way, before the app is asked', async () => {
    for (const work of [() => openLibraryFilm(editor, film), () => processLibraryFilm(editor, UPLOAD), () => readLibraryFilmJob(editor, JOB), () => listLibraryFilmJobs(editor)])
      expect(await refusal(work())).toEqual({ status: 403, code: 'film_admin_required' });
    mocks.approved = false;
    for (const work of [() => openLibraryFilm(admin, film), () => processLibraryFilm(admin, UPLOAD), () => readLibraryFilmJob(admin, JOB), () => listLibraryFilmJobs(admin)])
      expect(await refusal(work())).toEqual({ status: 409, code: 'film_app_required' });
    expect(mocks.request).not.toHaveBeenCalled();
  });
});

describe('openLibraryFilm', () => {
  it('opens the upload as the caller and passes on only where the parts go', async () => {
    mocks.request.mockResolvedValue({ status: 200, data: { ...opened, internal_key: 'uploads/binding/file', binding: 'internal-binding' } });
    expect(await openLibraryFilm(admin, film)).toEqual(opened);
    const [url, request] = mocks.request.mock.calls[0]!;
    expect(String(url)).toBe('https://apps.example.org/v1/admin/advanced-design/upload');
    expect(request).toMatchObject({ page_id: 'settings', method: 'POST', body: film });
    expect(mocks.signed).toHaveBeenCalledWith(expect.objectContaining({ token_use: 'portal_admin', page_id: 'settings', sub: 'user-1', site_id: 'site', permission: 'admin' }));
  });

  it('refuses a file that is not a film, or one above 4 GB, without asking the app', async () => {
    expect(await refusal(openLibraryFilm(admin, { ...film, content_type: 'video/x-msvideo' }))).toEqual({ status: 415, code: 'unsupported_film_type' });
    expect(await refusal(openLibraryFilm(admin, { ...film, size: 4 * 1024 ** 3 + 1 }))).toEqual({ status: 413, code: 'film_too_large' });
    expect(await refusal(openLibraryFilm(admin, { ...film, filename: '' }))).toEqual({ status: 400, code: 'filename_required' });
    expect(mocks.request).not.toHaveBeenCalled();
  });

  it('passes on the app\'s refusal, and answers 502 for an upload answer it cannot use', async () => {
    mocks.request.mockResolvedValue({ status: 429, data: { error: 'Too many uploads are open.' } });
    await expect(openLibraryFilm(admin, film)).rejects.toMatchObject({ status: 429, code: 'film_upload_refused', message: 'Too many uploads are open.' });
    mocks.request.mockResolvedValue({ status: 200, data: { upload_id: UPLOAD } });
    expect(await refusal(openLibraryFilm(admin, film))).toEqual({ status: 502, code: 'film_upload_refused' });
  });
});

describe('processLibraryFilm', () => {
  it('starts the app\'s video recipe on the upload and leaves keeping the original to the app\'s setting', async () => {
    mocks.request.mockResolvedValue({ status: 202, data: { job: appJob() } });
    expect(await processLibraryFilm(admin, UPLOAD)).toEqual({
      id: JOB, state: 'queued', progress: 0, upload_ids: [UPLOAD], created_at: '2026-06-01T12:00:00.000Z', updated_at: '2026-06-01T12:00:00.000Z',
    });
    const body = { recipe: 'optimize_video', inputs: [{ upload_id: UPLOAD }] };
    const [url, request] = mocks.request.mock.calls[0]!;
    expect(String(url)).toBe('https://apps.example.org/v1/admin/advanced-design/jobs');
    expect(request).toMatchObject({ page_id: 'settings', method: 'POST', path: '/admin/advanced-design/jobs', bodyJson: JSON.stringify(body) });
    // The delegation is bound to exactly this request.
    expect(mocks.signed).toHaveBeenCalledWith(expect.objectContaining({
      method: 'POST', path: '/v1/admin/advanced-design/jobs', body_sha256: createHash('sha256').update(JSON.stringify(body)).digest('hex'),
    }));
  });

  it('refuses an upload id that is not one', async () => {
    for (const id of [undefined, '', 'up_1', `${UPLOAD}/../x`, 7]) expect(await refusal(processLibraryFilm(admin, id)), String(id)).toEqual({ status: 400, code: 'film_upload_invalid' });
    expect(mocks.request).not.toHaveBeenCalled();
  });

  it('passes on the app\'s refusal in its words; a failing app is a 502 in ours', async () => {
    mocks.request.mockResolvedValue({ status: 409, data: { error: 'An upload is missing, not finished or already used' } });
    await expect(processLibraryFilm(admin, UPLOAD)).rejects.toMatchObject({ status: 409, code: 'film_processing_refused', message: 'An upload is missing, not finished or already used' });
    mocks.request.mockResolvedValue({ status: 503, data: { error: 'Media processing is not configured on this Worker' } });
    await expect(processLibraryFilm(admin, UPLOAD)).rejects.toMatchObject({ status: 502, code: 'film_processing_refused', message: 'The film could not be processed now. Try again.' });
    mocks.request.mockResolvedValue({ status: 202, data: { ok: true } });
    expect(await refusal(processLibraryFilm(admin, UPLOAD))).toEqual({ status: 502, code: 'film_processing_refused' });
  });
});

describe('readLibraryFilmJob', () => {
  it('marks the files of a finished job with their film, once, and leaves deleted files alone', async () => {
    library.media = { 'm-mp4': { id: 'm-mp4' }, 'm-poster': { id: 'm-poster' } };
    mocks.request.mockResolvedValue({ status: 200, data: { job: finished } });
    await readLibraryFilmJob(admin, JOB);
    expect(library.updates).toEqual([
      ['m-mp4', { film: { id: JOB, role: 'rendition', format: 'mp4', width: 1920, height: 1080 } }],
      ['m-poster', { film: { id: JOB, role: 'poster', format: 'jpeg', width: 1920 } }],
    ]);
    await readLibraryFilmJob(admin, JOB);
    expect(library.updates).toHaveLength(2);
    // A job that is not done marks nothing.
    library.media = { 'm-mp4': { id: 'm-mp4' } }; library.updates = [];
    mocks.request.mockResolvedValue({ status: 200, data: { job: appJob({ state: 'running' }) } });
    await readLibraryFilmJob(admin, JOB);
    expect(library.updates).toEqual([]);
  });

  it('reads one job, bound to its address, and names the created media when it is done', async () => {
    mocks.request.mockResolvedValue({ status: 200, data: { job: finished } });
    expect(await readLibraryFilmJob(admin, JOB)).toEqual({
      id: JOB, state: 'done', step: 'Done', progress: 1, upload_ids: [UPLOAD], created_at: '2026-06-01T12:00:00.000Z', updated_at: '2026-06-01T12:00:00.000Z',
      media: [
        { media_id: 'm-mp4', kind: 'video', format: 'mp4', width: 1920, height: 1080 },
        { media_id: 'm-webm', kind: 'video', format: 'webm', width: 1920, height: 1080 },
        { media_id: 'm-poster', kind: 'poster', format: 'jpeg', width: 1920 },
      ],
      block: { type: 'core/video', video_url: 'https://media.example.org/video-1920.mp4' },
    });
    const [url, request] = mocks.request.mock.calls[0]!;
    expect(String(url)).toBe(`https://apps.example.org/v1/admin/advanced-design/jobs?id=${JOB}`);
    expect(request).toMatchObject({ method: 'GET', query: { id: JOB } });
    expect(mocks.signed).toHaveBeenCalledWith(expect.objectContaining({
      method: 'GET', path: `/v1/admin/advanced-design/jobs?id=${JOB}`, body_sha256: createHash('sha256').update('').digest('hex'),
    }));
  });

  it('answers 404 for a job the app does not have, or an id that is not one', async () => {
    expect(await refusal(readLibraryFilmJob(admin, 'nope'))).toEqual({ status: 404, code: 'film_job_not_found' });
    expect(mocks.request).not.toHaveBeenCalled();
    mocks.request.mockResolvedValue({ status: 404, data: { error: 'Job not found' } });
    expect(await refusal(readLibraryFilmJob(admin, JOB))).toEqual({ status: 404, code: 'film_job_not_found' });
    mocks.request.mockResolvedValue({ status: 500, data: null });
    expect(await refusal(readLibraryFilmJob(admin, JOB))).toEqual({ status: 502, code: 'film_job_unavailable' });
  });
});

describe('listLibraryFilmJobs', () => {
  it('lists the Site\'s film jobs as the app orders them, without its other kinds of job', async () => {
    const failed = appJob({ id: 'bbbbbbbb-bbbb-cccc-dddd-eeeeeeeeeeee', state: 'failed', error: 'The video service did not start. Try again in a minute.' });
    mocks.request.mockResolvedValue({ status: 200, data: { jobs: [appJob({ state: 'running', step: 'Encoding', progress: 0.4 }), appJob({ recipe: 'scroll_frames' }), failed, { broken: true }] } });
    expect((await listLibraryFilmJobs(admin)).map(({ id, state, progress, error }) => ({ id, state, progress, error }))).toEqual([
      { id: JOB, state: 'running', progress: 0.4, error: undefined },
      { id: failed.id, state: 'failed', progress: 0, error: 'The video service did not start. Try again in a minute.' },
    ]);
    expect(String(mocks.request.mock.calls[0]![0])).toBe('https://apps.example.org/v1/admin/advanced-design/jobs');
    mocks.request.mockResolvedValue({ status: 200, data: {} });
    expect(await refusal(listLibraryFilmJobs(admin))).toEqual({ status: 502, code: 'film_job_unavailable' });
  });
});

describe('libraryFilmJob', () => {
  it('is nothing for what is not a job, and keeps progress within 0 and 1', () => {
    for (const value of [null, 'job', [], {}, { id: JOB }, { id: JOB, state: 'paused' }, { id: 7, state: 'done' }]) expect(libraryFilmJob(value), JSON.stringify(value)).toBeNull();
    expect(libraryFilmJob(appJob({ progress: 7 }))!.progress).toBe(1);
    expect(libraryFilmJob(appJob({ progress: 'half' }))).not.toHaveProperty('progress');
    // What a job made is named only once it is done; a failed job always says why.
    expect(libraryFilmJob(appJob({ state: 'importing', outputs: finished.outputs }))).not.toHaveProperty('media');
    expect(libraryFilmJob(appJob({ state: 'failed' }))!.error).toBe('The film could not be processed.');
    expect(libraryFilmJob(appJob({ state: 'done' }))!.media).toEqual([]);
  });
});

describe('what the routes answer', () => {
  it('answers a refusal as { error, code } with its status, and the limits with the availability', async () => {
    expect(await libraryFilmRoutes.availability(admin)).toEqual({ status: 200, body: { available: true, max_bytes: 4 * 1024 ** 3, content_types: ['video/mp4', 'video/quicktime', 'video/webm'] } });
    expect((await libraryFilmRoutes.availability(editor)).body).toMatchObject({ available: false, code: 'film_admin_required' });
    expect(await libraryFilmRoutes.open(editor, film)).toEqual({ status: 403, body: { error: 'Sending a film to the library requires a Site administrator.', code: 'film_admin_required' } });
    expect(await libraryFilmRoutes.open(admin, { ...film, size: 5 * 1024 ** 3 })).toEqual({ status: 413, body: { error: 'A film can be up to 4 GB.', code: 'film_too_large' } });
    mocks.request.mockResolvedValue({ status: 200, data: opened });
    expect(await libraryFilmRoutes.open(admin, film)).toEqual({ status: 201, body: { upload: opened } });
    mocks.request.mockResolvedValue({ status: 202, data: { job: appJob() } });
    expect(await libraryFilmRoutes.process(admin, UPLOAD)).toMatchObject({ status: 202, body: { job: { id: JOB, state: 'queued' } } });
  });

  it('answers 502 without the reason when the app cannot be reached', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const answer = await answerLibraryFilm('site', 200, async () => { throw new Error('connect ECONNREFUSED 10.0.0.7:443'); });
    expect(answer).toEqual({ status: 502, body: { error: 'The app could not be reached now. Try again.', code: 'film_app_unreachable' } });
    logged.mockRestore(); vi.restoreAllMocks();
  });
});
