// Render version 37: a taxonomy term's own blocks reach what a publication
// checks of a Page's blocks: the export check, internal links (from the
// term's archive address) and embedded frames.

import { describe, expect, it } from 'vitest';
import type { ContentType, Page, Site, SiteSettings } from '@typeroll/shared';
import { linkReport } from '../../lib/internal-link-check';
import { collectEmbeds } from '../../lib/publishing/embed-checks';
import { assertContentExportable } from '../../lib/publishing/content-preflight';

const site = { id: 'site', name: 'Site', domain: 'www.example.com', hosting_adapter: 'cloudflare', created_at: '2026-12-01T00:00:00Z' } as Site;
const news: ContentType = { id: 'news', name: 'news', label_singular: 'Article', label_plural: 'Articles', route_template: '/news/{slug}', created_at: '', fields: [
  { name: 'category', type: 'select', label: 'Category', options: ['sport'], option_labels: ['Sport'], taxonomy: 'topics' },
] } as ContentType;
// The site's taxonomies live in its settings; a term's own blocks are checked wherever fields link it.
const taxonomies = (blocks_before: unknown[]) => [{ id: 'topics', label: 'Topics', archive_path: '/news/{term}/', terms: [{ id: 'sport', label: 'Sport', slug: 'sport', blocks_before: blocks_before as never }] }];
const prose = (html: string) => ({ id: 'sport-intro', type: 'core/prose', data: { html } });
const home = { id: 'home', title: 'Home', slug: 'home', path: '/', status: 'published', content_mode: 'html', html_content: '<h1>Home</h1>' } as Page;
const report = (renderVersion: number, blocks: unknown[]) => linkReport({
  pages: [home], partials: [], templates: [], redirects: [], menus: [], contentTypes: [news], media: [], site,
  settings: { trailing_slash: 'always', render_version: renderVersion, taxonomies: taxonomies(blocks) } as unknown as SiteSettings,
});

describe('a term’s own blocks in publication checks', () => {
  it('have their links checked from the term’s archive address', () => {
    const type = [prose('<p><a href="/gone/">Gone</a> <a href="../">News</a></p>')];
    const errors = report(37, type).issues.filter(issue => issue.severity === 'error');
    // A relative link resolves from /news/sport/.
    expect(errors.map(issue => [issue.from, issue.href, issue.resolved_path])).toEqual([['term:topics.sport', '/gone/', '/gone'], ['term:topics.sport', '../', '/news']]);
    // Below render version 37 the blocks do not render, so they block nothing.
    expect(report(36, type).issues.filter(issue => issue.severity === 'error')).toEqual([]);
  });
  it('have their frames found', () => {
    const embed = { id: 'map', type: 'core/embed', data: { html: '<iframe src="https://maps.example.org/m"></iframe>' } };
    expect(collectEmbeds({ contentTypes: [news], settings: { taxonomies: taxonomies([embed]) } })).toEqual([{ url: 'https://maps.example.org/m', pages: new Set(['/news/sport']) }]);
  });
  it('are checked for export like a Page’s blocks', () => {
    const content = (blocks: unknown[]) => ({ pages: [], partials: [], pageTemplates: [], blockTypes: [], contentTypes: [news], settings: { taxonomies: taxonomies(blocks) } });
    expect(() => assertContentExportable(content([prose('<p>Fine</p>')]))).not.toThrow();
    expect(() => assertContentExportable(content([{ type: 'core/prose', data: {} }]))).toThrow(/settings\/taxonomies\/topics\/terms\/sport\/blocks_before.*id is missing/);
    expect(() => assertContentExportable(content([{ id: 'x', type: 'user/missing', data: {} }]))).toThrow(/Unsupported publication block type/);
    expect(() => assertContentExportable(content([{ id: 'g', type: 'core/global_block', data: { global_block_id: 'gone' } }]))).toThrow(/shows the global block "gone"/);
  });
});
