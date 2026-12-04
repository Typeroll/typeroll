/**
 * Render version 23 options found in a real migration: colours of the site's
 * own palette, heading spacing in article containers, a section height per
 * screen size, an aligned empty-state message, filled share buttons and a
 * button icon before its label. Each is unchanged before version 23.
 */
import { describe, it, expect } from 'vitest';
import {
  blockFieldTypeWarnings,
  buildCoreBlockRegistry,
  collectBlockAssets,
  colorCss,
  contentWellCss,
  defaultSiteSettings,
  ownColorError,
  ownColorNames,
  renderBlocks,
  resolveBreakpointWidths,
  resolveStyleColor,
  siteStylesCss,
  siteThemeCss,
  styleContrastReport,
  validateSiteStyle,
  type SiteStyle,
} from '../index.js';
import type { Block, SiteColors } from '../index.js';
import type { RenderBlocksOptions } from '../render-blocks.js';

const registry = buildCoreBlockRegistry();
const render = (blocks: Block[], renderVersion: number, options: Partial<RenderBlocksOptions> = {}) => renderBlocks(blocks, { ...options, registry, renderVersion });
const css = (blocks: Block[], renderVersion: number) => collectBlockAssets(blocks, registry, { renderVersion }).css;

describe('colours of the site\'s own palette', () => {
  const colors = { ...defaultSiteSettings.colors, blush: '#f5d0d0', dark_rose: 'rgb(120, 20, 60)', 'Bad-Name': '#000000', teal: '#008080' };

  it('are written as --color-<key> from render version 23 only', () => {
    const v23 = siteThemeCss({ ...defaultSiteSettings, colors: colors as never, render_version: 23 });
    expect(v23).toContain('--color-blush:#f5d0d0;');
    expect(v23).toContain('--color-dark-rose:rgb(120, 20, 60);');
    expect(v23).not.toContain('Bad-Name');
    // A CSS colour name is not an own colour: "teal" in a colour field is the CSS colour.
    expect(v23).not.toContain('--color-teal');
    expect(siteThemeCss({ ...defaultSiteSettings, colors: colors as never, render_version: 22 })).not.toContain('blush');
  });

  it('are usable by name in colour fields from render version 23', () => {
    expect(colorCss('blush', 22)).toBe('');
    expect(colorCss('blush', 23)).toBe('var(--color-blush)');
    expect(colorCss('dark_rose', 23)).toBe('var(--color-dark-rose)');
    expect(colorCss('teal', 23)).toBe('teal');
    expect(colorCss('primary', 23)).toBe('var(--color-primary)');
    const container: Block = { id: 'c', type: 'core/container', data: { background: 'blush', text_color: 'dark_rose' }, children: [] };
    expect(render([container], 22)).toContain('--bg:;');
    expect(render([container], 23)).toContain('--bg:var(--color-blush);');
    expect(render([container], 23)).toContain('--text-color:var(--color-dark-rose)');
    const section: Block = { id: 's', type: 'core/section', data: { background: 'blush' }, children: [] };
    expect(render([section], 23)).toContain('--block-bg:var(--color-blush);');
  });

  it('refuses an unusable name or value', () => {
    expect(ownColorError('blush', '#f5d0d0')).toBeNull();
    expect(ownColorError('brand_2', 'rgb(1, 2, 3)')).toBeNull();
    expect(ownColorError('Blush', '#f5d0d0')).toMatch(/lowercase/);
    expect(ownColorError('blush-pink', '#f5d0d0')).toMatch(/lowercase/);
    expect(ownColorError('teal', '#008080')).toMatch(/reserved/);
    expect(ownColorError('border', '#cccccc')).toMatch(/reserved/);
    expect(ownColorError('primary', '#cccccc')).toMatch(/theme colour/);
    expect(ownColorError('blush', 'url(x)')).toMatch(/CSS colour/);
    expect(ownColorError('blush', 'primary')).toMatch(/CSS colour/);
  });

  it('do not warn as unknown colours where the site has them', () => {
    const blocks = [{ id: 'c', type: 'core/container', data: { background: 'blush' }, children: [] }];
    expect(blockFieldTypeWarnings(blocks, registry)).toHaveLength(1);
    expect(blockFieldTypeWarnings(blocks, registry, 'blocks', ownColorNames(colors, 22))).toHaveLength(1);
    expect(blockFieldTypeWarnings(blocks, registry, 'blocks', ownColorNames(colors, 23))).toEqual([]);
    expect([...ownColorNames(colors, 23)].sort()).toEqual(['blush', 'dark_rose']);
  });
});

describe('colours of the site\'s own palette in site styles', () => {
  const colors = { ...defaultSiteSettings.colors, blush: '#f5d0d0', text: '#222222' } as unknown as SiteColors;
  const style = { id: 'note', name: 'Note', targets: ['text'], base: { background: 'blush' }, at: { desktop: { color: 'blush' } } };

  it('accepts a colour the site has and refuses an unknown name', () => {
    expect(validateSiteStyle(style, { colorNames: new Set(['blush']) }).errors).toEqual([]);
    const refused = validateSiteStyle(style, { colorNames: new Set() }).errors;
    expect(refused).toHaveLength(2);
    expect(refused[0]).toContain('the site has no colour "blush"');
    expect(validateSiteStyle(style).errors).toHaveLength(2);
    expect(validateSiteStyle({ ...style, base: { background: 'nosuchcolour' } }, { colorNames: 'any' }).errors).toEqual([]);
    expect(validateSiteStyle({ ...style, base: { background: 'Not a colour' } }, { colorNames: 'any' }).errors).toHaveLength(1);
  });

  it('render the own colour from render version 23 only', () => {
    const breakpoints = resolveBreakpointWidths(undefined);
    const v23 = siteStylesCss([style], { breakpoints, colors, renderVersion: 23 });
    expect(v23).toContain('.s-note:not(#\\#){background-color:var(--color-blush)}');
    expect(v23).toContain('@media (min-width:1280px){.s-note:not(#\\#){color:var(--color-blush)}}');
    // Before version 23 such a style was refused, so it still renders nothing.
    expect(siteStylesCss([style], { breakpoints, colors, renderVersion: 22 })).not.toContain('.s-note');
  });

  it('check contrast against the own colour\'s value', () => {
    expect(resolveStyleColor('blush', colors, 23)).toBe('#f5d0d0');
    const pale = { id: 'pale', name: 'Pale', targets: ['text'], base: { color: 'blush', background: 'background' } } as SiteStyle;
    expect(styleContrastReport(pale, { ...colors, background: '#ffffff' } as SiteColors, { renderVersion: 23 }).errors).toHaveLength(1);
  });
});

describe('heading spacing in an article container', () => {
  const article = (data: Record<string, unknown>): Block => ({ id: 'c', type: 'core/container', data: { layout: 'flow', tag: 'article', rhythm: 'article', ...data }, children: [
    { id: 'p', type: 'core/prose', data: { html: '<p>Text</p>' } },
    { id: 'h', type: 'core/heading', data: { text: 'Heading', level: 'h2' } },
  ] });

  it('marks a container that sets heading_before_px or heading_after_px from render version 23', () => {
    expect(render([article({ heading_before_px: 24 })], 23)).toMatch(/<article[^>]* data-heading-before[ >]/);
    expect(render([article({ heading_after_px: { mobile: 8, desktop: 12 } })], 23)).toMatch(/<article[^>]* data-heading-after[ >]/);
    expect(render([article({ heading_before_px: 24 })], 22)).not.toContain('data-heading-before');
    expect(render([article({})], 23)).not.toContain('data-heading-');
    expect(render([article({ rhythm: 'default', heading_before_px: 24 })], 23)).not.toContain('data-heading-');
  });

  it('leaves phones at the default space when the values start at a larger breakpoint', () => {
    const html = render([article({ heading_before_px: { desktop: 24 }, heading_after_px: { laptop: 8 } })], 23);
    // No phone value inline and no phone marker: below desktop the container is one without the value.
    expect(html).not.toContain('--heading_before_px:24px');
    expect(html).not.toContain('data-heading-');
    expect(html).toContain('@media (min-width: 1024px) { [data-bid="c"] { --heading_after_px: 8px; } }');
    expect(html).toContain('--heading_before_px: 24px;');
    expect(html).toContain('@media (min-width: 1280px) { :is([data-block="container"],[data-block="semantic-container"])[data-rhythm="article"][data-bid="c"] > :is([data-block="heading"],[data-block="rich_heading"]):not(:first-child) { margin-block-start:0; }');
    // Before render version 23 the first value set is the phone value, as before.
    expect(render([article({ heading_before_px: { desktop: 24 } })], 22)).toContain('--heading_before_px:24px');
  });

  it('lets the values decide the space around headings from render version 23', () => {
    expect(contentWellCss(22)).not.toContain('data-heading-before');
    const v23 = contentWellCss(23);
    expect(v23.startsWith(contentWellCss(22))).toBe(true);
    expect(v23).toContain('[data-rhythm="article"][data-heading-before] > :is([data-block="heading"],[data-block="rich_heading"]):not(:first-child) { margin-block-start:0; }');
    // A flex column takes its gap back, so the heading's own space is the whole space.
    expect(v23).toContain('[data-block="container"][data-rhythm="article"][data-heading-before] > :is([data-block="heading"],[data-block="rich_heading"]):not(:first-child) { margin-block-start:calc(-1 * var(--gap_px, var(--container-gap,var(--block-gap,1rem)))); }');
  });
});

describe('a section\'s minimum height per screen size', () => {
  const section = (min_height: unknown): Block => ({ id: 's', type: 'core/section', data: { min_height }, children: [] });

  it('renders per-breakpoint heights from render version 23', () => {
    const html = render([section({ mobile: 'auto', desktop: 'screen' })], 23);
    expect(html).not.toContain('data-min-h');
    expect(html).toMatch(/@media \(min-width: 1280px\) \{ \[data-bid="s"\]\[data-bid="s"\] \{ min-block-size:calc\(100svh - var\(--tr-header-height, 0px\)\);display:flex;/);
    const phones = render([section({ mobile: 'lg', laptop: 'auto' })], 23);
    expect(phones).toContain('data-min-h="lg"');
    expect(phones).toContain('@media (min-width: 1024px) { [data-bid="s"][data-bid="s"] { min-block-size:auto; } }');
  });

  it('renders a breakpoint object as unset before render version 23, and one value as before', () => {
    const before = render([section({ mobile: 'lg', desktop: 'screen' })], 22);
    expect(before).not.toContain('data-min-h');
    expect(before).not.toContain('<style');
    expect(render([section('md')], 22)).toBe(render([section('md')], 23));
  });
});

describe('a list\'s empty-state alignment', () => {
  const list = (data: Record<string, unknown>): Block => ({ id: 'l', type: 'core/page_list', data: { content_type: 'events', empty_state: '<p>No events</p>', ...data } });
  const options = { pageSource: (() => []) as never };

  it('spans and aligns the message from render version 23', () => {
    expect(render([list({ empty_state_align: 'center' })], 23, options)).toContain('<div class="tr-repeater-empty tr-repeater-empty--center"><p>No events</p></div>');
    expect(render([list({ empty_state_align: 'right' })], 23, options)).toContain('tr-repeater-empty--right');
    expect(css([list({})], 23)).toContain('[data-block="repeater"] > .tr-repeater-empty { grid-column:1 / -1;');
  });

  it('keeps the message as before when left or before render version 23', () => {
    expect(render([list({ empty_state_align: 'center' })], 22, options)).toBe(render([list({})], 22, options));
    expect(render([list({ empty_state_align: 'left' })], 23, options)).not.toContain('tr-repeater-empty');
  });
});

describe('contrast of a style with a named size', () => {
  // #767676 on white is WCAG 2 4.54:1 and #949494 3.03:1: enough for large text only.
  const colors = { ...defaultSiteSettings.colors, text: '#949494', background: '#ffffff' } as SiteColors;
  const quote = (size?: string): SiteStyle => ({ id: 'quote', name: 'Quote', targets: ['text'], base: { ...(size ? { size } : {}), color: 'text' } } as SiteStyle);

  it('checks xl text as large text', () => {
    expect(styleContrastReport(quote(), colors, { renderVersion: 23 }).errors).toHaveLength(1);
    expect(styleContrastReport(quote('md'), colors, { renderVersion: 23 }).errors).toHaveLength(1);
    expect(styleContrastReport(quote('xl'), colors, { renderVersion: 23 }).errors).toEqual([]);
    expect(styleContrastReport(quote('xl'), colors, { renderVersion: 23 }).warnings.join(' ')).toContain('24px');
    expect(styleContrastReport(quote('clamp(1.5rem, 1rem + 2vw, 2.5rem)'), colors, { renderVersion: 23 }).errors).toEqual([]);
  });
});

describe('share buttons in each service\'s colour', () => {
  const share = (data: Record<string, unknown>): Block => ({ id: 's', type: 'core/share_buttons', data });
  const options = { context: { page: { canonical_url: 'https://example.com/a/' } } } as never;

  it('fills the buttons and chooses their shape from render version 23', () => {
    const html = render([share({ variant: 'brand', shape: 'square' })], 23, options);
    expect(html).toContain('data-variant="brand"');
    expect(html).toContain('data-shape="square"');
    const styles = css([share({ variant: 'brand' })], 23);
    expect(styles).toContain('.block-share-button[data-share="facebook"] { --share-brand:#1877F2; color:#fff; }');
    expect(styles).toContain('.block-share-button[data-share="x"] { --share-brand:#000000; color:#fff; }');
    expect(styles).toContain('.block-share-button[data-share="linkedin"] { --share-brand:#0A66C2; color:#fff; }');
    expect(styles).toContain('[data-variant="brand"] .block-share-button { --share-brand:var(--color-primary);');
  });

  it('keeps round outlines by default and before render version 23', () => {
    expect(render([share({ variant: 'brand', shape: 'square' })], 22, options)).not.toMatch(/data-variant|data-shape/);
    expect(css([share({})], 22)).not.toContain('data-variant');
    expect(render([share({})], 23, options)).toContain('data-variant="outline"');
    expect(render([share({})], 23, options)).not.toContain('data-shape');
  });
});

describe('a button icon before the label', () => {
  const button = (data: Record<string, unknown>): Block => ({ id: 'b', type: 'core/button', data: { label: 'Download', href: '/file.pdf', icon: 'arrow-right', ...data } });

  it('shows the icon first from render version 23', () => {
    expect(render([button({ icon_position: 'before' })], 23)).toContain('data-icon-position="before"');
    expect(css([button({ icon_position: 'before' })], 23)).toContain('[data-block="button"][data-icon-position="before"] .block-button-icon { order:-1; }');
    expect(render([button({})], 23)).toContain('data-icon-position="after"');
  });

  it('keeps the icon after the label before render version 23', () => {
    expect(render([button({ icon_position: 'before' })], 22)).toBe(render([button({})], 22));
    expect(css([button({})], 22)).not.toContain('icon-position');
  });
});
