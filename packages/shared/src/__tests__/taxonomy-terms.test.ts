/**
 * Render version 37: taxonomies of choice fields — validation, conversion,
 * archive route planning and pagination, term texts on archive pages, term
 * links in field lists and `terms` menu items.
 */
import { describe, expect, it } from 'vitest';
import {
  archivePathError, buildCoreBlockRegistry, categoryCurrent, categoryListSettings, categoryPageMetadata, categoryValues, createPageSource,
  findCategoryListing, pageContentValues, planCategoryRoutes, renderBlock, resolveMenu, suggestedArchivePath, taxonomyFromChoices, taxonomyLookup,
  taxonomyOptions, termArchiveUrl, uniqueTermSlug, validateMenu, validateTaxonomy,
  type CategoryScope, type ContentType, type FieldTaxonomy, type Page,
} from '../index.js';
import type { Block } from '../types.js';

const registry = buildCoreBlockRegistry();
const TAXONOMY: FieldTaxonomy = { archive_path: '/news/{term}/', terms: [
  { id: 'Sport', label: 'Sports', slug: 'sport', heading: 'All about sport', intro: 'Matches.\n\nResults daily.', seo_title: 'Sport news' },
  { id: 'Culture', label: 'Culture', slug: 'culture' },
  { id: 'economy', label: 'Economy', slug: 'economy' },
] };
const news: ContentType = { id: 'news', name: 'news', label_singular: 'Article', label_plural: 'Articles', route_template: '/news/{slug}', created_at: '', fields: [
  { name: 'category', type: 'select', label: 'Category', ...taxonomyOptions(TAXONOMY), taxonomy: TAXONOMY },
  { name: 'tags', type: 'multiselect', label: 'Tags', options: ['a', 'b'] },
] };
const article = (id: string, category: unknown): Page => ({ id, title: id, slug: id, status: 'published', content_type: 'news', fields: { category }, content_mode: 'blocks', blocks: [] } as Page);
const pages = [article('a1', 'Sport'), article('a2', 'Sport'), article('a3', 'Sport'), article('a4', 'Sport'), article('a5', 'Sport'), article('c1', 'Culture'), article('x1', 'Unknown')];
const pageSource = createPageSource([news], pages, 'always');
const listData = (extra: Record<string, unknown> = {}) => ({ source_type: 'pages', ...list(extra).data });
const list = (extra: Record<string, unknown> = {}): Block => ({ id: 'news-list', type: 'core/page_list', data: { content_type: 'news', sort_by: 'title', sort_order: 'asc', category_field: 'category', paginate: 2, ...extra } });

describe('taxonomy validation and conversion', () => {
  it('accepts a taxonomy, trims texts and drops empty ones', () => {
    const { taxonomy, errors } = validateTaxonomy({ archive_path: '/news/{term}/', terms: [{ id: 'x', label: ' X ', slug: 'x', heading: '  ', intro: 'One\r\n\r\nTwo' }] });
    expect(errors).toEqual([]);
    expect(taxonomy).toEqual({ archive_path: '/news/{term}/', terms: [{ id: 'x', label: 'X', slug: 'x', intro: 'One\n\nTwo' }] });
  });
  it('reports duplicate ids and slugs, bad slugs, the reserved slug and unknown properties', () => {
    const { taxonomy, errors } = validateTaxonomy({ archive_path: '/news/{term}/', terms: [
      { id: 'a', label: 'A', slug: 'a' }, { id: 'a', label: 'B', slug: 'a' }, { id: 'c', label: 'C', slug: 'Not A Slug' }, { id: 'd', label: 'D', slug: 'page' }, { id: 'e', label: 'E', slug: 'e', colour: 'red' },
    ] });
    expect(taxonomy).toBeNull();
    expect(errors).toEqual(expect.arrayContaining([
      expect.stringContaining('terms[1].id: "a" is used twice'), expect.stringContaining('terms[1].slug: "a" is used twice'),
      expect.stringContaining('terms[2].slug'), expect.stringContaining('reserved for numbered pages'), expect.stringContaining('terms[4].colour: unknown term property'),
    ]));
  });
  it('needs {term} as the last segment of the archive path', () => {
    expect(archivePathError('/news/{term}/')).toBeNull();
    expect(archivePathError('/{term}')).toBeNull();
    for (const bad of ['', 'news/{term}/', '/news/', '/news/{term}/feed/', '/news/{term}/{term}/', '/news/x{term}/', '/news//{term}/', '/news/{term}?a=1', '/a b/{term}/'])
      expect(archivePathError(bad), bad).not.toBeNull();
  });
  it('converts choices to terms that keep the stored value as id, so no Page changes', () => {
    const taxonomy = taxonomyFromChoices({ options: ['Sport', 'Cafe', 'Café', 'page'], option_labels: ['Sports', '', ''] }, '/news/{term}/');
    expect(taxonomy.terms).toEqual([
      { id: 'Sport', label: 'Sports', slug: 'sports' }, { id: 'Cafe', label: 'Cafe', slug: 'cafe' },
      { id: 'Café', label: 'Café', slug: 'cafe-2' }, { id: 'page', label: 'page', slug: 'page-2' },
    ]);
    expect(validateTaxonomy(taxonomy).errors).toEqual([]);
    expect(taxonomyOptions(taxonomy)).toEqual({ options: ['Sport', 'Cafe', 'Café', 'page'], option_labels: ['Sports', 'Cafe', 'Café', 'page'] });
  });
  it('suggests an archive path under the type’s address and unique slugs', () => {
    expect(suggestedArchivePath(news, 'category')).toBe('/news/category/{term}/');
    expect(suggestedArchivePath({ ...news, route_template: '' }, 'topic')).toBe('/articles/topic/{term}/');
    expect(uniqueTermSlug('Sport', TAXONOMY.terms)).toBe('sport-2');
    expect(uniqueTermSlug('Sport', TAXONOMY.terms, 'Sport')).toBe('sport');
    expect(termArchiveUrl(TAXONOMY, 'åre', 2, 'never')).toBe('/news/%C3%A5re/page/2');
  });
});

describe('term archive pages', () => {
  it('plan every term at the archive path, in term order, paginated by its own count', () => {
    const listing = findCategoryListing([list()], registry, 37, 'news-page', taxonomyLookup([news]))!;
    expect(listing.settings.taxonomy).toBe(TAXONOMY);
    const { values, perItem } = categoryValues(pageSource(listing.query), listing.settings, pageSource);
    expect(values.map(value => [value.label, value.slug, value.count])).toEqual([['Sports', 'sport', 5], ['Culture', 'culture', 1], ['Economy', 'economy', 0]]);
    // A value that is no term makes no category.
    expect(perItem.flat()).not.toContain('Unknown');
    expect(planCategoryRoutes('news', listing.settings, values, listing.per_page).map(route => route.route)).toEqual([
      'news/sport', 'news/sport/page/2', 'news/sport/page/3', 'news/culture', 'news/economy',
    ]);
    // Without paginate one page per term.
    expect(planCategoryRoutes('news', listing.settings, values, 0).map(route => route.route)).toEqual(['news/sport', 'news/culture', 'news/economy']);
  });
  it('ignore the taxonomy before render version 37 and for a field without one', () => {
    expect(categoryListSettings(listData(), 36, taxonomyLookup([news]))).toBeNull();
    expect(categoryListSettings(listData({ category_field: 'tags' }), 37, taxonomyLookup([news]))?.taxonomy).toBeUndefined();
    expect(categoryListSettings(listData(), 37)?.taxonomy).toBeUndefined();
  });
  it('carry the term’s heading, intro and SEO texts into the route and the head', () => {
    const settings = categoryListSettings(listData(), 37, taxonomyLookup([news]))!;
    const { values } = categoryValues(pageSource({ content_type: 'news' }), settings, pageSource);
    const [sport] = planCategoryRoutes('news', settings, values, 2);
    const current = categoryCurrent(sport!);
    expect(current).toEqual({ value: 'Sport', label: 'Sports', slug: 'sport', page: 1, count: 5,
      term: { heading: 'All about sport', intro: 'Matches.\n\nResults daily.', seo_title: 'Sport news', seo_description: 'Matches.' } });
    const scope: CategoryScope = { block_id: 'news-list', listing_url: '/news/', current };
    expect(categoryPageMetadata({ title: 'News' }, scope)).toEqual({ title: 'All about sport', seo_title: 'Sport news', seo_description: 'Matches.' });
    const plain: CategoryScope = { ...scope, current: categoryCurrent(planCategoryRoutes('news', settings, values, 2).find(route => route.slug === 'economy')!) };
    expect(categoryPageMetadata({ title: 'News' }, plain)).toEqual({ title: 'Economy', seo_title: 'News: Economy', seo_description: 'News: Economy' });
  });
  it('render the term links, the intro and a pager under the archive address', () => {
    const settings = categoryListSettings(listData(), 37, taxonomyLookup([news]))!;
    const { values } = categoryValues(pageSource({ content_type: 'news' }), settings, pageSource);
    const route = planCategoryRoutes('news', settings, values, 2)[0]!;
    const html = renderBlock(list(), { registry, renderVersion: 37, pageSource,
      context: { pagination: { current: 1, base_url: '/news/', trailing_slash: 'always' }, category: { block_id: 'news-list', listing_url: '/news/', current: categoryCurrent(route) } } } as never);
    expect([...html.matchAll(/class="tr-list-category[^"]*" href="([^"]+)"/g)].map(match => match[1])).toEqual(['/news/', '/news/sport/', '/news/culture/', '/news/economy/']);
    expect(html).toContain('<div class="tr-list-category-intro"><p>Matches.</p><p>Results daily.</p></div>');
    expect(html).toContain('href="/news/sport/page/2/"');
    expect(html).toContain('aria-current="page">Sports<');
  });
});

describe('term links in a field list', () => {
  const block: Block = { id: 'facts', type: 'core/field_list', data: { fields: [{ field: 'category' }] } };
  const render = (renderVersion: number, context: Record<string, unknown> = {}, data = block.data) => renderBlock({ ...block, data }, { registry, renderVersion, pageSource,
    context: { page: pageContentValues(article('a1', 'Sport')), content_type: news, pagination: { current: 1, base_url: '/', trailing_slash: 'always' }, ...context } } as never);
  it('links the term to its archive page from render version 37', () => {
    expect(render(37)).toContain('<dd><a href="/news/sport/">Sports</a></dd>');
    expect(render(36)).toContain('<dd>Sports</dd>');
  });
  it('links only to taxonomies whose archive pages the publication has, and lets an option link win', () => {
    expect(render(37, { taxonomy_archives: [] })).toContain('<dd>Sports</dd>');
    expect(render(37, { taxonomy_archives: ['news.category'] })).toContain('href="/news/sport/"');
    expect(render(37, {}, { fields: [{ field: 'category', item_links: [{ value: 'Sport', url: '/sport-landing/' }] }] })).toContain('href="/sport-landing/"');
  });
});

describe('terms menu items', () => {
  const lookup = taxonomyLookup([news]);
  const menu = { id: 'main', name: 'Main', items: [
    { id: 'news', type: 'page' as const, page_id: 'news', children: [{ id: 'cats', type: 'terms' as const, content_type: 'news', field: 'category' }] },
    { id: 'topics', type: 'terms' as const, content_type: 'news', field: 'category', label: 'Topics' },
  ] };
  const menuPages = [{ id: 'news', title: 'News', path: '/news/', status: 'published' }];
  it('validates content_type and field and allows no children', () => {
    expect(validateMenu(menu).errors).toEqual([]);
    expect(validateMenu(menu).menu?.items[0]?.children?.[0]).toEqual({ id: 'cats', type: 'terms', content_type: 'news', field: 'category' });
    const { errors } = validateMenu({ ...menu, items: [{ id: 'x', type: 'terms', children: [{ id: 'y', type: 'heading', label: 'Y' }] }] });
    expect(errors.map(error => error.path)).toEqual(['items[0].content_type', 'items[0].field', 'items[0].children']);
  });
  it('lists every term in order, in place or under a label, and marks the current one', () => {
    const { items, warnings } = resolveMenu(menu, menuPages, '/news/culture/', { renderVersion: 37, taxonomies: lookup });
    expect(warnings).toEqual([]);
    expect(items[0]!.children.map(child => [child.label, child.href, child.current])).toEqual([['Sports', '/news/sport/', false], ['Culture', '/news/culture/', true], ['Economy', '/news/economy/', false]]);
    expect(items[0]!.current_ancestor).toBe(true);
    expect(items[1]).toMatchObject({ label: 'Topics', href: null });
    expect(items[1]!.children).toHaveLength(3);
  });
  it('leaves the item out before render version 37, without archive pages or for an unknown taxonomy', () => {
    for (const options of [{ renderVersion: 36, taxonomies: lookup }, { renderVersion: 37, taxonomies: lookup, taxonomyArchives: [] }, { renderVersion: 37 }]) {
      const { items, warnings } = resolveMenu(menu, menuPages, '/', options);
      expect(items.map(item => item.label)).toEqual(['News']);
      expect(items[0]!.children).toEqual([]);
      expect(warnings).toHaveLength(2);
    }
  });
});
