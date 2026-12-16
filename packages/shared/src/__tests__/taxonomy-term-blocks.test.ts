/**
 * Render version 37: a taxonomy term's own blocks (`blocks_before`,
 * `blocks_after`) on the first page of its archive, just above and below the
 * list that makes the archive; validation and what the build collects.
 */
import { describe, expect, it } from 'vitest';
import {
  buildCoreBlockRegistry, categoryCurrent, categoryListSettings, categoryTermBlocks, categoryValues, createPageSource, normalizeTerm,
  planCategoryRoutes, renderBlocks, taxonomyIndex, taxonomyOptions, validateTaxonomy, TAXONOMY_LIMITS,
  type CategoryScope, type ContentType, type SiteTaxonomy, type Page,
} from '../index.js';
import type { Block } from '../types.js';

const registry = buildCoreBlockRegistry();
const heading = (id: string, text: string): Block => ({ id, type: 'core/heading', data: { text } });
const TAXONOMY: SiteTaxonomy = { id: 'topics', label: 'Topics', archive_path: '/news/{term}/', terms: [
  { id: 'sport', label: 'Sport', slug: 'sport', intro: 'Matches.',
    blocks_before: [heading('sport-top', 'Above {{category.label}}')], blocks_after: [heading('sport-end', 'Below sport')] },
  { id: 'culture', label: 'Culture', slug: 'culture' },
] };
const news: ContentType = { id: 'news', name: 'news', label_singular: 'Article', label_plural: 'Articles', route_template: '/news/{slug}', created_at: '', fields: [
  { name: 'category', type: 'select', label: 'Category', ...taxonomyOptions(TAXONOMY), taxonomy: 'topics' },
] };
const article = (id: string, category: string): Page => ({ id, title: id, slug: id, status: 'published', content_type: 'news', fields: { category }, content_mode: 'blocks', blocks: [] } as Page);
const pageSource = createPageSource([news], [article('a1', 'sport'), article('a2', 'sport'), article('a3', 'sport'), article('c1', 'culture')], 'always');
const list: Block = { id: 'news-list', type: 'core/page_list', data: { content_type: 'news', sort_by: 'title', sort_order: 'asc', category_field: 'category', paginate: 2 } };
// The list Page: an intro heading, the list inside a section, a closing heading.
const listPage: Block[] = [heading('page-top', 'News'), { id: 'wrap', type: 'core/section', data: {}, children: [list] }, heading('page-end', 'Contact us')];

function routes() {
  const settings = categoryListSettings({ source_type: 'pages', ...list.data }, 37, taxonomyIndex([news], [TAXONOMY]))!;
  const { values } = categoryValues(pageSource({ content_type: 'news' }), settings, pageSource);
  return planCategoryRoutes('news', settings, values, 2);
}
const scopeFor = (slug: string | null, page = 1): CategoryScope => {
  const route = slug ? routes().find(candidate => candidate.slug === slug && candidate.page === page)! : null;
  return { block_id: 'news-list', listing_url: '/news/', ...(route ? { current: categoryCurrent(route) } : {}) };
};
const render = (scope: CategoryScope, renderVersion = 37) => renderBlocks(listPage, { registry, renderVersion, pageSource,
  context: { pagination: { current: 1, base_url: '/news/', trailing_slash: 'always' }, category: scope } } as never);

describe('a term’s own blocks', () => {
  it('render just above and below the list on the term’s archive page, inside the list’s container', () => {
    const html = render(scopeFor('sport'));
    const top = html.indexOf('Above Sport'), end = html.indexOf('Below sport');
    const listStart = html.indexOf('tr-list-categories-view'), listEnd = html.lastIndexOf('href="/news/a2/"');
    expect(listEnd).toBeGreaterThan(listStart);
    expect(top).toBeGreaterThan(html.indexOf('>News<'));
    expect(top).toBeLessThan(listStart);
    expect(end).toBeGreaterThan(listEnd);
    expect(end).toBeLessThan(html.indexOf('Contact us'));
    // Inside the section that holds the list, so the layout around it stays.
    expect(html.slice(html.indexOf('block-section-inner'), html.indexOf('</section>'))).toContain('Below sport');
    expect(html.match(/Above Sport/g)).toHaveLength(1);
  });
  it('do not render on the general list page, another term’s page or a numbered page', () => {
    for (const html of [render(scopeFor(null)), render(scopeFor('culture')), render(scopeFor('sport', 2))]) {
      expect(html).not.toContain('Above');
      expect(html).not.toContain('Below sport');
    }
    expect(categoryCurrent(routes().find(route => route.slug === 'sport' && route.page === 2)!).term).toEqual({ heading: 'Sport', seo_description: 'Matches.' });
  });
  it('travel with the first page’s route and feed its block assets', () => {
    const first = scopeFor('sport');
    expect(first.current?.term?.blocks_before).toEqual(TAXONOMY.terms[0]!.blocks_before);
    expect(categoryTermBlocks(first).map(block => block.id)).toEqual(['news-list__term-intro', 'sport-top', 'sport-end']);
    expect(categoryTermBlocks(scopeFor('sport', 2))).toEqual([]);
    expect(categoryTermBlocks(scopeFor(null))).toEqual([]);
    expect(categoryTermBlocks(undefined)).toEqual([]);
  });
  it('change no byte before render version 37', () => {
    const scope = scopeFor('sport');
    const withoutBlocks: CategoryScope = { ...scope, current: { ...scope.current!, term: { heading: 'Sport', intro: 'Matches.' } } };
    expect(render(scope, 36)).toBe(render(withoutBlocks, 36));
    expect(render(scope, 36)).not.toContain('Above');
  });
});

describe('term block validation', () => {
  const taxonomy = (term: Record<string, unknown>) => validateTaxonomy({ id: 'topics', label: 'Topics', archive_path: '/news/{term}/', terms: [{ id: 'x', label: 'X', slug: 'x', ...term }] });
  it('accepts block trees and drops empty lists', () => {
    const blocks = [heading('h', 'Hi')];
    expect(taxonomy({ blocks_before: blocks, blocks_after: [] }).taxonomy?.terms[0]).toEqual({ id: 'x', label: 'X', slug: 'x', blocks_before: blocks });
    expect(normalizeTerm({ id: 'x', label: 'X', slug: 'x', blocks_before: [], blocks_after: blocks })).toEqual({ id: 'x', label: 'X', slug: 'x', blocks_after: blocks });
  });
  it('refuses what is no block tree, and too much content', () => {
    expect(taxonomy({ blocks_before: 'text' }).errors).toEqual(['taxonomy.terms[0].blocks_before must be an array of blocks.']);
    expect(taxonomy({ blocks_after: [{ data: {} }] }).errors).toEqual(['taxonomy.terms[0].blocks_after[0].type must be a non-empty string.']);
    const big = [{ type: 'core/text', data: { text: 'x'.repeat(TAXONOMY_LIMITS.term_blocks_bytes) } }];
    expect(taxonomy({ blocks_before: big }).errors[0]).toMatch(/blocks_before and blocks_after together are at most 100 kB/);
  });
});
