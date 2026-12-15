import { expect, it } from 'vitest';
import { SITE_STYLE_FIELDS, STYLE_PROP_KEYS, STYLE_BREAKPOINTS, UNPUBLISHED_STYLE_FIELDS, siteStylesCss } from '@typeroll/shared';
import { projectStyle } from '../../../../../scripts/lib/static-publication.mjs';

// A style that sets every stored field and property: what the renderer receives must be all of it.
const props = { font: 'heading', size: 'lg', weight: 700, line_height: 'normal', letter_spacing: 'normal', transform: 'none', italic: false, color: 'primary', background: 'surface',
  align: 'left', decoration: 'underline', space_before: 'md', space_after: 'md', padding: 'md', max_width: 'prose', radius: 'md', border: { width: '1px', style: 'solid', color: 'primary', sides: 'all' },
  opacity: 1, shadow: 'none', gap: 'md' };
const style = { id: 'link', name: 'Link', role: 'link', targets: [], description: 'Links', base: props, at: Object.fromEntries(STYLE_BREAKPOINTS.map(bp => [bp, props])),
  hover: props, visited: { color: 'primary' }, on_dark: { background: 'background', color: 'primary', hover_background: '#e5e7eb', hover_color: 'text' }, css: '', parts: [], surface: 'primary', updated_at: '2026-11-04T23:25:00Z' };

// The timestamp and the contrast-only surface stay out: an older build engine refuses a style with a field it does not know.
it('publishes every stored style field except its timestamp and surface', () => {
  expect(Object.keys(props).sort()).toEqual([...STYLE_PROP_KEYS].sort());
  expect(Object.keys(style).sort()).toEqual([...SITE_STYLE_FIELDS].sort());
  const projected = projectStyle(style, 37) as Record<string, any>;
  expect(UNPUBLISHED_STYLE_FIELDS).toEqual(['surface', 'updated_at']);
  expect(Object.keys(projected).sort()).toEqual(SITE_STYLE_FIELDS.filter(field => !(UNPUBLISHED_STYLE_FIELDS as readonly string[]).includes(field)).sort());
  for (const state of ['base', 'hover'] as const) expect(projected[state]).toEqual(props);
  expect(Object.keys(projected.at)).toEqual([...STYLE_BREAKPOINTS]);
  expect(projected.on_dark).toEqual(style.on_dark);
});

// on_dark renders from render version 37; an older site's publication leaves it out, so an older build engine never meets it.
it('publishes a button style\'s dark-surface colours from render version 37 only', () => {
  expect((projectStyle(style, 36) as Record<string, unknown>).on_dark).toBeUndefined();
  expect((projectStyle(style) as Record<string, unknown>).on_dark).toBeUndefined();
});

it('keeps the link role visited colour so the published CSS has its :visited rule (SE-04)', () => {
  const link = { id: 'link', name: 'Link', role: 'link', base: { color: 'primary' }, hover: { color: 'primary' }, visited: { color: 'secondary' } };
  const css = siteStylesCss([projectStyle(link)], { breakpoints: { mobile: 0, tablet: 768, laptop: 1024, desktop: 1280, wide: 1536 }, colors: { primary: '#0056a0', secondary: '#5b2a86' }, renderVersion: 11 });
  expect(css).toMatch(/:where\(a\):visited,:where\(\[data-block="prose"\]\) a:visited\{color:[^}]+\}/);
});
