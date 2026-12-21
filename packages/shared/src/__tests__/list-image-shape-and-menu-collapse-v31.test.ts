// Render version 31 (UX audit F045, F060, I036): a list's pictures can share
// one shape, and a Block menu without a chosen collapse width folds by its
// number of links. Original and a chosen width keep their output.
import { describe, expect, it } from 'vitest';
import { buildCoreBlockRegistry } from '../core-blocks.js';
import { collectBlockAssets, renderBlocks, type RenderBlocksOptions } from '../render-blocks.js';
import { blockOutputForVersion, fieldDefaultAt } from '../render-version.js';
import { IMAGE_SHAPE_CSS, imageShapeOf } from '../image-shape.js';
import { countMenuItems, menuCollapseWidthForItems } from '../navigation-menu.js';
import { getPartialCompositionStarter } from '../site-compositions.js';
import type { Block } from '../types.js';
import type { Menu } from '../menus.js';

const registry = buildCoreBlockRegistry();
const output = (blocks: Block[], renderVersion: number, options: Partial<RenderBlocksOptions> = {}) => ({
  html: renderBlocks(blocks, { registry, renderVersion, ...options }),
  css: collectBlockAssets(blocks, registry, { renderVersion }).css,
});

const pictures = [{ src: '/media/portrait.jpg', alt: 'Portrait' }, { src: '/media/landscape.jpg', alt: 'Landscape' }];
const gallery = (data: Record<string, unknown> = {}): Block => ({ id: 'gallery', type: 'core/gallery', data: { items: pictures, ...data } });
const covers = () => [{ id: 'a', title: 'A', url: '/news/a/', image: '/media/portrait.jpg' }, { id: 'b', title: 'B', url: '/news/b/', image: '/media/landscape.jpg' }];

describe('list image shape (render version 31)', () => {
  it('leaves a list at Original byte-identical at every version', () => {
    for (const version of [1, 16, 30, 31]) {
      expect(output([gallery({ image_shape: 'original' })], version)).toEqual(output([gallery()], version));
      const list = (data: Record<string, unknown>): Block => ({ id: 'list', type: 'core/page_list', data: { content_type: 'news', ...data } });
      expect(output([list({ image_shape: 'original' })], version, { pageSource: covers })).toEqual(output([list({})], version, { pageSource: covers }));
    }
    expect(output([gallery()], 31).html).not.toContain('data-image-shape');
    expect(output([gallery()], 31).css).not.toContain('image shape');
  });

  it('changes nothing before render version 31', () => {
    expect(output([gallery({ image_shape: 'square' })], 30)).toEqual(output([gallery()], 30));
    expect(imageShapeOf({ image_shape: 'square' }, 30)).toBe('');
  });

  it('marks the list and adds the crop CSS only where a list has a shape', () => {
    const { html, css } = output([gallery({ image_shape: 'square' })], 31);
    expect(html).toMatch(/^<div data-block="repeater"[^>]* data-image-shape="square"/);
    expect(css).toContain(IMAGE_SHAPE_CSS);
    expect(IMAGE_SHAPE_CSS).toContain('[data-block="repeater"][data-image-shape="square"] { --tr-image-shape:1; }');
    expect(IMAGE_SHAPE_CSS).toContain('[data-block="repeater"][data-image-shape] > [data-block="image"] .block-image-frame img');
    expect(IMAGE_SHAPE_CSS).toContain('object-fit:cover');

    // A Content type List crops its cards' covers, a carousel's items sit in its track, and a list in a section counts.
    const list: Block = { id: 'list', type: 'core/page_list', data: { content_type: 'news', image_shape: 'wide', layout: 'carousel' } };
    const nested = output([{ id: 'section', type: 'core/section', data: {}, children: [list] }], 31, { pageSource: covers });
    expect(nested.html).toMatch(/data-block="repeater"[^>]* data-image-shape="wide"/);
    expect(nested.html).toContain('class="tr-carousel-track"><article data-block="post_card"');
    expect(nested.css).toContain('> .tr-carousel-track > [data-block="post_card"] .block-postcard-image');
    expect(nested.css).toContain('[data-image-shape="wide"] { --tr-image-shape:16/9; }');
  });

  it('ignores an unknown shape and a shape on a block that is not a list', () => {
    expect(output([gallery({ image_shape: 'circle' })], 31)).toEqual(output([gallery()], 31));
    const image: Block = { id: 'img', type: 'core/image', data: { src: '/media/a.jpg', alt: 'A', image_shape: 'square' } };
    expect(output([image], 31).css).not.toContain('image shape');
  });

  it('offers the shape with words on the Gallery, the Content type List and the Repeater from version 31', () => {
    for (const id of ['core/gallery', 'core/page_list', 'core/repeater']) {
      const field = registry.get(id)!.schema.find(candidate => candidate.name === 'image_shape')!;
      expect(field.min_render_version).toBe(31);
      expect(field.default).toBe('original');
      expect(field.options).toEqual(['original', 'square', 'landscape', 'wide', 'portrait']);
      expect(field.option_labels).toEqual(['Original (each picture keeps its shape)', 'Square (1:1)', 'Landscape (4:3)', 'Wide (16:9)', 'Portrait (3:4)']);
    }
  });
});

const links = (count: number): Block => ({ id: 'links', type: 'core/navigation_links', data: { direction: 'row',
  links: Array.from({ length: count }, (_, index) => ({ label: `Link ${index + 1}`, href: `/link-${index + 1}/` })) } });
const menu = (count: number, data: Record<string, unknown> = {}, extra: Block[] = []): Block => ({
  id: 'menu', type: 'core/navigation_menu', data, slots: [[links(count), ...extra], []],
});
const collapse = (block: Block, version: number, options: Partial<RenderBlocksOptions> = {}) =>
  /^<nav data-block="navigation_menu" data-collapse="([^"]*)"/.exec(renderBlocks([block], { registry, renderVersion: version, ...options }))?.[1];

describe('Block menu collapse by number of links (render version 31)', () => {
  it('keeps 1024 for an unset width before version 31', () => {
    for (const version of [1, 16, 30]) {
      expect(collapse(menu(3), version)).toBe('1024');
      expect(collapse(menu(8), version)).toBe('1024');
      // Automatic was not offered before; it folds where unset did.
      expect(collapse(menu(3, { collapse_below: 'auto' }), version)).toBe('1024');
    }
  });

  it('keeps few links in a row on a tablet and folds many earlier', () => {
    expect(collapse(menu(0), 31)).toBe('768');
    expect(collapse(menu(3), 31)).toBe('768');
    expect(collapse(menu(4), 31)).toBe('1024');
    expect(collapse(menu(5), 31)).toBe('1024');
    expect(collapse(menu(6), 31)).toBe('1280');
    expect(collapse(menu(3, { collapse_below: 'auto' }), 31)).toBe('768');
    // A button beside the links takes room too.
    expect(collapse(menu(3, {}, [{ id: 'cta', type: 'core/button', data: { label: 'Book', href: '/book/' } }]), 31)).toBe('1024');
  });

  it('lets a chosen width win', () => {
    expect(collapse(menu(3, { collapse_below: '1024' }), 31)).toBe('1024');
    expect(collapse(menu(8, { collapse_below: '768' }), 31)).toBe('768');
    expect(collapse(menu(8, { collapse_below: 'never' }), 31)).toBe('never');
  });

  it('counts top-level menu items, not their submenus', () => {
    const site: Menu = { id: 'main', name: 'Main', locations: ['primary'], items: [
      { id: 'home', type: 'url', href: '/', label: 'Home' },
      { id: 'work', type: 'url', href: '/work/', label: 'Work', children: [
        { id: 'a', type: 'url', href: '/work/a/', label: 'A' }, { id: 'b', type: 'url', href: '/work/b/', label: 'B' }, { id: 'c', type: 'url', href: '/work/c/', label: 'C' },
      ] },
      { id: 'contact', type: 'url', href: '/contact/', label: 'Contact' },
    ] };
    const block: Block = { id: 'menu', type: 'core/navigation_menu', data: {}, slots: [[{ id: 'links', type: 'core/navigation_links', data: { source: 'menu', menu: 'location:primary', direction: 'row' } }], []] };
    expect(collapse(block, 31, { menuSource: { menus: [site], pages: () => [] } })).toBe('768');
    expect(countMenuItems('<nav><div class="block-menu-content"><ul><li><a>A</a><ul><li>x</li><li>y</li></ul></li><li>B</li></ul><div><p data-block="button"></p></div></div><div class="block-menu-mobile"><ul><li>m</li></ul></div></nav>')).toBe(3);
    expect(menuCollapseWidthForItems(3)).toBe('768');
  });

  it('folds the Starter header with three menu links in a row on an iPad in portrait', () => {
    const site: Menu = { id: 'main', name: 'Main', locations: ['primary'], items: ['Home', 'Portfolio', 'Blogg'].map(label => ({ id: label, type: 'url' as const, href: `/${label}/`, label })) };
    const header = getPartialCompositionStarter('header', { links: [], renderVersion: 31 });
    expect(renderBlocks(header, { registry, renderVersion: 31, menuSource: { menus: [site], pages: () => [] } })).toContain('data-collapse="768"');
    expect(renderBlocks(getPartialCompositionStarter('header', { links: [], renderVersion: 30 }), { registry, renderVersion: 30, menuSource: { menus: [site], pages: () => [] } })).toContain('data-collapse="1024"');
  });

  it('adds the 1280 width to the CSS and script from version 31 only', () => {
    const type = registry.get('core/navigation_menu')!;
    expect(blockOutputForVersion(type, 30).styles).not.toContain('1280');
    expect(blockOutputForVersion(type, 30).script).not.toContain('1280');
    expect(blockOutputForVersion(type, 31).styles).toContain('@media(max-width:1279px) {\n[data-block="navigation_menu"][data-collapse="1280"]:is([data-enhanced="true"],:where([data-tr-js] *):not([data-enhanced="false"])) > .block-menu-open');
    expect(blockOutputForVersion(type, 31).script).toContain("['576','768','769','1024','1280']");
    // The editor shows the default of the site's version.
    const field = type.schema.find(candidate => candidate.name === 'collapse_below')!;
    expect(fieldDefaultAt(field, 30)).toBe('1024');
    expect(fieldDefaultAt(field, 31)).toBe('auto');
  });
});
