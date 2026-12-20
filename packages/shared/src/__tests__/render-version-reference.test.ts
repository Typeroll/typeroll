/**
 * Reference output per render version.
 *
 * Every core block is rendered with fixed sample data at each released render
 * version, and its markup and CSS are compared with the stored reference. The
 * shared platform CSS is compared too. A change that alters the output for a
 * released version fails here: gate it on the next render version
 * (render-version.ts) instead, or, for a genuine bug fix that restores the
 * intended output, update the reference with `vitest -u` and note it in the
 * changelog. See docs/plans/design-system-and-render-versions.md.
 */
import { LEGACY_STANDARD_STYLES, standardStylesBefore037, standardStylesBefore0392 } from './fixtures/legacy-standard-styles.js';
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import {
  buildCoreBlockRegistry,
  renderBlocks,
  collectBlockAssets,
  BLOCKS_RUNTIME_CSS,
  contentWellCss,
  formShellCss,
  WEBFONT_FALLBACK_CSS,
  RENDER_VERSIONS,
  defaultSiteSettings,
  newSiteStyles,
  resolveBreakpointWidths,
  siteStylesCss,
  siteThemeCss,
  snippetSourceFrom,
} from '../index.js';
import type { Block, BlockType, FieldDefinition } from '../types.js';
import type { Menu } from '../menus.js';
import type { RenderBlocksOptions } from '../render-blocks.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const registry = buildCoreBlockRegistry();
const templateCss = (name: string) => readFileSync(resolve(HERE, '../../../site-template/src/styles', name), 'utf8');

function sampleValue(field: FieldDefinition): unknown {
  if (field.default !== undefined) return field.default;
  switch (field.type) {
    case 'text': return field.required ? `Sample ${field.name}` : undefined;
    case 'textarea': return field.required ? `Sample ${field.name}` : undefined;
    case 'richtext': return '<p>Sample <strong>text</strong> with a <a href="/link">link</a>.</p>';
    case 'url': return field.required ? '/sample' : undefined;
    case 'image': return field.required ? '/media/sample.jpg' : undefined;
    default: return undefined;
  }
}

function sampleBlock(type: BlockType): Block {
  const data: Record<string, unknown> = {};
  for (const field of type.schema ?? []) {
    const value = sampleValue(field);
    if (value !== undefined) data[field.name] = value;
  }
  const block: Block = { id: 'ref', type: type.id, data };
  if (type.container === true) {
    block.children = [{ id: 'ref-child', type: 'core/prose', data: { html: '<p>Child</p>' } }];
  }
  return block;
}

/** A site menu with a plain submenu and a wide one (columns with headings). */
const SAMPLE_MENU: Menu = {
  id: 'main', name: 'Main', locations: ['primary'], items: [
    { id: 'home', type: 'url', href: '/', label: 'Home' },
    { id: 'services', type: 'page', page_id: 'services', children: [
      { id: 'design', type: 'page', page_id: 'design', description: 'Houses & schools' },
      { id: 'advice', type: 'url', href: '/advice/', label: 'Advice' },
    ] },
    { id: 'work', type: 'heading', label: 'Work', children: [
      { id: 'homes', type: 'heading', label: 'Homes', children: [{ id: 'villa', type: 'url', href: '/work/villa/', label: 'Villa' }] },
      { id: 'public', type: 'url', href: '/work/public/', label: 'Public', children: [{ id: 'school', type: 'url', href: '/work/school/', label: 'School' }] },
    ] },
  ],
};
const MENU_SOURCE: RenderBlocksOptions['menuSource'] = {
  menus: [SAMPLE_MENU],
  pages: () => [
    { id: 'services', title: 'Services', path: '/services/' },
    { id: 'design', title: 'Design', path: '/services/design/', parent: 'services' },
  ],
};

/** Site field values with opening hours, shown on a fixed Monday (2026-11-09, 11:30 in Stockholm). */
const WEEK = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'].map((day, index) => (
  index < 5 ? { day, opens: '09:00', closes: '17:00' } : index === 5 ? { day, opens: '10:00', closes: '14:00' } : { day, closed: true }));
const SITE_FIELDS: Partial<RenderBlocksOptions> = {
  now: new Date('2026-11-09T10:30:00Z'),
  context: { site: { language: 'en', fields: { phone: '+46 90-12 34 56', show_booking: true, opening_hours: { days: WEEK, exceptions: [{ date: '2026-11-11', closed: true, note: 'Staff day' }] } } } },
};

/** A dated live snippet on a site with live files, shown on the same Monday. */
const SNIPPETS: Partial<RenderBlocksOptions> = {
  now: new Date('2026-11-09T10:30:00Z'),
  snippetSource: snippetSourceFrom([{ id: 'lunch', kind: 'dated', format: 'html', time_zone: 'Europe/Stockholm', updated_at: '2026-11-08T08:00:00.000Z',
    entries: [{ weekday: 'monday', content: '<p>Pea soup</p>' }], fallback: '<p>No lunch</p>' }]),
  context: { site: { language: 'en', live_base_url: 'https://media.example.invalid/live' } },
};

/** A card like those on an overview page: image, heading and text. */
function sampleCard(id: string, html: string, data: Record<string, unknown> = {}, extra: Block[] = []): Block {
  return { id, type: 'core/container', data, children: [
    { id: `${id}-image`, type: 'core/image', data: { src: '/media/sample.jpg', alt: 'Sample', width: 'full', fit: 'cover' } },
    { id: `${id}-heading`, type: 'core/heading', data: { text: 'Sample card', level: 'h3' } },
    { id: `${id}-text`, type: 'core/prose', data: { html } },
    ...extra,
  ] };
}

/** Extra samples for parts of a block that the default sample leaves empty. */
const EXTRA_SAMPLES: Array<{ name: string; block: Block; from?: number; options?: Partial<RenderBlocksOptions> }> = [
  {
    name: 'core__heading--grouped',
    block: {
      id: 'ref', type: 'core/heading',
      data: { text: 'Sample heading', level: 'h2', eyebrow: 'Sample eyebrow', subtitle: 'Sample subtitle', subtitle_style_id: 'lead' },
      style_overrides: { custom_class: 'custom-heading', html_id: 'sample-anchor' },
    },
  },
  {
    name: 'core__button--classed',
    block: { id: 'ref', type: 'core/button', data: { label: 'Sample', href: '/sample' }, style_overrides: { custom_class: 'custom-button' } },
  },
  {
    name: 'core__navigation_links--menu-row', from: 15, options: { menuSource: MENU_SOURCE, context: { page: { path: '/services/design/' } } },
    block: { id: 'ref', type: 'core/navigation_links', data: { source: 'menu', menu: 'location:primary', direction: 'row' } },
  },
  {
    name: 'core__navigation_links--menu-column', from: 15, options: { menuSource: MENU_SOURCE, context: { page: { path: '/' } } },
    block: { id: 'ref', type: 'core/navigation_links', data: { source: 'menu', menu: 'main', group_label: 'Explore' } },
  },
  {
    name: 'core__site_field--week', from: 15, options: SITE_FIELDS,
    block: { id: 'ref', type: 'core/site_field', data: { field: 'opening_hours', label: 'Opening hours' } },
  },
  {
    name: 'core__site_field--open-now', from: 15, options: SITE_FIELDS,
    block: { id: 'ref', type: 'core/site_field', data: { field: 'opening_hours', format: 'open_now', tag: 'span' } },
  },
  {
    name: 'core__site_field--text', from: 15, options: SITE_FIELDS,
    block: { id: 'ref', type: 'core/site_field', data: { field: 'phone', label: 'Phone' } },
  },
  {
    name: 'core__snippet--dated', from: 15, options: SNIPPETS,
    block: { id: 'ref', type: 'core/snippet', data: { snippet: 'lunch', tag: 'section', empty_text: 'Nothing today' } },
  },
  {
    // A page with an image and its own alt text: the alt text follows it from version 21.
    name: 'template__page_featured_image--page', from: 16,
    options: { context: { page: { title: 'Sample page', featured_image: '/media/sample.jpg', featured_image_alt: 'Sample alt text' } } },
    block: { id: 'ref', type: 'template/page_featured_image', data: { field: 'featured_image', width: 'narrow', aspect_ratio: '16:9', fit: 'cover' } },
  },
  // Render version 23: options from a real migration.
  {
    name: 'core__container--own-colour-article', from: 23,
    block: { id: 'ref', type: 'core/container', data: { layout: 'flow', tag: 'article', rhythm: 'article', background: 'blush', heading_before_px: 24, heading_after_px: 8 },
      children: [{ id: 'ref-text', type: 'core/prose', data: { html: '<p>Text</p>' } }, { id: 'ref-heading', type: 'core/heading', data: { text: 'Heading', level: 'h2' } }] },
  },
  {
    name: 'core__section--responsive-height', from: 23,
    block: { id: 'ref', type: 'core/section', data: { min_height: { mobile: 'auto', desktop: 'screen' } }, children: [{ id: 'ref-child', type: 'core/prose', data: { html: '<p>Child</p>' } }] },
  },
  {
    name: 'core__page_list--empty-centred', from: 23, options: { pageSource: () => [] },
    block: { id: 'ref', type: 'core/page_list', data: { content_type: 'events', empty_state: '<p>No events</p>', empty_state_align: 'center' } },
  },
  {
    name: 'core__share_buttons--brand', from: 23, options: { context: { page: { canonical_url: 'https://example.com/sample/' } } },
    block: { id: 'ref', type: 'core/share_buttons', data: { variant: 'brand', shape: 'rounded', display: 'icon_text' } },
  },
  {
    name: 'core__button--icon-before', from: 23,
    block: { id: 'ref', type: 'core/button', data: { label: 'Download', href: '/sample.pdf', icon: 'arrow-right', icon_position: 'before' } },
  },
  // Render version 26: cards in a grid (clickable-cards.ts).
  {
    name: 'core__grid--clickable-cards', from: 26,
    block: { id: 'ref', type: 'core/grid', data: { cols: 2 }, children: [
      sampleCard('one-link', '<p>Short description.</p><p><a href="/apps/directory/">About Directory</a></p>'),
      sampleCard('with-button', '<p><a href="/apps/forms/">About Forms</a></p>', {}, [{ id: 'with-button-html', type: 'core/html', data: { html: '<button type="button">Copy</button>' } }]),
    ] },
  },
  {
    name: 'core__grid--plain-cards', from: 26,
    block: { id: 'ref', type: 'core/grid', data: { cols: 3 }, children: [
      sampleCard('two-links', '<p><a href="/apps/directory/">Directory</a> or <a href="/apps/forms/">Forms</a></p>'),
      sampleCard('opt-out', '<p><a href="/apps/directory/">About Directory</a></p>', { clickable: 'off' }),
      sampleCard('no-link', '<p>No link</p>'),
    ] },
  },
  {
    name: 'core__timeline--progress-numbers', from: 26,
    block: { id: 'ref', type: 'core/timeline', data: { progress: 'scroll', markers: 'number', progress_color: 'accent', marker_text_color: 'text',
      items: [{ title: 'Brief', text: '<p>What we make</p>', color: 'primary' }, { title: 'Draft' }, { title: 'Publish' }] } },
  },
  {
    name: 'core__section--text-colour-stats', from: 26,
    block: { id: 'ref', type: 'core/section', data: { text_color: '#ffffff', background: '#111111' }, children: [
      { id: 'ref-stats', type: 'core/stats', data: { items: [{ value: '4 GB', label: 'Largest upload' }, { value: '20', label: 'Clips joined' }], count_up: false } }] },
  },
  {
    name: 'core__scroll_film--headline-dark', from: 26,
    block: { id: 'ref', type: 'core/scroll_film', data: { video: '/media/film.mp4', poster: '/media/still.jpg', caption_look: 'headline', caption_tone: 'dark',
      captions: [{ text: '<p>Write once</p>' }, { text: '<p>Publish everywhere</p>', start: 50, position: 'center', align: 'center' }] } },
  },
  // Render version 27: a background video has a pause button only when its block turns one on.
  // `now` records the script, which carries the pause button's runtime.
  {
    name: 'core__section--background-video', from: 26, options: { now: new Date('2026-11-09T10:30:00Z') },
    block: { id: 'ref', type: 'core/section', data: { background_image: '/media/still.jpg', background_video: '/media/loop.mp4' }, children: [{ id: 'ref-child', type: 'core/prose', data: { html: '<p>Child</p>' } }] },
  },
  {
    name: 'core__hero--video', from: 26, options: { now: new Date('2026-11-09T10:30:00Z') },
    block: { id: 'ref', type: 'core/hero', data: { heading: 'Sample hero', image: '/media/still.jpg', video_url: '/media/loop.mp4' } },
  },
  // Render version 27: sound controls beside the pause button, and on a hero without one.
  {
    name: 'core__section--background-video-sound', from: 27, options: { now: new Date('2026-11-09T10:30:00Z') },
    block: { id: 'ref', type: 'core/section', data: { background_video: '/media/loop.mp4', background_video_pause: true, background_video_sound: true, background_video_start_muted: false }, children: [{ id: 'ref-child', type: 'core/prose', data: { html: '<p>Child</p>' } }] },
  },
  {
    name: 'core__hero--video-sound', from: 27, options: { now: new Date('2026-11-09T10:30:00Z') },
    block: { id: 'ref', type: 'core/hero', data: { heading: 'Sample hero', image: '/media/still.jpg', video_url: '/media/loop.mp4', background_video_sound: true } },
  },
  {
    name: 'core__show_if--site-field', from: 15, options: SITE_FIELDS,
    block: { id: 'ref', type: 'core/show_if', data: { condition: 'site.fields.show_booking' }, children: [{ id: 'ref-child', type: 'core/prose', data: { html: '<p>Book a time</p>' } }] },
  },
  // Render version 31: a list's pictures cropped to one shape (image-shape.ts).
  {
    name: 'core__gallery--square', from: 31,
    block: { id: 'ref', type: 'core/gallery', data: { image_shape: 'square', items: [{ src: '/media/portrait.jpg', alt: 'Portrait' }, { src: '/media/landscape.jpg', alt: 'Landscape' }] } },
  },
  {
    name: 'core__page_list--wide-covers', from: 31,
    options: { pageSource: () => [{ id: 'one', title: 'One', url: '/news/one/', image: '/media/portrait.jpg' }, { id: 'two', title: 'Two', url: '/news/two/', image: '/media/landscape.jpg' }] },
    block: { id: 'ref', type: 'core/page_list', data: { content_type: 'news', image_shape: 'wide' } },
  },
  // Render version 39: plain cards with images have a line between them on a phone, unless the list says none.
  {
    name: 'core__page_list--no-mobile-dividers', from: 39,
    options: { pageSource: () => [{ id: 'one', title: 'One', url: '/news/one/', image: '/media/portrait.jpg' }, { id: 'two', title: 'Two', url: '/news/two/', image: '/media/landscape.jpg' }] },
    block: { id: 'ref', type: 'core/page_list', data: { content_type: 'news', mobile_dividers: 'none' } },
  },
  // Render version 31: a Block menu without a chosen width folds by its number of links.
  {
    name: 'core__navigation_menu--six-links', from: 31,
    block: { id: 'ref', type: 'core/navigation_menu', data: {}, slots: [[{ id: 'ref-links', type: 'core/navigation_links', data: { direction: 'row',
      links: ['Home', 'Work', 'Team', 'News', 'Jobs', 'Contact'].map(label => ({ label, href: `/${label.toLowerCase()}/` })) } }], []] },
  },
  // Render version 34: a plain post card whose title links has no hover box unless it sets its own hover colours.
  {
    name: 'core__post_card--linked-plain', from: 34,
    block: { id: 'ref', type: 'core/post_card', data: { title: 'Sample news', excerpt: 'Short summary.', image: '/media/landscape.jpg', href: '/news/sample/' } },
  },
  {
    name: 'core__post_card--linked-hover-colours', from: 34,
    block: { id: 'ref', type: 'core/post_card', data: { title: 'Sample news', href: '/news/sample/', hover_background: '#f5f5f5', hover_border_color: '#111111' } },
  },
  {
    name: 'core__post_card--border-hover', from: 36,
    block: { id: 'ref', type: 'core/post_card', data: { title: 'Sample news', href: '/news/sample/', appearance: 'card', hover_effect: 'border' } },
  },
  {
    name: 'template__site_logo--image', from: 36,
    block: { id: 'ref', type: 'template/site_logo', data: { image: '/media/logo.png', height: 'lg' } },
  },
  // Render version 37: heroes and calls to action are light or dark surfaces for their buttons.
  {
    name: 'core__hero--surface-dark-background', from: 37,
    block: { id: 'ref', type: 'core/hero', data: { heading: 'Sample hero', primary_label: 'Start', primary_url: '/start/', background: '#0b1f3a' } },
  },
  {
    name: 'core__hero--surface-dark-overlay', from: 37,
    block: { id: 'ref', type: 'core/hero', data: { heading: 'Sample hero', primary_label: 'Start', primary_url: '/start/', layout: 'full-image', image: '/media/still.jpg', overlay_color: '#000000', overlay_opacity: 70 } },
  },
  {
    name: 'core__hero--surface-light-override', from: 37,
    block: { id: 'ref', type: 'core/hero', data: { heading: 'Sample hero', primary_label: 'Start', primary_url: '/start/', background: '#0b1f3a', surface_tone: 'light' } },
  },
  {
    name: 'core__cta--surface-light', from: 37,
    block: { id: 'ref', type: 'core/cta', data: { heading: 'Sample call', primary_label: 'Start', primary_url: '/start/', background: '#f8fafc', text_color: '#0f172a' } },
  },
  {
    name: 'core__cta--surface-dark-overlay', from: 37, options: { now: new Date('2026-11-09T10:30:00Z') },
    block: { id: 'ref', type: 'core/cta', data: { heading: 'Sample call', primary_label: 'Start', primary_url: '/start/', background: '#f8fafc', background_video: '/media/loop.mp4', background_overlay: 70 } },
  },
  {
    name: 'core__cta--surface-dark-override', from: 37,
    block: { id: 'ref', type: 'core/cta', data: { heading: 'Sample call', primary_label: 'Start', primary_url: '/start/', image_position: 'background', background_image: '/media/still.jpg', surface_tone: 'dark' } },
  },
];

function render(type: BlockType, renderVersion: number, sample?: Block, options: Partial<RenderBlocksOptions> = {}): string {
  const block = sample ?? sampleBlock(type);
  let html: string;
  try {
    html = renderBlocks([block], { ...options, registry, renderVersion });
  } catch (error) {
    html = `<!-- render error: ${(error as Error).message} -->`;
  }
  const assets = collectBlockAssets([block], registry, { renderVersion });
  // Script is recorded only for the samples that pass options (added in version 15).
  return `${html}\n\n/* css */\n${assets.css}\n${(options.menuSource || options.now) && assets.js ? `\n/* js */\n${assets.js}\n` : ''}`;
}

const coreTypes = [...registry.values()].sort((a, b) => a.id.localeCompare(b.id));

/**
 * A palette where WCAG 2 and APCA pick different text colours for the
 * derived on_* tokens (dark text by WCAG 2, white by APCA).
 */
const SATURATED_COLORS = { ...defaultSiteSettings.colors, primary: '#3b82f6', secondary: '#00a19c', accent: '#e11d48' };

/** Site style and theme colour CSS (the derived on_* text colours, theme tokens). */
function themeColorCss(version: number): string {
  const breakpoints = resolveBreakpointWidths(undefined);
  return [
    ['siteStylesCss (standard styles, default palette)', siteStylesCss(version < 10 ? LEGACY_STANDARD_STYLES : version < 14 ? standardStylesBefore037(newSiteStyles()) : version < 28 ? standardStylesBefore0392(newSiteStyles()) : newSiteStyles(), { breakpoints, colors: defaultSiteSettings.colors, renderVersion: version })],
    ['siteStylesCss (no styles, saturated palette)', siteStylesCss([], { breakpoints, colors: SATURATED_COLORS, renderVersion: version })],
    ['siteStylesCss (standard styles, saturated palette)', siteStylesCss(version < 10 ? LEGACY_STANDARD_STYLES : version < 14 ? standardStylesBefore037(newSiteStyles()) : version < 28 ? standardStylesBefore0392(newSiteStyles()) : newSiteStyles(), { breakpoints, colors: SATURATED_COLORS, renderVersion: version })],
  ].map(([name, value]) => `/* ${name} */\n${value}`).join('\n\n') + '\n';
}

for (const { version } of RENDER_VERSIONS) {
  describe(`render version ${version}`, () => {
    it('keeps the shared platform CSS', async () => {
      const css = [
        ['BLOCKS_RUNTIME_CSS', BLOCKS_RUNTIME_CSS],
        ['CONTENT_WELL_CSS', contentWellCss(version)],
        ['FORM_SHELL_CSS', formShellCss(version)],
        ['WEBFONT_FALLBACK_CSS', WEBFONT_FALLBACK_CSS],
        // Head CSS that depends on the render version (font smoothing from v6).
        ['siteThemeCss (default settings)', siteThemeCss({ ...defaultSiteSettings, render_version: version })],
        ['site-template reset.css', templateCss('reset.css')],
        ['site-template global.css', templateCss('global.css')],
      ].map(([name, value]) => `/* ${name} */\n${value}`).join('\n\n');
      await expect(css).toMatchFileSnapshot(`./__render-reference__/v${version}/platform.css`);
    });

    it('keeps the site style and theme colour CSS', async () => {
      await expect(themeColorCss(version)).toMatchFileSnapshot(`./__render-reference__/v${version}/site-styles.css`);
    });

    for (const type of coreTypes) {
      it(`keeps ${type.id}`, async () => {
        await expect(render(type, version)).toMatchFileSnapshot(
          `./__render-reference__/v${version}/${type.id.replace('/', '__')}.html`,
        );
      });
    }

    for (const { name, block, options } of EXTRA_SAMPLES.filter(sample => version >= (sample.from ?? 1))) {
      it(`keeps ${name}`, async () => {
        await expect(render(registry.get(block.type)!, version, block, options)).toMatchFileSnapshot(
          `./__render-reference__/v${version}/${name}.html`,
        );
      });
    }
  });
}
