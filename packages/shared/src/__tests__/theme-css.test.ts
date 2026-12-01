import { describe, expect, it } from 'vitest';
import { defaultSiteSettings, fontSizeBaseError, siteThemeCss, themeColorError, type SiteSettings } from '../index.js';

const withTheme = (colors: Record<string, unknown>, fonts: Record<string, unknown> = {}) => ({
  ...defaultSiteSettings,
  colors: { ...defaultSiteSettings.colors, ...colors } as SiteSettings['colors'],
  fonts: { ...defaultSiteSettings.fonts, ...fonts } as SiteSettings['fonts'],
});

describe('siteThemeCss values', () => {
  it('writes valid colours and the base size unchanged', () => {
    const css = siteThemeCss(withTheme({ primary: '#0a6', secondary: 'rgb(10 20 30 / 50%)', accent: 'color-mix(in srgb, #fff, #000 20%)', text: 'navy' }, { size_base: 18 }));
    expect(css).toContain('--color-primary:#0a6;');
    expect(css).toContain('--color-secondary:rgb(10 20 30 / 50%);');
    expect(css).toContain('--color-accent:color-mix(in srgb, #fff, #000 20%);');
    expect(css).toContain('--color-text:navy;');
    expect(css).toContain('--font-size-base:18px;');
  });

  it('keeps plain colour expressions stored before colours were checked', () => {
    const css = siteThemeCss(withTheme({ primary: 'oklch(62% 0.2 250)', secondary: 'darkslateblue', accent: 'hsl(210deg 40% 50%)' }));
    expect(css).toContain('--color-primary:oklch(62% 0.2 250);');
    expect(css).toContain('--color-secondary:darkslateblue;');
    expect(css).toContain('--color-accent:hsl(210deg 40% 50%);');
  });

  it('treats a value that is not a colour as missing', () => {
    const values = ['red;}body{display:none', '</style><p>x', 'url(https://example.com/a.png)', 'image-set(a)', 'red)', 'expression(1)', '#fff"', 7];
    for (const value of values) {
      const css = siteThemeCss(withTheme({ primary: value, surface: value, text_light: value, surface_hover: value }));
      expect(css).toContain('--color-primary:undefined;');
      expect(css).toContain('--color-surface:#f8fafc;');
      expect(css).toContain('--color-text-light:#64748b;');
      expect(css).toContain('--color-surface-hover:color-mix(in srgb,var(--color-surface) 92%,var(--color-text));');
    }
  });

  it('falls back to 16px for a base size that is not a number', () => {
    for (const size of ['16px;}body{x:y', '</style>', -4, Number.NaN, 1e6]) {
      expect(siteThemeCss(withTheme({}, { size_base: size }))).toContain('--font-size-base:16px;');
    }
    expect(siteThemeCss(withTheme({}, { size_base: '17' }))).toContain('--font-size-base:17px;');
  });

  it('cannot end its style element', () => {
    const css = siteThemeCss(withTheme({}, { heading: 'Inter</style>' }));
    expect(css.toLowerCase()).not.toContain('</style');
  });
});

describe('theme write checks', () => {
  it('accepts CSS colours and refuses anything else', () => {
    for (const value of ['#0a6', '#00aa66', 'rgb(0, 170, 102)', 'hsl(150 100% 33%)', 'white', 'var(--color-primary)', 'color-mix(in srgb, #fff, #000 20%)']) {
      expect(themeColorError('primary', value)).toBeNull();
    }
    for (const value of ['red;}', 'url(x)', 'primary', '', null, 12]) {
      expect(themeColorError('primary', value)).toMatch(/^colors\.primary must be a CSS colour/);
    }
  });

  it('accepts a base font size from 12 to 24', () => {
    expect(fontSizeBaseError(12)).toBeNull();
    expect(fontSizeBaseError(24)).toBeNull();
    for (const value of [11, 25, '16', Number.NaN]) expect(fontSizeBaseError(value)).toBe('fonts.size_base must be a number from 12 to 24');
  });
});
