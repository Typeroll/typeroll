// F027: a new "Start from scratch" site failed its first publication. Its
// seeded Home had slug "home" (served at /home) while the seeded header,
// footer, 404 page and every breadcrumb point at "/". This test publishes a
// freshly created site the way the static renderer assembles it (frozen
// content, routes, header and footer partials with their menus, breadcrumb
// JSON-LD, the 404 page) and runs the publication validator on the result.
import { beforeEach, describe, expect, it } from 'vitest';
import {
  breadcrumbJsonLd, buildCoreBlockRegistry, createPageSource, DEFAULT_CONTENT_TYPE, menuPagesFromSource, pageBreadcrumbs, paths,
  renderBlocks, resolveContentPage, type ContentType, type Page,
} from '@typeroll/shared';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { getStore } from '../../lib/datastore';
import { createSite } from '../../lib/site-create';
import { resolvePublicationVersion } from '../../lib/publishing/publication-version';
import { vstore } from '../../lib/version-store';

const BASE = 'https://site-test.sites.example.com';
const registry = buildCoreBlockRegistry();

beforeEach(async () => { makeTmpFixtures(); await resetDatastore(); });

type Frozen = Awaited<ReturnType<typeof resolvePublicationVersion>>;

/** The published files and route receipts of a frozen publication, as the static build writes them. */
function publish(frozen: Pick<Frozen, 'settings' | 'pages' | 'partials' | 'menus' | 'contentTypes'>) {
  const settings = frozen.settings!;
  const types = new Map<string, ContentType>([[DEFAULT_CONTENT_TYPE.id, DEFAULT_CONTENT_TYPE], ...frozen.contentTypes.map(type => [type.id, type] as const)]);
  const routed = frozen.pages.flatMap(page => {
    if (page.status !== 'published') return [];
    const resolved = resolveContentPage(page, types.get(page.content_type ?? 'page')!);
    return resolved ? [resolved] : [];
  });
  const pageSource = createPageSource([...types.values()].filter(type => type.id !== 'page'), frozen.pages as Page[], 'always');
  const menuSource = { menus: frozen.menus, pages: () => menuPagesFromSource(pageSource) };
  const partial = (kind: string) => frozen.partials.find(item => item.id === kind && item.status === 'published');
  const site = { name: settings.site_name, language: settings.language, url: BASE };
  const render = (blocks: unknown, page: Page) => renderBlocks((blocks ?? []) as never, {
    registry, renderVersion: settings.render_version, menuSource, pageSource, context: { page, site },
  } as never);
  const pathOf = (page: Page) => (page.path === '/' ? '/' : `${page.path!.replace(/\/+$/, '')}/`);
  const files: Record<string, string> = {};
  const routes: Array<{ pathname: string; page_id: string; canonical: string; breadcrumbs: Array<{ item: string }> }> = [];
  for (const page of routed) {
    const pathname = pathOf(page);
    const canonical = new URL(pathname, BASE).href;
    const crumbs = pageBreadcrumbs(page, routed, 'always', types.get(page.content_type ?? 'page'));
    const jsonLd = breadcrumbJsonLd({ pathname, canonical, baseUrl: BASE, title: page.title, siteName: String(settings.site_name), breadcrumbs: crumbs });
    files[pathname === '/' ? 'index.html' : `${pathname.slice(1)}index.html`] = `<!doctype html><html><head><title>${page.title} – ${settings.site_name}</title>`
      + `<meta name="description" content="${page.title}"><link rel="canonical" href="${canonical}">`
      + (jsonLd ? `<script type="application/ld+json">${jsonLd}</script>` : '')
      + `</head><body>${render(partial('header')?.blocks, page)}<main>${render(page.blocks, page)}</main>${render(partial('footer')?.blocks, page)}</body></html>`;
    const parents = crumbs.filter(crumb => !crumb.current && crumb.href !== '/');
    routes.push({ pathname, page_id: page.id, canonical, breadcrumbs: pathname === '/' ? [] : [
      { item: new URL('/', BASE).href }, ...parents.map(crumb => ({ item: new URL(crumb.href, BASE).href })), { item: canonical },
    ] });
  }
  // NotFound.astro: a link home when a page is the home page.
  const hasHome = routed.some(page => page.path === '/' || ['', 'home', 'index'].includes(page.slug));
  files['404.html'] = `<!doctype html><html><head><title>Not found</title><meta name="description" content="Not found"><meta name="robots" content="noindex"><link rel="canonical" href="${BASE}/404.html"></head>`
    + `<body><h1>Page not found</h1>${hasHome ? '<p><a href="/">Back to the home page</a></p>' : ''}</body></html>`;
  return { files, routes };
}

async function validate(published: ReturnType<typeof publish>) {
  const { validatePublication } = await import('../../../../site-template/src/lib/publication-validation.mjs');
  const result = validatePublication({ files: published.files, routes: published.routes as never, publication: { site_url: BASE }, configurationHash: '0'.repeat(64) });
  return result.errors.map((error: { code: string; message: string }) => `${error.code}: ${error.message}`);
}

async function addPages(siteId: string) {
  // An ordinary page, a news content type and a post with its own address.
  const store = getStore();
  await store.setDoc(paths.page('org', siteId, 'about'), { title: 'About us', slug: 'about', status: 'published', content_mode: 'blocks', blocks: [{ id: 'h', type: 'core/heading', data: { text: 'About us', level: 'h1' } }] });
  await vstore.writeContentType('org', siteId, 'main', 'nyhet', { name: 'nyhet', label_singular: 'Nyhet', label_plural: 'Nyheter', fields: [], route_template: '/nyheter/{slug}', created_at: '2026-12-06T00:00:00Z' } as never);
  await store.setDoc(paths.page('org', siteId, 'julbord'), { title: 'Julbord', slug: 'julbord', content_type: 'nyhet', status: 'published', content_mode: 'blocks', blocks: [{ id: 'h', type: 'core/heading', data: { text: 'Julbord', level: 'h1' } }] });
}

describe('first publication of a new site', () => {
  it('passes validation for a site started from scratch, with pages and a news post added', async () => {
    const { siteId } = await createSite({ orgId: 'org', name: 'Café Lövet', language: 'sv' });
    await addPages(siteId);
    const frozen = await resolvePublicationVersion('org', siteId, 'main');
    const published = publish(frozen);
    expect(Object.keys(published.files).sort()).toEqual(['404.html', 'about/index.html', 'index.html', 'nyheter/julbord/index.html']);
    // The header shows the primary menu with Home at "/".
    expect(published.files['about/index.html']).toMatch(/<a href="\/"[^>]*>Startsida<\/a>/);
    expect(await validate(published)).toEqual([]);
  });

  it('passes validation for a site created from a package without a home page', async () => {
    const { loadNewSiteSource, parseNewSiteImportOptions } = await import('../../lib/packages/new-site-source');
    const store = getStore();
    await store.setDoc(paths.site('org', 'source'), { name: 'Source', media_id: 'source1234', created_at: '2026-01-01' });
    await store.setDoc(paths.settings('org', 'source'), { site_name: 'Source' });
    await store.setDoc(paths.page('org', 'source', 'about'), { title: 'About', slug: 'about', content_type: 'page', status: 'published', content_mode: 'blocks', blocks: [] });
    const options = parseNewSiteImportOptions({ design: 'content' });
    const source = await loadNewSiteSource('org', { kind: 'site', site_id: 'source' }, options);
    const { siteId } = await createSite({ orgId: 'org', name: 'Copied Site', from: { source, options } });
    const published = publish(await resolvePublicationVersion('org', siteId, 'main'));
    expect(published.files['index.html']).toBeDefined();
    expect(await validate(published)).toEqual([]);
  });

  it('serves the Home of a site seeded before the fix at "/" when no page owns "/"', async () => {
    const { siteId } = await createSite({ orgId: 'org', name: 'Older Site' });
    await addPages(siteId);
    // Sites created before Core 0.3.95: Home with slug "home" and no path.
    const store = getStore();
    const { path: _path, ...legacy } = (await store.getDoc<Page>(paths.page('org', siteId, 'home')))!;
    await store.setDoc(paths.page('org', siteId, 'home'), legacy);

    // As stored, Home routes to /home and the publication fails exactly as reported.
    const stored = await resolvePublicationVersion('org', siteId, 'main');
    const raw = publish({ ...stored, pages: await vstore.pages('org', siteId, 'main') });
    expect(Object.keys(raw.files)).toContain('home/index.html');
    const errors = await validate(raw);
    expect(errors).toContain(`internal_target_missing: Broken internal target: /`);
    expect(errors.some(error => error.startsWith('breadcrumb_route: Breadcrumb 1 points to'))).toBe(true);

    // The frozen publication serves it at "/", and the stored page is unchanged.
    expect(stored.pages.find(page => page.id === 'home')).toMatchObject({ slug: 'home', path: '/' });
    const published = publish(stored);
    expect(Object.keys(published.files)).not.toContain('home/index.html');
    expect(await validate(published)).toEqual([]);
    expect((await vstore.page('org', siteId, 'main', 'home'))?.path).toBeUndefined();
  });
});
