// What visitors see of a page or record, and what waits for a publication:
// decided from what was really written to the live site, and said the same in
// REST and in the portal.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { APIRoute } from 'astro';
import { MAIN_VERSION_ID, paths, type Page } from '@typeroll/shared';
import { withBackgroundTasks } from '../../lib/runtime/background-tasks';
import type { Visibility } from '../../lib/visibility';
import { files, list, liveText, MAIN, match, ORG, ordinary, publish, setup, SITE, storage, store } from '../helpers/live-site';

const look = async (id: string, ctx: { orgId: string; siteId: string; versionId: string } = MAIN) => (await (await import('../../lib/page-visibility')).readPageVisibility(ctx, id))!;
const write = async (id: string, update: Partial<Page>, versionId: string = MAIN_VERSION_ID) => (await import('../../lib/version-store')).vstore.writePage(ORG, SITE, versionId, id, { date_updated: new Date().toISOString(), ...update }, { actor: 'portal', actorId: 'u1' });
const titles = (places: Visibility['shown_in']) => places.map(place => place.title);

beforeEach(async () => { await setup(); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.useRealTimers(); });

describe('a record in a list that updates at once', () => {
  it('is visible once the file holds this version, and says where another list keeps the earlier one', async () => {
    await publish();
    expect(await look('home-game')).toMatchObject({ state: 'visible', live_on_save: true, waits_for_publication: [] });
    await write('home-game', { title: 'Home game moved' });
    expect(liveText()).toContain('Home game moved');
    const now = await look('home-game');
    expect(now).toMatchObject({ state: 'visible', settled: true, problem: null, earlier_version_visible: true });
    expect(titles(now.shown_in)).toEqual(['Fixtures']);
    expect(now.waits_for_publication.map(place => [place.kind, place.title])).toEqual([['page', 'Archive'], ['search', 'Search on the site and search engines']]);
    expect(Date.now() - Date.parse(now.visible_since!)).toBeLessThan(5000);
    expect(now.message).toBe(`Visible on the site since ${now.visible_since} in Fixtures. Archive keeps the earlier version until the site is published. Search on the site and search engines follow when the site is published.`);
    await publish('pub2');
    expect(await look('home-game')).toMatchObject({ state: 'visible', waits_for_publication: [], visible_since: now.visible_since });
  });

  it('goes from draft to visible to hidden without a publication', async () => {
    await publish();
    const { createPage } = await import('../../lib/page-create');
    const { page } = await createPage(MAIN, { title: 'Away game', content_type: 'matches', fields: { starts: '2099-06-01T18:00', team: 'first' } } as Partial<Page>, 'portal', 'u1');
    expect(await look(page.id)).toMatchObject({ state: 'draft', live_on_save: true, message: 'Draft. Visitors do not see it.' });
    await write(page.id, { status: 'published' });
    const shown = await look(page.id);
    expect(shown).toMatchObject({ state: 'visible', earlier_version_visible: false });
    expect(shown.message).toContain('Archive shows it when the site is published.');
    await write(page.id, { status: 'draft' });
    expect(liveText()).not.toContain('Away game');
    expect(await look(page.id)).toMatchObject({ state: 'draft', earlier_version_visible: false, settled: true });
  });

  it('says that the published list keeps a hidden record until the site is published', async () => {
    await publish();
    await write('home-game', { status: 'draft' });
    const hidden = await look('home-game');
    expect(hidden).toMatchObject({ state: 'leaving', settled: true, record: { status: 'draft' } });
    expect(hidden.message).toBe('Draft. Visitors still see it in Archive until the site is published.');
    await publish('pub2');
    expect(await look('home-game')).toMatchObject({ state: 'draft', waits_for_publication: [] });
  });

  it('never calls a failed write visible, says what to do, and is visible after another try', async () => {
    await publish();
    const before = await look('home-game');
    storage.down = true;
    await write('home-game', { title: 'Home game moved' });
    const failed = await look('home-game');
    expect(failed).toMatchObject({ state: 'failed', settled: true, visible_since: null, shown_in: [], earlier_version_visible: true });
    expect(failed.problem!.message).toContain('could not be written');
    expect(failed.problem!.what_to_do).toBe('Try again, or publish the site.');
    expect(failed.message).toContain('Saved, but not shown on the live site. Visitors see the earlier version.');
    expect(liveText()).not.toContain('Home game moved');

    const { retryPageVisibility } = await import('../../lib/page-visibility');
    expect(await retryPageVisibility(MAIN, 'home-game')).toMatchObject({ state: 'failed' });
    storage.down = false;
    expect(await retryPageVisibility(MAIN, 'home-game')).toMatchObject({ state: 'visible', problem: null });
    expect(Date.parse((await look('home-game')).visible_since!)).toBeGreaterThan(Date.parse(before.visible_since!));
  });

  it('answers another try with its own outcome, not with the failure before it', async () => {
    await publish();
    storage.down = true;
    await write('home-game', { title: 'Moved' });
    storage.down = false;
    const tasks: Array<() => Promise<unknown>> = [];
    const { retryPageVisibility } = await import('../../lib/page-visibility');
    const background = await import('../../lib/runtime/background-tasks');
    vi.spyOn(background, 'runMaintenance').mockImplementation(async work => { tasks.push(work); });
    expect(await retryPageVisibility(MAIN, 'home-game')).toMatchObject({ state: 'updating', settled: false });
    for (const work of tasks) await work();
    expect(await look('home-game')).toMatchObject({ state: 'visible', settled: true });
  });

  it('says that a hidden record is still there when it could not be taken away', async () => {
    await publish();
    storage.down = true;
    await write('home-game', { status: 'draft' });
    const stuck = await look('home-game');
    expect(stuck).toMatchObject({ state: 'leaving', settled: true, earlier_version_visible: true });
    expect(stuck.message).toContain('Draft, but visitors still see it.');
    expect(stuck.problem).not.toBeNull();
  });

  it('waits for the outcome while the files are written after the answer, and gives up in the end', async () => {
    await publish();
    const tasks: Array<Promise<unknown>> = [];
    let release = () => {};
    const gate = new Promise<void>(resolve => { release = resolve; });
    const { S3Client, PutObjectCommand } = await import('../../lib/net/s3');
    const real = vi.mocked(S3Client.prototype.send).getMockImplementation()!;
    vi.mocked(S3Client.prototype.send).mockImplementation((async (command: unknown) => { if (command instanceof PutObjectCommand) await gate; return (real as any)(command); }) as never);
    await withBackgroundTasks(task => { tasks.push(task); }, () => write('home-game', { title: 'Home game moved' }));
    const during = await look('home-game');
    expect(during).toMatchObject({ state: 'updating', settled: false, visible_since: null, shown_in: [] });
    expect(during.message).toBe('Saved. It is being shown on the live site now, which takes about a minute. Visitors see the earlier version until then.');
    release();
    await Promise.all(tasks);
    expect(await look('home-game')).toMatchObject({ state: 'visible', settled: true });

    // The work after the answer never ran: not "being shown" for ever.
    await withBackgroundTasks(() => {}, async () => {
      const lists = await import('../../lib/live-lists');
      vi.spyOn(lists, 'liveListRecordsChanged').mockResolvedValue();
      const s = await store();
      await s.updateDoc(paths.page(ORG, SITE, 'home-game'), { title: 'Lost', date_updated: new Date().toISOString() });
      expect(await look('home-game')).toMatchObject({ state: 'updating' });
      vi.setSystemTime(Date.now() + 3 * 60_000);
      expect(await look('home-game')).toMatchObject({ state: 'failed', problem: { message: 'The live site was not updated after the last save.' } });
    });
  });

  it('says when no list shows it: filtered out, past its date or beyond the limit', async () => {
    await setup({ pages: [ordinary('next', 'Next match', [list({ limit: 1, date_condition: 'upcoming', date_start_field: 'starts', sort_by: 'starts', sort_order: 'asc' })]), ordinary('first', 'First team', [list({ filter_field: 'team', filter_value: 'first' })]),
      match('a', 'A', { fields: { starts: '2099-01-01T18:00', team: 'second' } }), match('b', 'B', { fields: { starts: '2099-02-01T18:00', team: 'first' } })] });
    await publish();
    await write('a', { sort_order: 1 }); await write('b', { sort_order: 2 });
    expect(titles((await look('a')).shown_in)).toEqual(['Next match']);
    expect(titles((await look('b')).shown_in)).toEqual(['First team']);
    await write('b', { fields: { starts: '2001-02-01T18:00', team: 'second' } });
    const none = await look('b');
    expect(none).toMatchObject({ state: 'not_listed', visible_since: null, shown_in: [] });
    expect(none.message).toContain('No list on the site shows it now.');
  });

  it('keeps the moment when only the schedule or the dates of the save change', async () => {
    await publish();
    const first = (await look('home-game')).visible_since;
    await write('home-game', { unpublish_at: '2099-01-01T00:00:00.000Z' });
    const scheduled = await look('home-game');
    expect(scheduled).toMatchObject({ state: 'visible', visible_since: first, scheduled: { action: 'hide', at: '2099-01-01T00:00:00.000Z' } });
    expect(scheduled.message).toContain('It becomes a draft again 2099-01-01T00:00:00.000Z.');
  });

  it('is asked again once after an update, before anything is recorded about the files', async () => {
    await publish();
    await write('home-game', { title: 'Moved' });
    const s = await store(), path = `${paths.site(ORG, SITE)}/live_files/lists`;
    const { lists: _lists, places: _places, read_at: _read, id: _id, ...older } = (await s.getDoc<any>(path))!;
    await s.setDoc(path, older);
    expect(await look('home-game')).toMatchObject({ state: 'unknown', settled: false });
    expect(await look('home-game')).toMatchObject({ state: 'visible', settled: true });
  });
});

describe('everything that follows the publication', () => {
  it('waits, and says whether visitors see an earlier version', async () => {
    expect((await look('fixtures')).message).toBe('Saved. Waits until the site is published for the first time. Visitors do not see it until then.');
    await publish();
    expect(await look('fixtures')).toMatchObject({ state: 'visible', live_on_save: false, shown_in: [{ kind: 'own_page', id: 'fixtures', address: '/fixtures' }] });
    await write('fixtures', { title: 'All fixtures' });
    expect(await look('fixtures')).toMatchObject({ state: 'waiting', earlier_version_visible: true });
    expect((await look('fixtures')).message).toBe('Saved. Waits until the site is published. Visitors see the earlier version until then.');
    const s = await store();
    await s.setDoc(paths.page(ORG, SITE, 'news'), { ...ordinary('news', 'News'), date_updated: new Date().toISOString() });
    expect((await look('news')).message).toBe('Saved. Waits until the site is published. Visitors do not see it until then.');
    await write('fixtures', { status: 'draft' });
    expect((await look('fixtures')).message).toBe('Draft. Visitors still see its page until the site is published.');
  });

  it('counts a merge and a scheduled change as changes, although they keep the date of the page', async () => {
    await publish();
    await write('fixtures', { title: 'Merged', date_updated: '2026-12-01T00:00:00.000Z' });
    expect(await look('fixtures')).toMatchObject({ state: 'waiting' });
  });

  it('is what a site without a media host gets for its records too', async () => {
    await setup({ mediaHost: false });
    await publish();
    await write('home-game', { title: 'Moved' });
    const later = await look('home-game');
    expect(later).toMatchObject({ state: 'waiting', live_on_save: false });
    expect(files()).toEqual([]);
  });

  it('is what another version gets, which the live site does not show', async () => {
    await publish();
    const s = await store();
    await s.setDoc(paths.version(ORG, SITE, 'autumn'), { name: 'Autumn', kind: 'branch', base_version_id: 'main', created_at: '2026-12-01T00:00:00Z' });
    await write('home-game', { title: 'In a branch' }, 'autumn');
    const branch = await look('home-game', { ...MAIN, versionId: 'autumn' });
    expect(branch).toMatchObject({ state: 'waiting', live_on_save: false, site: { version: 'Autumn' } });
    expect(branch.message).toContain('The live site does not show the version “Autumn”.');
    expect(liveText()).not.toContain('In a branch');
  });
});

describe('REST', () => {
  const routes = {
    'pages/index': () => import('../../pages/api/v1/sites/[siteId]/pages/index'), 'pages/[pageId]': () => import('../../pages/api/v1/sites/[siteId]/pages/[pageId]'),
    'pages/[pageId]/visibility': () => import('../../pages/api/v1/sites/[siteId]/pages/[pageId]/visibility'), 'pages/batch-write': () => import('../../pages/api/v1/sites/[siteId]/pages/batch-write'),
    'pages/batch-read': () => import('../../pages/api/v1/sites/[siteId]/pages/batch-read'), 'bulk-replace': () => import('../../pages/api/v1/sites/[siteId]/bulk-replace'),
    'working-copy/[...target]': () => import('../../pages/api/v1/sites/[siteId]/working-copy/[...target]'),
  };
  const v1 = (path: keyof typeof routes) => routes[path]() as unknown as Promise<Record<'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', APIRoute>>;
  let token = '';
  beforeEach(async () => {
    await publish();
    token = (await (await import('../../lib/api-keys')).createApiKey({ orgId: ORG, siteId: SITE, name: 'test', createdBy: 'admin' })).token;
  });
  async function call(route: APIRoute, method: string, params: Record<string, string> = {}, body?: unknown) {
    const request = new Request(`http://localhost/api/v1/sites/${SITE}/x`, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const response = await route({ request, params: { siteId: SITE, ...params }, cookies: { get: () => undefined }, locals: {} } as never) as Response;
    return { status: response.status, body: await response.json() as any };
  }

  it('answers every write with what visitors see', async () => {
    const pages = await v1('pages/index'), one = await v1('pages/[pageId]');
    const created = await call(pages.POST, 'POST', {}, { title: 'Cup game', content_type: 'matches', status: 'published', fields: { starts: '2099-07-01T18:00', team: 'first' } });
    expect(created.status).toBe(201);
    expect(created.body.visibility).toMatchObject({ state: 'visible', live_on_save: true });
    const pageId = created.body.page.id as string;

    const staged = await call(one.PATCH, 'PATCH', { pageId }, { title: 'Cup final' });
    expect(staged.body).toMatchObject({ saved: false, visibility: { state: 'visible', unsaved_changes: true } });
    expect(staged.body.visibility.message).toContain('There are unsaved changes, which visitors do not see.');
    expect(staged.body.warnings[0].message).toContain('visibility');
    expect(liveText()).not.toContain('Cup final');

    const committed = await call((await v1('working-copy/[...target]')).POST, 'POST', { target: `page/${pageId}` }, {});
    expect(committed.body).toMatchObject({ committed: true, visibility: { state: 'visible', unsaved_changes: false } });
    expect(liveText()).toContain('Cup final');
    // A second save finds no draft and says that nothing was saved.
    const again = await call((await v1('working-copy/[...target]')).POST, 'POST', { target: `page/${pageId}` }, {});
    expect(again.body).toMatchObject({ ok: true, committed: false, warnings: [{ code: 'nothing_to_save' }] });

    const batch = await call((await v1('pages/batch-write')).POST, 'POST', {}, [{ page_id: pageId, patch: { status: 'draft' } }, { page_id: 'fixtures', patch: { title: 'All fixtures' }, save: true }]);
    expect(batch.body.results.map((row: any) => row.visibility.state)).toEqual(['draft', 'waiting']);

    const scheduled = await call(one.PATCH, 'PATCH', { pageId }, { publish_at: '2099-01-01T00:00:00.000Z' });
    expect(scheduled.body.visibility).toMatchObject({ state: 'scheduled', scheduled: { action: 'show', at: '2099-01-01T00:00:00.000Z' } });

    const bulk = await call((await v1('bulk-replace')).POST, 'POST', {}, { pattern: 'first', replacement: 'senior', content_type: 'matches', save: true });
    expect(bulk.body.visibility).toMatchObject({ total: 2, states: { visible: 1 } });
    expect(bulk.body.visibility.message).toContain('1 record is in lists that update at once');
    expect(bulk.body).not.toHaveProperty('saved_page_ids');

    const read = await call(one.GET, 'GET', { pageId: 'home-game' });
    expect(read.body.visibility).toMatchObject({ state: 'visible' });
    expect((await call((await v1('pages/batch-read')).POST, 'POST', {}, { page_ids: ['home-game', 'nope'] })).body.pages.map((row: any) => row.visibility?.state)).toEqual(['visible', undefined]);

    const gone = await call(one.DELETE, 'DELETE', { pageId: 'home-game' });
    expect(gone.body).toMatchObject({ ok: true, visibility: { state: 'leaving', record: { deleted: true } } });
    expect(gone.body.visibility.message).toContain('Deleted. Visitors still see it in Archive until the site is published.');
  });

  it('gives the outcome later and can try again', async () => {
    const one = await v1('pages/[pageId]'), again = await v1('pages/[pageId]/visibility');
    storage.down = true;
    const saved = await call(one.PATCH, 'PATCH', { pageId: 'home-game' }, { title: 'Moved', save: true });
    expect(saved).toMatchObject({ status: 200, body: { saved: true, visibility: { state: 'failed' } } });
    storage.down = false;
    expect((await call(again.GET, 'GET', { pageId: 'home-game' })).body).toMatchObject({ page_id: 'home-game', visibility: { state: 'failed' } });
    expect((await call(again.POST, 'POST', { pageId: 'home-game' })).body.visibility).toMatchObject({ state: 'visible' });
    expect((await call(again.GET, 'GET', { pageId: 'nope' })).status).toBe(404);
  });

  it('never fails a save because the answer could not be found out', async () => {
    const destinations = await import('../../lib/live-destinations');
    vi.spyOn(destinations, 'readDestinations').mockRejectedValue(new Error('store unavailable'));
    const saved = await call((await v1('pages/[pageId]')).PATCH, 'PATCH', { pageId: 'home-game' }, { title: 'Moved', save: true });
    expect(saved).toMatchObject({ status: 200, body: { saved: true, visibility: { state: 'unknown', message: 'Saved. What visitors see now could not be checked.' } } });
  });

  it('reads no page body for the answer of a save', async () => {
    const { visibilityAfterWrite } = await import('../../lib/page-visibility');
    const s = await store(), read = vi.spyOn(s, 'getDoc'), listed = vi.spyOn(s, 'listDocs');
    await visibilityAfterWrite(MAIN, { page: (await s.getDoc<Page>(paths.page(ORG, SITE, 'home-game')))! });
    expect(read.mock.calls.filter(([path]) => path.includes('/pages/'))).toHaveLength(1);
    expect(listed.mock.calls.filter(([path]) => path.endsWith('/pages'))).toEqual([]);
  });
});
