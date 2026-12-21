/**
 * Render version 36: settings of blocks and lists that were saved without
 * effect, and gaps in custom (composed) block types and lists.
 */
import { describe, it, expect } from 'vitest';
import { buildBacklinkIndex, buildCoreBlockRegistry, collectBlockAssets, createPageSource, defaultBreakpointWidths, findPaginatedListing, renderBlock } from '../index.js';
import type { Block, BlockType } from '../types.js';

const registry = buildCoreBlockRegistry();
const render = (block: Block, renderVersion: number, extra: Record<string, unknown> = {}) => renderBlock(block, { registry, renderVersion, ...extra } as never);

describe('responsive columns on every root of a list (render version 36)', () => {
  const list = (extra: Record<string, unknown>): Block => ({ id: 'r1', type: 'core/repeater', data: {
    source_type: 'static', item_block: 'core/logo_item', cols: { mobile: 1, tablet: 3, desktop: 3 }, items: [{ k: 'a', src: '/a.png', link: '/a' }, { k: 'b', src: '/b.png', link: '/b' }], ...extra } });
  const roots = (html: string) => html.match(/<div data-block="repeater"[^>]*>/g) ?? [];

  it('moves the mobile column count out of every grouped list root', () => {
    const before = render(list({ group_by: 'k' }), 35);
    expect(roots(before).every(tag => tag.includes('--cols:1'))).toBe(true);
    const after = render(list({ group_by: 'k' }), 36);
    expect(roots(after)).toHaveLength(2);
    for (const tag of roots(after)) {
      expect(tag).not.toContain('--cols:1');
      expect(tag).toContain('data-responsive-cols="true"');
    }
    expect(after).toContain('[data-bid="r1"] { --cols: 1; }');
    expect(after).toMatch(/@media \(min-width: 640px\) \{ \[data-bid="r1"\] \{ --cols: 3; \} \}/);
  });

  it('does the same inside the wrapper of visitor filters', () => {
    const after = render(list({ visitor_filters: [{ field: 'k' }] }), 36);
    expect(after.startsWith('<div class="tr-list-view"')).toBe(true);
    expect(after).not.toMatch(/class="tr-list-view"[^>]*data-responsive-cols/);
    expect(roots(after)[0]).toContain('data-responsive-cols="true"');
    expect(roots(after)[0]).not.toContain('--cols:1');
  });

  it('renders a list without groups as before', () => {
    expect(render(list({}), 36)).toBe(render(list({}), 35));
  });
});

describe('choice settings per screen width (render version 36)', () => {
  it('gives a grid the gap of each width', () => {
    const grid: Block = { id: 'g1', type: 'core/grid', data: { cols: 3, gap: { mobile: 'md', desktop: 'lg' } }, children: [] };
    expect(render(grid, 35)).not.toContain('--container-gap');
    const html = render(grid, 36);
    expect(html).toContain('data-gap="md"');
    expect(html).toMatch(/@media \(min-width: 1280px\) \{ \[data-bid="g1"\] \{ --gap: lg; \} \[data-bid="g1"\]\[data-bid="g1"\] \{ --container-gap:2rem; \} \}/);
  });

  it('gives a list the gap of each width, and the default gap where the choice is auto', () => {
    const list: Block = { id: 'r2', type: 'core/repeater', data: { source_type: 'static', item_block: 'core/logo_item', items: [{ src: '/a.png' }], gap: { mobile: 'sm', tablet: 'auto', desktop: 'xl' } } };
    const html = render(list, 36);
    expect(html).toContain('[data-bid="r2"][data-bid="r2"] { --rep-gap:var(--grid-gap, 1rem); }');
    expect(html).toContain('[data-bid="r2"][data-bid="r2"] { --rep-gap:3rem; }');
  });

  it('leaves a single gap as it was', () => {
    const grid: Block = { id: 'g2', type: 'core/grid', data: { cols: 3, gap: 'lg' }, children: [] };
    expect(render(grid, 36)).toBe(render(grid, 35));
  });
});

describe('styles inside custom block types (render version 36)', () => {
  const card: BlockType = { id: 'site/partner_card', name: 'partner_card', label: 'Partner card', category: 'content', container: false, origin: 'user', created_at: '',
    schema: [{ name: 'title', type: 'text', label: 'Title' }], template: '',
    composition: [{ id: 'card', type: 'core/post_card', data: { title: '{{props.title}}', part_styles: { title: 'loud' } }, style_overrides: { custom_css: '.inner-rule { color: red; }' } }] };
  const sites = new Map(registry);
  sites.set(card.id, card);
  const loud = { id: 'loud', name: 'Loud', targets: ['heading', 'text', 'link'], base: { weight: 700 } };
  // A page that shows the card through a global block, as in a shared footer band.
  const page: Block[] = [{ id: 'g', type: 'core/global_block', data: { global_block_id: 'band' } }];
  const globalBlockSource = (id: string) => id === 'band' ? { name: 'Band', blocks: [{ id: 'c1', type: card.id, data: { title: 'Partner' }, style_overrides: { custom_css: '.outer-rule { color: blue; }' } }] } : undefined;
  const css = (renderVersion: number) => collectBlockAssets(page, sites, { renderVersion, globalBlockSource, siteStyles: { styles: [loud], breakpoints: defaultBreakpointWidths } }).css;

  it('includes the custom CSS and part styles of the blocks inside the type', () => {
    expect(css(35)).toContain('.outer-rule');
    expect(css(35)).not.toContain('.inner-rule');
    expect(css(35)).not.toContain('data-part-title');
    expect(css(36)).toContain('.outer-rule');
    expect(css(36)).toContain('.inner-rule');
    expect(css(36)).toContain('data-part-title');
  });
});

describe('custom block types in the page and in grids (render version 36)', () => {
  const band: BlockType = { id: 'site/band', name: 'band', label: 'Band', category: 'layout', container: false, origin: 'user', created_at: '',
    schema: [{ name: 'title', type: 'text', label: 'Title' }], template: '',
    composition: [{ id: 'section', type: 'core/section', data: { width: 'wide' }, children: [{ id: 'h', type: 'core/heading', data: { text: '{{props.title}}' } }] }] };
  const card: BlockType = { ...band, id: 'site/card', name: 'card', composition: [{ id: 'box', type: 'core/container', data: {}, children: [{ id: 'h', type: 'core/heading', data: { text: '{{props.title}}' } }] }, { id: 'more', type: 'core/text', data: { text: 'More' } }] };
  const sites = new Map(registry);
  sites.set(band.id, band);
  sites.set(card.id, card);

  it('marks a block type made of one section as a band of the page', () => {
    const block: Block = { id: 'b1', type: band.id, data: { title: 'Wide' } };
    expect(renderBlock(block, { registry: sites, renderVersion: 35 })).not.toContain('data-composed-band');
    expect(renderBlock(block, { registry: sites, renderVersion: 36 })).toMatch(/^<div data-block="band" class="tr-composed" data-composed-band>/);
    expect(renderBlock({ id: 'c1', type: card.id, data: { title: 'Card' } }, { registry: sites, renderVersion: 36 })).not.toContain('data-composed-band');
  });

  it('ships the layout rules only from render version 36', () => {
    const page: Block[] = [{ id: 'b1', type: band.id, data: { title: 'Wide' } }];
    expect(collectBlockAssets(page, sites, { renderVersion: 35 }).css).not.toContain('.tr-composed');
    const css = collectBlockAssets(page, sites, { renderVersion: 36 }).css;
    expect(css).toContain('.page-content--blocks > .tr-composed[data-composed-band] { display:contents; }');
    expect(css).toContain('> .tr-composed > :not(style,script) { flex:1 1 auto; }');
    expect(collectBlockAssets([{ id: 'p', type: 'core/prose', data: { html: '<p>x</p>' } }], sites, { renderVersion: 36 }).css).not.toContain('.tr-composed');
  });
});

describe('empty bound values and conditions (render version 36)', () => {
  const card: BlockType = { id: 'site/logo_card', name: 'logo_card', label: 'Logo card', category: 'content', container: false, origin: 'user', created_at: '',
    schema: [{ name: 'title', type: 'text', label: 'Title' }, { name: 'logo', type: 'image', label: 'Logo' }], template: '',
    composition: [
      { id: 'title', type: 'core/heading', data: { text: '{{props.title}}' } },
      { id: 'logo', type: 'core/image', data: { src: '{{props.logo}}', alt: '{{props.title}}' } },
      { id: 'when', type: 'core/show_if', data: { condition: '{{props.logo}}' }, children: [{ id: 'note', type: 'core/text', data: { text: 'Has a logo' } }] },
    ] };
  // A site's own conditional block type whose condition is its default.
  const ifLogo: BlockType = { id: 'site/if_logo', name: 'if_logo', label: 'If logo', category: 'layout', container: 'conditional', origin: 'user', created_at: '',
    schema: [{ name: 'condition', type: 'text', label: 'Condition', default: 'item.logo' }] };
  const sites = new Map(registry);
  sites.set(card.id, card);
  sites.set(ifLogo.id, ifLogo);
  const empty: Block = { id: 'c1', type: card.id, data: { title: '', logo: '' } };
  const full: Block = { id: 'c2', type: card.id, data: { title: 'Partner', logo: '/logo.png' } };

  it('renders no heading and no image for empty fields', () => {
    const before = renderBlock(empty, { registry: sites, renderVersion: 35 });
    expect(before).toContain('<h2 class="block-heading-text"></h2>');
    expect(before).toContain('<img src=""');
    const after = renderBlock(empty, { registry: sites, renderVersion: 36 });
    expect(after).toBe('<div data-block="logo_card" class="tr-composed"></div>');
    const filled = renderBlock(full, { registry: sites, renderVersion: 36 });
    expect(filled).toContain('>Partner</h2>');
    expect(filled).toContain('src="/logo.png"');
  });

  it('keeps empty headings and images in the editor so they can be selected', () => {
    const heading: Block = { id: 'h', type: 'core/heading', data: { text: '' } };
    expect(renderBlock(heading, { registry, renderVersion: 36, editable: true })).toContain('block-heading-text');
    expect(renderBlock(heading, { registry, renderVersion: 36 })).toBe('');
  });

  it('reads a condition written as a binding', () => {
    expect(renderBlock(full, { registry: sites, renderVersion: 35 })).not.toContain('Has a logo');
    expect(renderBlock(full, { registry: sites, renderVersion: 36 })).toContain('Has a logo');
    expect(renderBlock(empty, { registry: sites, renderVersion: 36 })).not.toContain('Has a logo');
  });

  it('applies the default condition of a custom conditional block type', () => {
    const list = (renderVersion: number) => renderBlock({ id: 'r', type: 'core/repeater', data: { source_type: 'static', items: [{ logo: '/a.png', name: 'A' }, { logo: '', name: 'B' }] },
      children: [{ id: 'if', type: ifLogo.id, data: {}, children: [{ id: 't', type: 'core/text', data: { text: '{{item.name}}' } }] }] }, { registry: sites, renderVersion });
    expect(list(35)).not.toContain('>A<');
    expect(list(36)).toContain('>A<');
    expect(list(36)).not.toContain('>B<');
  });
});

describe('hero aspect ratio per screen width (render version 36)', () => {
  const hero = (layout: string): Block => ({ id: 'h1', type: 'core/hero', data: {
    heading: 'Hi', image: '/a.jpg', layout, aspect_ratio: { mobile: 'auto', desktop: '16:9' } } });
  const css = (version: number) => collectBlockAssets([hero('split-left')], registry, { renderVersion: version }).css;

  it('set before render version 36 the wider ratio on the whole section', () => {
    expect(render(hero('split-left'), 35)).toContain('aspect-ratio:16/9;');
  });

  it('passes the ratio as a variable that shapes a split hero\'s image', () => {
    const html = render(hero('split-left'), 36);
    expect(html).not.toMatch(/\{[^}]*aspect-ratio:16\/9/);
    expect(html).toContain('--hero-aspect:16/9;--hero-aspect-fit:var(--hero-fit, cover);');
    // The phone value is auto: the marker keeps the ratio declared, so the wider widths get theirs.
    expect(html).toContain('data-responsive-aspect="true"');
    expect(css(36)).toContain('[data-block="hero"]:not([data-layout="full-image"])[data-aspect="auto"]:where([data-responsive-aspect]) .block-hero-media img { aspect-ratio:var(--hero-aspect, auto); }');
    expect(css(36)).toMatch(/\[data-block="hero"\]:not\(\[data-layout="full-image"\]\)\[data-aspect\] \{ aspect-ratio:auto; \}/);
  });

  it('keeps a full-image hero\'s ratio on the whole section', () => {
    expect(render(hero('full-image'), 36)).toContain('--hero-aspect:16/9;');
    expect(css(36)).toContain('[data-block="hero"][data-layout="full-image"][data-aspect="auto"] { aspect-ratio:var(--hero-aspect, auto); }');
  });

  it('keeps the CSS of older versions', () => {
    expect(css(35)).not.toContain('--hero-aspect');
  });
});

describe('minimum item width of a grid list (render version 36)', () => {
  const list = (type: string, extra: Record<string, unknown> = {}): Block => ({ id: 'm1', type, data: {
    source_type: 'static', item_block: 'core/logo_item', items: [{ src: '/a.png' }], ...extra } });

  it('passes the width to every list root and outranks the item block default', () => {
    const html = render(list('core/repeater', { min_item_width_px: 220 }), 36);
    expect(html).toMatch(/<div data-block="repeater"[^>]*--min_item_width_px:220px/);
    expect(html).toMatch(/<div data-block="repeater"[^>]*data-min-item-width-px/);
    const css = collectBlockAssets([list('core/repeater', { min_item_width_px: 220 })], registry, { renderVersion: 36 }).css;
    expect(css).toContain('[data-block="repeater"][data-layout="grid"][data-layout][data-min-item-width-px] { --min-item:var(--min_item_width_px); }');
    expect(css).toContain('> [data-block="logo_item"]:not(#\\#) { min-inline-size:min(100%, var(--min_item_width_px)); }');
  });

  it('works on a logo cloud', () => {
    expect(render(list('core/logo_cloud', { logos: [{ src: '/a.png' }], min_item_width_px: 160 }), 36)).toContain('--min_item_width_px:160px');
  });

  it('is ignored before render version 36 and leaves lists without it unchanged', () => {
    expect(render(list('core/repeater', { min_item_width_px: 220 }), 35)).not.toContain('min_item_width');
    expect(render(list('core/repeater'), 36)).not.toContain('min_item_width');
  });
});

describe('row gap of navigation links (render version 36)', () => {
  const nav = (extra: Record<string, unknown>): Block => ({ id: 'n1', type: 'core/navigation_links', data: {
    direction: 'row', links: [{ label: 'A', href: '/a' }, { label: 'B', href: '/b' }], gap_px: 24, ...extra } });

  it('sets the space between rows apart from the gap', () => {
    const html = render(nav({ row_gap_px: 4 }), 36);
    expect(html).toMatch(/data-block="navigation_links"[^>]*--row_gap_px:4px/);
    expect(html).toMatch(/data-block="navigation_links"[^>]*data-row-gap-px/);
    const css = collectBlockAssets([nav({ row_gap_px: 4 })], registry, { renderVersion: 36 }).css;
    expect(css).toContain('[data-block="navigation_links"][data-row-gap-px] { row-gap:var(--row_gap_px); }');
  });

  it('leaves links without it, and older versions, unchanged', () => {
    expect(render(nav({}), 36)).toBe(render(nav({}), 35));
    expect(render(nav({ row_gap_px: 4 }), 35)).not.toContain('row_gap');
  });
});

describe('post card date of a listed Page (render version 36)', () => {
  const card = (extra: Record<string, unknown> = {}): Block => ({ id: 'c1', type: 'core/post_card', data: { title: 'X', show_date: true, ...extra } });
  const date = (block: Block, item: Record<string, unknown>, version: number) =>
    render(block, version, { context: { item } }).match(/<time[^>]*datetime="([^"]*)"/)?.[1];
  const pageSource = () => [{ id: 'p1', content_type: 'post', url: '/p1/', title: 'P1', date_published: '2026-03-01' }];

  it('reads date_published by default', () => {
    expect(date(card(), { date_published: '2026-04-01' }, 35)).toBe('');
    expect(date(card(), { date_published: '2026-04-01' }, 36)).toBe('2026-04-01');
  });

  it('gives the date under the other name when the item lacks the selected field', () => {
    expect(date(card({ date_field: 'published_at' }), { date_published: '2026-04-01' }, 36)).toBe('2026-04-01');
    expect(date(card(), { published_at: '2026-05-01' }, 36)).toBe('2026-05-01');
    expect(date(card({ date_field: 'event_date' }), { event_date: '2026-06-01', date_published: '2026-04-01' }, 36)).toBe('2026-06-01');
  });

  it('shows the date of Pages in a list', () => {
    const list: Block = { id: 'l1', type: 'core/page_list', data: { content_type: 'post', show_date: true } };
    expect(render(list, 35, { pageSource })).toContain('datetime=""');
    expect(render(list, 36, { pageSource })).toContain('datetime="2026-03-01"');
  });
});

describe('several filter values and their order (render version 36)', () => {
  const pages = [
    { id: 'a', title: 'Alpha', tier: 'silver' }, { id: 'b', title: 'Beta', tier: 'gold' },
    { id: 'c', title: 'Gamma', tier: 'bronze' }, { id: 'd', title: 'Delta', tier: 'gold' },
  ];
  const pageSource = createPageSource([{ id: 'partner', name: 'partner', label_singular: 'Partner', label_plural: 'Partners',
    fields: [{ name: 'tier', type: 'select', label: 'Tier', options: ['gold', 'silver', 'bronze'] }], created_at: '' } as never],
  pages.map(page => ({ id: page.id, title: page.title, slug: page.id, status: 'published', content_type: 'partner', fields: { tier: page.tier }, content_mode: 'blocks', blocks: [] })) as never);
  const list = (extra: Record<string, unknown>): Block => ({ id: 'f1', type: 'core/repeater', data: {
    source_type: 'pages', content_type: 'partner', item_block: 'core/post_card', filter_field: 'tier', sort_by: 'title', sort_order: 'asc', ...extra } });
  const titles = (html: string) => [...html.matchAll(/class="block-postcard-title">(?:<a[^>]*>)?<span>(\w+)<\/span>/g)].map(match => match[1]);

  it('lists Pages with any of the values', () => {
    expect(titles(render(list({ filter_values: ['gold', 'silver'] }), 36, { pageSource }))).toEqual(['Alpha', 'Beta', 'Delta']);
  });

  it('orders them by the values, sorted within each value', () => {
    expect(titles(render(list({ filter_values: ['gold', 'silver'], order_by_filter_values: true }), 36, { pageSource }))).toEqual(['Beta', 'Delta', 'Alpha']);
  });

  it('keeps the single filter value before render version 36', () => {
    expect(titles(render(list({ filter_value: 'bronze', filter_values: ['gold'] }), 35, { pageSource }))).toEqual(['Gamma']);
  });

  it('counts archive pages with the values', () => {
    const paged = list({ filter_values: ['gold'], paginate: 1 });
    expect(findPaginatedListing([paged], registry, 36)?.filter_values).toEqual(['gold']);
    expect(findPaginatedListing([paged], registry, 35)?.filter_values).toBeUndefined();
  });
});

describe('the own filter of a backlinks or related list (render version 36)', () => {
  const types = [
    { id: 'company', name: 'company', label_singular: 'Company', label_plural: 'Companies', fields: [], created_at: '' },
    { id: 'article', name: 'article', label_singular: 'Article', label_plural: 'Articles', created_at: '',
      fields: [{ name: 'company', type: 'page_ref', label: 'Company', ref_content_type: 'company' }, { name: 'kind', type: 'select', label: 'Kind', options: ['news', 'case'] }] },
  ] as never[];
  const pages = [
    { id: 'acme', title: 'Acme', content_type: 'company', fields: {} },
    { id: 'n1', title: 'Newsy', content_type: 'article', fields: { company: 'acme', kind: 'news' } },
    { id: 'c1', title: 'Casey', content_type: 'article', fields: { company: 'acme', kind: 'case' } },
  ].map(page => ({ ...page, slug: page.id, status: 'published', content_mode: 'blocks', blocks: [] })) as never[];
  const pageSource = createPageSource(types, pages);
  const backlinks = buildBacklinkIndex(types, pages);
  const list: Block = { id: 'b1', type: 'core/repeater', data: { source_type: 'backlinks', content_type: 'article', item_block: 'core/post_card', filter_field: 'kind', filter_value: 'case' } };
  const titles = (html: string) => [...html.matchAll(/class="block-postcard-title">(?:<a[^>]*>)?<span>(\w+)<\/span>/g)].map(match => match[1]);
  const at = (version: number) => titles(render(list, version, { pageSource, context: { page: { id: 'acme' }, backlinks } }));

  it('narrows the referencing Pages', () => {
    expect(at(35)).toEqual(['Newsy', 'Casey']);
    expect(at(36)).toEqual(['Casey']);
  });
});

describe('groups of a choice field in choice order (render version 36)', () => {
  const pages = [['a', 'Alpha', 'silver'], ['b', 'Beta', 'gold'], ['c', 'Gamma', 'bronze'], ['d', 'Delta', 'platinum']]
    .map(([id, title, tier]) => ({ id, title, slug: id, status: 'published', content_type: 'partner', fields: { tier }, content_mode: 'blocks', blocks: [] }));
  const pageSource = createPageSource([{ id: 'partner', name: 'partner', label_singular: 'Partner', label_plural: 'Partners', created_at: '',
    fields: [{ name: 'tier', type: 'select', label: 'Tier', options: ['gold', 'silver', 'bronze'] }] } as never], pages as never);
  const list = (extra: Record<string, unknown> = {}): Block => ({ id: 'g1', type: 'core/repeater', data: {
    source_type: 'pages', content_type: 'partner', item_block: 'core/post_card', group_by: 'tier', ...extra } });
  const groups = (html: string) => [...html.matchAll(/data-repeater-group="(\w+)"/g)].map(match => match[1]);

  it('follows the choices, then other values alphabetically', () => {
    expect(groups(render(list(), 35, { pageSource }))).toEqual(['bronze', 'gold', 'platinum', 'silver']);
    expect(groups(render(list(), 36, { pageSource }))).toEqual(['gold', 'silver', 'bronze', 'platinum']);
    expect(groups(render(list({ group_sort_order: 'desc' }), 36, { pageSource }))).toEqual(['platinum', 'bronze', 'silver', 'gold']);
  });

  it('stays alphabetical for a field without choices', () => {
    expect(groups(render(list({ group_by: 'title' }), 36, { pageSource }))).toEqual(['Alpha', 'Beta', 'Delta', 'Gamma']);
  });
});

describe('logo cloud from Pages, links and tiles (render version 36)', () => {
  const types = [{ id: 'partner', name: 'partner', label_singular: 'Partner', label_plural: 'Partners', created_at: '', fields: [
    { name: 'logo', type: 'image', label: 'Logo' }, { name: 'website', type: 'url', label: 'Website' }, { name: 'event', type: 'text', label: 'Event' },
  ] }] as never[];
  const pages = [
    { id: 'p1', title: 'Acme', fields: { logo: '/acme.png', website: 'https://acme.example', event: 'e1' } },
    { id: 'p2', title: 'Bolt', fields: { logo: '/bolt.png', website: 'https://bolt.example', event: 'e1' } },
    { id: 'p3', title: 'Cogs', fields: { website: 'https://cogs.example', event: 'e1' } },
    { id: 'p4', title: 'Dyno', fields: { logo: '/dyno.png', event: 'e2' } },
  ].map(page => ({ ...page, slug: page.id, status: 'published', content_type: 'partner', content_mode: 'blocks', blocks: [] })) as never[];
  const pageSource = createPageSource(types, pages);
  const cloud = (extra: Record<string, unknown>): Block => ({ id: 'lc', type: 'core/logo_cloud', data: {
    source_type: 'pages', content_type: 'partner', url_field: 'website', sort_by: 'title', sort_order: 'asc', ...extra } });
  const logos = (html: string) => [...html.matchAll(/<div data-block="logo_item"[^>]*>\s*(<(?:a|span)[^>]*><img[^>]*>)/g)].map(match => match[1].replace(/ sizes="[^"]*"/, ''));
  const at = (block: Block, version = 36, extra: Record<string, unknown> = {}) => render(block, version, { pageSource, context: { page: { id: 'e1' } }, ...extra });

  it('shows the logos of Pages, named and linked, and skips Pages without a logo', () => {
    expect(logos(at(cloud({ link_rel: 'sponsored', new_tab: true })))).toEqual([
      '<a href="https://acme.example" class="block-logo-link" target="_blank" rel="sponsored noopener noreferrer"><img src="/acme.png" alt="Acme" loading="lazy" />',
      '<a href="https://bolt.example" class="block-logo-link" target="_blank" rel="sponsored noopener noreferrer"><img src="/bolt.png" alt="Bolt" loading="lazy" />',
      '<span class="block-logo-link"><img src="/dyno.png" alt="Dyno" loading="lazy" />',
    ]);
  });

  it('filters with a binding, sorts and limits', () => {
    const html = at(cloud({ filter_field: 'event', filter_value: '{{page.id}}', sort_order: 'desc', limit: 2 }));
    expect(logos(html).map(tag => tag.match(/alt="(\w+)"/)![1])).toEqual(['Bolt', 'Acme']);
  });

  it('leaves logos unlinked when asked', () => {
    expect(logos(at(cloud({ link_logos: false }))).every(tag => tag.startsWith('<span class="block-logo-link">'))).toBe(true);
  });

  it('marks a cloud shown as tiles and styles the tiles', () => {
    expect(at(cloud({ display: 'tiles' }))).toMatch(/<div data-block="repeater"[^>]*data-logo-display="tiles"/);
    expect(at(cloud({}))).not.toContain('data-logo-display');
    const css = collectBlockAssets([cloud({ display: 'tiles' })], registry, { renderVersion: 36 }).css;
    expect(css).toContain('[data-block="repeater"][data-logo-display="tiles"] [data-block="logo_item"] .block-logo-link img:not(#\\#) { inline-size:100%; block-size:100%; max-inline-size:100%; max-height:none; object-fit:contain; filter:none; opacity:1; }');
  });

  it('sets the columns per screen width', () => {
    const html = at(cloud({ cols: { mobile: 2, desktop: 5 } }));
    expect(html).toMatch(/\[data-bid="lc"\] \{ --cols: 2; \}/);
    expect(html).toMatch(/@media \(min-width: \d+px\) \{ \[data-bid="lc"\] \{ --cols: 5; \} \}/);
  });

  it('keeps logos entered here, without an empty link from version 36', () => {
    const block: Block = { id: 'st', type: 'core/logo_cloud', data: { items: [{ src: '/x.png', alt: 'X', link: 'https://x.example' }, { src: '/y.png', alt: 'Y' }, { alt: 'No logo' }] } };
    expect(logos(at(block))).toEqual([
      '<a href="https://x.example" class="block-logo-link"><img src="/x.png" alt="X" loading="lazy" />',
      '<span class="block-logo-link"><img src="/y.png" alt="Y" loading="lazy" />',
    ]);
    expect(logos(at(block, 35))).toHaveLength(3);
    expect(at(block, 35)).toContain('<a href="" class="block-logo-link">');
  });
});
