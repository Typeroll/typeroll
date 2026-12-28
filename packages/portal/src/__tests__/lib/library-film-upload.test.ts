// The Media library's choice between its own upload and the film app
// (lib/media/library-film-upload.ts), and the browser's calls for a film:
// send, start processing, follow the job. Fetch and timers are passed in.

import { describe, expect, it, vi } from 'vitest';
import {
  FILM_POLL_FAILURES, filmContentType, filmJobMedia, filmJobPercent, filmsInProgress, followFilmJob, libraryStorageMissing, libraryUploadRoute, sendLibraryFilm, siteFilmAvailability, siteTakesFilms, type FilmJob,
} from '../../lib/media/library-film-upload';

const MB = 1024 * 1024;
const file = (name: string, type: string, size: number) => ({ name, type, size });
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const noSleep = async () => {};

describe('libraryUploadRoute', () => {
  it('keeps every file in the library\'s own upload on a Site that does not take films', () => {
    for (const chosen of [file('a.mp4', 'video/mp4', 900 * MB), file('a.mov', 'video/quicktime', MB), file('a.webm', 'video/webm', 26 * MB), file('a.jpg', 'image/jpeg', MB)])
      expect(libraryUploadRoute(chosen, false), chosen.name).toEqual({ route: 'library' });
  });

  it('keeps a small MP4 or WebM, and everything that is not a film, in the library', () => {
    expect(libraryUploadRoute(file('a.mp4', 'video/mp4', 25 * MB), true)).toEqual({ route: 'library' });
    expect(libraryUploadRoute(file('a.webm', 'video/webm', MB), true)).toEqual({ route: 'library' });
    // Not films: the library's own upload words their refusal.
    expect(libraryUploadRoute(file('a.jpg', 'image/jpeg', 40 * MB), true)).toEqual({ route: 'library' });
    expect(libraryUploadRoute(file('a.pdf', 'application/pdf', 40 * MB), true)).toEqual({ route: 'library' });
    expect(libraryUploadRoute(file('a.avi', 'video/x-msvideo', 40 * MB), true)).toEqual({ route: 'library' });
  });

  it('sends a film above the library\'s limit, and every MOV, to the film app', () => {
    expect(libraryUploadRoute(file('a.mp4', 'video/mp4', 25 * MB + 1), true)).toEqual({ route: 'film', contentType: 'video/mp4' });
    expect(libraryUploadRoute(file('a.webm', 'video/webm', 3 * 1024 * MB), true)).toEqual({ route: 'film', contentType: 'video/webm' });
    expect(libraryUploadRoute(file('a.mov', 'video/quicktime', MB), true)).toEqual({ route: 'film', contentType: 'video/quicktime' });
    // A phone's MOV may come without a type, and a large MP4 too.
    expect(libraryUploadRoute(file('IMG_0001.MOV', '', MB), true)).toEqual({ route: 'film', contentType: 'video/quicktime' });
    expect(libraryUploadRoute(file('a.mp4', '', 100 * MB), true)).toEqual({ route: 'film', contentType: 'video/mp4' });
    expect(libraryUploadRoute(file('a.mp4', 'video/mp4', 4 * 1024 * MB), true)).toEqual({ route: 'film', contentType: 'video/mp4' });
  });

  it('refuses a film above 4 GB', () => {
    expect(libraryUploadRoute(file('a.mov', 'video/quicktime', 4 * 1024 * MB + 1), true)).toEqual({ route: 'refused', reason: 'A film can be up to 4 GB.' });
  });

  it('refuses every file for the storage, never for its size, while the library takes no uploads', () => {
    const film = { route: 'refused', reason: 'This film cannot be saved: media storage is not connected.', storage: true };
    const other = { route: 'refused', reason: 'This file cannot be saved: media storage is not connected.', storage: true };
    // The 40 MB film of a Site with the film app but no storage, and the same film on a Site without the app.
    expect(libraryUploadRoute(file('a.mp4', 'video/mp4', 40 * MB), false, true)).toEqual(film);
    expect(libraryUploadRoute(file('a.mp4', 'video/mp4', 40 * MB), true, true)).toEqual(film);
    expect(libraryUploadRoute(file('a.mov', '', MB), false, true)).toEqual(film);
    expect(libraryUploadRoute(file('a.mov', 'video/quicktime', 5 * 1024 * MB), true, true)).toEqual(film);
    expect(libraryUploadRoute(file('a.jpg', 'image/jpeg', 40 * MB), true, true)).toEqual(other);
    expect(libraryUploadRoute(file('a.mp3', 'audio/mpeg', MB), false, true)).toEqual(other);
    for (const chosen of [file('a.mp4', 'video/mp4', 40 * MB), file('a.jpg', 'image/jpeg', 40 * MB), file('a.mp3', 'audio/mpeg', 40 * MB)]) {
      const route = libraryUploadRoute(chosen, false, true);
      expect(route.route === 'refused' && route.reason).not.toMatch(/MB|GB|Shorten|resolution|bit rate/);
    }
  });

  it('counts the storage as missing from the upload status or the film answer, not from a status that could not be read', () => {
    expect(libraryStorageMissing(null)).toBe(false);
    expect(libraryStorageMissing({ enabled: true })).toBe(false);
    expect(libraryStorageMissing({ enabled: false })).toBe(true);
    expect(libraryStorageMissing({ enabled: false, unreachable: true })).toBe(false);
    expect(libraryStorageMissing(null, 'film_storage_required')).toBe(true);
    expect(libraryStorageMissing({ enabled: true }, 'film_app_required')).toBe(false);
  });

  it('names a film\'s type from its name when the browser gives none', () => {
    expect(filmContentType(file('a.qt', 'application/octet-stream', 1))).toBe('video/quicktime');
    expect(filmContentType(file('a.m4v', '', 1))).toBe('video/mp4');
    expect(filmContentType(file('a.mp3', 'audio/mpeg', 1))).toBeNull();
  });
});

describe('siteTakesFilms', () => {
  it('is the availability the Site answers, and false when it cannot be asked', async () => {
    expect(await siteTakesFilms('site', (async () => json({ available: true })) as typeof fetch)).toBe(true);
    expect(await siteTakesFilms('site', (async () => json({ available: false, code: 'film_app_required' })) as typeof fetch)).toBe(false);
    expect(await siteTakesFilms('site', (async () => json({ error: 'no' }, 401)) as typeof fetch)).toBe(false);
    expect(await siteTakesFilms('site', (async () => { throw new Error('offline'); }) as typeof fetch)).toBe(false);
  });
});

describe('siteFilmAvailability', () => {
  it('carries the Site\'s code for why it takes no film', async () => {
    expect(await siteFilmAvailability('site', (async () => json({ available: true })) as typeof fetch)).toEqual({ available: true });
    expect(await siteFilmAvailability('site', (async () => json({ available: false, code: 'film_storage_required' })) as typeof fetch)).toEqual({ available: false, code: 'film_storage_required' });
    expect(await siteFilmAvailability('site', (async () => json({ error: 'no' }, 401)) as typeof fetch)).toEqual({ available: false });
    expect(await siteFilmAvailability('site', (async () => { throw new Error('offline'); }) as typeof fetch)).toEqual({ available: false });
  });
});

describe('sendLibraryFilm', () => {
  const target = { upload_id: 'up-1', part_size: 4, parts: 2, part_url: 'https://apps.example.org/parts/{n}?t=s', complete_url: 'https://apps.example.org/complete?t=s' };

  it('opens the upload, sends the parts without cookies, and starts processing', async () => {
    const calls: Array<{ url: string; method: string; body: unknown; credentials?: string }> = [];
    const fetchImpl = (async (input: string, init: RequestInit = {}) => {
      calls.push({ url: String(input), method: init.method ?? 'GET', body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined, credentials: init.credentials });
      if (input === '/api/sites/my%20site/media/films') return json({ upload: target }, 201);
      if (String(input).startsWith('https://apps.example.org/parts/')) return json({ part_number: Number(/parts\/(\d)/.exec(String(input))![1]), etag: `e${calls.length}` });
      if (input === target.complete_url) return json({ upload_id: 'up-1', size: 6 });
      if (input === '/api/sites/my%20site/media/films/up-1/process') return json({ job: { id: 'job-1', state: 'queued' } }, 202);
      return json({ error: 'unexpected' }, 500);
    }) as typeof fetch;
    const progress: number[] = [];
    const chosen = new File([new Uint8Array(6)], 'tour.mov');
    expect(await sendLibraryFilm('my site', chosen, 'video/quicktime', { fetchImpl, sleep: noSleep, onProgress: percent => progress.push(percent) })).toEqual({ id: 'job-1', state: 'queued' });
    expect(calls.map(call => `${call.method} ${call.url}`)).toEqual([
      'POST /api/sites/my%20site/media/films', 'PUT https://apps.example.org/parts/1?t=s', 'PUT https://apps.example.org/parts/2?t=s',
      'POST https://apps.example.org/complete?t=s', 'POST /api/sites/my%20site/media/films/up-1/process',
    ]);
    expect(calls[0]!.body).toEqual({ filename: 'tour.mov', content_type: 'video/quicktime', size: 6 });
    expect(calls[1]!.credentials).toBe('omit');
    expect(progress).toEqual([0, 50, 100]);
  });

  it('fails with the Site\'s own words when the upload is refused', async () => {
    const fetchImpl = (async () => json({ error: 'This Site does not take large films. It needs the Advanced Design app.', code: 'film_app_required' }, 409)) as typeof fetch;
    await expect(sendLibraryFilm('site', new File([new Uint8Array(1)], 'a.mov'), 'video/quicktime', { fetchImpl })).rejects.toThrow('This Site does not take large films.');
  });
});

describe('following a job', () => {
  const job = (state: FilmJob['state'], extra: Partial<FilmJob> = {}): FilmJob => ({ id: 'job-1', state, ...extra });

  it('reads the job until it is done and reports each state', async () => {
    const answers = [job('running', { progress: 0.25 }), job('importing', { progress: 0.9 }), job('done', { progress: 1, media: [{ media_id: 'm1', kind: 'video', format: 'mp4' }] })];
    const fetchImpl = vi.fn(async () => json({ job: answers.shift() })) as unknown as typeof fetch;
    const seen: number[] = [];
    const ended = await followFilmJob('site', job('queued'), { fetchImpl, sleep: noSleep, onChange: now => seen.push(filmJobPercent(now)) });
    expect(ended).toMatchObject({ state: 'done', media: [{ media_id: 'm1' }] });
    expect(seen).toEqual([0, 25, 90, 100]);
    expect(fetchImpl).toHaveBeenCalledWith('/api/sites/site/media/films/jobs/job-1');
  });

  it('answers a job that already ended without reading, and a failed one as it is', async () => {
    const fetchImpl = vi.fn() as unknown as typeof fetch;
    expect(await followFilmJob('site', job('failed', { error: 'No video stream.' }), { fetchImpl, sleep: noSleep })).toMatchObject({ state: 'failed', error: 'No video stream.' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('goes on after reads that fail, and gives up after several in a row', async () => {
    let reads = 0;
    const flaky = (async () => ++reads < 3 ? json({ error: 'busy' }, 502) : json({ job: job('done') })) as typeof fetch;
    expect(await followFilmJob('site', job('running'), { fetchImpl: flaky, sleep: noSleep })).toMatchObject({ state: 'done' });
    reads = 0;
    const down = (async () => { reads++; return json({ error: 'The film\'s status could not be read now. Try again.' }, 502); }) as typeof fetch;
    await expect(followFilmJob('site', job('running'), { fetchImpl: down, sleep: noSleep })).rejects.toThrow('could not be read now');
    expect(reads).toBe(FILM_POLL_FAILURES);
  });

  it('stops quietly when the page is left', async () => {
    const fetchImpl = vi.fn() as unknown as typeof fetch;
    expect(await followFilmJob('site', job('running'), { fetchImpl, sleep: noSleep, stopped: () => true })).toBeNull();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('lists the films still in progress, and none when they cannot be listed', async () => {
    const listed = (async () => json({ jobs: [job('running'), job('done'), job('failed'), job('queued')] })) as typeof fetch;
    expect((await filmsInProgress('site', listed)).map(one => one.state)).toEqual(['running', 'queued']);
    expect(await filmsInProgress('site', (async () => json({ error: 'no', code: 'film_admin_required' }, 403)) as typeof fetch)).toEqual([]);
  });

  it('reads the library records of what a job made, leaving out one that cannot be read', async () => {
    const fetchImpl = (async (input: string) => String(input).endsWith('/media/m1') ? json({ id: 'm1', filename: 'video-1920.mp4' }) : json({ error: 'Not found' }, 404)) as typeof fetch;
    const media = [{ media_id: 'm1', kind: 'video', format: 'mp4' }, { media_id: 'm2', kind: 'poster', format: 'jpeg' }];
    expect(await filmJobMedia('site', { media }, fetchImpl)).toEqual([{ id: 'm1', filename: 'video-1920.mp4' }]);
    expect(await filmJobMedia('site', {}, fetchImpl)).toEqual([]);
  });
});
