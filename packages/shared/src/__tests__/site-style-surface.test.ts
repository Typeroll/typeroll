import { describe, it, expect } from 'vitest';
import { defaultSiteSettings, siteStylesCss, resolveBreakpointWidths, styleContrastReport, validateSiteStyle, type SiteStyle } from '../index';

// `surface`: the background a style's text is checked against when the style
// sets none of its own. Checks only; never rendered.
describe('style surface', () => {
  const colors = { ...defaultSiteSettings.colors, primary: '#0b1f3a', background: '#ffffff', text: '#111111' };
  const light = { id: 'on-dark', name: 'On dark', targets: ['text'], base: { color: '#ffffff' } };

  it('accepts a colour token or a hex colour and refuses anything else', () => {
    expect(validateSiteStyle({ ...light, surface: 'primary' }).style?.surface).toBe('primary');
    expect(validateSiteStyle({ ...light, surface: '#0b1f3a' }).style?.surface).toBe('#0b1f3a');
    expect(validateSiteStyle({ ...light, surface: 'url(x)' }).errors[0]).toContain('surface must be a colour token');
    expect(validateSiteStyle(light).style).not.toHaveProperty('surface');
  });

  it('measures the text on the surface instead of the page background', () => {
    const report = styleContrastReport(validateSiteStyle(light).style!, colors);
    expect(report.errors[0]).toContain('set its surface to that colour');
    expect(styleContrastReport(validateSiteStyle({ ...light, surface: 'primary' }).style!, colors).errors).toEqual([]);
    expect(styleContrastReport(validateSiteStyle({ ...light, surface: '#0b1f3a' }).style!, colors).errors).toEqual([]);
  });

  it('keeps the plain hint where the style names its own background', () => {
    const report = styleContrastReport(validateSiteStyle({ ...light, base: { color: '#ffffff', background: '#fefefe' } }).style!, colors);
    expect(report.errors[0]).toContain('Choose a text colour with more contrast or a different background.');
    expect(report.errors[0]).not.toContain('surface');
  });

  it('renders nothing for it', () => {
    const opts = { colors, breakpoints: resolveBreakpointWidths(), renderVersion: 33 };
    const style = validateSiteStyle(light).style! as SiteStyle;
    expect(siteStylesCss([{ ...style, surface: 'primary' }], opts)).toBe(siteStylesCss([style], opts));
  });
});
