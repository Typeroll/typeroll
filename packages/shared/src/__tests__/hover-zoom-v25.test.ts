import { describe, it, expect } from 'vitest';
import { buildCoreBlockRegistry, collectBlockAssets, renderBlocks } from '../index.js';
import type { Block } from '../types.js';

const registry = buildCoreBlockRegistry();
const tile = (data: Record<string, unknown>): Block[] => [{ id: 't', type: 'core/container', data: { tag: 'a', href: '/vard/', background_image: 'https://media.example/x.jpg', ...data },
  children: [{ id: 'h', type: 'core/heading', data: { text: 'Care', level: 'h2' } }] }];
const css = (blocks: Block[], renderVersion: number) => collectBlockAssets(blocks, registry, { renderVersion }).css;

describe('hover zoom (render version 25)', () => {
  it('offers the field on containers, images and post cards from version 25', () => {
    for (const id of ['core/container', 'core/image', 'core/post_card']) {
      const field = registry.get(id)!.schema.find(one => one.name === 'hover_zoom');
      expect(field?.min_render_version).toBe(25);
    }
  });

  it('marks a container with a background image and ships the zoom styles', () => {
    const blocks = tile({ hover_zoom: 15 });
    const html = renderBlocks(blocks, { registry, renderVersion: 25 });
    expect(html).toMatch(/^<a [^>]*data-hover-zoom[ >]/);
    expect(html).toContain('--hover-zoom:1.15');
    const styles = css(blocks, 25);
    expect(styles).toContain('[data-block="container"][data-hover-zoom]::before');
    expect(styles).toMatch(/prefers-reduced-motion: no-preference\) and \(hover: hover\)/);
  });

  it('zooms images and post cards inside their frame', () => {
    const image: Block[] = [{ id: 'i', type: 'core/image', data: { src: 'https://media.example/y.jpg', alt: 'Y', hover_zoom: '10' } }];
    expect(renderBlocks(image, { registry, renderVersion: 25 })).toMatch(/^<figure [^>]*--hover-zoom:1\.1"[^>]*data-hover-zoom[ >]/);
    const card: Block[] = [{ id: 'c', type: 'core/post_card', data: { title: 'Post', image: 'https://media.example/z.jpg', href: '/p/', hover_zoom: 8 } }];
    expect(renderBlocks(card, { registry, renderVersion: 25 })).toContain('--hover-zoom:1.08');
    const list: Block[] = [{ id: 'l', type: 'core/repeater', data: { source_type: 'static', item_block: 'core/post_card', item_overrides: { hover_zoom: 8 } } }];
    expect(css(list, 25)).toContain('/* hover zoom */');
  });

  it('renders nothing without a zoom, without a background image, below version 25 or on a reduced-motion site', () => {
    const unchanged = (html: string) => { expect(html).not.toContain('data-hover-zoom'); expect(html).not.toContain('--hover-zoom'); };
    unchanged(renderBlocks(tile({}), { registry, renderVersion: 25 }));
    unchanged(renderBlocks(tile({ hover_zoom: 0 }), { registry, renderVersion: 25 }));
    unchanged(renderBlocks(tile({ hover_zoom: 15, background_image: '' }), { registry, renderVersion: 25 }));
    unchanged(renderBlocks(tile({ hover_zoom: 15 }), { registry, renderVersion: 24 }));
    unchanged(renderBlocks(tile({ hover_zoom: 15 }), { registry, renderVersion: 25, context: { site: { motion: 'reduced' } } } as never));
    expect(css(tile({ hover_zoom: 15 }), 24)).not.toContain('hover zoom');
    expect(css(tile({}), 25)).not.toContain('hover zoom');
  });
});
