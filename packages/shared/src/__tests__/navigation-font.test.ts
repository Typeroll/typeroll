import { describe, expect, it } from 'vitest';
import { displayFaceKind, FONT_CATALOG, getPartialCompositionStarter, navigationHeadingFontWarnings, smallNavigationHeadingFonts, type Block } from '../index.js';

const file = (family: string, weight: number | [number, number], extra: Record<string, unknown> = {}) => ({ family, weight, ...extra });
const links = (data: Record<string, unknown>): Block => ({ id: 'links', type: 'core/navigation_links', data: { font: 'heading', ...data } });

describe('narrow and heavy faces', () => {
  it('knows them from the catalog, the family name and uploaded files', () => {
    expect(displayFaceKind('Oswald')).toBe('narrow');
    expect(displayFaceKind('Archivo Black')).toBe('heavy');
    expect(displayFaceKind('Brand Condensed')).toBe('narrow');
    expect(displayFaceKind('Brand Black')).toBe('heavy');
    expect(displayFaceKind('Brand Sans', [file('Brand Sans', 400, { width_class: 3 })])).toBe('narrow');
    expect(displayFaceKind('Brand Sans', [file('brand sans', 900)])).toBe('heavy');
  });

  it('says nothing about a family that is normal or unknown', () => {
    for (const family of ['Inter', 'Work Sans', 'Brand Sans', '', undefined, 700]) expect(displayFaceKind(family)).toBeNull();
    // Uploaded files decide over the name, and a lighter file means the menu can use it.
    expect(displayFaceKind('Brand Black', [file('Brand Black', [300, 900])])).toBeNull();
    expect(displayFaceKind('Brand Sans', [file('Brand Sans', 400), file('Brand Sans', 900)])).toBeNull();
  });

  it('lists only catalog families as heavy by name', () => {
    const catalog = new Set(FONT_CATALOG.map(font => font.family));
    const heavy = FONT_CATALOG.filter(font => displayFaceKind(font.family) === 'heavy').map(font => font.family);
    expect(heavy).toHaveLength(13);
    for (const family of heavy) expect(catalog.has(family)).toBe(true);
  });
});

describe('menu links in the heading font', () => {
  const warn = (blocks: Block[], family = 'Oswald') => navigationHeadingFontWarnings(smallNavigationHeadingFonts(blocks), family);

  it('warns below 24px and at the inherited size, at any depth', () => {
    const nested: Block[] = [{ id: 'menu', type: 'core/navigation_menu', data: {}, slots: [[links({ font_size_px: 18 })], [links({})]] }];
    const warnings = warn(nested);
    expect(warnings.map(warning => warning.path)).toEqual(['blocks[0].slots[0][0].data.font', 'blocks[0].slots[1][0].data.font']);
    expect(warnings[0]).toMatchObject({ code: 'navigation_heading_font_small', block_id: 'links', field: 'font' });
    expect(warnings[0]!.message).toContain('a narrow face, at 18px');
    expect(warnings[1]!.message).toContain('at the body text size');
    expect(warn([links({ font_size_px: { mobile: 20, desktop: 32 } })])).toHaveLength(1);
  });

  it('is quiet at 24px, in another font, for an unknown face and when a link style decides', () => {
    expect(warn([links({ font_size_px: 24 })])).toEqual([]);
    expect(warn([links({ font_size_px: { mobile: 24, desktop: 32 } })])).toEqual([]);
    expect(warn([links({ font: 'body', font_size_px: 14 })])).toEqual([]);
    expect(warn([links({})], 'Inter')).toEqual([]);
    expect(warn([links({ part_styles: { link: 'menu-link' } })])).toEqual([]);
  });

  it('never applies to the header and footer starters, whose menus follow the body font', () => {
    for (const kind of ['header', 'footer'] as const) for (const renderVersion of [14, 40]) {
      const starter = getPartialCompositionStarter(kind, { links: [], renderVersion });
      expect(smallNavigationHeadingFonts(starter)).toEqual([]);
      expect(JSON.stringify(starter)).not.toContain('"font":"heading"');
    }
  });
});
