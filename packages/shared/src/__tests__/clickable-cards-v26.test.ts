import { describe, it, expect } from 'vitest';
import { buildCoreBlockRegistry, clickableCardContent, collectBlockAssets, renderBlocks, CLICKABLE_CARD_CSS } from '../index.js';
import type { Block } from '../types.js';

const registry = buildCoreBlockRegistry();

/** A card like those on typeroll.com/apps/: image, heading and a text with one link. */
const card = (id: string, html: string, data: Record<string, unknown> = {}, extra: Block[] = []): Block => ({
  id, type: 'core/container', data,
  children: [
    { id: `${id}-image`, type: 'core/image', data: { src: '/media/directory.jpg', alt: 'Directory', width: 'full', fit: 'cover' } },
    { id: `${id}-heading`, type: 'core/heading', data: { text: 'Directory', level: 'h3' } },
    { id: `${id}-text`, type: 'core/prose', data: { html } },
    ...extra,
  ],
});
const grid = (...cards: Block[]): Block[] => [{ id: 'grid', type: 'core/grid', data: { cols: 3 }, children: cards }];
const render = (blocks: Block[], renderVersion = 26) => renderBlocks(blocks, { registry, renderVersion });
const ONE_LINK = '<p>Short description.</p><p><a href="/apps/directory/">About Directory</a></p>';

/** The opening tag of the card with this id's image, i.e. the container root. */
function cardRoot(html: string, index = 0): string {
  return html.match(/<div [^>]*data-block="container"[^>]*>/g)![index]!;
}

describe('clickable cards (render version 26)', () => {
  it('offers clickable on containers from version 26, automatic by default', () => {
    const field = registry.get('core/container')!.schema.find(one => one.name === 'clickable');
    expect(field).toMatchObject({ type: 'select', options: ['auto', 'off'], default: 'auto', min_render_version: 26 });
  });

  it('makes a card in a grid with one link destination clickable through its own link', () => {
    const html = render(grid(card('a', ONE_LINK)));
    expect(cardRoot(html)).toMatch(/ data-clickable-card[ >]/);
    expect(html).toContain('<a data-card-link href="/apps/directory/">About Directory</a>');
    // No link is added or wrapped: one link, one tab stop.
    expect(html.match(/<a\b/g)).toHaveLength(1);
  });

  it('treats several links to the same address as one destination and stretches a text link', () => {
    const linkedImage: Block = { id: 'b', type: 'core/container', data: {}, children: [
      { id: 'b-image', type: 'core/image', data: { src: '/media/x.jpg', alt: 'X', link: '/apps/x/' } },
      { id: 'b-button', type: 'core/button', data: { label: 'Open X', href: '/apps/x/' } },
    ] };
    const html = render(grid(linkedImage));
    expect(cardRoot(html)).toContain('data-clickable-card');
    expect(html).toContain('<a data-card-link href="/apps/x/" class="block-button-link"');
    expect(html).not.toMatch(/<a data-card-link[^>]*block-image-link/);
    expect(html.match(/data-card-link/g)).toHaveLength(1);
  });

  it('leaves cards with two destinations, no link or clickable off unchanged', () => {
    const html = render(grid(
      card('two', '<p><a href="/x/">X</a> and <a href="/y/">Y</a></p>'),
      card('none', '<p>No link.</p>'),
      card('off', ONE_LINK, { clickable: 'off' }),
    ));
    expect(html).not.toContain('data-clickable-card');
    expect(html).not.toContain('data-card-link');
  });

  it('leaves link containers, cards with form fields or embedded frames, and cards holding cards unchanged', () => {
    const linkCard: Block = { id: 'link', type: 'core/container', data: { tag: 'a', href: '/apps/link/' }, children: [{ id: 'link-text', type: 'core/prose', data: { html: '<p>Link card</p>' } }] };
    expect(render(grid(linkCard))).not.toContain('data-clickable-card');
    expect(clickableCardContent('<p><a href="/a/">A</a></p><form><input name="q"></form>')).toBeNull();
    expect(clickableCardContent('<p><a href="/a/">A</a></p><iframe src="https://example.com/"></iframe>')).toBeNull();
    expect(clickableCardContent('<p><a href="/a/">A</a></p><video controls src="/v.mp4"></video>')).toBeNull();
    expect(clickableCardContent('<p><a href="/a/">A</a></p><video muted autoplay src="/v.mp4"></video>')).toContain('data-card-link');
    const nested = render(grid({ id: 'outer', type: 'core/container', data: {}, children: grid(card('inner', ONE_LINK)) }));
    expect(nested.match(/data-clickable-card/g)).toHaveLength(1);
    expect(nested.match(/data-card-link/g)).toHaveLength(1);
  });

  it('keeps a button in a clickable card as it is, above the stretched link', () => {
    const button: Block = { id: 'a-button', type: 'core/html', data: { html: '<button type="button">Copy</button>' } };
    const html = render(grid(card('a', ONE_LINK, {}, [button])));
    expect(cardRoot(html)).toContain('data-clickable-card');
    expect(html).toContain('<button type="button">Copy</button>');
    expect(CLICKABLE_CARD_CSS).toMatch(/:where\(\[data-clickable-card\] :is\(button, summary, \[role="button"\], \[tabindex\]:not\(\[tabindex="-1"\]\)\)\) \{ position:relative; z-index:2; \}/);
    expect(CLICKABLE_CARD_CSS).toContain('[data-clickable-card] a[data-card-link]::after { content:""; position:absolute; inset:0; z-index:1; }');
  });

  it('only treats the grid\'s own cells as cards, also through a conditional', () => {
    const standalone = render([card('a', ONE_LINK)]);
    expect(standalone).not.toContain('data-clickable-card');
    const inSection = render([{ id: 'section', type: 'core/section', data: {}, children: [card('a', ONE_LINK)] }]);
    expect(inSection).not.toContain('data-clickable-card');
    const conditional = renderBlocks(grid({ id: 'if', type: 'core/show_if', data: { condition: 'site.fields.show' }, children: [card('a', ONE_LINK)] }),
      { registry, renderVersion: 26, context: { site: { fields: { show: true } } } });
    expect(conditional).toContain('data-clickable-card');
    // A container inside a card is not a card itself.
    const inner = render(grid({ id: 'outer', type: 'core/container', data: {}, children: [{ id: 'wrap', type: 'core/container', data: {}, children: [{ id: 't', type: 'core/prose', data: { html: '<p><a href="/a/">A</a></p><p><a href="/b/">B</a></p>' } }] }] }));
    expect(inner).not.toContain('data-clickable-card');
  });

  it('ships the card styles with grids from version 26 and renders as before on older versions', () => {
    const blocks = grid(card('a', ONE_LINK));
    expect(collectBlockAssets(blocks, registry, { renderVersion: 26 }).css).toContain('[data-clickable-card] a[data-card-link]::after');
    for (const version of [1, 16, 25]) {
      const html = render(blocks, version);
      expect(html).not.toContain('data-clickable-card');
      expect(html).not.toContain('data-card-link');
      expect(collectBlockAssets(blocks, registry, { renderVersion: version }).css).not.toContain('clickable-card');
    }
  });
});
