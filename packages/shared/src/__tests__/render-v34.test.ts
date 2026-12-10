import { describe, it, expect } from 'vitest';
import { buildCoreBlockRegistry, collectBlockAssets, PLAIN_CARD_HOVER_RENDER_VERSION, renderBlocks } from '../index';
import type { Block } from '../index';

// Render version 34: a plain post card whose title links shows its hover, tap
// and focus feedback on the title link instead of a box around the card. A
// card with a panel (appearance card) or its own hover colours keeps the box.
const registry = buildCoreBlockRegistry();
const card = (data: Record<string, unknown> = {}): Block => ({ id: 'p', type: 'core/post_card', data: { title: 'Nyhet', excerpt: 'Kort text.', image: '/news.jpg', href: '/nyheter/nyhet/', ...data } });
const render = (block: Block, version: number) => renderBlocks([block], { registry, renderVersion: version });
const css = (block: Block, version: number) => collectBlockAssets([block], registry, { renderVersion: version }).css;
const hoverBox = (html: string) => [...html.matchAll(/data-hover-box="([a-z]*)"/g)].map(match => match[1]);

/** The declarations of every rule whose selector list mentions `needle`. */
function declarationsFor(styles: string, needle: string): string[] {
  const flat = styles.replace(/@media[^{]*\{/g, '').replace(/\}\s*\}/g, '}');
  return [...flat.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .filter(([, selector]) => selector!.includes(needle))
    .flatMap(([, , body]) => body!.split(';').map(declaration => declaration.split(':')[0]!.trim()).filter(Boolean));
}

describe('plain post card hover (render version 34)', () => {
  it('is render version 34', () => {
    expect(PLAIN_CARD_HOVER_RENDER_VERSION).toBe(34);
  });

  it('leaves version 33 markup and styles as they were', () => {
    for (const block of [card(), card({ appearance: 'card' }), card({ hover_background: '#eeeeee' })]) {
      const html = render(block, 33);
      expect(html).not.toContain('data-hover-box');
      expect(html).toContain('data-interactive="true"');
      const styles = css(block, 33);
      expect(styles).not.toContain('data-hover-box');
      expect(styles).toContain('[data-block="post_card"][data-interactive="true"]:hover { background:var(--card-hover-bg);');
      expect(styles).toContain('[data-block="post_card"][data-interactive="true"]:has(a:focus-visible) { background:var(--card-hover-bg);');
    }
  });

  it('marks a plain card without hover colours as having no box', () => {
    expect(hoverBox(render(card(), 34))).toEqual(['false']);
    expect(hoverBox(render(card({ appearance: 'plain' }), 34))).toEqual(['false']);
  });

  it('keeps the box on a card with a panel', () => {
    expect(hoverBox(render(card({ appearance: 'card' }), 34))).toEqual(['true']);
  });

  it('keeps the box on a plain card that sets its own hover background or frame colour', () => {
    expect(hoverBox(render(card({ hover_background: '#eeeeee' }), 34))).toEqual(['true']);
    expect(hoverBox(render(card({ hover_border_color: 'var(--color-accent)' }), 34))).toEqual(['true']);
  });

  it('does not count a hover text colour, an empty value or an invalid colour as a box', () => {
    expect(hoverBox(render(card({ hover_color: '#222222' }), 34))).toEqual(['false']);
    expect(hoverBox(render(card({ hover_background: '', hover_border_color: '  ' }), 34))).toEqual(['false']);
    expect(hoverBox(render(card({ hover_background: 'url(x)' }), 34))).toEqual(['false']);
  });

  it('draws the background and frame only on cards with the box', () => {
    const styles = css(card(), 34);
    expect(styles).toContain('[data-block="post_card"][data-interactive="true"][data-hover-box="true"]:hover { background:var(--card-hover-bg);color:var(--card-hover-fg,inherit);outline:1px solid var(--card-hover-border);outline-offset:-1px; }');
    expect(styles).toContain('[data-block="post_card"][data-interactive="true"][data-hover-box="true"]:has(a:active),\n[data-block="post_card"][data-interactive="true"][data-hover-box="true"]:has(a:focus-visible) { background:var(--card-hover-bg);');
    // No rule draws the card box without the attribute any more.
    expect(styles).not.toMatch(/\[data-interactive="true"\]:(?:hover|has\(a:(?:active|focus-visible)\))/);
  });

  it('gives a plain card an underlined title link and keeps the focused link\'s own ring', () => {
    const styles = css(card(), 34);
    expect(styles).toContain('[data-block="post_card"][data-interactive="true"][data-hover-box="false"]:has(.block-postcard-link:hover) .block-postcard-title > .block-postcard-link { text-decoration:underline;');
    expect(styles).toContain('[data-block="post_card"][data-interactive="true"][data-hover-box="false"]:has(.block-postcard-link:focus-visible) .block-postcard-title > .block-postcard-link { text-decoration:underline;');
    expect(styles).toContain('[data-block="post_card"] .block-postcard-link:focus-visible,\n[data-block="post_card"] .block-postcard-download:focus-visible { outline: 2px solid var(--color-primary, currentColor); outline-offset: 3px; }');
  });

  it('changes no geometry on a plain card: only colour, underline and the focus ring offset', () => {
    const properties = new Set(declarationsFor(css(card(), 34), '[data-hover-box="false"]'));
    expect([...properties].sort()).toEqual(['color', 'outline-offset', 'text-decoration', 'text-underline-offset']);
  });

  it('also applies to the cards of a list', () => {
    const list: Block = { id: 'l', type: 'core/repeater', data: { item_block: 'core/post_card', layout: 'grid', items: [{ title: 'A', url: '/a/' }, { title: 'B', url: '/b/' }] } };
    expect(hoverBox(render(list, 34))).toEqual(['false', 'false']);
    expect(hoverBox(render({ ...list, data: { ...list.data, item_overrides: { appearance: 'card' } } }, 34))).toEqual(['true', 'true']);
    expect(hoverBox(render(list, 33))).toEqual([]);
  });
});
