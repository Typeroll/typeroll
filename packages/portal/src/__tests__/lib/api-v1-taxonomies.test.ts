// Taxonomies API integration tests: site taxonomies, converting a choice
// field, linking fields of several content types, terms, redirects when a
// term's address changes or a term is deleted, and the guards on unlinking
// and deleting.

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { MAIN_VERSION_ID, paths } from '@typeroll/shared';
import type { APIRoute } from 'astro';
import type { Site, SiteVersion } from '@typeroll/shared';

const ORG = 'orgone';
const SITE = 'mysite';

async function setup(): Promise<{ token: string }> {
  makeTmpFixtures();
  await resetDatastore();
  const { getStore } = await import('../../lib/datastore');
  await getStore().setDoc(paths.site(ORG, SITE), {
    name: 'My Site', created_at: new Date().toISOString(),
  } satisfies Partial<Site>);
  await getStore().setDoc(paths.version(ORG, SITE, MAIN_VERSION_ID), {
    name: 'Main', kind: 'main', created_at: new Date().toISOString(), robots_blocked: false,
  } satisfies Partial<SiteVersion>);
  await getStore().setDoc(paths.settings(ORG, SITE), { render_version: 37 });
  const { createApiKey } = await import('../../lib/api-keys');
  const { token } = await createApiKey({
    orgId: ORG, siteId: SITE, name: 'test', createdBy: 'admin@example.com',
  });
  return { token };
}

interface CallInit {
  headers?: HeadersInit;
  body?: unknown;
}
async function callRoute(
  routeImport: Promise<Partial<Record<'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', APIRoute>>>,
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  url: string,
  params: Record<string, string>,
  init?: CallInit,
): Promise<Response> {
  const mod = await routeImport;
  const handler = mod[method];
  if (!handler) throw new Error(`No ${method} handler`);
  const body = init?.body != null && typeof init.body !== 'string'
    ? JSON.stringify(init.body)
    : (init?.body as string | undefined);
  const req = new Request(url, {
    method,
    headers: { 'content-type': 'application/json', ...(init?.headers ?? {}) },
    body,
  });
  return handler({ request: req, params, cookies: { get: () => undefined } as any, locals: {} as any } as any) as Promise<Response>;
}
function bearer(token: string): HeadersInit {
  return { authorization: `Bearer ${token}` };
}

const typeRoute = () => import('../../pages/api/v1/sites/[siteId]/content-types/index');
const detailRoute = () => import('../../pages/api/v1/sites/[siteId]/content-types/[name]');
const pagesRoute = () => import('../../pages/api/v1/sites/[siteId]/pages/index');
const pageRoute = () => import('../../pages/api/v1/sites/[siteId]/pages/[pageId]');
const listRoute = () => import('../../pages/api/v1/sites/[siteId]/taxonomies/index');
const taxonomyRoute = () => import('../../pages/api/v1/sites/[siteId]/taxonomies/[taxonomyId]/index');
const fieldRoute = () => import('../../pages/api/v1/sites/[siteId]/taxonomies/[taxonomyId]/fields/[contentType]/[field]');
const orderRoute = () => import('../../pages/api/v1/sites/[siteId]/taxonomies/[taxonomyId]/order');
const termsRoute = () => import('../../pages/api/v1/sites/[siteId]/taxonomies/[taxonomyId]/terms/index');
const termRoute = () => import('../../pages/api/v1/sites/[siteId]/taxonomies/[taxonomyId]/terms/[termId]');
const redirectsRoute = () => import('../../pages/api/v1/sites/[siteId]/redirects/index');
const menusRoute = () => import('../../pages/api/v1/sites/[siteId]/menus/index');
const root = 'http://local/api/v1/sites/mysite';
const base = `${root}/taxonomies/category`;
const params = { siteId: SITE, taxonomyId: 'category' };
const news = { name: 'news', label_singular: 'Article', label_plural: 'Articles', route_template: '/news/{slug}', fields: [
  { name: 'category', label: 'Category', type: 'select', options: ['Sport', 'Culture'], option_labels: ['Sports', 'Culture'] },
  { name: 'summary', label: 'Summary', type: 'text' },
] };

describe('taxonomies', () => {
  let token: string;
  const call = (route: Parameters<typeof callRoute>[0], method: Parameters<typeof callRoute>[1], url: string, routeParams: Record<string, string>, body?: unknown) =>
    callRoute(route, method, url, routeParams, { headers: bearer(token), ...(body !== undefined ? { body } : {}) });
  const page = async (title: string, content_type: string, fields: Record<string, unknown>, extra: Record<string, unknown> = {}) => {
    const response = await call(pagesRoute(), 'POST', `${root}/pages`, { siteId: SITE }, { title, content_type, status: 'published', fields, ...extra });
    expect(response.status, await response.clone().text()).toBe(201);
    return (await response.json()).page as { id: string };
  };
  const article = (title: string, category: string) => page(title, 'news', { category });
  const readPage = async (id: string) => (await (await call(pageRoute(), 'GET', `${root}/pages/${id}`, { siteId: SITE, pageId: id })).json()).page;
  const redirects = async () => ((await (await call(redirectsRoute(), 'GET', `${root}/redirects`, { siteId: SITE })).json()).redirects as Array<Record<string, unknown>>)
    .map(rule => [rule.from_path, rule.to_path, rule.auto_generated === true]).sort();
  const convert = (body: Record<string, unknown> = {}) => call(listRoute(), 'POST', `${root}/taxonomies`, { siteId: SITE }, { content_type: 'news', field: 'category', archive_path: '/news/{term}/', ...body });
  const configure = (body: Record<string, unknown>, id = 'category') => call(taxonomyRoute(), 'PATCH', `${root}/taxonomies/${id}`, { siteId: SITE, taxonomyId: id }, body);
  const link = (id: string, contentType: string, field: string, body?: Record<string, unknown>) =>
    call(fieldRoute(), 'PUT', `${root}/taxonomies/${id}/fields/${contentType}/${field}`, { siteId: SITE, taxonomyId: id, contentType, field }, body ?? {});
  const unlink = (id: string, contentType: string, field: string) =>
    call(fieldRoute(), 'DELETE', `${root}/taxonomies/${id}/fields/${contentType}/${field}`, { siteId: SITE, taxonomyId: id, contentType, field });
  const term = (id: string, termId: string, method: 'PATCH' | 'DELETE', body?: Record<string, unknown>) =>
    call(termRoute(), method, `${root}/taxonomies/${id}/terms/${termId}`, { siteId: SITE, taxonomyId: id, termId }, body);
  const type = async (name: string) => (await (await call(detailRoute(), 'GET', `${root}/content-types/${name}`, { siteId: SITE, name })).json()).content_type;
  beforeEach(async () => {
    ({ token } = await setup());
    expect((await call(typeRoute(), 'POST', `${root}/content-types`, { siteId: SITE }, news)).status).toBe(200);
  });

  it('converts a choice field explicitly, after a dry run, without changing any Page', async () => {
    const sport = await article('Match report', 'Sport');
    // A value from before the choice was removed: no term will match it.
    const old = await article('Old', 'Culture');
    const { getStore } = await import('../../lib/datastore');
    await getStore().updateDoc(paths.page(ORG, SITE, old.id), { fields: { category: 'Retired' } });
    const dry = await convert({ dry_run: true });
    expect(dry.status).toBe(200);
    const plan = await dry.json();
    expect(plan).toMatchObject({ dry_run: true, converted_from: { content_type: 'news', field: 'category' }, unmatched_values: [{ value: 'Retired', pages: 1 }] });
    expect(plan.taxonomy.terms.map((entry: Record<string, unknown>) => [entry.id, entry.label, entry.slug, entry.usage])).toEqual([['Sport', 'Sports', 'sports', 1], ['Culture', 'Culture', 'culture', 0]]);
    expect((await (await call(listRoute(), 'GET', `${root}/taxonomies`, { siteId: SITE })).json()).taxonomies).toEqual([]);

    const created = await convert();
    expect(created.status).toBe(201);
    expect((await created.json()).taxonomy).toMatchObject({ id: 'category', label: 'Category', archive_path: '/news/{term}/' });
    const listed = (await (await call(listRoute(), 'GET', `${root}/taxonomies?content_type=news`, { siteId: SITE })).json()).taxonomies;
    expect(listed).toMatchObject([{ id: 'category', archive_path: '/news/{term}/', fields: [{ content_type: 'news', field: 'category', multiple: false, content_type_label: 'Articles', field_label: 'Category' }] }]);
    expect((await readPage(sport.id)).fields.category).toBe('Sport');
    expect((await type('news')).fields[0]).toMatchObject({ taxonomy: 'category', options: ['Sport', 'Culture'], option_labels: ['Sports', 'Culture'] });
    // A linked field is not converted again; addresses must end with {term} and be the site's only one.
    expect((await convert()).status).toBe(409);
    for (const archive_path of ['/news/', 'news/{term}', '/news/{term}/feed/']) expect((await call(listRoute(), 'POST', `${root}/taxonomies`, { siteId: SITE }, { label: 'Other', archive_path })).status).toBe(400);
    const taken = await call(listRoute(), 'POST', `${root}/taxonomies`, { siteId: SITE }, { label: 'Other', archive_path: '/news/{term}' });
    expect(taken.status).toBe(409);
    expect((await taken.json()).code).toBe('archive_path_taken');
  });

  it('keeps the link through content type writes and refuses changes that bypass the taxonomy endpoints', async () => {
    await convert();
    const patch = (fields: unknown[]) => call(detailRoute(), 'PATCH', `${root}/content-types/news`, { siteId: SITE, name: 'news' }, { fields });
    // A write without the link (an older client) keeps it and mirrors the terms into the choices.
    const kept = await patch([{ name: 'category', label: 'Topic', type: 'select', options: ['x'] }, news.fields[1]]);
    expect(kept.status).toBe(200);
    expect((await kept.json()).content_type.fields[0]).toMatchObject({ label: 'Topic', options: ['Sport', 'Culture'], option_labels: ['Sports', 'Culture'], taxonomy: 'category' });
    const different = await patch([{ ...news.fields[0], taxonomy: 'other' }, news.fields[1]]);
    expect(different.status).toBe(409);
    expect((await different.json()).code).toBe('taxonomy_managed');
    expect((await patch([{ ...news.fields[0], taxonomy: 'category' }, news.fields[1]])).status).toBe(200);
    expect((await patch([{ name: 'category', label: 'Category', type: 'text' }, news.fields[1]])).status).toBe(409);
    expect((await patch([news.fields[1]])).status).toBe(409);
    // A new field cannot link itself either.
    const linked = await patch([news.fields[0], { name: 'more', label: 'More', type: 'select', options: ['a'], taxonomy: 'category' }]);
    expect((await linked.json()).code).toBe('taxonomy_managed');
    // Unlinked, the field is a plain choice field again, with the terms as choices.
    expect((await unlink('category', 'news', 'category')).status).toBe(200);
    const field = (await type('news')).fields[0];
    expect(field).toMatchObject({ options: ['Sport', 'Culture'], option_labels: ['Sports', 'Culture'] });
    expect(field.taxonomy).toBeUndefined();
    // The taxonomy stays until it is deleted.
    expect((await (await call(taxonomyRoute(), 'GET', base, params)).json()).taxonomy.fields).toEqual([]);
    expect((await call(taxonomyRoute(), 'DELETE', base, params)).status).toBe(200);
    expect((await call(taxonomyRoute(), 'GET', base, params)).status).toBe(404);
  });

  it('adds, renames and orders terms; a new address redirects the old one and articles follow', async () => {
    await convert();
    const sport = await article('Match report', 'Sport');
    const created = await call(termsRoute(), 'POST', `${base}/terms`, params, { label: 'Économie', intro: 'Money matters.' });
    expect(created.status).toBe(201);
    expect((await created.json()).term).toEqual({ id: 'economie', label: 'Économie', slug: 'economie', intro: 'Money matters.' });
    expect((await call(termsRoute(), 'POST', `${base}/terms`, params, { label: 'Sports' })).status).toBe(409);

    // A new name keeps the address: no redirect.
    const renamed = await term('category', 'Sport', 'PATCH', { label: 'Sport and games', heading: 'All about sport' });
    expect(renamed.status).toBe(200);
    expect(await renamed.json()).toMatchObject({ term: { id: 'Sport', label: 'Sport and games', slug: 'sports', heading: 'All about sport' }, redirects: [] });
    expect(await redirects()).toEqual([]);

    // A new address writes the redirects; the article keeps its value and follows.
    const moved = await term('category', 'Sport', 'PATCH', { slug: 'sport' });
    expect((await moved.json()).redirects).toEqual([
      { from_path: '/news/sports', to_path: '/news/sport', action: 'created' },
      { from_path: '/news/sports/page/*', to_path: '/news/sport/page/:splat', action: 'created' },
    ]);
    expect((await readPage(sport.id)).fields.category).toBe('Sport');

    // A second move updates the first rules instead of chaining them.
    await term('category', 'Sport', 'PATCH', { slug: 'games' });
    expect(await redirects()).toEqual([
      ['/news/sport', '/news/games', true], ['/news/sport/page/*', '/news/games/page/:splat', true],
      ['/news/sports', '/news/games', true], ['/news/sports/page/*', '/news/games/page/:splat', true],
    ]);
    // A term that takes an old address again removes the automatic redirect that would hide its page.
    await term('category', 'Culture', 'PATCH', { slug: 'sports' });
    expect((await redirects()).map(rule => rule[0])).toEqual(['/news/culture', '/news/culture/page/*', '/news/sport', '/news/sport/page/*']);

    // A new archive address moves every term; a dry run changes nothing.
    expect((await (await configure({ archive_path: '/topics/{term}/', dry_run: true })).json()).taxonomy.archive_path).toBe('/topics/{term}/');
    expect((await (await call(taxonomyRoute(), 'GET', base, params)).json()).taxonomy.archive_path).toBe('/news/{term}/');
    const readdressed = await configure({ archive_path: '/topics/{term}/', label: 'Topics' });
    expect((await readdressed.json()).redirects.filter((rule: Record<string, unknown>) => rule.action === 'created').map((rule: Record<string, unknown>) => rule.from_path))
      .toEqual(['/news/games', '/news/games/page/*', '/news/sports', '/news/sports/page/*', '/news/economie', '/news/economie/page/*']);
    expect((await redirects()).find(rule => rule[0] === '/news/sport')).toEqual(['/news/sport', '/topics/games', true]);
    expect((await configure({ id: 'x' })).status).toBe(400);

    const order = await call(orderRoute(), 'PUT', `${base}/order`, params, { term_ids: ['economie', 'Culture', 'Sport'] });
    expect((await order.json()).taxonomy.terms.map((entry: { id: string }) => entry.id)).toEqual(['economie', 'Culture', 'Sport']);
    expect((await call(orderRoute(), 'PUT', `${base}/order`, params, { term_ids: ['economie', 'Sport'] })).status).toBe(400);
    expect((await type('news')).fields[0].options).toEqual(['economie', 'Culture', 'Sport']);
  });

  it('keeps a term’s own blocks, checked and given ids as a Page’s blocks are', async () => {
    await convert();
    const heading = { type: 'core/heading', data: { text: 'All about {{category.label}}', level: 'h2' } };
    const created = await call(termsRoute(), 'POST', `${base}/terms`, params, { label: 'Weather', blocks_before: [heading], blocks_after: [] });
    expect(created.status).toBe(201);
    const made = (await created.json()).term;
    expect(made.blocks_before).toEqual([{ ...heading, id: expect.stringMatching(/^blk_/) }]);
    expect(made).not.toHaveProperty('blocks_after');

    // read_taxonomy returns them; the list leaves them out.
    const read = await (await call(taxonomyRoute(), 'GET', base, params)).json();
    expect(read.taxonomy.terms.find((entry: { id: string }) => entry.id === 'weather').blocks_before).toEqual(made.blocks_before);
    const listed = await (await call(listRoute(), 'GET', `${root}/taxonomies`, { siteId: SITE })).json();
    expect(listed.taxonomies[0].terms.find((entry: { id: string }) => entry.id === 'weather')).not.toHaveProperty('blocks_before');

    // An update replaces a list; null clears it; the texts stay.
    const after = [{ id: 'weather-end', type: 'core/prose', data: { html: '<p>See <a href="/news/">all news</a>.</p>' } }];
    const updated = await term('category', 'weather', 'PATCH', { blocks_before: null, blocks_after: after, intro: 'Forecasts.' });
    expect(updated.status).toBe(200);
    expect((await updated.json()).term).toEqual({ id: 'weather', label: 'Weather', slug: 'weather', intro: 'Forecasts.', blocks_after: after });

    // Refused like a Page's blocks: no tree, a select value outside its options, an unknown property.
    const refuse = (body: Record<string, unknown>) => term('category', 'weather', 'PATCH', body);
    const notTree = await refuse({ blocks_before: [{ data: {} }] });
    expect(notTree.status).toBe(400);
    expect(await notTree.json()).toMatchObject({ code: 'invalid_blocks', error: 'blocks_before[0].type must be a non-empty string.' });
    const badSelect = await refuse({ blocks_before: [{ type: 'core/heading', data: { text: 'X', level: 2 } }] });
    expect(badSelect.status).toBe(400);
    expect(await badSelect.json()).toMatchObject({ code: 'invalid_field_value', details: { invalid_fields: [expect.objectContaining({ field: 'level' })] } });
    expect((await refuse({ blocks: [] })).status).toBe(400);
    const stored = (await (await call(taxonomyRoute(), 'GET', base, params)).json()).taxonomy.terms.find((entry: { id: string }) => entry.id === 'weather');
    expect(stored.blocks_after).toEqual(after);
    expect(stored).not.toHaveProperty('blocks_before');
  });

  it('keeps a redirect someone wrote for the old address', async () => {
    await convert();
    expect((await call(redirectsRoute(), 'POST', `${root}/redirects`, { siteId: SITE }, { from_path: '/news/culture', to_path: '/arts', status_code: 301 })).status).toBeLessThan(300);
    const moved = await term('category', 'Culture', 'PATCH', { slug: 'arts' });
    expect((await moved.json()).redirects[0]).toMatchObject({ from_path: '/news/culture', to_path: '/arts', action: 'kept' });
    expect((await redirects()).filter(rule => rule[0] === '/news/culture')).toEqual([['/news/culture', '/arts', false]]);
  });

  it('deletes an unused term and refuses a used one, naming the Pages', async () => {
    await convert();
    const sport = await article('Match report', 'Sport');
    const unused = await term('category', 'Culture', 'DELETE');
    expect(unused.status).toBe(200);
    expect((await unused.json()).taxonomy.terms.map((entry: { id: string }) => entry.id)).toEqual(['Sport']);
    const used = await term('category', 'Sport', 'DELETE');
    expect(used.status).toBe(409);
    expect(await used.json()).toMatchObject({ code: 'term_in_use', error: 'The category "Sports" is used by 1 Page. Give it another category first, then delete it.',
      details: { total: 1, pages: [{ page_id: sport.id, title: 'Match report' }] } });
    expect((await term('category', 'missing', 'DELETE')).status).toBe(404);
    // The deleted term is no choice any more: Pages cannot get it.
    expect((await call(pagesRoute(), 'POST', `${root}/pages`, { siteId: SITE }, { title: 'X', content_type: 'news', fields: { category: 'Culture' } })).status).toBe(400);
  });

  describe('shared by several content types', () => {
    const events = { name: 'events', label_singular: 'Event', label_plural: 'Events', route_template: '/events/{slug}', fields: [
      { name: 'topic', label: 'Topic', type: 'select', options: ['sports', 'Kultur', 'Gardening'], option_labels: ['Sports', 'Culture', 'Gardening'] },
    ] };
    const guides = { name: 'guides', label_singular: 'Guide', label_plural: 'Guides', route_template: '/guides/{slug}', fields: [
      { name: 'subjects', label: 'Subjects', type: 'multiselect', options: ['Sport', 'culture'] },
    ] };
    beforeEach(async () => {
      for (const definition of [events, guides]) expect((await call(typeRoute(), 'POST', `${root}/content-types`, { siteId: SITE }, definition)).status).toBe(200);
      await convert();
    });

    it('links further fields after a dry run, matching values by id, label or slug and rewriting Pages', async () => {
      const match = await page('Match', 'events', { topic: 'sports' });
      const fair = await page('Fair', 'events', { topic: 'Gardening' });
      const guide = await page('Guide', 'guides', { subjects: ['Sport', 'culture'] });
      const dry = await link('category', 'events', 'topic', { dry_run: true });
      expect(dry.status).toBe(200);
      const plan = await dry.json();
      expect(plan).toMatchObject({ dry_run: true, rewritten_pages: 1, unmatched_values: [{ value: 'Gardening', pages: 1 }], added_terms: [] });
      expect(plan.matches.map((entry: Record<string, unknown>) => [entry.value, entry.term_id, entry.by])).toEqual([['sports', 'Sport', 'label'], ['Kultur', 'Culture', 'label']]);
      expect((await readPage(match.id)).fields.topic).toBe('sports');
      expect((await type('events')).fields[0].taxonomy).toBeUndefined();

      const linked = await link('category', 'events', 'topic', { add_missing_terms: true });
      expect(linked.status).toBe(200);
      const result = await linked.json();
      expect(result).toMatchObject({ dry_run: false, rewritten_pages: 1, unmatched_values: [], added_terms: [{ id: 'Gardening', label: 'Gardening', slug: 'gardening' }] });
      expect((await readPage(match.id)).fields.topic).toBe('Sport');
      expect((await readPage(fair.id)).fields.topic).toBe('Gardening');
      expect((await type('events')).fields[0]).toMatchObject({ taxonomy: 'category', options: ['Sport', 'Culture', 'Gardening'] });
      // Every linked field mirrors the terms, including ones added through another type.
      expect((await type('news')).fields[0].options).toEqual(['Sport', 'Culture', 'Gardening']);

      // Matched by id (Sport) and by name in any case (culture), in a multiselect.
      const tags = await (await link('category', 'guides', 'subjects')).json();
      expect(tags.matches.map((entry: Record<string, unknown>) => [entry.value, entry.term_id, entry.by])).toEqual([['Sport', 'Sport', 'id'], ['culture', 'Culture', 'label']]);
      expect((await readPage(guide.id)).fields.subjects).toEqual(['Sport', 'Culture']);
      const read = (await (await call(taxonomyRoute(), 'GET', base, params)).json()).taxonomy;
      expect(read.fields).toEqual([
        { content_type: 'events', field: 'topic', multiple: false, content_type_label: 'Events', field_label: 'Topic' },
        { content_type: 'guides', field: 'subjects', multiple: true, content_type_label: 'Guides', field_label: 'Subjects' },
        { content_type: 'news', field: 'category', multiple: false, content_type_label: 'Articles', field_label: 'Category' },
      ]);
      expect(read.terms.map((entry: Record<string, unknown>) => [entry.id, entry.usage])).toEqual([['Sport', 2], ['Culture', 1], ['Gardening', 1]]);
      // One field per content type per taxonomy, and only choice fields.
      expect((await link('category', 'events', 'topic')).status).toBe(409);
      expect((await link('category', 'news', 'summary')).status).toBe(400);
      expect((await link('missing', 'events', 'topic')).status).toBe(404);
    });

    it('counts a Page with two rewritten values once in the dry run', async () => {
      const clips = { name: 'clips', label_singular: 'Clip', label_plural: 'Clips', route_template: '/clips/{slug}', fields: [
        { name: 'tags', label: 'Tags', type: 'multiselect', options: ['sports', 'Kultur'], option_labels: ['Sport', 'Culture'] },
      ] };
      expect((await call(typeRoute(), 'POST', `${root}/content-types`, { siteId: SITE }, clips)).status).toBe(200);
      const clip = await page('Clip', 'clips', { tags: ['sports', 'Kultur'] });
      const plan = await (await link('category', 'clips', 'tags', { dry_run: true })).json();
      expect(plan.matches.map((entry: Record<string, unknown>) => [entry.value, entry.by, entry.pages])).toEqual([['sports', 'label', 1], ['Kultur', 'label', 1]]);
      expect(plan.rewritten_pages).toBe(1);
      expect((await (await link('category', 'clips', 'tags')).json()).rewritten_pages).toBe(1);
      expect((await readPage(clip.id)).fields.tags).toEqual(['Sport', 'Culture']);
    });

    it('counts term usage across every linked type, working copies included', async () => {
      await link('category', 'events', 'topic');
      const event = await page('Match', 'events', { topic: 'Culture' });
      expect((await term('category', 'Culture', 'DELETE')).status).toBe(409);
      // Moved away in the saved Page, but still in its unsaved working copy.
      const { getStore } = await import('../../lib/datastore');
      await getStore().updateDoc(paths.page(ORG, SITE, event.id), { fields: { topic: 'Sport' } });
      await getStore().setDoc(paths.workingCopy(ORG, SITE, `page--${event.id}`), { kind: 'page', target_id: event.id, fields: { fields: { topic: 'Culture' } }, updated_at: new Date().toISOString() });
      const refused = await term('category', 'Culture', 'DELETE');
      expect(refused.status).toBe(409);
      expect((await refused.json()).details.pages).toEqual([expect.objectContaining({ page_id: event.id, content_type: 'events', working_copy: true })]);
      await getStore().deleteDoc(paths.workingCopy(ORG, SITE, `page--${event.id}`));
      expect((await term('category', 'Culture', 'DELETE')).status).toBe(200);
    });

    it('redirects a deleted term’s archive to the list Page that made it, and guards unlinking and deleting', async () => {
      await link('category', 'events', 'topic');
      await page('All topics', 'page', {}, { slug: 'all', content_mode: 'blocks', blocks: [{ id: 'list', type: 'core/page_list',
        data: { content_type: 'news', content_types: ['events'], category_field: 'category', paginate: 10 } }] });
      const deleted = await term('category', 'Culture', 'DELETE');
      expect(deleted.status).toBe(200);
      expect((await deleted.json()).redirects).toEqual([
        { from_path: '/news/culture', to_path: '/all', action: 'created' },
        { from_path: '/news/culture/page/*', to_path: '/all', action: 'created' },
      ]);
      // The list makes the archive pages through news.category; events.topic can go.
      const refused = await unlink('category', 'news', 'category');
      expect(refused.status).toBe(409);
      expect((await refused.json()).code).toBe('taxonomy_archive_host');
      expect((await unlink('category', 'events', 'topic')).status).toBe(200);
      // A linked taxonomy, or one a menu lists, cannot be deleted.
      const linked = await call(taxonomyRoute(), 'DELETE', base, params);
      expect(linked.status).toBe(409);
      expect(await linked.json()).toMatchObject({ code: 'taxonomy_linked', details: { fields: [{ content_type: 'news', field: 'category' }] } });
      const other = await call(listRoute(), 'POST', `${root}/taxonomies`, { siteId: SITE }, { label: 'Regions' });
      expect((await other.json()).taxonomy).toMatchObject({ id: 'regions', archive_path: '/regions/{term}/', terms: [] });
      expect((await call(menusRoute(), 'POST', `${root}/menus`, { siteId: SITE }, { id: 'main', name: 'Main', items: [{ id: 'r', type: 'terms', taxonomy: 'regions' }] })).status).toBeLessThan(300);
      const inMenu = await call(taxonomyRoute(), 'DELETE', `${root}/taxonomies/regions`, { siteId: SITE, taxonomyId: 'regions' });
      expect(inMenu.status).toBe(409);
      expect((await inMenu.json()).code).toBe('taxonomy_in_menu');
    });
  });
});

describe('termInUseMessage', () => {
  it('words the refusal by the kind of the linked fields', async () => {
    const { termInUseMessage } = await import('../../lib/taxonomy-service');
    expect(termInUseMessage('Sport', 2, [{ multiple: true }, { multiple: true }])).toBe('The tag "Sport" is used by 2 Pages. Remove the tag from them first, then delete it.');
    expect(termInUseMessage('Sport', 1, [{ multiple: false }])).toBe('The category "Sport" is used by 1 Page. Give it another category first, then delete it.');
    expect(termInUseMessage('Sport', 3, [{ multiple: false }, { multiple: true }])).toBe('"Sport" is used by 3 Pages. Remove the term from them or give them another term first, then delete it.');
  });
});
