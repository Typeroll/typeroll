import { describe, it, expect } from 'vitest';
import { buildCoreBlockRegistry, defaultSiteSettings, STANDARD_STYLES, type SiteStyle } from '@typeroll/shared';
import { libraryProblems } from '../../lib/site-styles-store';

// Render version 33: the first button styles also style block buttons, so
// their text is measured on those buttons too.
describe('button styles measured on the block buttons they style by default', () => {
  const registry = buildCoreBlockRegistry();
  const colors = { ...defaultSiteSettings.colors, primary: '#1d4ed8', background: '#ffffff', text: '#1d4ed8' };
  // Text in the primary colour with no background of its own: readable on the page, not on a primary button.
  const button = { ...STANDARD_STYLES.find(style => style.role === 'button')!, base: { color: 'text', weight: 600 } } as SiteStyle;

  it('reports the hero primary button from version 33', () => {
    expect(libraryProblems([button], colors, 33, registry).join('\n')).toContain('core/hero.primary_button');
  });

  it('leaves version 32 as it was', () => {
    expect(libraryProblems([button], colors, 32, registry).join('\n')).not.toContain('core/hero.primary_button');
  });
});
