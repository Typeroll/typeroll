import { describe, expect, it } from 'vitest';
import { buildCoreBlockRegistry, getPartialCompositionStarter, LATEST_RENDER_VERSION, renderBlocks } from '@typeroll/shared';
import { withScriptEnhancedLayout } from '../../lib/script-free-preview';

const registry = buildCoreBlockRegistry();

describe('script-free preview layout', () => {
  it('marks the starter header menu as its script would, so phone widths get the menu button', () => {
    const header = renderBlocks(getPartialCompositionStarter('header', { links: [{ label: 'Home', href: '/' }], renderVersion: LATEST_RENDER_VERSION }),
      { registry, renderVersion: LATEST_RENDER_VERSION, menuSource: { menus: [], pages: () => [] } });
    expect(header).toContain('data-block="navigation_menu"');
    expect(header).not.toContain('data-enhanced');
    const out = withScriptEnhancedLayout(header);
    expect(out.match(/<nav data-block="navigation_menu"[^>]*>/)![0]).toContain(' data-enhanced="true"');
    expect(out.replace(' data-enhanced="true"', '')).toBe(header);
  });

  it('shows a before-and-after block as the slider', () => {
    const html = renderBlocks([{ id: 'b', type: 'core/before_after', data: { before_image: '/a.jpg', after_image: '/b.jpg' } }], { registry, renderVersion: LATEST_RENDER_VERSION });
    const out = withScriptEnhancedLayout(html);
    expect(out).toMatch(/<figure data-block="before_after"[^>]* data-enhanced="">/);
    // The range stays hidden: nothing can move the divider without the script.
    expect(out).toContain(' hidden />');
  });

  it('marks a before-and-after block the canvas edits too', () => {
    expect(withScriptEnhancedLayout('<figure data-block="before_after" data-block-id="ba"></figure>'))
      .toBe('<figure data-block="before_after" data-block-id="ba" data-enhanced=""></figure>');
  });

  it('leaves a block menu the canvas edits, blocks already marked and other markup alone', () => {
    const annotated = '<nav data-block="navigation_menu" data-collapse="1024" data-block-id="menu"></nav>';
    const marked = '<figure data-block="before_after" data-enhanced=""></figure>';
    const other = '<figure data-block="image" title="a > b"><nav class="x" data-label=\'data-block="navigation_menu"\'></nav></figure>';
    expect(withScriptEnhancedLayout(annotated)).toBe(annotated);
    expect(withScriptEnhancedLayout(marked)).toBe(marked);
    expect(withScriptEnhancedLayout(other)).toBe(other);
  });
});
