// Tests for analyzeCoverage — the function that classifies every URL in
// the migration inventory as migrated / redirected / excluded / unhandled.
//
// The "migrated" path used to require a target *page* with a matching
// slug or old_wp_url. After the migration refactor (docs/page-slug-audit.md
// follow-up), posts are imported as items in a `posts` collection rather
// than as flat pages with slash-slugs — so analyzeCoverage now also has
// to recognise typed Pages that materialise URLs via route_template.

import { describe, it, expect, beforeEach } from 'vitest';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { MAIN_VERSION_ID, paths } from '@typeroll/shared';
import type {
  ContentType,
  MigrationUrl,
  Page,
  Site,
  SiteVersion,
} from '@typeroll/shared';

const ORG = 'orgone';
const SITE = 'mysite';

async function setup(): Promise<void> {
  makeTmpFixtures();
  await resetDatastore();
  const { getStore } = await import('../../lib/datastore');
  await getStore().setDoc(paths.site(ORG, SITE), {
    name: 'My Site', created_at: new Date().toISOString(),
  } satisfies Partial<Site>);
  await getStore().setDoc(paths.version(ORG, SITE, MAIN_VERSION_ID), {
    name: 'Main', kind: 'main', created_at: new Date().toISOString(), robots_blocked: false,
  } satisfies Partial<SiteVersion>);
}

async function seedInventory(entries: Array<Partial<MigrationUrl> & { path: string }>): Promise<void> {
  const { getStore } = await import('../../lib/datastore');
  for (const e of entries) {
    await getStore().setDoc(
      `${paths.migrationUrls(ORG, SITE)}/${e.path.replace(/[^a-z0-9-]/gi, '_')}`,
      { full_url: `https://old.example.com${e.path}`, source: 'sitemap', ...e },
    );
  }
}

async function seedPage(id: string, doc: Partial<Page>): Promise<void> {
  const { getStore } = await import('../../lib/datastore');
  await getStore().setDoc(`${paths.pages(ORG, SITE, MAIN_VERSION_ID)}/${id}`, {
    title: id, slug: id, content_mode: 'html', status: 'published', html_content: '',
    ...doc,
  });
}

async function seedContentType(def: Partial<ContentType> & { name: string }): Promise<void> {
  const { getStore } = await import('../../lib/datastore');
  // Defaults first, caller's `def` last so explicit fields override.
  await getStore().setDoc(paths.contentType(ORG, SITE, def.name), {
    label_singular: def.name,
    label_plural: def.name,
    fields: [],
    created_at: new Date().toISOString(),
    ...def,
  } satisfies Partial<ContentType>);
}

async function seedTypedPage(contentType: string, id: string, fields: Record<string, unknown>): Promise<void> {
  const { getStore } = await import('../../lib/datastore');
  await getStore().setDoc(
    paths.page(ORG, SITE, id, MAIN_VERSION_ID),
    {
      content_type: contentType, title: id, content_mode: 'blocks', blocks: [],
      status: 'published',
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      ...fields,
    },
  );
}

describe('analyzeCoverage', () => {
  beforeEach(async () => { await resetDatastore(); });

  it('merges slash-equivalent inventory keys while preserving every observed source path', async () => {
    await setup();
    const { addInventoryUrls, analyzeCoverage } = await import('../../lib/wp/url-inventory');
    const { getStore } = await import('../../lib/datastore');
    await addInventoryUrls(getStore(), ORG, SITE, [
      { url: 'https://old.example.com/stadning-detaljer' },
      { url: 'https://old.example.com/stadning-detaljer/' },
    ], { sourceOrigin: 'https://old.example.com', defaultSource: 'sitemap' });
    const { urls } = await analyzeCoverage(getStore(), ORG, SITE);
    expect(urls).toHaveLength(1);
    expect(urls[0].path).toBe('/stadning-detaljer');
    expect(urls[0].observed_paths).toEqual([
      '/stadning-detaljer',
      '/stadning-detaljer/',
    ]);
  });

  it('counts archive pagination and site files the build writes as migrated', async () => {
    await setup();
    const listing = { id: 'list', type: 'core/repeater', data: { source_type: 'pages', content_type: 'posts', paginate: 10 } };
    await seedPage('blog', { content_mode: 'blocks', blocks: [{ id: 'c', type: 'core/container', data: {}, children: [listing] }] as Page['blocks'] });
    await seedPage('about', { content_mode: 'blocks', blocks: [{ id: 'h', type: 'core/heading', data: { text: 'About' } }] as Page['blocks'] });
    const { getStore } = await import('../../lib/datastore');
    await getStore().setDoc(paths.pageTemplate(ORG, SITE, 'archive', MAIN_VERSION_ID), { name: 'archive', label: 'Archive', status: 'published', created_at: '', blocks: [listing] });
    await seedPage('category-news', { slug: 'category/news', content_mode: 'blocks', template: 'archive', blocks: [{ id: 'p', type: 'core/prose', data: { html: '<p>News</p>' } }] as Page['blocks'] });
    await seedInventory([
      { path: '/blog/page/2' },
      { path: '/category/news/page/3' },
      { path: '/about/page/2' },
      { path: '/favicon.ico' },
    ]);
    const { analyzeCoverage } = await import('../../lib/wp/url-inventory');
    const { urls, summary } = await analyzeCoverage(getStore(), ORG, SITE);
    const byPath = Object.fromEntries(urls.map(url => [url.path, url]));
    expect(byPath['/blog/page/2']).toMatchObject({ status: 'migrated', generated: 'archive_pagination', target: '/blog/page/2' });
    expect(byPath['/category/news/page/3']).toMatchObject({ status: 'migrated', generated: 'archive_pagination' });
    expect(byPath['/favicon.ico']).toMatchObject({ status: 'migrated', generated: 'site_file' });
    // A Page without a paginated listing gets no /page/N route.
    expect(byPath['/about/page/2']!.status).toBe('unhandled');
    expect(summary.unhandled).toBe(1);
  });

  it('counts the category pages of a list with category pages as migrated from render version 37', async () => {
    await setup();
    const { getStore } = await import('../../lib/datastore');
    await seedContentType({ name: 'topic', route_template: '/topics/{slug}' });
    await seedContentType({ name: 'posts', route_template: '/blog/{slug}', fields: [
      { name: 'topic', type: 'page_ref', label: 'Topic', ref_content_type: 'topic' },
      { name: 'kind', type: 'select', label: 'Kind', options: ['Guide', 'Case'] },
    ] as ContentType['fields'] });
    await seedTypedPage('topic', 'events', { slug: 'events' });
    await seedTypedPage('topic', 'tools', { slug: 'tools' });
    await seedTypedPage('posts', 'alpha', { slug: 'alpha', fields: { topic: 'events', kind: 'Guide' } });
    await seedTypedPage('posts', 'beta', { slug: 'beta', fields: { topic: 'events', kind: 'Case' } });
    await seedTypedPage('posts', 'gamma', { slug: 'gamma', fields: { topic: 'events', kind: 'Guide' } });
    await seedTypedPage('posts', 'delta', { slug: 'delta', fields: { topic: 'tools', kind: 'Guide' } });
    const list = (id: string, data: Record<string, unknown>) => ({ id, type: 'core/page_list', data: { content_type: 'posts', ...data } });
    // The news Page's own list; the old WordPress category section sits on the
    // home page through a global block, at the WordPress addresses.
    await seedPage('news', { slug: 'news', content_mode: 'blocks', blocks: [list('news-list', { category_field: 'topic', paginate: 2 })] as Page['blocks'] });
    await seedPage('home', { slug: '', path: '/', content_mode: 'blocks', blocks: [{ id: 'ref', type: 'core/global_block', data: { global_block_id: 'shelf' } }] as Page['blocks'] });
    await getStore().setDoc(paths.partial(ORG, SITE, 'shelf'), { name: 'Shelf', kind: 'free', status: 'published', content_mode: 'blocks',
      blocks: [list('shelf-list', { category_field: 'topic', category_path: 'category', paginate: 2 })] });
    await seedInventory([
      { path: '/news/topic/events' },
      { path: '/news/topic/events/page/2' },
      { path: '/news/topic/events/page/3' },
      { path: '/news/topic/unknown' },
      { path: '/category/events/' },
      { path: '/category/tools' },
      { path: '/page/2' },
    ]);
    const { analyzeCoverage } = await import('../../lib/wp/url-inventory');
    const classify = async () => Object.fromEntries((await analyzeCoverage(getStore(), ORG, SITE)).urls.map(url => [url.path, url]));

    // Render version 36 and earlier: no category pages are written.
    await getStore().setDoc(paths.settings(ORG, SITE), { render_version: 36 });
    const before = await classify();
    expect(Object.values(before).filter(url => url.status === 'unhandled').map(url => url.path).sort()).toEqual([
      '/category/events/', '/category/tools', '/news/topic/events', '/news/topic/events/page/2', '/news/topic/events/page/3', '/news/topic/unknown', '/page/2',
    ]);

    await getStore().setDoc(paths.settings(ORG, SITE), { render_version: 37 });
    const byPath = await classify();
    expect(byPath['/news/topic/events']).toMatchObject({ status: 'migrated', generated: 'category_page', target: '/news/topic/events', category_list_page_id: 'news' });
    expect(byPath['/news/topic/events/page/2']).toMatchObject({ status: 'migrated', generated: 'category_page', category_list_page_id: 'news' });
    expect(byPath['/category/events/']).toMatchObject({ status: 'migrated', generated: 'category_page', category_list_page_id: 'home' });
    expect(byPath['/category/tools']).toMatchObject({ status: 'migrated', generated: 'category_page', category_list_page_id: 'home' });
    // The home page's list in a global block paginates, so it has numbered pages too.
    expect(byPath['/page/2']).toMatchObject({ status: 'migrated', generated: 'archive_pagination' });
    // Only values in use, and only as many pages as the category fills.
    expect(byPath['/news/topic/events/page/3']!.status).toBe('unhandled');
    expect(byPath['/news/topic/unknown']!.status).toBe('unhandled');
  });

  it('counts the numbered pages of a list inside a custom block type as migrated from render version 37', async () => {
    await setup();
    const { getStore } = await import('../../lib/datastore');
    await seedContentType({ name: 'posts', route_template: '/blog/{slug}' });
    for (const id of ['a', 'b', 'c', 'd', 'e']) await seedTypedPage('posts', id, { slug: id });
    await getStore().setDoc(paths.blockType(ORG, SITE, 'post_archive', MAIN_VERSION_ID), {
      id: 'post_archive', name: 'post_archive', label: 'Post archive', category: 'custom', container: false, origin: 'user', created_at: new Date().toISOString(),
      schema: [{ name: 'show', type: 'boolean', label: 'Show', default: true }],
      composition: [{ id: 'if', type: 'core/show_if', data: { condition: '{{props.show}}' }, children: [
        { id: 'list', type: 'core/page_list', data: { content_type: 'posts', paginate: 2 } },
      ] }],
    });
    await seedPage('news', { slug: 'news', content_mode: 'blocks', blocks: [{ id: 'b', type: 'post_archive', data: {} }] as Page['blocks'] });
    await seedPage('quiet', { slug: 'quiet', content_mode: 'blocks', blocks: [{ id: 'b', type: 'post_archive', data: { show: false } }] as Page['blocks'] });
    await seedInventory([{ path: '/news/page/2' }, { path: '/quiet/page/2' }]);
    const { analyzeCoverage } = await import('../../lib/wp/url-inventory');
    const classify = async () => Object.fromEntries((await analyzeCoverage(getStore(), ORG, SITE)).urls.map(url => [url.path, url]));

    // Render version 36 and earlier: the build writes no numbered pages for it.
    await getStore().setDoc(paths.settings(ORG, SITE), { render_version: 36 });
    expect((await classify())['/news/page/2']!.status).toBe('unhandled');

    await getStore().setDoc(paths.settings(ORG, SITE), { render_version: 37 });
    const byPath = await classify();
    expect(byPath['/news/page/2']).toMatchObject({ status: 'migrated', generated: 'archive_pagination' });
    // A list its show-if hides has none.
    expect(byPath['/quiet/page/2']!.status).toBe('unhandled');
  });

  it('classifies a URL covered by a published page as migrated', async () => {
    await setup();
    await seedInventory([{ path: '/about' }]);
    await seedPage('about', { slug: 'about' });
    const { analyzeCoverage } = await import('../../lib/wp/url-inventory');
    const { getStore } = await import('../../lib/datastore');
    const { urls, summary } = await analyzeCoverage(getStore(), ORG, SITE);
    expect(urls[0]?.status).toBe('migrated');
    expect(urls[0]?.target).toBe('/about');
    expect(summary.migrated).toBe(1);
  });

  it('classifies a URL covered by a published typed Page via route_template as migrated', async () => {
    await setup();
    await seedInventory([{ path: '/blog/hello-world' }]);
    await seedContentType({
      name: 'posts',
      route_template: '/blog/{slug}',
      fields: [],
    });
    await seedTypedPage('posts', 'hello-world', { slug: 'hello-world' });
    const { analyzeCoverage } = await import('../../lib/wp/url-inventory');
    const { getStore } = await import('../../lib/datastore');
    const { urls, summary } = await analyzeCoverage(getStore(), ORG, SITE);
    expect(urls[0]?.status).toBe('migrated');
    expect(urls[0]?.target).toBe('/blog/hello-world');
    expect(summary.migrated).toBe(1);
    expect(summary.unhandled).toBe(0);
  });

  it('matches a typed Page via its old_wp_url field when the path differs from the new URL', async () => {
    await setup();
    // Old site had /2024/01/hello, new site exposes /blog/hello.
    await seedInventory([{ path: '/2024/01/hello' }]);
    await seedContentType({
      name: 'posts',
      route_template: '/blog/{slug}',
      fields: [],
    });
    await seedTypedPage('posts', 'hello', {
      slug: 'hello',
      old_wp_url: 'https://old.example.com/2024/01/hello',
    });
    const { analyzeCoverage } = await import('../../lib/wp/url-inventory');
    const { getStore } = await import('../../lib/datastore');
    const { urls, summary } = await analyzeCoverage(getStore(), ORG, SITE);
    expect(urls[0]?.status).toBe('migrated');
    // Target is the *new* URL the item lives at — that's where redirects
    // should point.
    expect(urls[0]?.target).toBe('/blog/hello');
    expect(summary.migrated).toBe(1);
  });

  it('identifies draft typed Pages without counting them as migrated', async () => {
    await setup();
    await seedInventory([{ path: '/blog/draft-post' }]);
    await seedContentType({ name: 'posts', route_template: '/blog/{slug}' });
    await seedTypedPage('posts', 'draft-post', { slug: 'draft-post', status: 'draft' });
    const { analyzeCoverage } = await import('../../lib/wp/url-inventory');
    const { getStore } = await import('../../lib/datastore');
    const { urls, summary } = await analyzeCoverage(getStore(), ORG, SITE);
    expect(urls[0]?.status).toBe('matched_draft');
    expect(summary.matched_draft).toBe(1);
    expect(summary.migrated).toBe(0);
  });

  it('skips collections with empty route_template (listing-only collections)', async () => {
    await setup();
    await seedInventory([{ path: '/team/anna' }]);
    await seedContentType({
      name: 'team',
      route_template: '',
      fields: [],
    });
    await seedTypedPage('team', 'anna', { slug: 'anna' });
    const { analyzeCoverage } = await import('../../lib/wp/url-inventory');
    const { getStore } = await import('../../lib/datastore');
    const { urls, summary } = await analyzeCoverage(getStore(), ORG, SITE);
    expect(urls[0]?.status).toBe('unhandled');
    expect(summary.unhandled).toBe(1);
  });

  it('classifies a URL with a matching redirect rule as redirected', async () => {
    await setup();
    await seedInventory([{ path: '/old-services' }]);
    const { getStore } = await import('../../lib/datastore');
    await getStore().setDoc(
      `${paths.redirects(ORG, SITE, MAIN_VERSION_ID)}/r1`,
      { from_path: '/old-services', to_path: '/services', status: 301 },
    );
    const { analyzeCoverage } = await import('../../lib/wp/url-inventory');
    const { urls, summary } = await analyzeCoverage(getStore(), ORG, SITE);
    expect(urls[0]?.status).toBe('redirected');
    expect(urls[0]?.target).toBe('/services');
    expect(summary.redirected).toBe(1);
  });

  it('classifies WordPress query-string URLs covered by exact query rules as redirected', async () => {
    await setup();
    await seedInventory([{ path: '/?p=123' }, { path: '/?utm_source=x&page_id=5' }, { path: '/?cat=9' }]);
    const { getStore } = await import('../../lib/datastore');
    await getStore().setDoc(`${paths.redirects(ORG, SITE, MAIN_VERSION_ID)}/q1`, { from_path: '/?p=123', to_path: '/wien/', status: 301 });
    await getStore().setDoc(`${paths.redirects(ORG, SITE, MAIN_VERSION_ID)}/q2`, { from_path: '/?page_id=5', to_path: '/kontakt/', status: 301 });
    const { analyzeCoverage } = await import('../../lib/wp/url-inventory');
    const { urls } = await analyzeCoverage(getStore(), ORG, SITE);
    const byPath = new Map(urls.map(url => [url.path, url]));
    expect(byPath.get('/?p=123')).toMatchObject({ status: 'redirected', target: '/wien/' });
    expect(byPath.get('/?utm_source=x&page_id=5')).toMatchObject({ status: 'redirected', target: '/kontakt/' });
    expect(byPath.get('/?cat=9')?.status).toBe('unhandled');
  });

  it('honours the excluded flag on inventory entries', async () => {
    await setup();
    await seedInventory([{ path: '/wp-admin/edit.php', excluded: true }]);
    const { analyzeCoverage } = await import('../../lib/wp/url-inventory');
    const { getStore } = await import('../../lib/datastore');
    const { summary } = await analyzeCoverage(getStore(), ORG, SITE);
    expect(summary.excluded).toBe(1);
  });

  it('falls through to unhandled when no source covers a URL', async () => {
    await setup();
    await seedInventory([{ path: '/orphan' }]);
    const { analyzeCoverage } = await import('../../lib/wp/url-inventory');
    const { getStore } = await import('../../lib/datastore');
    const { urls, summary } = await analyzeCoverage(getStore(), ORG, SITE);
    expect(urls[0]?.status).toBe('unhandled');
    expect(summary.unhandled).toBe(1);
  });

  it('prefers page matches over typed Page matches when both could apply', async () => {
    await setup();
    await seedInventory([{ path: '/blog/news' }]);
    // A page and a typed Page both claim this URL — pages win
    // (consistent with the renderer's "pages always shadow items"
    // collision rule documented elsewhere).
    await seedPage('blog-news', { slug: 'blog/news' });
    await seedContentType({ name: 'posts', route_template: '/blog/{slug}' });
    await seedTypedPage('posts', 'news', { slug: 'news' });
    const { analyzeCoverage } = await import('../../lib/wp/url-inventory');
    const { getStore } = await import('../../lib/datastore');
    const { urls } = await analyzeCoverage(getStore(), ORG, SITE);
    expect(urls[0]?.status).toBe('migrated');
    // Target is the page slug, not the typed Page URL.
    expect(urls[0]?.target).toBe('/blog/news');
  });
});
