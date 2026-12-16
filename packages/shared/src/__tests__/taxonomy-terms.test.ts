/**
 * Render version 37: site taxonomies linked from choice fields — validation,
 * conversion and term matching, archive route planning and pagination across
 * the content types that share a taxonomy, term texts on archive pages, term
 * links in field lists and `terms` menu items.
 */
import { describe, expect, it } from 'vitest';
import {
  archivePathError, buildCoreBlockRegistry, categoryCurrent, categoryListSettings, categoryPageMetadata, categoryValues, createPageSource,
  findCategoryListing, matchTerm, pageContentValues, planCategoryRoutes, renderBlock, resolveMenu, suggestedArchivePath, taxonomyFromChoices, taxonomyIndex,
  taxonomyOptions, termArchiveUrl, uniqueTermSlug, validateMenu, validateTaxonomy, validateTaxonomies, defaultArchivePath, newTaxonomyId,
  type CategoryScope, type ContentType, type Page, type SiteTaxonomy,
} from '../index.js';
import type { Block } from '../types.js';

const registry = buildCoreBlockRegistry();
const TAXONOMY: SiteTaxonomy = { id: 'topics', label: 'Topics', archive_path: '/news/{term}/', terms: [
  { id: 'Sport', label: 'Sports', slug: 'sport', heading: 'All about sport', intro: 'Matches.\n\nResults daily.', seo_title: 'Sport news' },
  { id: 'Culture', label: 'Culture', slug: 'culture' },
  { id: 'economy', label: 'Economy', slug: 'economy' },
] };
const news: ContentType = { id: 'news', name: 'news', label_singular: 'Article', label_plural: 'Articles', route_template: '/news/{slug}', created_at: '', fields: [
  { name: 'category', type: 'select', label: 'Category', ...taxonomyOptions(TAXONOMY), taxonomy: 'topics' },
  { name: 'tags', type: 'multiselect', label: 'Tags', options: ['a', 'b'] },
] };
const article = (id: string, category: unknown): Page => ({ id, title: id, slug: id, status: 'published', content_type: 'news', fields: { category }, content_mode: 'blocks', blocks: [] } as Page);
const pages = [article('a1', 'Sport'), article('a2', 'Sport'), article('a3', 'Sport'), article('a4', 'Sport'), article('a5', 'Sport'), article('c1', 'Culture'), article('x1', 'Unknown')];
const pageSource = createPageSource([news], pages, 'always', { taxonomies: [TAXONOMY] });
const index = taxonomyIndex([news], [TAXONOMY]);
const listData = (extra: Record<string, unknown> = {}) => ({ source_type: 'pages', ...list(extra).data });
const list = (extra: Record<string, unknown> = {}): Block => ({ id: 'news-list', type: 'core/page_list', data: { content_type: 'news', sort_by: 'title', sort_order: 'asc', category_field: 'category', paginate: 2, ...extra } });

describe('taxonomy validation and conversion', () => {
  it('accepts a taxonomy, trims texts and drops empty ones', () => {
    const { taxonomy, errors } = validateTaxonomy({ id: 'topics', label: ' Topics ', archive_path: '/news/{term}/', terms: [{ id: 'x', label: ' X ', slug: 'x', heading: '  ', intro: 'One\r\n\r\nTwo' }] });
    expect(errors).toEqual([]);
    expect(taxonomy).toEqual({ id: 'topics', label: 'Topics', archive_path: '/news/{term}/', terms: [{ id: 'x', label: 'X', slug: 'x', intro: 'One\n\nTwo' }] });
  });
  it('reports duplicate ids and slugs, bad slugs, the reserved slug and unknown properties', () => {
    const { taxonomy, errors } = validateTaxonomy({ id: 'topics', label: 'Topics', archive_path: '/news/{term}/', terms: [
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
    const taxonomy = taxonomyFromChoices({ options: ['Sport', 'Cafe', 'Café', 'page'], option_labels: ['Sports', '', ''] }, { id: 'topics', label: 'Topics', archive_path: '/news/{term}/' });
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
    expect(defaultArchivePath({ id: 'topics', label: 'Ämnen' })).toBe('/amnen/{term}/');
    expect(newTaxonomyId('Topics', [{ id: 'topics' }])).toBe('topics-2');
    expect(newTaxonomyId('2026 tags', [])).toMatch(/^[a-z]/);
  });
  it('validates the site list: ids and archive paths once each', () => {
    const other = { ...TAXONOMY, terms: [] };
    expect(validateTaxonomies([TAXONOMY, { ...other, id: 'tags', archive_path: '/tags/{term}/' }]).errors).toEqual([]);
    expect(validateTaxonomies([TAXONOMY, other]).errors.join(' ')).toMatch(/topics.*twice|twice.*topics/);
    expect(validateTaxonomies([TAXONOMY, { ...other, id: 'tags' }]).errors.join(' ')).toContain('/news/{term}/');
    expect(validateTaxonomy({ ...other, id: 'Not An Id' }).errors.join(' ')).toContain('id');
  });
  it('matches a value to a term by id, else label, else slug', () => {
    expect(matchTerm(TAXONOMY, 'Sport')).toEqual({ term_id: 'Sport', by: 'id' });
    expect(matchTerm(TAXONOMY, 'sports')).toEqual({ term_id: 'Sport', by: 'label' });
    expect(matchTerm(TAXONOMY, 'x', 'Culture')).toEqual({ term_id: 'Culture', by: 'label' });
    expect(matchTerm(TAXONOMY, 'ECONOMY')).toEqual({ term_id: 'economy', by: 'label' });
    expect(matchTerm({ terms: [{ id: 't1', label: 'Food & drink', slug: 'food' }] }, 'food')).toEqual({ term_id: 't1', by: 'slug' });
    expect(matchTerm(TAXONOMY, 'Unknown')).toBeNull();
  });
});

describe('term archive pages', () => {
  it('plan every term at the archive path, in term order, paginated by its own count', () => {
    const listing = findCategoryListing([list()], registry, 37, 'news-page', index)!;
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
    expect(categoryListSettings(listData(), 36, index)).toBeNull();
    expect(categoryListSettings(listData({ category_field: 'tags' }), 37, index)?.taxonomy).toBeUndefined();
    expect(categoryListSettings(listData(), 37)?.taxonomy).toBeUndefined();
  });
  it('carry the term’s heading, intro and SEO texts into the route and the head', () => {
    const settings = categoryListSettings(listData(), 37, index)!;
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
    const settings = categoryListSettings(listData(), 37, index)!;
    const { values } = categoryValues(pageSource({ content_type: 'news' }), settings, pageSource);
    const route = planCategoryRoutes('news', settings, values, 2)[0]!;
    const html = renderBlock(list(), { registry, renderVersion: 37, pageSource,
      context: { pagination: { current: 1, base_url: '/news/', trailing_slash: 'always' }, category: { block_id: 'news-list', listing_url: '/news/', current: categoryCurrent(route) } } } as never);
    expect([...html.matchAll(/class="tr-list-category[^"]*" href="([^"]+)"/g)].map(match => match[1])).toEqual(['/news/', '/news/sport/', '/news/culture/', '/news/economy/']);
    // The intro is a Text block above the category links.
    expect(html).toMatch(/^<div class="tr-list-category-intro"><div data-block="prose"[^>]*><p>Matches\.<\/p><p>Results daily\.<\/p><\/div><\/div><div class="tr-list-categories-view"><nav/);
    expect(html).toContain('href="/news/sport/page/2/"');
    expect(html).toContain('aria-current="page">Sports<');
  });
  const termPage = (slug: string, extra: Record<string, unknown> = {}, term: Partial<SiteTaxonomy['terms'][number]> = {}, language?: string) => {
    const settings = categoryListSettings(listData(), 37, index)!;
    const { values } = categoryValues(pageSource({ content_type: 'news' }), settings, pageSource);
    const route = planCategoryRoutes('news', settings, values, 2).find(entry => entry.slug === slug)!;
    return renderBlock(list(extra), { registry, renderVersion: 37, pageSource,
      context: { ...(language ? { page: { language } } : {}), pagination: { current: 1, base_url: '/news/', trailing_slash: 'always' },
        category: { block_id: 'news-list', listing_url: '/news/', current: categoryCurrent({ ...route, term: { ...route.term!, ...term } }) } } } as never);
  };
  it('put the intro above the term’s own blocks, and those above the category links', () => {
    const html = termPage('sport', {}, { blocks_before: [{ id: 'b1', type: 'core/heading', data: { text: 'Own heading', level: 'h2' } }] });
    const at = (text: string) => html.indexOf(text);
    expect(at('Results daily.')).toBeGreaterThan(-1);
    expect(at('Results daily.')).toBeLessThan(at('Own heading'));
    expect(at('Own heading')).toBeLessThan(at('<nav class="tr-list-categories"'));
    // Once each.
    expect(html.split('Results daily.')).toHaveLength(2);
    expect(html.split('Own heading')).toHaveLength(2);
  });
  it('say that a term without Pages has nothing yet, in the page language, unless the list has its own message', () => {
    expect(termPage('economy')).toContain('<p class="tr-list-empty-term">Nothing here yet.</p>');
    expect(termPage('economy', {}, {}, 'sv')).toContain('Här finns inget ännu.');
    const own = termPage('economy', { empty_state: '<p>No economy news.</p>' });
    expect(own).toContain('No economy news.');
    expect(own).not.toContain('tr-list-empty-term');
    expect(termPage('sport')).not.toContain('tr-list-empty-term');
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
    expect(render(37, { taxonomy_archives: ['topics'] })).toContain('href="/news/sport/"');
    expect(render(37, {}, { fields: [{ field: 'category', item_links: [{ value: 'Sport', url: '/sport-landing/' }] }] })).toContain('href="/sport-landing/"');
  });
});

describe('terms menu items', () => {
  const lookup = index;
  const menu = { id: 'main', name: 'Main', items: [
    { id: 'news', type: 'page' as const, page_id: 'news', children: [{ id: 'cats', type: 'terms' as const, taxonomy: 'topics' }] },
    { id: 'topics', type: 'terms' as const, taxonomy: 'topics', label: 'Topics' },
  ] };
  const menuPages = [{ id: 'news', title: 'News', path: '/news/', status: 'published' }];
  it('validates the taxonomy and allows no children', () => {
    expect(validateMenu(menu).errors).toEqual([]);
    expect(validateMenu(menu).menu?.items[0]?.children?.[0]).toEqual({ id: 'cats', type: 'terms', taxonomy: 'topics' });
    const { errors } = validateMenu({ ...menu, items: [{ id: 'x', type: 'terms', children: [{ id: 'y', type: 'heading', label: 'Y' }] }] });
    expect(errors.map(error => error.path)).toEqual(['items[0].taxonomy', 'items[0].children']);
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

describe('a taxonomy shared by three content types', () => {
  const TOPICS: SiteTaxonomy = { id: 'topics', label: 'Topics', archive_path: '/topics/{term}/', terms: [
    { id: 'sport', label: 'Sport', slug: 'sport', intro: 'Everything sport.' }, { id: 'food', label: 'Food', slug: 'food' }, { id: 'empty', label: 'Empty', slug: 'empty' },
  ] };
  const type = (id: string, field: Record<string, unknown>): ContentType => ({ id, name: id, label_singular: id, label_plural: `${id}s`, route_template: `/${id}/{slug}`, created_at: '',
    fields: [{ name: 'f', label: 'F', type: 'select', ...field } as never] });
  const types = [
    // Its own default order differs from the others', so the shared lists sort newest first by publication date.
    { ...type('news', { name: 'category', type: 'select', ...taxonomyOptions(TOPICS), taxonomy: 'topics' }), sort_field: 'title', sort_dir: 'asc' } as ContentType,
    type('events', { name: 'topic', type: 'select', ...taxonomyOptions(TOPICS), taxonomy: 'topics' }),
    type('guides', { name: 'subjects', type: 'multiselect', ...taxonomyOptions(TOPICS), taxonomy: 'topics' }),
    type('other', { name: 'category', type: 'select', options: ['sport'] }),
  ];
  const item = (id: string, contentType: string, fields: Record<string, unknown>, date: string): Page => ({ id, title: id, slug: id, status: 'published', content_type: contentType,
    date_published: date, fields, content_mode: 'blocks', blocks: [] } as Page);
  const all = [
    item('n1', 'news', { category: 'sport' }, '2026-01-05'), item('n2', 'news', { category: 'food' }, '2026-01-01'),
    item('e1', 'events', { topic: 'sport' }, '2026-01-04'), item('e2', 'events', { topic: 'sport' }, '2026-01-02'),
    item('g1', 'guides', { subjects: ['sport', 'food'] }, '2026-01-03'),
    // Not linked to the taxonomy, and not listed: never part of its archive.
    item('o1', 'other', { category: 'sport' }, '2026-01-06'),
  ];
  const source = createPageSource(types, all, 'always', { taxonomies: [TOPICS] });
  const sharedList = (extra: Record<string, unknown> = {}): Block => ({ id: 'all', type: 'core/page_list',
    data: { content_type: 'news', content_types: ['events', 'guides'], category_field: 'category', paginate: 2, ...extra } });

  it('indexes the links of every type', () => {
    expect(source.taxonomy?.links('topics')).toEqual([
      { content_type: 'news', field: 'category', multiple: false }, { content_type: 'events', field: 'topic', multiple: false }, { content_type: 'guides', field: 'subjects', multiple: true },
    ]);
    expect(source.taxonomy?.fieldOf('events', 'topics')).toBe('topic');
    expect(source.taxonomy?.ofField('other', 'category')).toBeUndefined();
  });
  it('makes one archive with every listed type’s items, counted together', () => {
    const listing = findCategoryListing([sharedList()], registry, 37, 'hub', source.taxonomy)!;
    expect(listing.settings.taxonomy?.id).toBe('topics');
    expect(listing.settings.taxonomy_fields).toEqual({ news: 'category', events: 'topic', guides: 'subjects' });
    expect(listing.query.content_types).toEqual(['news', 'events', 'guides']);
    const items = source(listing.query);
    // Merged and sorted together, newest first, without the unlisted type.
    expect(items.map(entry => entry.id)).toEqual(['n1', 'e1', 'g1', 'e2', 'n2']);
    const { values, perItem } = categoryValues(items, listing.settings, source);
    expect(values.map(value => [value.value, value.count])).toEqual([['sport', 4], ['food', 2], ['empty', 0]]);
    expect(perItem).toEqual([['sport'], ['sport'], ['sport', 'food'], ['sport'], ['food']]);
    expect(planCategoryRoutes('', listing.settings, values, listing.per_page).map(route => [route.route, route.count])).toEqual([
      ['topics/sport', 4], ['topics/sport/page/2', 4], ['topics/food', 2], ['topics/empty', 0],
    ]);
  });
  it('renders a term’s archive page with items of every type, paginated together, intro on page 1 only', () => {
    const listing = findCategoryListing([sharedList()], registry, 37, 'hub', source.taxonomy)!;
    const { values } = categoryValues(source(listing.query), listing.settings, source);
    const routes = planCategoryRoutes('', listing.settings, values, listing.per_page);
    const page = (n: number) => renderBlock(sharedList(), { registry, renderVersion: 37, pageSource: source, context: {
      pagination: { current: n, base_url: '/topics/sport/', trailing_slash: 'always' },
      category: { block_id: 'all', listing_url: '/hub/', current: categoryCurrent(routes.find(route => route.slug === 'sport' && route.page === n)!) } } } as never);
    const first = page(1), second = page(2);
    expect([...first.matchAll(/href="\/(news|events|guides|other)\/([a-z0-9]+)\/?"/g)].map(match => match[2])).toEqual(['n1', 'e1']);
    expect([...second.matchAll(/href="\/(news|events|guides|other)\/([a-z0-9]+)\/?"/g)].map(match => match[2])).toEqual(['g1', 'e2']);
    expect(first).toContain('Everything sport.');
    expect(second).not.toContain('Everything sport.');
  });
  it('links each type’s field to the shared archive and lists the terms in a menu', () => {
    const block: Block = { id: 'facts', type: 'core/field_list', data: { fields: [{ field: 'topic' }] } };
    const html = renderBlock(block, { registry, renderVersion: 37, pageSource: source, context: { page: pageContentValues(all[2]!), content_type: types[1], taxonomy_archives: ['topics'],
      pagination: { current: 1, base_url: '/', trailing_slash: 'always' } } } as never);
    expect(html).toContain('<a href="/topics/sport/">Sport</a>');
    const { items } = resolveMenu({ id: 'm', name: 'M', items: [{ id: 't', type: 'terms', taxonomy: 'topics' }] }, [], '/topics/food/', { renderVersion: 37, taxonomies: source.taxonomy });
    expect(items.map(entry => [entry.label, entry.href, entry.current])).toEqual([['Sport', '/topics/sport/', false], ['Food', '/topics/food/', true], ['Empty', '/topics/empty/', false]]);
  });
  it('names each post card’s content type in a list over several types, unless turned off', () => {
    const render = (data: Record<string, unknown>) => renderBlock({ id: 'mixed', type: 'core/page_list', data: { content_type: 'news', paginate: 10, ...data } },
      { registry, renderVersion: 37, pageSource: source, context: { pagination: { current: 1, base_url: '/', trailing_slash: 'always' } } } as never);
    const labels = (html: string) => [...html.matchAll(/<div class="block-postcard-meta[^"]*"[^>]*><span class="block-postcard-type">([^<]+)<\/span>\s*<time/g)].map(match => match[1]);
    expect(labels(render({ content_types: ['events'] }))).toEqual(['news', 'events', 'events', 'news']);
    expect(render({ content_types: ['events'], show_content_type: false })).not.toContain('block-postcard-type');
    expect(render({})).not.toContain('block-postcard-type');
  });
  it('shows a linked field’s term labels where it is bound as text, from render version 37', () => {
    const heading = (text: string, renderVersion = 37, item: Page = all[4]!) => renderBlock({ id: 'h', type: 'core/heading', data: { text, level: 'h2' } },
      { registry, renderVersion, pageSource: source, context: { page: pageContentValues(all[0]!), item: pageContentValues(item), pagination: { current: 1, base_url: '/', trailing_slash: 'always' } } } as never);
    expect(heading('{{page.category}}')).toContain('>Sport<');
    expect(heading('{{item.subjects}}')).toContain('>Sport, Food<');
    expect(heading('Filed under {{item.subjects}}')).toContain('>Filed under Sport, Food<');
    expect(heading('{{item.subjects}}', 36)).not.toContain('Sport, Food');
    // A field that links no taxonomy shows its stored value.
    expect(heading('{{item.category}}', 37, all[5]!)).toContain('>sport<');
  });
  it('a list over several types works without a taxonomy, and needs render version 37', () => {
    const plain: Block = { id: 'mixed', type: 'core/page_list', data: { content_type: 'news', content_types: ['events'], paginate: 10 } };
    const html = renderBlock(plain, { registry, renderVersion: 37, pageSource: source, context: { pagination: { current: 1, base_url: '/', trailing_slash: 'always' } } } as never);
    expect([...html.matchAll(/href="\/(news|events)\/([a-z0-9]+)\/?"/g)].map(match => match[2])).toEqual(['n1', 'e1', 'e2', 'n2']);
    const before = renderBlock(plain, { registry, renderVersion: 36, pageSource: source, context: { pagination: { current: 1, base_url: '/', trailing_slash: 'always' } } } as never);
    expect([...before.matchAll(/href="\/(news|events)\/([a-z0-9]+)\/?"/g)].map(match => match[2]).sort()).toEqual(['n1', 'n2']);
  });
});
