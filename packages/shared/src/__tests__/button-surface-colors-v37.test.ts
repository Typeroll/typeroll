// Render version 37: a button style has colours for light and for dark
// surfaces. Sections and containers say which they are (measured from their
// background colour, or set with surface_tone), and the style's dark set, its
// own or derived, applies inside a dark one.
import { describe, expect, it } from 'vitest';
import {
  BUTTON_HOVER_CHANGE,
  BUTTON_SURFACE_COLORS_RENDER_VERSION,
  BUTTON_SURFACE_CONTRAST,
  RENDER_VERSIONS,
  STANDARD_STYLES,
  blockSurfaceTone,
  buildCoreBlockRegistry,
  buttonSurfaceColors,
  buttonSurfaceWarnings,
  collectBlockAssets,
  contrastRatio,
  defaultSiteSettings,
  hasDarkSurface,
  onColor,
  renderBlocks,
  resolveBreakpointWidths,
  resolveStyleColor,
  siteStylesCss,
  surfaceToneOf,
  surfaceToneOfBlock,
  validateSiteStyle,
  type Block,
  type SiteColors,
  type SiteStyle,
} from '../index.js';

const V37 = BUTTON_SURFACE_COLORS_RENDER_VERSION;
const V36 = V37 - 1;
const registry = buildCoreBlockRegistry();
const breakpoints = resolveBreakpointWidths(undefined);
const colors = defaultSiteSettings.colors as SiteColors;
const button = STANDARD_STYLES.find(style => style.role === 'button')!;
const secondary = STANDARD_STYLES.find(style => style.role === 'button_secondary')!;

const PALETTES: SiteColors[] = [
  colors,
  { ...colors, primary: '#00a19c' },
  { ...colors, primary: '#fde047', background: '#fffbeb' },
  { ...colors, primary: '#0b1f3a', secondary: '#7c3aed' },
  { ...colors, primary: '#e11d48', background: '#f5f5f4' },
];
const DARK_SURFACES = ['#000000', '#0b1f3a', '#1e293b', '#14532d', '#7c2d12', '#4c1d95', '#334155'];
const hex = (value: string, palette: SiteColors) => resolveStyleColor(value, palette, V37)!;
const ratio = (a: string, b: string, palette: SiteColors) => contrastRatio(hex(a, palette), hex(b, palette)) ?? 0;

describe('surface detection reuses the on-colour measure', () => {
  it('is dark where white text is the automatic choice and reaches 4.5:1', () => {
    for (const surface of DARK_SURFACES) {
      expect(onColor(surface, V37)).toBe('#ffffff');
      expect(surfaceToneOf(surface, colors, V37), surface).toBe('dark');
    }
    for (const surface of ['#ffffff', '#f8fafc', '#fde047']) expect(surfaceToneOf(surface, colors, V37), surface).toBe('light');
  });

  it('counts a mid-tone where white wins by APCA but stays under 4.5:1 as light, so derived colours always read', () => {
    expect(onColor('#00a19c', V37)).toBe('#ffffff');
    expect(contrastRatio('#ffffff', '#00a19c')).toBeLessThan(4.5);
    expect(surfaceToneOf('#00a19c', colors, V37)).toBe('light');
  });

  it('resolves palette tokens and leaves unknown colours unmeasured', () => {
    expect(surfaceToneOf('secondary', colors, V37)).toBe('dark');
    expect(surfaceToneOf('background', colors, V37)).toBe('light');
    expect(surfaceToneOf('var(--brand)', colors, V37)).toBeNull();
    expect(surfaceToneOf('rgb(0 0 0 / 50%)', colors, V37)).toBeNull();
  });

  it('lets surface_tone override the measurement and reads both gradient colours', () => {
    expect(blockSurfaceTone({ background: 'secondary' }, colors, V37)).toBe('dark');
    expect(blockSurfaceTone({ background: 'secondary', surface_tone: 'light' }, colors, V37)).toBe('light');
    expect(blockSurfaceTone({ surface_tone: 'dark' }, colors, V37)).toBe('dark');
    expect(blockSurfaceTone({ surface_tone: 'auto' }, colors, V37)).toBeNull();
    expect(blockSurfaceTone({ background: '{{props.bg}}' }, colors, V37)).toBeNull();
    expect(blockSurfaceTone({ background_gradient: { from: '#0b1f3a', to: '#1e293b' } }, colors, V37)).toBe('dark');
    expect(blockSurfaceTone({ background_gradient: { from: '#0b1f3a', to: '#ffffff' } }, colors, V37)).toBeNull();
  });
});

describe('derived dark-surface colours', () => {
  it('reach 4.5:1 on their own background, and the hover background differs visibly', () => {
    for (const palette of PALETTES) {
      for (const style of [button, secondary]) {
        const set = buttonSurfaceColors(style, palette, V37)!;
        expect(set.explicit).toEqual([]);
        expect(set.hover_background).not.toBe('transparent');
        expect(ratio(set.hover_color, set.hover_background, palette), `${style.id} hover on ${JSON.stringify(palette)}`).toBeGreaterThanOrEqual(BUTTON_SURFACE_CONTRAST);
        if (set.background === 'transparent') {
          // An outline button's text sits on the dark surface itself.
          for (const surface of DARK_SURFACES) expect(ratio(set.color, surface, palette)).toBeGreaterThanOrEqual(BUTTON_SURFACE_CONTRAST);
        } else {
          expect(ratio(set.color, set.background, palette), `${style.id} on ${JSON.stringify(palette)}`).toBeGreaterThanOrEqual(BUTTON_SURFACE_CONTRAST);
          expect(ratio(set.background, set.hover_background, palette)).toBeGreaterThanOrEqual(BUTTON_HOVER_CHANGE);
        }
      }
    }
  });

  it('turn a solid button light with its own colour as text, and give an outline button white text', () => {
    expect(buttonSurfaceColors(button, colors, V37)).toMatchObject({ background: 'background', color: 'primary' });
    expect(buttonSurfaceColors(secondary, colors, V37)).toMatchObject({ background: 'transparent', color: '#ffffff', hover_background: 'background', hover_color: 'primary' });
  });

  it('fill in only what the author left out, readable on the author\'s colours', () => {
    const own = { ...button, on_dark: { background: '#fbbf24' } };
    const set = buttonSurfaceColors(own, colors, V37)!;
    expect(set.background).toBe('#fbbf24');
    expect(set.explicit).toEqual(['background']);
    expect(ratio(set.color, set.background, colors)).toBeGreaterThanOrEqual(BUTTON_SURFACE_CONTRAST);
    expect(ratio(set.background, set.hover_background, colors)).toBeGreaterThanOrEqual(BUTTON_HOVER_CHANGE);
    expect(ratio(set.hover_color, set.hover_background, colors)).toBeGreaterThanOrEqual(BUTTON_SURFACE_CONTRAST);
  });

  it('are absent for styles that are not for buttons or set no colours', () => {
    expect(buttonSurfaceColors(STANDARD_STYLES.find(style => style.role === 'lead')!, colors, V37)).toBeNull();
    expect(buttonSurfaceColors({ id: 'pad', name: 'Pad', targets: ['button'], base: { padding: '1rem' } }, colors, V37)).toBeNull();
  });
});

describe('validation and warnings', () => {
  const style = (on_dark: unknown, targets = ['button']) => validateSiteStyle({ id: 'cta', name: 'CTA', targets, base: { background: 'primary', color: 'on_primary' }, on_dark });

  it('keeps a valid set and checks each colour like the other colours', () => {
    expect(style({ background: '#ffffff', color: 'primary', hover_background: 'surface', hover_color: 'text' }).style?.on_dark)
      .toEqual({ background: '#ffffff', color: 'primary', hover_background: 'surface', hover_color: 'text' });
    expect(style({ color: 'url(x)' }).errors).toEqual([expect.stringContaining('on_dark.color must be a colour token')]);
    expect(style({ hover_color: 'javascript:1' }).errors).toEqual([expect.stringContaining('on_dark.hover_color must be')]);
    expect(style({ border: '#fff' }).errors).toEqual([expect.stringContaining('on_dark.border is not a colour of the set')]);
    expect(style('#fff').errors).toEqual(['on_dark must be an object with background, color, hover_background and hover_color']);
    expect(style({}).style?.on_dark).toBeUndefined();
  });

  it('applies to button styles only', () => {
    expect(style({ color: '#fff' }, ['text']).errors).toEqual(['on_dark applies to button styles only: add button to targets']);
    expect(validateSiteStyle({ ...button, on_dark: { color: '#fff' } }).errors).toEqual([]);
  });

  it('warns only for a pair the author chose below 4.5:1, text and hover', () => {
    const own = (on_dark: SiteStyle['on_dark']): SiteStyle => ({ ...button, on_dark });
    expect(buttonSurfaceWarnings(button, colors, V37)).toEqual([]);
    expect(buttonSurfaceWarnings(own({ background: '#ffffff', color: 'primary' }), colors, V37)).toEqual([]);
    expect(buttonSurfaceWarnings(own({ background: '#ffffff', color: '#d1d5db' }), colors, V37))
      .toEqual([expect.stringMatching(/^Button \(on dark surfaces, text\): on_dark\.color #d1d5db on on_dark\.background #ffffff is WCAG 2 1\.\d\d:1, below 4\.5:1/)]);
    expect(buttonSurfaceWarnings(own({ hover_background: '#9ca3af', hover_color: '#ffffff' }), colors, V37))
      .toEqual([expect.stringContaining('(on dark surfaces, hover): on_dark.hover_color #ffffff on on_dark.hover_background #9ca3af')]);
    // A transparent background sits on the section itself and is not measured.
    expect(buttonSurfaceWarnings(own({ background: 'transparent', color: '#ffffff' }), colors, V37)).toEqual([]);
    expect(buttonSurfaceWarnings(own({ color: 'primary' }), colors, V36)).toEqual([expect.stringContaining('on_dark colours render from render version 37')]);
  });
});

describe('style CSS', () => {
  const css = (styles: SiteStyle[], renderVersion: number) => siteStylesCss(styles, { breakpoints, colors, renderVersion });

  it('is unchanged on render version 36, with or without on_dark', () => {
    const own = { ...button, on_dark: { background: '#ffffff', color: '#111111' } };
    expect(css([own, secondary], V36)).toBe(css([button, secondary], V36));
    expect(css([button], V36)).not.toContain('data-surface');
  });

  it('writes each button style\'s dark rules once, after its own rules and before its advanced CSS', () => {
    const own = { ...button, on_dark: { background: '#ffffff', color: 'secondary', hover_background: 'surface', hover_color: 'text' }, css: 'letter-spacing:.01em' };
    const out = css([own, secondary, STANDARD_STYLES.find(style => style.role === 'lead')!], V37);
    expect(out).toContain(':where([data-surface="dark"]) .s-button:not(#\\#){background-color:#ffffff;color:var(--color-secondary)}');
    expect(out).toContain(':where([data-surface="dark"]) .s-button:not(#\\#):hover{background-color:var(--color-surface);color:var(--color-text)}');
    expect(out).toContain(':where([data-surface="dark"] [data-surface="light"]) .s-button:not(#\\#){background-color:var(--color-primary);color:var(--color-on-primary)}');
    expect(out.indexOf('.s-button:not(#\\#){font-weight')).toBeLessThan(out.indexOf(':where([data-surface="dark"]) .s-button'));
    expect(out.indexOf(':where([data-surface="dark"]) .s-button')).toBeLessThan(out.indexOf('.s-button:not(#\\#){letter-spacing'));
    // The outline button's border follows its text on a dark surface.
    expect(out).toContain(':where([data-surface="dark"]) .s-button-secondary:not(#\\#){background-color:transparent;color:#ffffff;border-color:#ffffff}');
    expect(out).not.toContain('.s-lead:not(#\\#):hover');
    expect(out.match(/:where\(\[data-surface="dark"\]\) \.s-button:not/g)).toHaveLength(2);
  });

  it('nests three levels: a dark surface inside a light one inside a dark one uses the dark colours again', () => {
    const out = css([button, secondary], V37);
    const rules = out.split('\n');
    const at = (selector: string) => rules.findIndex(rule => rule.startsWith(selector));
    const dark = ':where([data-surface="dark"]) .s-button:not(#\\#){';
    const light = ':where([data-surface="dark"] [data-surface="light"]) .s-button:not(#\\#){';
    const third = ':where([data-surface="dark"] [data-surface="light"] [data-surface="dark"]) .s-button:not(#\\#){';
    const declarations = (selector: string) => rules[at(selector)]!.slice(selector.length);
    expect(at(dark)).toBeGreaterThanOrEqual(0);
    // Same specificity, so the innermost surface wins by coming later.
    expect(at(dark)).toBeLessThan(at(light));
    expect(at(light)).toBeLessThan(at(third));
    expect(declarations(third)).toBe(declarations(dark));
    expect(declarations(`${third.slice(0, -1)}:hover{`)).toBe(declarations(`${dark.slice(0, -1)}:hover{`));
    // The outline button's border follows its text on the third level too.
    expect(out).toContain(':where([data-surface="dark"] [data-surface="light"] [data-surface="dark"]) .s-button-secondary:not(#\\#){background-color:transparent;color:#ffffff;border-color:#ffffff}');
    expect(css([button], V36)).not.toContain('data-surface');
  });

  it('stays small: under 2 KB for the standard button styles, three levels included', () => {
    const extra = css(STANDARD_STYLES as SiteStyle[], V37).split('\n').filter(rule => rule.includes('data-surface')).join('\n').length;
    expect(extra).toBeGreaterThan(0);
    expect(extra).toBeLessThan(2000);
  });
});

describe('sections and containers', () => {
  const section = (data: Record<string, unknown>, children: Block[] = []): Block => ({ id: 's', type: 'core/section', data, children });
  const container = (data: Record<string, unknown>, children: Block[] = []): Block => ({ id: 'c', type: 'core/container', data, children });
  const render = (blocks: Block[], renderVersion: number) => renderBlocks(blocks, { registry, renderVersion, context: { site: { colors } } });

  it('carry data-surface from render version 37: measured, set, or none without a background', () => {
    expect(render([section({ background: 'secondary' })], V37)).toMatch(/<section data-block="section"[^>]* data-surface="dark"/);
    expect(render([section({ background: 'surface' })], V37)).toMatch(/<section data-block="section"[^>]* data-surface="light"/);
    expect(render([section({})], V37)).not.toContain('data-surface');
    expect(render([container({ surface_tone: 'dark' })], V37)).toMatch(/data-block="container"[^>]* data-surface="dark"/);
    expect(render([container({ background: 'secondary', surface_tone: 'light' })], V37)).toMatch(/data-block="container"[^>]* data-surface="light"/);
  });

  it('render byte for byte as before on render version 36', () => {
    for (const data of [{ background: 'secondary' }, { background: 'secondary', surface_tone: 'dark' }, { surface_tone: 'light' }]) {
      expect(render([section(data)], V36)).toBe(render([section({ background: data.background })], V36));
      expect(render([container(data)], V36)).toBe(render([container({ background: data.background })], V36));
    }
    expect(render([section({ background: 'secondary', surface_tone: 'dark' })], V36)).not.toContain('data-surface');
  });

  it('nest: a light card inside a dark band marks itself light', () => {
    const html = render([section({ background: '#0b1f3a' }, [container({ background: '#ffffff' }, [{ id: 'b', type: 'core/button', data: { text: 'Go', url: '/go/' } }])])], V37);
    expect(html.indexOf('data-surface="dark"')).toBeLessThan(html.indexOf('data-surface="light"'));
  });
});

describe('block buttons that take the button styles by default', () => {
  const page = (blocks: Block[], renderVersion: number) => collectBlockAssets(blocks, registry, { renderVersion, siteStyles: { styles: STANDARD_STYLES, breakpoints, colors } }).css;
  const buttonBlock: Block = { id: 'b', type: 'core/button', data: { text: 'Go', url: '/go/' } };

  it('get dark-surface rules only on a page with a dark surface', () => {
    const plain = page([{ id: 's', type: 'core/section', data: { background: 'surface' }, children: [buttonBlock] }], V37);
    expect(plain).not.toContain('data-surface');
    const dark = page([{ id: 's', type: 'core/section', data: { background: 'secondary' }, children: [buttonBlock] }], V37);
    expect(dark).toContain(':where([data-surface="dark"]) :where([data-block="button"][data-variant="primary"]');
    expect(page([{ id: 's', type: 'core/container', data: { surface_tone: 'dark' }, children: [buttonBlock] }], V37)).toContain('[data-surface="dark"]');
    expect(page([{ id: 's', type: 'core/section', data: { background: 'secondary' }, children: [buttonBlock] }], V36)).not.toContain('data-surface');
  });

  it('finds dark surfaces in children and slots', () => {
    const nested: Block[] = [{ id: 'cols', type: 'core/columns', data: {}, slots: [[], [{ id: 'c', type: 'core/container', data: { background: '#000000' } }]] }];
    expect(hasDarkSurface(nested, colors, V37)).toBe(true);
    expect(hasDarkSurface([{ id: 'c', type: 'core/container', data: { background: '#ffffff' } }], colors, V37)).toBe(false);
  });
});

describe('heroes and calls to action', () => {
  const hero = (data: Record<string, unknown>): Block => ({ id: 'h', type: 'core/hero', data: { heading: 'Hi', primary_label: 'Go', primary_url: '/go/', ...data } });
  const cta = (data: Record<string, unknown>): Block => ({ id: 'c', type: 'core/cta', data: { heading: 'Hi', primary_label: 'Go', primary_url: '/go/', ...data } });
  const render = (blocks: Block[], renderVersion: number, motion?: string) => renderBlocks(blocks, { registry, renderVersion, context: { site: { colors, ...(motion ? { motion } : {}) } } });
  const tone = (block: Block, motion?: string) => surfaceToneOfBlock(block.type, block.data ?? {}, colors, V37, motion);
  const image = { layout: 'full-image', image: '/media/still.jpg' };

  it('measure a hero\'s background colour, under its overlay', () => {
    expect(tone(hero({ background: 'secondary' }))).toBe('dark');
    expect(tone(hero({ background: '#ffffff' }))).toBe('light');
    expect(tone(hero({}))).toBeNull();
    // A black overlay at 70% makes a light background dark; the default half-black one at 60% does not.
    expect(tone(hero({ background: '#ffffff', overlay_color: '#000000', overlay_opacity: 70 }))).toBe('dark');
    expect(tone(hero({ background: '#ffffff', overlay_opacity: 60 }))).toBe('light');
  });

  it('count a hero image or video as dark only under an even overlay dark enough over white', () => {
    expect(tone(hero({ ...image, background: 'secondary' }))).toBeNull();
    expect(tone(hero({ ...image, overlay_opacity: 100 }))).toBeNull();
    expect(tone(hero({ ...image, overlay_color: '#000000', overlay_opacity: 70 }))).toBe('dark');
    expect(tone(hero({ ...image, overlay_color: 'rgb(11 31 58 / 90%)', overlay_opacity: 80 }))).toBe('dark');
    expect(tone(hero({ ...image, overlay_color: '#000000', overlay_opacity: 40 }))).toBeNull();
    expect(tone(hero({ ...image, overlay_color: '#000000', overlay_opacity: 90, overlay_style: 'gradient' }))).toBeNull();
    expect(tone(hero({ ...image, layout: { base: 'centered', md: 'full-image' }, background: 'secondary' }))).toBeNull();
    // The image beside the text is not behind it: the background colour is measured.
    expect(tone(hero({ ...image, layout: 'split-left', background: 'secondary' }))).toBe('dark');
    const video = { video_url: '/media/loop.mp4', background: '#ffffff', overlay_color: '#000000', overlay_opacity: 80 };
    expect(tone(hero(video))).toBe('dark');
    expect(tone(hero({ ...video, overlay_opacity: 30 }))).toBeNull();
    // A site with reduced motion shows no video: the background colour is measured under the overlay.
    expect(tone(hero({ ...video, overlay_opacity: 30 }), 'reduced')).toBe('light');
    expect(tone(hero({ ...image, overlay_color: '#000000', overlay_opacity: 70, text_panel: 'light_glass' }))).toBeNull();
  });

  it('measure a call to action\'s background colour, the primary colour without one', () => {
    expect(tone(cta({}))).toBe('dark');
    expect(tone(cta({ background: 'surface' }))).toBe('light');
    expect(tone(cta({ background: '#0b1f3a' }))).toBe('dark');
    expect(tone(cta({ image_position: 'background', background_image: '/media/still.jpg', background: '#0b1f3a' }))).toBeNull();
    expect(tone(cta({ image_position: 'left', background_image: '/media/still.jpg', background: '#0b1f3a' }))).toBe('dark');
  });

  it('count a call to action\'s background video as dark only under a dark, even darkening', () => {
    const video = { background_video: '/media/loop.mp4', background: 'surface' };
    expect(tone(cta({ ...video, background_overlay: 70 }))).toBe('dark');
    expect(tone(cta(video))).toBeNull();
    expect(tone(cta({ ...video, background_overlay: 70, overlay_style: 'spot' }))).toBeNull();
    expect(tone(cta({ ...video, background_overlay: 70 }), 'reduced')).toBe('light');
  });

  it('let surface_tone win over the measurement', () => {
    expect(tone(hero({ background: 'secondary', surface_tone: 'light' }))).toBe('light');
    expect(tone(hero({ ...image, surface_tone: 'dark' }))).toBe('dark');
    expect(tone(cta({ surface_tone: 'light' }))).toBe('light');
    expect(tone(cta({ background: 'surface', surface_tone: 'dark' }))).toBe('dark');
  });

  it('carry data-surface from render version 37 and render as before on 36', () => {
    expect(render([hero({ background: 'secondary' })], V37)).toMatch(/<section data-block="hero"[^>]* data-surface="dark"/);
    expect(render([hero({ ...image, overlay_color: '#000000', overlay_opacity: 70 })], V37)).toMatch(/<section data-block="hero"[^>]* data-surface="dark"/);
    expect(render([hero({ background: '#ffffff' })], V37)).toMatch(/<section data-block="hero"[^>]* data-surface="light"/);
    expect(render([hero({ ...image })], V37)).not.toContain('data-surface');
    expect(render([cta({})], V37)).toMatch(/<section data-block="cta"[^>]* data-surface="dark"/);
    expect(render([cta({ surface_tone: 'light' })], V37)).toMatch(/<section data-block="cta"[^>]* data-surface="light"/);
    for (const data of [{ background: 'secondary' }, { background: 'secondary', surface_tone: 'light' }]) {
      expect(render([hero(data)], V36)).toBe(render([hero({ background: data.background })], V36));
      expect(render([cta(data)], V36)).toBe(render([cta({ background: data.background })], V36));
    }
    expect(render([cta({})], V36)).not.toContain('data-surface');
  });

  it('give their default-role buttons dark-surface rules on the page', () => {
    const page = (blocks: Block[], renderVersion: number) => collectBlockAssets(blocks, registry, { renderVersion, siteStyles: { styles: STANDARD_STYLES, breakpoints, colors } }).css;
    expect(page([hero({ background: 'secondary' })], V37)).toContain(':where([data-surface="dark"]) :where([data-block="hero"]');
    expect(page([hero({ background: '#ffffff' })], V37)).not.toContain('data-surface');
    expect(page([hero({ background: 'secondary' })], V36)).not.toContain('data-surface');
    expect(hasDarkSurface([cta({ background: '#0b1f3a' })], colors, V37)).toBe(true);
  });
});

it('is listed in the render version 37 changes', () => {
  const v37 = RENDER_VERSIONS.find(entry => entry.version === V37)!;
  expect(v37.changes.some(change => change.includes('on_dark') && change.includes('surface_tone'))).toBe(true);
});
