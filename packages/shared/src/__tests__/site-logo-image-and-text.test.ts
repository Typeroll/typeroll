// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import {
  SITE_LOGO_IMAGE_AND_TEXT_RENDER_VERSION,
  buildCoreBlockRegistry,
  buildMediaLookup,
  collectBlockAssets,
  renderBlocks,
  siteLogoBlockWarnings,
  siteLogoTreeWarnings,
  transformBodyForSeo,
  type Block,
} from '../index.js';

const registry = buildCoreBlockRegistry();
const V36 = SITE_LOGO_IMAGE_AND_TEXT_RENDER_VERSION - 1;
const V37 = SITE_LOGO_IMAGE_AND_TEXT_RENDER_VERSION;
const site = { name: 'Northfield FC', logo: '/media/crest.svg' };
const logo = (data: Record<string, unknown>, id = 'logo'): Block => ({ id, type: 'template/site_logo', data });
const html = (block: Block, renderVersion: number, context: Record<string, unknown> = { site }) =>
  renderBlocks([block], { registry, renderVersion, context } as never);
const css = (block: Block, renderVersion: number, breakpoints?: Record<string, number>) =>
  collectBlockAssets([block], registry, { renderVersion, ...(breakpoints ? { siteStyles: { styles: [], breakpoints: breakpoints as never } } : {}) }).css;
const lockup = (data: Record<string, unknown> = {}) => logo({ mode: 'image_and_text', ...data });

/** The link's accessible name as a screen reader computes it here: its text, with each image's alt text. */
function linkName(markup: string): { name: string; links: number } {
  const root = document.createElement('div');
  root.innerHTML = markup;
  const links = root.querySelectorAll('a');
  const parts: string[] = [];
  const walk = (node: Node) => {
    if (node.nodeType === 3) parts.push(node.textContent ?? '');
    else if (node.nodeType === 1) {
      const element = node as Element;
      if (element.getAttribute('aria-hidden') === 'true') return;
      if (element.tagName === 'IMG') parts.push(element.getAttribute('alt') ?? '');
      else element.childNodes.forEach(walk);
    }
  };
  if (links[0]) links[0].childNodes.forEach(walk);
  return { name: parts.join(' ').replace(/\s+/g, ' ').trim(), links: links.length };
}

describe('Site logo image and text mode (render version 37)', () => {
  it('puts the image and the text in one home link, with empty alt text on the image', () => {
    const out = html(lockup(), V37);
    expect(out).toContain('<img src="/media/crest.svg" alt=""');
    expect(out).toContain('<span class="block-site-logo-text">Northfield FC</span>');
    expect(out).toMatch(/^<a data-block="site-logo"[^>]*href="\/"[^>]*data-mode="image_and_text" data-text-position="end"/);
    expect(linkName(out)).toEqual({ name: 'Northfield FC', links: 1 });
    expect(out.match(/Northfield FC/g)).toHaveLength(1);
  });

  it('uses its own text and image when set', () => {
    const out = html(lockup({ text: 'GIF', image: '/media/crest-white.svg' }), V37);
    expect(out).toContain('<img src="/media/crest-white.svg" alt=""');
    expect(linkName(out).name).toBe('GIF');
  });

  it('keeps the empty alt text through the SEO transform, also when the media library has alt text', () => {
    const lookup = buildMediaLookup([{ id: 'crest', cdn_url: '/media/crest.svg', width: 400, height: 400, alt: 'Club crest' }] as never);
    const out = transformBodyForSeo(html(lockup(), V37), lookup, { leadingImage: false, chrome: 'header' });
    // The transform writes an empty attribute without a value (`alt`), which HTML reads as alt="".
    expect(out).toMatch(/<img [^>]*\balt(?:="")?[\s/>]/);
    expect(document.createRange().createContextualFragment(out).querySelector('img')!.getAttribute('alt')).toBe('');
    expect(out).not.toContain('Club crest');
    expect(linkName(out).name).toBe('Northfield FC');
  });

  it('shows the text alone, without placement attributes, when there is no image', () => {
    const out = html(lockup({ text_hidden_below: 'tablet', text_position: 'below' }), V37, { site: { name: 'Northfield FC' } });
    expect(out).not.toContain('<img');
    expect(out).toContain('<span class="block-site-logo-text">Northfield FC</span>');
    expect(out).toContain('data-mode="image_and_text"');
    expect(out).not.toContain('data-text-hidden-below');
    expect(out).not.toContain('data-text-position');
  });

  it('gives the text a text style', () => {
    expect(html(lockup({ text_style_id: 'club-name' }), V37)).toContain('<span class="block-site-logo-text s-club-name">Northfield FC</span>');
    expect(html(lockup({ text_style_id: 'Not a style"' }), V37)).toContain('<span class="block-site-logo-text">Northfield FC</span>');
  });

  it('places the text below the image', () => {
    expect(html(lockup({ text_position: 'below' }), V37)).toContain('data-text-position="below"');
    expect(css(lockup({ text_position: 'below' }), V37)).toContain('[data-block="site-logo"][data-mode="image_and_text"][data-text-position="below"] { flex-direction:column;text-align:center; }');
  });

  it('sets the text position, gap and image height per breakpoint', () => {
    const out = html(lockup({ text_position: { mobile: 'below', laptop: 'end' }, text_gap_px: { mobile: 6, desktop: 16 }, height_px: { mobile: 40, desktop: 56 } }), V37);
    expect(out).toContain('data-text-position="below"');
    expect(out).toContain('data-bid="logo"');
    expect(out).toContain('[data-bid="logo"] { --height_px: 40px; --text_gap_px: 6px; }');
    expect(out).toContain('@media (min-width: 1024px) { [data-bid="logo"][data-bid="logo"] { flex-direction:row;text-align:start; } }');
    expect(out).toContain('@media (min-width: 1280px) { [data-bid="logo"] { --height_px: 56px; --text_gap_px: 16px; } }');
    // The image asks for a file of its tallest height.
    expect(out).toContain('data-tr-logo-height="56"');
    const bundle = css(lockup(), V37);
    expect(bundle).toContain('[data-block="site-logo"][data-mode="image_and_text"] { --text_gap_px:initial; gap:var(--text_gap_px, 0.5rem); }');
    expect(bundle).toContain('[data-block="site-logo"][data-height-px] img { height:var(--height_px, 40px); }');
  });

  it('writes a single gap as a variable on the link', () => {
    expect(html(lockup({ text_gap_px: 12 }), V37)).toContain('style="--text_gap_px:12px"');
  });

  describe('hidden text', () => {
    const hidden = (bp: string) => lockup({ text_hidden_below: bp });

    it('stays in the link, so the link keeps its name and the image its empty alt text', () => {
      const out = html(hidden('tablet'), V37);
      expect(out).toContain('data-text-hidden-below="tablet"');
      expect(out).toContain('alt=""');
      expect(linkName(out)).toEqual({ name: 'Northfield FC', links: 1 });
    });

    it('is hidden visually below the chosen width, never with display:none', () => {
      const bundle = css(hidden('tablet'), V37);
      const rule = /@media \(max-width: 639px\) \{ \[data-block="site-logo"\]\[data-mode="image_and_text"\]\[data-text-hidden-below="tablet"\] \.block-site-logo-text \{ ([^}]*) \} \}/.exec(bundle);
      expect(rule).not.toBeNull();
      expect(rule![1]).toContain('clip-path:inset(50%)');
      expect(rule![1]).toContain('position:absolute');
      expect(rule![1]).not.toMatch(/display\s*:\s*none|visibility\s*:\s*hidden/);
      expect(bundle).toContain('@media (max-width: 1023px) { [data-block="site-logo"][data-mode="image_and_text"][data-text-hidden-below="laptop"]');
    });

    it('follows the site\'s breakpoint widths', () => {
      const bundle = css(hidden('tablet'), V37, { mobile: 0, tablet: 600, laptop: 960, desktop: 1200, wide: 1440 });
      expect(bundle).toContain('@media (max-width: 599px) { [data-block="site-logo"][data-mode="image_and_text"][data-text-hidden-below="tablet"]');
      expect(bundle).toContain('@media (max-width: 959px) { [data-block="site-logo"][data-mode="image_and_text"][data-text-hidden-below="laptop"]');
    });

    it('writes no attribute when the text is always shown', () => {
      expect(html(hidden('never'), V37)).not.toContain('data-text-hidden-below');
    });
  });

  it('offers its fields in the editor from render version 37, under Appearance', () => {
    const fields = registry.get('template/site_logo')!.schema;
    const mode = fields.find(field => field.name === 'mode')!;
    expect(mode.options).toEqual(['image', 'text', 'image_and_text']);
    expect(mode.option_labels).toEqual(['Image', 'Text', 'Image and text']);
    for (const name of ['text_style_id', 'text_position', 'text_gap_px', 'text_hidden_below']) {
      const field = fields.find(candidate => candidate.name === name)!;
      expect(field.min_render_version, name).toBe(V37);
      expect(field.editor_group, name).toBe('appearance');
    }
    expect(fields.find(field => field.name === 'text_style_id')!.style_target).toBe('text');
    expect(fields.find(field => field.name === 'text_position')!.responsive).toBe(true);
    expect(fields.find(field => field.name === 'text_gap_px')!.responsive).toBe(true);
  });
});

describe('Site logo output without the image and text mode', () => {
  const textFields = { text_style_id: 'club-name', text_position: { mobile: 'below', laptop: 'end' }, text_gap_px: { mobile: 6, desktop: 16 }, text_hidden_below: 'tablet' };
  const modes: Array<Record<string, unknown>> = [{}, { mode: 'image' }, { mode: 'text' }, { mode: 'image', height: 'lg', height_px: { mobile: 40, desktop: 56 } }];

  it('is byte for byte the same with or without the mode\'s fields, at every render version from 1', () => {
    for (let version = 1; version <= V37; version++) {
      for (const data of modes) {
        const plain = logo(data);
        const withFields = logo({ ...data, ...textFields });
        expect(html(withFields, version), `v${version} ${JSON.stringify(data)}`).toBe(html(plain, version));
        expect(css(withFields, version), `v${version} ${JSON.stringify(data)}`).toBe(css(plain, version));
      }
    }
  });

  it('adds none of the mode\'s CSS or variables', () => {
    for (const version of [V36, V37]) {
      const bundle = css(logo({ mode: 'image' }), version);
      expect(bundle).not.toContain('image_and_text');
      expect(bundle).not.toContain('text_gap_px');
      expect(bundle).not.toContain('block-site-logo-text');
      expect(bundle).toContain('[data-presentation="template%2Fsite_logo"]{--height_px:initial}');
    }
  });

  it('renders the mode as the Image mode below render version 37', () => {
    const v36 = html(lockup(textFields), V36);
    expect(v36).toBe(html(logo({ mode: 'image' }), V36));
    expect(v36).toContain('alt="Northfield FC"');
    expect(v36).not.toContain('block-site-logo-text');
    expect(css(lockup(textFields), V36)).toBe(css(logo({ mode: 'image' }), V36));
  });

  it('ships the mode\'s CSS only with a page that shows such a logo, also in a container', () => {
    const page = (inner: Block): Block => ({ id: 'header', type: 'core/container', data: {}, children: [inner, { id: 'p', type: 'core/prose', data: { html: '<p>Hi</p>' } }] });
    expect(collectBlockAssets([page(lockup())], registry, { renderVersion: V37 }).css).toContain('/* template/site_logo image and text */');
    expect(collectBlockAssets([page(logo({}))], registry, { renderVersion: V37 }).css).not.toContain('image and text');
    expect(collectBlockAssets([page(lockup())], registry, { renderVersion: V36 }).css).not.toContain('image and text');
  });
});

describe('Site logo image and text writes below render version 37', () => {
  const tree = [{ id: 'header', type: 'core/container', data: {}, children: [{ id: 'logo', type: 'template/site_logo', data: { mode: 'image_and_text' } }] }];

  it('warn that the mode renders as the Image mode there', () => {
    const warnings = siteLogoTreeWarnings(tree, V36);
    expect(warnings).toEqual([expect.objectContaining({ code: 'site_logo_mode_unavailable', block_id: 'logo', block_type: 'template/site_logo', path: 'blocks[0].children[0].data.mode', field: 'mode' })]);
    expect(warnings[0]!.message).toContain(`needs render version ${V37}`);
    expect(warnings[0]!.message).toContain(`version ${V36}`);
    expect(siteLogoTreeWarnings(tree, undefined)[0]!.message).toContain('version 1,');
  });

  it('do not warn from render version 37 or for the other modes', () => {
    expect(siteLogoTreeWarnings(tree, V37)).toEqual([]);
    expect(siteLogoTreeWarnings([{ type: 'template/site_logo', data: { mode: 'image' } }], V36)).toEqual([]);
  });

  it('warn for a single-block write', () => {
    expect(siteLogoBlockWarnings({ id: 'logo', type: 'template/site_logo', data: { mode: 'image_and_text' } }, V36, 'logo'))
      .toEqual([expect.objectContaining({ code: 'site_logo_mode_unavailable', path: 'logo.data.mode' })]);
    expect(siteLogoBlockWarnings({ id: 'logo', type: 'template/site_logo', data: { mode: 'image_and_text' } }, V37)).toEqual([]);
  });
});
