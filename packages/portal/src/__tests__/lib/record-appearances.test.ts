// Where a record without a page of its own is shown: the same answer over the
// v1 API and the portal's own route, from saved documents, with bounded reads.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { APIRoute } from 'astro';
import { buildCoreBlockRegistry, createPageSource, MAIN_VERSION_ID, paths, renderBlocks, type Block, type Page } from '@typeroll/shared';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import type { RecordAppearances } from '../../lib/record-appearances';

const ORG = 'club', SITE = 'site', BRANCH = 'draft';
let token = '';
type Store = ReturnType<typeof import('../../lib/datastore')['getStore']>;
let store: Store;

const list = (data: Record<string, unknown>, id = 'list'): Block => ({ id, type: 'core/page_list', data: { content_type: 'matches', ...data } });
const page = (id: string, extra: Partial<Page> = {}, version: string = MAIN_VERSION_ID) => store.setDoc(paths.page(ORG, SITE, id, version), {
  title: id, slug: id, status: 'published', content_mode: 'blocks', content_type: 'page', date_updated: '2026-12-01T00:00:00Z', ...extra,
});
const type = (id: string, extra: Record<string, unknown> = {}) => store.setDoc(paths.contentType(ORG, SITE, id), {
  name: id, label_singular: id, label_plural: id, route_template: '', fields: [], created_at: '2026-12-01T00:00:00Z', ...extra,
});

beforeEach(async () => {
  makeTmpFixtures();
  await resetDatastore();
  store = (await import('../../lib/datastore')).getStore();
  await store.setDoc(paths.site(ORG, SITE), { name: 'Club', created_at: '2026-12-01T00:00:00Z' });
  await store.setDoc(paths.version(ORG, SITE, MAIN_VERSION_ID), { name: 'Main', kind: 'main', created_at: '2026-12-01T00:00:00Z' });
  await store.setDoc(paths.version(ORG, SITE, BRANCH), { name: 'Draft', kind: 'branch', base_version_id: MAIN_VERSION_ID, created_at: '2026-12-01T00:00:00Z' });
  await store.setDoc(paths.settings(ORG, SITE, MAIN_VERSION_ID), { render_version: 40, language: 'en', time_zone: 'Europe/Stockholm' });
  await type('matches', { label_singular: 'Match', fields: [
    { name: 'team', label: 'Team', type: 'text' }, { name: 'date', label: 'Date', type: 'date' }, { name: 'arena', label: 'Arena', type: 'page_ref', ref_content_type: 'arenas' },
  ] });
  await page('home-game', { content_type: 'matches', title: 'Home game', fields: { team: 'first', date: '2030-05-01', arena: 'main-arena' }, sort_order: 5 });
  token = (await (await import('../../lib/api-keys')).createApiKey({ orgId: ORG, siteId: SITE, name: 'test', createdBy: 'admin' })).token;
});

async function api(pageId = 'home-game', version?: string): Promise<{ status: number; body: any }> {
  const { GET } = await import('../../pages/api/v1/sites/[siteId]/pages/[pageId]/appearances') as { GET: APIRoute };
  const request = new Request(`http://localhost/api/v1/sites/${SITE}/pages/${pageId}/appearances${version ? `?version=${version}` : ''}`, { headers: { authorization: `Bearer ${token}` } });
  const response = await GET({ request, params: { siteId: SITE, pageId }, cookies: { get: () => undefined }, locals: {} } as never) as Response;
  return { status: response.status, body: await response.json() };
}
const answer = async (version?: string) => (await api('home-game', version)).body as RecordAppearances;
const states = (result: RecordAppearances) => result.places.map(place => [place.kind, place.id, place.via, place.state]);

describe('where a record without its own page is shown', () => {
  it('says so honestly when no list shows it', async () => {
    await page('about', { blocks: [list({ content_type: 'news' })] });
    const result = await answer();
    expect(result).toMatchObject({ page_id: 'home-game', status: 'published', places: [], places_total: 0, referenced_by: [], complete: true, pages_checked: 1, pages_total: 1 });
  });

  it('counts the 12 items a list shows when no limit is set', async () => {
    await page('fixtures', { title: 'Fixtures', blocks: [list({ sort_by: 'sort_order', sort_order: 'asc' })] });
    for (let index = 0; index < 12; index++) await page(`earlier-${index}`, { content_type: 'matches', sort_order: index / 10 });
    expect(states(await answer())).toEqual([['page', 'fixtures', 'list', 'outside_limit']]);
  });

  it('finds lists on pages, in columns, in global blocks and in custom block types', async () => {
    await page('fixtures', { title: 'Fixtures', blocks: [{ id: 'c', type: 'core/columns', data: {}, slots: [[list({})], []] }] });
    await store.setDoc(paths.partial(ORG, SITE, 'next', MAIN_VERSION_ID), { name: 'Next', kind: 'free', status: 'published', content_mode: 'blocks', blocks: [list({})] });
    await page('global', { blocks: [{ id: 'g', type: 'core/global_block', data: { global_block_id: 'next' } }] });
    await store.setDoc(paths.blockType(ORG, SITE, 'team-list', MAIN_VERSION_ID), { name: 'team', label: 'Team', category: 'content', origin: 'site', schema: [{ name: 'team', type: 'text', label: 'Team' }], composition: [list({ filter_field: 'team', filter_value: '{{props.team}}' })] });
    await page('first-team', { blocks: [{ id: 't', type: 'team-list', data: { team: 'first' } }] });
    await page('second-team', { blocks: [{ id: 't', type: 'team-list', data: { team: 'second' } }] });
    const result = await answer();
    expect(states(result).map(([, id]) => id).sort()).toEqual(['first-team', 'fixtures', 'global']);
    expect(result.places.find(place => place.id === 'fixtures')).toMatchObject({
      kind: 'page', title: 'Fixtures', state: 'shown', pages_total: 1,
      pages: [{ page_id: 'fixtures', address: '/fixtures', editor_path: '/app/sites/site/pages/fixtures', preview_path: '/api/sites/site/preview/browse/fixtures' }],
    });
  });

  it('tells a list that leaves the record out from one that shows it', async () => {
    await page('earlier', { content_type: 'matches', sort_order: 1, fields: { team: 'first', date: '2020-05-01' } });
    await page('limited', { blocks: [list({ sort_by: 'sort_order', sort_order: 'asc', limit: 1 })] });
    await page('roomy', { blocks: [list({ sort_by: 'sort_order', sort_order: 'asc', limit: 2 })] });
    await page('past', { blocks: [list({ date_condition: 'past', date_start_field: 'date' })] });
    await page('upcoming', { blocks: [list({ date_condition: 'upcoming', date_start_field: 'date', limit: 1 })] });
    await page('logos', { blocks: [{ id: 'l', type: 'core/logo_cloud', data: { source_type: 'pages', content_type: 'matches' } }] });
    await page('other-team', { blocks: [list({ filter_field: 'team', filter_value: 'second' })] });
    expect(Object.fromEntries(states(await answer()).map(([, id, , state]) => [id, state]))).toEqual({
      limited: 'outside_limit', roomy: 'shown', past: 'other_dates', upcoming: 'shown', logos: 'missing_image',
    });
    // The renderer agrees: it writes the record's title only where the answer says it is shown.
    const { vstore } = await import('../../lib/version-store');
    const pages = await vstore.pages(ORG, SITE, MAIN_VERSION_ID);
    const pageSource = createPageSource(await vstore.contentTypes(ORG, SITE, MAIN_VERSION_ID), pages);
    const rendered = pages.filter(item => ['limited', 'roomy', 'upcoming', 'logos', 'other-team'].includes(item.id) && renderBlocks(item.blocks ?? [], { registry: buildCoreBlockRegistry(), renderVersion: 40, pageSource, context: { page: { id: item.id } } } as never).includes('Home game'));
    expect(rendered.map(item => item.id).sort()).toEqual(['roomy', 'upcoming']);
  });

  it('counts the pages of a template, header and footer instead of listing them all', async () => {
    await type('articles', { route_template: '/articles/{slug}', template: 'article' });
    await store.setDoc(paths.pageTemplate(ORG, SITE, 'article', MAIN_VERSION_ID), { name: 'article', label: 'Article', status: 'published', blocks: [list({})] });
    await store.setDoc(paths.partial(ORG, SITE, 'header', MAIN_VERSION_ID), { name: 'Header', kind: 'header', status: 'published', content_mode: 'blocks', blocks: [list({ limit: 1 })] });
    for (let i = 0; i < 5; i++) await page(`article-${i}`, { content_type: 'articles' });
    await page('draft-article', { content_type: 'articles', status: 'draft' });
    const result = await answer();
    const template = result.places.find(place => place.kind === 'template')!;
    expect(template).toMatchObject({ id: 'article', title: 'Article', state: 'shown', pages_total: 5 });
    expect(template.pages).toHaveLength(3);
    expect(result.places.find(place => place.kind === 'header')).toMatchObject({ pages_total: 5, state: 'shown' });
  });

  it('follows references in both directions', async () => {
    await type('arenas', { label_singular: 'Arena', route_template: '/arenas/{slug}', template: 'arena' });
    await store.setDoc(paths.pageTemplate(ORG, SITE, 'arena', MAIN_VERSION_ID), { name: 'arena', label: 'Arena', status: 'published', blocks: [{ id: 'b', type: 'core/repeater', data: { source_type: 'backlinks', content_type: 'matches', item_block: 'core/post_card' } }] });
    await page('main-arena', { content_type: 'arenas', title: 'Main arena' });
    await page('other-arena', { content_type: 'arenas' });
    await type('reports', { label_singular: 'Report', route_template: '/reports/{slug}', fields: [{ name: 'match', label: 'Match played', type: 'page_ref', ref_content_type: 'matches' }] });
    await page('report', { content_type: 'reports', title: 'Report', fields: { match: 'home-game' }, blocks: [{ id: 'r', type: 'core/repeater', data: { source_type: 'related', field: 'match', content_type: 'matches', item_block: 'core/post_card' } }] });
    const result = await answer();
    expect(states(result)).toEqual(expect.arrayContaining([['template', 'arena', 'backlinks', 'shown'], ['page', 'report', 'related', 'shown']]));
    expect(result.places.find(place => place.id === 'arena')).toMatchObject({ pages_total: 1, pages: [{ page_id: 'main-arena' }] });
    expect(result.referenced_by).toEqual([expect.objectContaining({ page_id: 'report', field: 'match', field_label: 'Match played', content_type_label: 'Report', address: '/reports/report' })]);
  });

  it('answers a draft record as it will be, and names draft pages', async () => {
    await page('home-game', { content_type: 'matches', status: 'draft', fields: { team: 'first' } });
    await page('fixtures', { status: 'draft', blocks: [list({})] });
    const result = await answer();
    expect(result.status).toBe('draft');
    expect(result.places).toEqual([expect.objectContaining({ id: 'fixtures', pages: [expect.objectContaining({ status: 'draft' })] })]);
  });

  it('reads the asked version, with pages changed or removed there', async () => {
    await page('fixtures', { blocks: [list({})] });
    await page('season', { blocks: [list({})] });
    await page('fixtures', { blocks: [] }, BRANCH);
    const { vstore } = await import('../../lib/version-store');
    expect((await answer(BRANCH)).places.map(place => place.id)).toEqual(['season']);
    await vstore.deletePage(ORG, SITE, BRANCH, 'season');
    expect((await answer(BRANCH)).places).toEqual([]);
    expect(await vstore.pagesById(ORG, SITE, BRANCH, ['season', 'fixtures', 'missing'])).toEqual([expect.objectContaining({ id: 'fixtures', blocks: [] })]);
    expect((await answer()).places.map(place => place.id).sort()).toEqual(['fixtures', 'season']);
  });

  it('reads a bounded number of page bodies, ordinary pages first, and says when pages were left out', async () => {
    const { MAX_PAGE_BODIES } = await import('../../lib/record-appearances');
    const { vstore } = await import('../../lib/version-store');
    await type('articles', { route_template: '/articles/{slug}' });
    for (let i = 0; i < MAX_PAGE_BODIES + 20; i++) await page(`article-${i}`, { content_type: 'articles', date_updated: '2026-12-20T00:00:00Z' });
    await page('fixtures', { date_updated: '2020-01-01T00:00:00Z', blocks: [list({})] });
    const whole = vi.spyOn(vstore, 'pages'), bodies = vi.spyOn(vstore, 'pagesById');
    const result = await answer();
    expect(result).toMatchObject({ complete: false, pages_checked: MAX_PAGE_BODIES, pages_total: MAX_PAGE_BODIES + 21 });
    expect(result.places.map(place => place.id)).toEqual(['fixtures']);
    expect(whole).not.toHaveBeenCalled();
    expect(bodies.mock.calls.flatMap(call => call[3])).toHaveLength(MAX_PAGE_BODIES);
  }, 30_000);

  it('refuses a record that has its own page, and a missing one', async () => {
    await page('about');
    expect(await api('about')).toMatchObject({ status: 409, body: { code: 'record_has_own_page', error: expect.stringContaining('/about') } });
    expect((await api('nothing')).status).toBe(404);
  });
});
