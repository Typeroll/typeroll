import { beforeEach, expect, it } from 'vitest';
import { contentPagePath, DEFAULT_CONTENT_TYPE, MAIN_VERSION_ID, paths, resolveContentPage, type Page } from '@typeroll/shared';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { getStore } from '../../lib/datastore';
import { createSite } from '../../lib/site-create';
import { defaultFooterHtml, defaultHeaderHtml } from '../../lib/default-partials';

beforeEach(async () => { makeTmpFixtures(); await resetDatastore(); });

const internalLinks = (html: string) => [...html.matchAll(/href="(\/[^"]*)"/g)].map(([, href]) => href);

it('seeds a new site that can be published as it is: a published home page and links only to it', async () => {
  const { siteId } = await createSite({ orgId: 'org', name: 'Fresh Site' });
  const home = (await getStore().getDoc<Page>(`${paths.pages('org', siteId)}/home`))!;
  expect(home).toMatchObject({ slug: 'home', path: '/', status: 'published' });
  expect(contentPagePath(home, DEFAULT_CONTENT_TYPE)).toBe('/');
  expect(resolveContentPage(home, DEFAULT_CONTENT_TYPE)?.path).toBe('/');
  for (const kind of ['header', 'footer']) {
    const partial = await getStore().getDoc<{ content_mode: string; blocks: unknown[]; status: string }>(paths.partial('org', siteId, kind));
    expect(partial?.status).toBe('published');
    expect(partial?.content_mode).toBe('blocks');
    // The starter navigation shows the seeded menus; it has no links of its own.
    const json = JSON.stringify(partial!.blocks);
    expect(json).toContain(`"menu":"location:${kind === 'header' ? 'primary' : 'footer'}"`);
    expect(json).not.toContain('"href"');
  }
  expect(internalLinks(defaultHeaderHtml('Fresh Site'))).toContain('/');
});

it('starts the home page in blocks, titled in the site language and headed by the site name', async () => {
  const { siteId } = await createSite({ orgId: 'org', name: 'Ljusrum <Arkitekter>', language: 'sv' });
  const home = await getStore().getDoc<{ title: string; content_mode: string; blocks: Array<{ type: string; data: Record<string, unknown> }>; html_content?: string }>(`${paths.pages('org', siteId)}/home`);
  expect(home).toMatchObject({ title: 'Startsida', content_mode: 'blocks', blocks: [{ type: 'core/heading', data: { text: 'Ljusrum <Arkitekter>', level: 'h1' } }] });
  expect(home?.html_content).toBeUndefined();
  const english = await createSite({ orgId: 'org', name: 'Fresh Site' });
  expect(await getStore().getDoc(`${paths.pages('org', english.siteId)}/home`)).toMatchObject({ title: 'Home', content_mode: 'blocks' });
});

it('keeps the brand and copyright in the starter header and footer', () => {
  expect(defaultHeaderHtml('Acme & Co')).toContain('Acme &amp; Co');
  expect(defaultFooterHtml('Acme', 'Tagline')).toMatch(/Tagline[\s\S]*&copy; \d{4} Acme/);
});

it('seeds a primary menu that adds new pages and a footer menu, both linking the home page by id', async () => {
  const { siteId } = await createSite({ orgId: 'org', name: 'Menu Site' });
  const { vstore } = await import('../../lib/version-store');
  const { MAIN_VERSION_ID, validateMenu, findMenu } = await import('@typeroll/shared');
  const menus = await vstore.menus('org', siteId, MAIN_VERSION_ID);
  expect(menus.map(menu => menu.id).sort()).toEqual(['footer', 'primary']);
  for (const menu of menus) expect(validateMenu(menu).errors).toEqual([]);
  expect(findMenu(menus, 'location:primary')).toMatchObject({ id: 'primary', auto_add_pages: true, items: [{ type: 'page', page_id: 'home' }] });
  expect(findMenu(menus, 'location:footer')).toMatchObject({ id: 'footer', items: [{ type: 'page', page_id: 'home' }] });
  expect(findMenu(menus, 'location:footer')?.auto_add_pages).toBeUndefined();
  expect(menus[0]!.updated_at).toEqual(expect.any(String));
});


it('seeds a root home whose published route satisfies starter navigation and 404 links', async () => {
  const { siteId } = await createSite({ orgId: 'org', name: 'Root Site' });
  const home = (await getStore().getDoc<Page>(paths.page('org', siteId, 'home')))!;
  const route = contentPagePath(home, DEFAULT_CONTENT_TYPE)!;
  const { validatePublication } = await import('../../../../site-template/src/lib/publication-validation.mjs');
  const base = 'https://site.test';
  const document = (pathname: string, body: string) => `<html><head><title>Root site</title><link rel="canonical" href="${base}${pathname}"></head><body>${body}</body></html>`;
  const file = route === '/' ? 'index.html' : `${route.slice(1)}/index.html`;
  const result = validatePublication({ files: {
    [file]: document(route, `${defaultHeaderHtml('Root Site')}<h1>Root Site</h1>${defaultFooterHtml('Root Site', '')}`),
    '404.html': document('/404.html', '<h1>Page not found</h1><a href="/">Home</a>'),
  }, publication: { site_url: base }, configurationHash: '0'.repeat(64) });
  expect(result.errors).toEqual([]);
});

async function copiedSite(pages: Array<Record<string, unknown>>, types: Array<Record<string, unknown>> = []) {
  const { loadNewSiteSource, parseNewSiteImportOptions } = await import('../../lib/packages/new-site-source');
  const { vstore } = await import('../../lib/version-store');
  const store = getStore();
  await store.setDoc(paths.site('org', 'source'), { name: 'Source', media_id: 'source1234', created_at: '2026-01-01' });
  await store.setDoc(paths.settings('org', 'source'), { site_name: 'Source' });
  for (const page of pages) { const { id, ...body } = page; await store.setDoc(paths.page('org', 'source', String(id)), body); }
  for (const type of types) { const { id, ...body } = type; await vstore.writeContentType('org', 'source', MAIN_VERSION_ID, String(id), body as never); }
  const options = parseNewSiteImportOptions({ design: 'content' });
  const source = await loadNewSiteSource('org', { kind: 'site', site_id: 'source' }, options);
  return createSite({ orgId: 'org', name: 'Copied Site', from: { source, options } });
}
const importedPage = (id: string, extra: Record<string, unknown> = {}) => ({ id, title: id, slug: id, content_type: 'page', status: 'published', content_mode: 'blocks', blocks: [{ id: 'authored', type: 'core/prose', data: { html: '<p>Keep this body.</p>' } }], ...extra });

it('adds an explicit root home when copied content has no home page', async () => {
  const { siteId, started_from } = await copiedSite([importedPage('about')]);
  const { vstore } = await import('../../lib/version-store');
  const pages = await vstore.pages('org', siteId, MAIN_VERSION_ID);
  expect(pages.map(page => page.id).sort()).toEqual(['about', 'home']);
  expect(contentPagePath(pages.find(page => page.id === 'home')!, DEFAULT_CONTENT_TYPE)).toBe('/');
  expect(started_from!.defaults).toContain('home page');
});

it.each([
  ['explicit page root', { path: '/' }, []],
  ['custom-type root', { content_type: 'landing' }, [{ ...DEFAULT_CONTENT_TYPE, id: 'landing', name: 'landing', route_template: '/' }]],
])('preserves imported %s without creating a competing home', async (_label, route, types) => {
  const input = importedPage('landing', route as Record<string, unknown>);
  const { siteId, started_from } = await copiedSite([input], types as Array<Record<string, unknown>>);
  const { vstore } = await import('../../lib/version-store');
  const pages = await vstore.pages('org', siteId, MAIN_VERSION_ID);
  expect(pages.map(page => page.id)).toEqual(['landing']);
  expect(pages[0]).toMatchObject(input);
  expect(started_from!.defaults).not.toContain('home page');
  expect((await vstore.menus('org', siteId, MAIN_VERSION_ID)).every(menu => menu.items[0]?.page_id === 'landing')).toBe(true);
});

it('preserves a copied legacy home at its authored non-root path', async () => {
  const input = importedPage('home', { slug: 'home', path: '/welcome' });
  const { siteId, started_from } = await copiedSite([input]);
  const { vstore } = await import('../../lib/version-store');
  expect((await vstore.pages('org', siteId, MAIN_VERSION_ID)).map(page => page.id)).toEqual(['home']);
  expect(await vstore.page('org', siteId, MAIN_VERSION_ID, 'home')).toMatchObject(input);
  expect(started_from!.defaults).not.toContain('home page');
});

it('seeds public Home beside a copied routeless record even when it declares a root path', async () => {
  const input = importedPage('note', { content_type: 'note', path: '/' });
  const type = { ...DEFAULT_CONTENT_TYPE, id: 'note', name: 'note', route_template: '' };
  const { siteId, started_from } = await copiedSite([input], [type]);
  const { vstore } = await import('../../lib/version-store');
  const pages = await vstore.pages('org', siteId, MAIN_VERSION_ID);
  expect(pages.map(page => page.id).sort()).toEqual(['home', 'note']);
  expect(pages.find(page => page.id === 'note')).toMatchObject(input);
  expect(contentPagePath(pages.find(page => page.id === 'note')!, type)).toBeNull();
  expect(contentPagePath(pages.find(page => page.id === 'home')!, DEFAULT_CONTENT_TYPE)).toBe('/');
  expect(started_from!.defaults).toContain('home page');
});
