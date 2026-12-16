// Taxonomies API integration tests: converting a choice field, terms,
// redirects when a term's address changes, deleting used and unused terms.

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
const listRoute = () => import('../../pages/api/v1/sites/[siteId]/taxonomies');
const taxonomyRoute = () => import('../../pages/api/v1/sites/[siteId]/content-types/[name]/taxonomies/[field]/index');
const orderRoute = () => import('../../pages/api/v1/sites/[siteId]/content-types/[name]/taxonomies/[field]/order');
const termsRoute = () => import('../../pages/api/v1/sites/[siteId]/content-types/[name]/taxonomies/[field]/terms/index');
const termRoute = () => import('../../pages/api/v1/sites/[siteId]/content-types/[name]/taxonomies/[field]/terms/[termId]');
const redirectsRoute = () => import('../../pages/api/v1/sites/[siteId]/redirects/index');
const root = 'http://local/api/v1/sites/mysite';
const base = `${root}/content-types/news/taxonomies/category`;
const params = { siteId: SITE, name: 'news', field: 'category' };
const news = { name: 'news', label_singular: 'Article', label_plural: 'Articles', route_template: '/news/{slug}', fields: [
  { name: 'category', label: 'Category', type: 'select', options: ['Sport', 'Culture'], option_labels: ['Sports', 'Culture'] },
  { name: 'summary', label: 'Summary', type: 'text' },
] };

describe('taxonomies', () => {
  let token: string;
  const call = (route: Parameters<typeof callRoute>[0], method: Parameters<typeof callRoute>[1], url: string, routeParams: Record<string, string>, body?: unknown) =>
    callRoute(route, method, url, routeParams, { headers: bearer(token), ...(body !== undefined ? { body } : {}) });
  const article = async (title: string, category: string) => {
    const response = await call(pagesRoute(), 'POST', `${root}/pages`, { siteId: SITE }, { title, content_type: 'news', status: 'published', fields: { category } });
    expect(response.status).toBe(201);
    return (await response.json()).page as { id: string };
  };
  const redirects = async () => ((await (await call(redirectsRoute(), 'GET', `${root}/redirects`, { siteId: SITE })).json()).redirects as Array<Record<string, unknown>>)
    .map(rule => [rule.from_path, rule.to_path, rule.auto_generated === true]).sort();
  const convert = (body: Record<string, unknown> = {}) => call(taxonomyRoute(), 'PUT', base, params, { archive_path: '/news/{term}/', ...body });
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
    expect(plan).toMatchObject({ converted: true, dry_run: true, unmatched_values: [{ value: 'Retired', pages: 1 }] });
    expect(plan.taxonomy.terms.map((term: Record<string, unknown>) => [term.id, term.label, term.slug, term.usage])).toEqual([['Sport', 'Sports', 'sports', 1], ['Culture', 'Culture', 'culture', 0]]);
    expect((await (await call(listRoute(), 'GET', `${root}/taxonomies`, { siteId: SITE })).json()).taxonomies).toEqual([]);

    expect((await convert()).status).toBe(200);
    const listed = (await (await call(listRoute(), 'GET', `${root}/taxonomies?content_type=news`, { siteId: SITE })).json()).taxonomies;
    expect(listed).toMatchObject([{ content_type: 'news', field: 'category', multiple: false, archive_path: '/news/{term}/' }]);
    const page = (await (await call(pageRoute(), 'GET', `${root}/pages/${sport.id}`, { siteId: SITE, pageId: sport.id })).json()).page;
    expect(page.fields.category).toBe('Sport');
    // Converting twice is not a conversion: the second call only sets the address.
    expect((await (await convert()).json()).converted).toBe(false);
    for (const archive_path of ['/news/', 'news/{term}', '/news/{term}/feed/']) expect((await convert({ archive_path })).status).toBe(400);
  });

  it('keeps the taxonomy through content type writes and refuses changes that bypass the term endpoints', async () => {
    await convert();
    const patch = (fields: unknown[]) => call(detailRoute(), 'PATCH', `${root}/content-types/news`, { siteId: SITE, name: 'news' }, { fields });
    // A write without the taxonomy (an older client) keeps it and mirrors the terms into the choices.
    const kept = await patch([{ name: 'category', label: 'Topic', type: 'select', options: ['x'] }, news.fields[1]]);
    expect(kept.status).toBe(200);
    expect((await kept.json()).content_type.fields[0]).toMatchObject({ label: 'Topic', options: ['Sport', 'Culture'], option_labels: ['Sports', 'Culture'], taxonomy: { archive_path: '/news/{term}/' } });
    const different = await patch([{ ...news.fields[0], taxonomy: { archive_path: '/x/{term}/', terms: [] } }, news.fields[1]]);
    expect(different.status).toBe(409);
    expect((await different.json()).code).toBe('taxonomy_managed');
    expect((await patch([{ name: 'category', label: 'Category', type: 'text' }, news.fields[1]])).status).toBe(409);
    expect((await patch([news.fields[1]])).status).toBe(409);
    // Back to plain choices: then the field is the type's own again.
    expect((await call(taxonomyRoute(), 'DELETE', base, params)).status).toBe(200);
    const plain = await call(detailRoute(), 'GET', `${root}/content-types/news`, { siteId: SITE, name: 'news' });
    const field = (await plain.json()).content_type.fields[0];
    expect(field).toMatchObject({ options: ['Sport', 'Culture'], option_labels: ['Sports', 'Culture'] });
    expect(field.taxonomy).toBeUndefined();
  });

  it('adds, renames and orders terms; a new address redirects the old one and articles follow', async () => {
    await convert();
    const sport = await article('Match report', 'Sport');
    const created = await call(termsRoute(), 'POST', `${base}/terms`, params, { label: 'Économie', intro: 'Money matters.' });
    expect(created.status).toBe(201);
    expect((await created.json()).term).toEqual({ id: 'economie', label: 'Économie', slug: 'economie', intro: 'Money matters.' });
    expect((await call(termsRoute(), 'POST', `${base}/terms`, params, { label: 'Sports' })).status).toBe(409);

    // A new name keeps the address: no redirect.
    const renamed = await call(termRoute(), 'PATCH', `${base}/terms/Sport`, { ...params, termId: 'Sport' }, { label: 'Sport and games', heading: 'All about sport' });
    expect(renamed.status).toBe(200);
    expect(await renamed.json()).toMatchObject({ term: { id: 'Sport', label: 'Sport and games', slug: 'sports', heading: 'All about sport' }, redirects: [] });
    expect(await redirects()).toEqual([]);

    // A new address writes the redirects; the article keeps its value and follows.
    const moved = await call(termRoute(), 'PATCH', `${base}/terms/Sport`, { ...params, termId: 'Sport' }, { slug: 'sport' });
    expect((await moved.json()).redirects).toEqual([
      { from_path: '/news/sports', to_path: '/news/sport', action: 'created' },
      { from_path: '/news/sports/page/*', to_path: '/news/sport/page/:splat', action: 'created' },
    ]);
    const page = (await (await call(pageRoute(), 'GET', `${root}/pages/${sport.id}`, { siteId: SITE, pageId: sport.id })).json()).page;
    expect(page.fields.category).toBe('Sport');

    // A second move updates the first rules instead of chaining them.
    await call(termRoute(), 'PATCH', `${base}/terms/Sport`, { ...params, termId: 'Sport' }, { slug: 'games' });
    expect(await redirects()).toEqual([
      ['/news/sport', '/news/games', true], ['/news/sport/page/*', '/news/games/page/:splat', true],
      ['/news/sports', '/news/games', true], ['/news/sports/page/*', '/news/games/page/:splat', true],
    ]);
    // A term that takes an old address again removes the automatic redirect that would hide its page.
    await call(termRoute(), 'PATCH', `${base}/terms/Culture`, { ...params, termId: 'Culture' }, { slug: 'sports' });
    expect((await redirects()).map(rule => rule[0])).toEqual(['/news/culture', '/news/culture/page/*', '/news/sport', '/news/sport/page/*']);

    // A new archive address moves every term.
    const readdressed = await convert({ archive_path: '/topics/{term}/' });
    expect((await readdressed.json()).redirects.filter((rule: Record<string, unknown>) => rule.action === 'created').map((rule: Record<string, unknown>) => rule.from_path))
      .toEqual(['/news/games', '/news/games/page/*', '/news/sports', '/news/sports/page/*', '/news/economie', '/news/economie/page/*']);
    expect((await redirects()).find(rule => rule[0] === '/news/sport')).toEqual(['/news/sport', '/topics/games', true]);

    const order = await call(orderRoute(), 'PUT', `${base}/order`, params, { term_ids: ['economie', 'Culture', 'Sport'] });
    expect((await order.json()).taxonomy.terms.map((term: { id: string }) => term.id)).toEqual(['economie', 'Culture', 'Sport']);
    expect((await call(orderRoute(), 'PUT', `${base}/order`, params, { term_ids: ['economie', 'Sport'] })).status).toBe(400);
    const type = (await (await call(detailRoute(), 'GET', `${root}/content-types/news`, { siteId: SITE, name: 'news' })).json()).content_type;
    expect(type.fields[0].options).toEqual(['economie', 'Culture', 'Sport']);
  });

  it('keeps a term’s own blocks, checked and given ids as a Page’s blocks are', async () => {
    await convert();
    const heading = { type: 'core/heading', data: { text: 'All about {{category.label}}', level: 'h2' } };
    const created = await call(termsRoute(), 'POST', `${base}/terms`, params, { label: 'Weather', blocks_before: [heading], blocks_after: [] });
    expect(created.status).toBe(201);
    const term = (await created.json()).term;
    expect(term.blocks_before).toEqual([{ ...heading, id: expect.stringMatching(/^blk_/) }]);
    expect(term).not.toHaveProperty('blocks_after');

    // read_taxonomy returns them; the list leaves them out.
    const read = await (await call(taxonomyRoute(), 'GET', base, params)).json();
    expect(read.taxonomy.terms.find((entry: { id: string }) => entry.id === 'weather').blocks_before).toEqual(term.blocks_before);
    const listed = await (await call(listRoute(), 'GET', `${root}/taxonomies`, { siteId: SITE })).json();
    expect(listed.taxonomies[0].terms.find((entry: { id: string }) => entry.id === 'weather')).not.toHaveProperty('blocks_before');

    // A content type write that sends the taxonomy unchanged, blocks and all, keeps it.
    const type = (await (await call(detailRoute(), 'GET', `${root}/content-types/news`, { siteId: SITE, name: 'news' })).json()).content_type;
    expect((await call(detailRoute(), 'PATCH', `${root}/content-types/news`, { siteId: SITE, name: 'news' }, { fields: type.fields })).status).toBe(200);

    // An update replaces a list; null clears it; the texts stay.
    const after = [{ id: 'weather-end', type: 'core/prose', data: { html: '<p>See <a href="/news/">all news</a>.</p>' } }];
    const updated = await call(termRoute(), 'PATCH', `${base}/terms/weather`, { ...params, termId: 'weather' }, { blocks_before: null, blocks_after: after, intro: 'Forecasts.' });
    expect(updated.status).toBe(200);
    expect((await updated.json()).term).toEqual({ id: 'weather', label: 'Weather', slug: 'weather', intro: 'Forecasts.', blocks_after: after });

    // Refused like a Page's blocks: no tree, a select value outside its options, an unknown property.
    const refuse = (body: Record<string, unknown>) => call(termRoute(), 'PATCH', `${base}/terms/weather`, { ...params, termId: 'weather' }, body);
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
    const moved = await call(termRoute(), 'PATCH', `${base}/terms/Culture`, { ...params, termId: 'Culture' }, { slug: 'arts' });
    expect((await moved.json()).redirects[0]).toMatchObject({ from_path: '/news/culture', to_path: '/arts', action: 'kept' });
    expect((await redirects()).filter(rule => rule[0] === '/news/culture')).toEqual([['/news/culture', '/arts', false]]);
  });

  it('deletes an unused term and refuses a used one, naming the Pages', async () => {
    await convert();
    const sport = await article('Match report', 'Sport');
    const unused = await call(termRoute(), 'DELETE', `${base}/terms/Culture`, { ...params, termId: 'Culture' });
    expect(unused.status).toBe(200);
    expect((await unused.json()).taxonomy.terms.map((term: { id: string }) => term.id)).toEqual(['Sport']);
    const used = await call(termRoute(), 'DELETE', `${base}/terms/Sport`, { ...params, termId: 'Sport' });
    expect(used.status).toBe(409);
    const refusal = await used.json();
    expect(refusal).toMatchObject({ code: 'term_in_use', details: { total: 1, pages: [{ page_id: sport.id, title: 'Match report' }] } });
    expect((await call(termRoute(), 'DELETE', `${base}/terms/missing`, { ...params, termId: 'missing' })).status).toBe(404);
    // The deleted term is no choice any more: Pages cannot get it.
    expect((await call(pagesRoute(), 'POST', `${root}/pages`, { siteId: SITE }, { title: 'X', content_type: 'news', fields: { category: 'Culture' } })).status).toBe(400);
  });
});
