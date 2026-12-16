/**
 * Render version 37: category pages of a list of Pages — slugs, values,
 * route planning, the links on the list page and the filtered category page.
 */
import { describe, it, expect } from 'vitest';
import {
  CATEGORY_PAGES_CSS,
  buildCoreBlockRegistry,
  categoryListSettings,
  categoryPageMetadata,
  categoryPageUrl,
  categorySlug,
  categoryValues,
  collectBlockAssets,
  createPageSource,
  findCategoryListing,
  inlineGlobalBlocks,
  planCategoryRoutes,
  renderBlock,
  renderBlocks,
  type CategoryScope,
} from '../index.js';
import type { Block } from '../types.js';

const registry = buildCoreBlockRegistry();
const types = [
  { id: 'topic', name: 'topic', label_singular: 'Topic', label_plural: 'Topics', route_template: '/topics/{slug}', created_at: '', fields: [] },
  { id: 'post', name: 'post', label_singular: 'Post', label_plural: 'Posts', route_template: '/posts/{slug}', created_at: '', fields: [
    { name: 'kind', type: 'select', label: 'Kind', options: ['News', 'Case'] },
    { name: 'tags', type: 'multiselect', label: 'Tags', options: [] },
    { name: 'topic', type: 'page_ref', label: 'Topic', ref_content_type: 'topic' },
  ] },
] as never[];
const page = (id: string, title: string, content_type: string, fields: Record<string, unknown> = {}, status = 'published') =>
  ({ id, title, slug: id, status, content_type, fields, content_mode: 'blocks', blocks: [] });
const pages = [
  page('t-events', 'Events', 'topic'), page('t-guides', 'Guides', 'topic'), page('t-draft', 'Draft topic', 'topic', {}, 'draft'),
  page('p1', 'Alpha', 'post', { kind: 'News', tags: ['Café', 'Москва'], topic: 't-events' }),
  page('p2', 'Beta', 'post', { kind: 'Case', tags: ['Cafe'], topic: 't-guides' }),
  page('p3', 'Gamma', 'post', { kind: 'News', tags: [], topic: 't-draft' }),
  page('p4', 'Delta', 'post', { kind: '', tags: ['!!!'], topic: 't-events' }),
];
const pageSource = createPageSource(types, pages as never, 'always');
const list = (extra: Record<string, unknown> = {}): Block => ({ id: 'news-list', type: 'core/page_list', data: {
  content_type: 'post', sort_by: 'title', sort_order: 'asc', category_field: 'kind', ...extra } });
const scope = (current?: CategoryScope['current']): CategoryScope => ({ block_id: 'news-list', listing_url: '/news/', ...(current ? { current } : {}) });
const render = (block: Block, renderVersion: number, context: Record<string, unknown> = {}) =>
  renderBlock(block, { registry, renderVersion, pageSource, context: { pagination: { current: 1, base_url: '/news/', trailing_slash: 'always' }, ...context } } as never);
const titles = (html: string) => [...html.matchAll(/class="block-postcard-title">(?:<a[^>]*>)?<span>(\w+)<\/span>/g)].map(match => match[1]);
const links = (html: string) => [...(html.match(/<nav class="tr-list-categories"[\s\S]*?<\/nav>/)?.[0] ?? '').matchAll(/<a class="tr-list-category[^"]*" href="([^"]+)"( aria-current="(\w+)")?>([^<]*)<\/a>/g)]
  .map(match => [match[4], match[1], match[3] ?? ''].filter(Boolean).join(' '));

describe('category slugs', () => {
  it('lower-cases, removes accents and joins words with hyphens', () => {
    expect(categorySlug('Café & Bar')).toBe('cafe-bar');
    expect(categorySlug('  Åre Östersund ')).toBe('are-ostersund');
    expect(categorySlug('Smørrebrød Straße')).toBe('smorrebrod-strasse');
    expect(categorySlug('service_area')).toBe('service-area');
  });

  it('keeps letters of other scripts and gives up on punctuation alone', () => {
    expect(categorySlug('Москва')).toBe('москва');
    expect(categorySlug('東京 2026')).toBe('東京-2026');
    expect(categorySlug('!!!')).toBe('');
    expect(categorySlug('')).toBe('');
  });

  it('is at most 80 characters and never ends in a hyphen', () => {
    const slug = categorySlug(`${'a'.repeat(79)} b`);
    expect(slug.length).toBeLessThanOrEqual(80);
    expect(slug.endsWith('-')).toBe(false);
  });
});

describe('category values', () => {
  const all = pageSource({ content_type: 'post', sort_by: 'title', sort_order: 'asc' });
  const settings = (field: string, order: 'alphabetical' | 'list' = 'alphabetical') => ({ field, order });

  it('reads a choice field, leaving out empty values', () => {
    const { values, perItem } = categoryValues(all, settings('kind'), pageSource);
    expect(values).toEqual([{ value: 'Case', label: 'Case', slug: 'case', count: 1 }, { value: 'News', label: 'News', slug: 'news', count: 2 }]);
    expect(perItem).toEqual([['News'], ['Case'], [], ['News']]);
  });

  it('puts a record with several values on each, resolves slug collisions in value order and skips unusable slugs', () => {
    const { values } = categoryValues(all, settings('tags'), pageSource);
    // "Cafe" sorts before "Café" by code point, so it keeps the slug whatever the link order.
    expect(values.map(value => [value.value, value.slug])).toEqual([['Cafe', 'cafe'], ['Café', 'cafe-2'], ['Москва', 'москва']]);
    const reversed = categoryValues([...all].reverse(), settings('tags'), pageSource).values;
    expect(reversed.map(value => [value.value, value.slug])).toEqual([['Cafe', 'cafe'], ['Café', 'cafe-2'], ['Москва', 'москва']]);
  });

  it('reads a reference as the published term Page\'s slug and title', () => {
    const { values, perItem } = categoryValues(all, settings('topic'), pageSource);
    expect(values).toEqual([{ value: 't-events', label: 'Events', slug: 't-events', count: 2 }, { value: 't-guides', label: 'Guides', slug: 't-guides', count: 1 }]);
    // Gamma's term Page is a draft: no category.
    expect(perItem).toEqual([['t-events'], ['t-guides'], ['t-events'], []]);
  });
});

describe('category routes', () => {
  const settings = { field: 'kind', segment: 'kind', label: '', allLabel: '', order: 'alphabetical' as const };
  const values = [{ value: 'News', label: 'News', slug: 'news', count: 5 }, { value: 'Case', label: 'Case', slug: 'case', count: 2 }];

  it('gives each value a page, and further pages for the list\'s page size', () => {
    expect(planCategoryRoutes('news', settings, values, 2).map(route => route.route)).toEqual([
      'news/kind/news', 'news/kind/news/page/2', 'news/kind/news/page/3', 'news/kind/case',
    ]);
    expect(planCategoryRoutes('news', settings, values, 0).map(route => route.route)).toEqual(['news/kind/news', 'news/kind/case']);
  });

  it('starts at the root for a list on the home page', () => {
    expect(planCategoryRoutes('', settings, values, 0)[0]!.route).toBe('kind/news');
  });

  it('builds percent-encoded addresses that follow the trailing slash policy', () => {
    expect(categoryPageUrl('/news/', 'kind', 'москва')).toBe('/news/kind/%D0%BC%D0%BE%D1%81%D0%BA%D0%B2%D0%B0/');
    expect(categoryPageUrl('/news', 'kind', 'news', 2, 'never')).toBe('/news/kind/news/page/2');
  });
});

describe('finding the list with category pages', () => {
  it('finds a list of Pages of a content type from render version 37, nested and through an alias', () => {
    const tree: Block[] = [{ id: 's', type: 'core/section', data: {}, children: [list({ paginate: 2, exclude_current: true })] }];
    const found = findCategoryListing(tree, registry, 37, 'news-page');
    expect(found).toMatchObject({ block_id: 'news-list', per_page: 2, settings: { field: 'kind', segment: 'kind' },
      query: { content_type: 'post', sort_by: 'title', sort_order: 'asc', exclude_id: 'news-page' } });
    expect(found!.query.limit).toBeUndefined();
  });

  it('finds a list inside a global block where the page shows it, nested and without loops', () => {
    const ref = (id: string, blockId = `ref-${id}`): Block => ({ id: blockId, type: 'core/global_block', data: { global_block_id: id } });
    const globals: Record<string, Block[]> = {
      outer: [{ id: 'outer-section', type: 'core/section', data: {}, children: [ref('inner')] }],
      inner: [list({ paginate: 3 })],
      loop: [ref('loop', 'loop-again')],
    };
    const source = (id: string) => globals[id] ? { blocks: globals[id] } : undefined;
    const tree: Block[] = [{ id: 'intro', type: 'core/prose', data: { html: '<p>Hi</p>' } }, ref('loop'), ref('missing'), ref('outer')];
    expect(findCategoryListing(tree, registry, 37)).toBeNull();
    expect(findCategoryListing(inlineGlobalBlocks(tree, source), registry, 37)).toMatchObject({ block_id: 'news-list', per_page: 3 });
    // A tree without references, or without a source, is returned as it is.
    const plain: Block[] = [list()];
    expect(inlineGlobalBlocks(plain, source)).toBe(plain);
    expect(inlineGlobalBlocks(tree, undefined)).toBe(tree);
    // References that render nothing stay; a loop stops like the renderer's.
    expect(inlineGlobalBlocks([ref('missing'), ref('loop')], source).map(block => block.id)).toEqual(['ref-missing', 'loop-again']);
  });

  it('finds nothing before render version 37, without the setting or for ordinary pages', () => {
    expect(findCategoryListing([list()], registry, 36)).toBeNull();
    expect(findCategoryListing([list({ category_field: '' })], registry, 37)).toBeNull();
    expect(findCategoryListing([list({ content_type: 'page' })], registry, 37)).toBeNull();
    expect(categoryListSettings({ source_type: 'static', content_type: 'post', category_field: 'kind' }, 37)).toBeNull();
  });

  it('takes its address segment from category_path, else from the field name', () => {
    expect(categoryListSettings({ source_type: 'pages', content_type: 'post', category_field: 'service_area' }, 37)?.segment).toBe('service-area');
    expect(categoryListSettings({ source_type: 'pages', content_type: 'post', category_field: 'kind', category_path: 'Typ' }, 37)?.segment).toBe('typ');
  });
});

describe('a list with category pages', () => {
  it('links to every category from the list page, with plain links', () => {
    const html = render(list(), 37, { category: scope() });
    expect(links(html)).toEqual(['All /news/ page', 'Case /news/kind/case/', 'News /news/kind/news/']);
    expect(html.startsWith('<div class="tr-list-categories-view"><nav class="tr-list-categories">')).toBe(true);
    expect(titles(html)).toEqual(['Alpha', 'Beta', 'Delta', 'Gamma']);
    expect(html).not.toContain('<script');
  });

  it('shows only the records of the category on its page, the category marked current', () => {
    const html = render(list(), 37, { category: scope({ value: 'News', label: 'News', slug: 'news', page: 1 }) });
    expect(titles(html)).toEqual(['Alpha', 'Gamma']);
    expect(links(html)).toEqual(['All /news/', 'Case /news/kind/case/', 'News /news/kind/news/ page']);
  });

  it('paginates a category under its own address', () => {
    const paged = list({ category_field: 'topic', category_path: 'topic', paginate: 1 });
    const first = render(paged, 37, { category: scope({ value: 't-events', label: 'Events', slug: 't-events', page: 1 }) });
    expect(titles(first)).toEqual(['Alpha']);
    expect(first).toContain('<a href="/news/topic/t-events/page/2/" rel="next">');
    const second = render(paged, 37, { category: scope({ value: 't-events', label: 'Events', slug: 't-events', page: 2 }) });
    expect(titles(second)).toEqual(['Delta']);
    expect(second).toContain('<a href="/news/topic/t-events/" rel="prev">');
    expect(links(second)).toContain('Events /news/topic/t-events/ true');
  });

  it('applies the list\'s limit after choosing the category', () => {
    const html = render(list({ limit: 1 }), 37, { category: scope({ value: 'News', label: 'News', slug: 'news', page: 1 }) });
    expect(titles(html)).toEqual(['Alpha']);
    expect(links(html)).toHaveLength(3);
  });

  it('replaces a visitor filter on the same field with the links and takes its labels', () => {
    const html = render(list({ visitor_filters: [{ field: 'kind', label: 'Kind of post', all_label: 'Every post' }] }), 37, { category: scope() });
    expect(html).not.toContain('data-tr-filter=');
    expect(html).toContain('<nav class="tr-list-categories" aria-labelledby="news-list-categories"><span class="tr-list-categories-label" id="news-list-categories">Kind of post</span>');
    expect(links(html)[0]).toBe('Every post /news/ page');
  });

  it('takes the filter button style and its own label', () => {
    const html = render(list({ category_label: 'Filter', filter_button_style_id: 'pill' }), 37, { category: scope() });
    expect(html).toContain('>Filter</span>');
    expect(html).toMatch(/<a class="tr-list-category s-pill"/);
  });

  it('renders as before without the scope the build gives the list, on a facet page or for another list', () => {
    const plain = render(list({ category_field: '' }), 37);
    expect(render(list(), 37)).toBe(plain);
    expect(render(list(), 37, { category: { ...scope(), block_id: 'other' } })).toBe(plain);
    expect(render(list(), 37, { category: scope(), facet: { filters: [{ field: 'kind', value: 'News', label_singular: 'Kind' }] } }))
      .not.toContain('tr-list-categories');
  });

  it('renders byte-identically on render version 36', () => {
    const before = render(list({ category_field: '' }), 36, { category: scope() });
    expect(render(list(), 36, { category: scope() })).toBe(before);
    expect(render(list(), 36, { category: scope({ value: 'News', label: 'News', slug: 'news', page: 1 }) })).toBe(before);
  });

  it('ships the link styles only with a list that uses them', () => {
    expect(collectBlockAssets([list()], registry, { renderVersion: 37 }).css).toContain(CATEGORY_PAGES_CSS);
    expect(collectBlockAssets([list()], registry, { renderVersion: 36 }).css).not.toContain('tr-list-categor');
    expect(collectBlockAssets([list({ category_field: '' })], registry, { renderVersion: 37 }).css).not.toContain('tr-list-categor');
  });
});

describe('{{category.*}} bindings (render version 37)', () => {
  const heading = (text: string): Block => ({ id: 'h', type: 'core/heading', data: { text, level: 'h1' } });
  const news = scope({ value: 'News', label: 'News', slug: 'news', page: 2, count: 7 });
  const html = (text: string, renderVersion: number, context: Record<string, unknown> = {}) =>
    renderBlocks([heading(text)], { registry, renderVersion, context: { page: { title: 'Posts' }, ...context } } as never);
  const text = (out: string) => out.match(/<h1[^>]*>([\s\S]*?)<\/h1>/)?.[1]?.replace(/<[^>]+>/g, '');

  it('fills a heading on a category page with the label, slug, value, count and page', () => {
    expect(text(html('{{page.title}}: {{category.label}} ({{category.count}}, {{category.slug}}, page {{category.page}})', 37, { category: news })))
      .toBe('Posts: News (7, news, page 2)');
    expect(text(html('{{category.label}}', 37, { category: news }))).toBe('News');
  });

  it('is empty on the list page itself', () => {
    expect(text(html('{{page.title}}{{category.label}}', 37, { category: scope() }))).toBe('Posts');
  });

  it('leaves the text as written without category pages or before render version 37', () => {
    const literal = html('{{page.title}}: {{category.label}}', 37);
    expect(text(literal)).toContain('{{category.label}}');
    expect(html('{{page.title}}: {{category.label}}', 36, { category: news })).toBe(html('{{page.title}}: {{category.label}}', 36));
  });

  it('decides a show_if condition', () => {
    const block = (condition: string): Block => ({ id: 'c', type: 'core/show_if', data: { condition }, children: [heading('Shown')] });
    const render = (context: Record<string, unknown>) => renderBlocks([block('category.label')], { registry, renderVersion: 37, context } as never);
    expect(render({ category: news })).toContain('Shown');
    expect(render({ category: scope() })).not.toContain('Shown');
  });
});

describe('category page titles and descriptions', () => {
  const list = { title: 'News', seo_title: 'Latest news', seo_description: 'All our news.' };
  const events = scope({ value: 'Events', label: 'Events', slug: 'events', page: 1, count: 3 });

  it('defaults to "<list title>: <category label>", one per category', () => {
    expect(categoryPageMetadata(list, events)).toEqual({ seo_title: 'Latest news: Events', seo_description: 'Latest news: Events' });
    expect(categoryPageMetadata({ title: 'News' }, events)).toEqual({ seo_title: 'News: Events', seo_description: 'News: Events' });
    const titles = ['Events', 'Guides', 'Tools'].map(label => categoryPageMetadata(list, scope({ value: label, label, slug: label.toLowerCase(), page: 1, count: 1 })).seo_title);
    expect(new Set(titles).size).toBe(3);
  });

  it('keeps the title of the category on its later pages', () => {
    expect(categoryPageMetadata(list, scope({ ...events.current!, page: 2 }))).toEqual(categoryPageMetadata(list, events));
  });

  it('fills in a title or description that uses category tokens, empty on the list page', () => {
    const templated = { title: 'News', seo_title: '{{category.label}} news', seo_description: '{{category.count}} articles about {{category.label}}.' };
    expect(categoryPageMetadata(templated, events)).toEqual({ seo_title: 'Events news', seo_description: '3 articles about Events.' });
    expect(categoryPageMetadata(templated, scope())).toEqual({ seo_title: 'news', seo_description: 'articles about .' });
    expect(categoryPageMetadata({ title: 'News', seo_title: '{{category.label}}' }, scope())).toEqual({ seo_title: undefined });
  });

  it('changes nothing on the list page without tokens', () => {
    expect(categoryPageMetadata(list, scope())).toEqual({});
  });
});
