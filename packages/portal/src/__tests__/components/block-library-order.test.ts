// @vitest-environment happy-dom
// The block library (F008, P009, I005): the block types come first, then the
// site's own templates and global blocks, and the organization's Collection
// last. A site item the collection also holds keeps both cards, each saying
// where the other is, and blocks with a near namesake say how they differ.
// Everything is rendered offline; nothing reaches the network.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { CORE_BLOCK_TYPES, type BlockType } from '@typeroll/shared';
import { BLOCK_LIBRARY_NOTES, BlockLibrary } from '../../components/BlockPageEditor';
import { collectionTwins } from '../../components/CollectionLibrarySection';
import type { CollectionEntryView } from '../../components/collection-model';

const entry = (id: string, kind: CollectionEntryView['kind'], name: string): CollectionEntryView => ({
  id, kind, name, source: { type: 'site', site_id: 'default' }, updated_at: '2026-01-01T00:00:00Z',
  summary: { styles: 0, block_types: 0, media: 0 },
});

describe('collection twins', () => {
  it('matches site templates and global blocks by kind and name, ignoring case and spaces', () => {
    const twins = collectionTwins([
      entry('e1', 'section', 'Opening hours '),
      entry('e2', 'block_template', 'Menu card'),
      entry('e3', 'global_block', 'Booking strip'),
      entry('e4', 'global_block', 'Menu card'),
      entry('e5', 'page_template', 'Opening hours'),
    ], { templates: ['opening hours', 'Menu card'], globalBlocks: ['Booking strip'] });
    expect([...twins.templates].sort()).toEqual(['menu card', 'opening hours']);
    expect([...twins.globalBlocks]).toEqual(['booking strip']);
    expect(Object.fromEntries(twins.entries)).toEqual({
      e1: 'Also in this site’s Templates',
      e2: 'Also in this site’s Templates',
      e3: 'Also in this site’s Global blocks',
    });
  });

  it('has nothing to say without a collection', () => {
    const twins = collectionTwins(null, { templates: ['A'], globalBlocks: ['B'] });
    expect(twins.templates.size + twins.globalBlocks.size + twins.entries.size).toBe(0);
  });
});

describe('block library order', () => {
  let root: Root | undefined;
  afterEach(() => {
    act(() => root?.unmount());
    root = undefined;
    document.body.innerHTML = '';
  });

  it('lists the block types first and the Collection last, with notes on namesakes and twins', async () => {
    const registry = new Map<string, BlockType>(CORE_BLOCK_TYPES.map((type) => [type.id, type]));
    const container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    await act(async () => {
      root!.render(createElement(BlockLibrary, {
        registry, customTypes: [], onAdd: vi.fn(),
        reusable: {
          templates: [{ id: 't1', name: 'Opening hours', blocks: [], created_at: '', updated_at: '' } as never],
          globalBlocks: [{ id: 'g1', name: 'Booking strip', content_mode: 'blocks', status: 'published' } as never],
          onAddGlobal: vi.fn(), onInsertTemplate: vi.fn(),
          collection: { siteId: 'default', entries: [entry('e1', 'section', 'Opening hours'), entry('e2', 'section', 'Pricing page')], onInsert: vi.fn() },
        },
      }));
    });
    const groups = [...container.querySelectorAll('[data-library-group]')].map((element) => element.getAttribute('data-library-group'));
    expect(groups).toEqual(['layout', 'content', 'media', 'templates', 'global-blocks', 'collection']);

    const templateCard = container.querySelector('[data-library-group="templates"] .block-library__item');
    expect(templateCard?.textContent).toContain('Also in Collection');
    const globalCard = container.querySelector('[data-library-group="global-blocks"] .block-library__item');
    expect(globalCard?.textContent).not.toContain('Also in Collection');
    const collectionCards = [...container.querySelectorAll('[data-library-group="collection"] .block-library__item')].map((card) => card.textContent ?? '');
    expect(collectionCards.find((text) => text.startsWith('Opening hours'))).toContain('Also in this site’s Templates');
    expect(collectionCards.find((text) => text.startsWith('Pricing page'))).not.toContain('Also in');

    const testimonials = [...container.querySelectorAll('.block-editor__library-card')].filter((card) => /^Testimonials?/.test(card.textContent ?? ''));
    expect(testimonials.map((card) => card.textContent)).toEqual(expect.arrayContaining(['TestimonialOne quote', 'TestimonialsSeveral quotes']));
  });

  it('names only block types that exist', () => {
    const ids = new Set(CORE_BLOCK_TYPES.map((type) => type.id));
    expect(Object.keys(BLOCK_LIBRARY_NOTES).filter((id) => !ids.has(id))).toEqual([]);
  });
});
