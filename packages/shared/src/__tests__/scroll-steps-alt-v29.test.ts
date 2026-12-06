// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { buildCoreBlockRegistry, blockOutputForVersion, renderBlocks } from '../index';
import type { Block } from '../index';

// On wide screens scroll steps show their pictures beside the text, as
// decorative copies (alt="" in a wrapper hidden from assistive technology),
// and each step's own picture, which carries the description, was removed
// with display:none. From render version 29 it is visually hidden instead, so
// the description stays available; nothing looks different.
const registry = buildCoreBlockRegistry();
const type = registry.get('core/scroll_steps')!;
const steps: Block = { id: 's', type: 'core/scroll_steps', data: { items: [
  { title: 'Write', text: '<p>Draft.</p>', image: '/media/one.jpg', image_alt: 'A draft on a desk' },
  { title: 'Publish', text: '<p>Send.</p>', image: '/media/two.jpg', image_alt: 'The page on a phone' },
] } };

/** The declarations of the step picture's rule inside the wide-screen container query. */
function wideStepMedia(version: number): string {
  const styles = blockOutputForVersion(type, version).styles;
  const wide = styles.slice(styles.indexOf('@container (min-width: 52rem)'));
  return /\[data-enhanced\] \.block-steps-step-media \{([^}]*)\}/.exec(wide)![1];
}

describe('scroll steps picture descriptions on wide screens', () => {
  it('keeps the description in the markup on every version', () => {
    for (const version of [28, 29]) {
      const html = renderBlocks([steps], { registry, renderVersion: version });
      expect(html).toContain('class="block-steps-step-media" src="/media/one.jpg" alt="A draft on a desk"');
      expect(html).toContain('<div class="block-steps-media" aria-hidden="true">');
    }
  });

  it('visually hides the step picture on wide screens instead of removing it (render version 29)', () => {
    const rule = wideStepMedia(29);
    expect(rule).not.toContain('display:none');
    expect(rule).toContain('position:absolute');
    expect(rule).toContain('clip-path:inset(50%)');
    expect(rule).toMatch(/inline-size:1px; block-size:1px/);
  });

  it('leaves render version 28 as it was', () => {
    expect(wideStepMedia(28).trim()).toBe('display:none;');
    expect(renderBlocks([steps], { registry, renderVersion: 29 })).toBe(renderBlocks([steps], { registry, renderVersion: 28 }));
  });
});
