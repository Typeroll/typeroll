// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { buildCoreBlockRegistry, collectBlockAssets, contrastRatio, formShellCss, READABLE_TEXT_RENDER_VERSION, renderBlocks } from '../index';
import type { Block, Form } from '../index';
import { renderCookieConsent } from '../cookie-consent';
import { FORM_CONTROLS_CSS_V29 } from '../form-blocks';
import { renderFormHtml } from '../render-form';

// Render version 29: secondary text is no longer faded with opacity, and
// controls reach 3:1 (WCAG 1.4.11). Version 28 and older keep their output.
const registry = buildCoreBlockRegistry();
const V28 = READABLE_TEXT_RENDER_VERSION - 1;
const css = (type: string, version: number, data: Record<string, unknown> = {}) =>
  collectBlockAssets([{ id: 'x', type, data }], registry, { renderVersion: version }).css;

/** Each faded rule: the block that ships it and the declaration as version 28 writes it. */
const FADED: Array<[string, string]> = [
  ['core/icon_box', '.block-iconbox-text { line-height: 1.5; opacity: 0.85; }'],
  ['core/hero', '\n  opacity: 0.7; margin-bottom: 0.5rem;'],
  ['core/hero', '.block-hero-sub     { font-size: var(--type-lead, 1.125rem); line-height: 1.5; opacity: 0.85;'],
  ['core/cta', 'letter-spacing: 0.05em; opacity: 0.7; margin-bottom: 0.5rem;'],
  ['core/cta', '.block-cta-sub     { margin-bottom: 1.5rem; opacity: 0.85; }'],
  ['core/testimonial', '.block-testimonial-role  { opacity: 0.7; }'],
  ['core/team_member', '.block-team-role { display: block; opacity: 0.65;'],
  ['core/team_member', '.block-team-bio { font-size: 0.875rem; line-height: 1.5; opacity: 0.85; }'],
  ['core/pricing_plan', '.block-pricing-period { font-size: 1rem; opacity: 0.6;'],
  ['core/pricing_plan', '.block-pricing-description { margin: 0; opacity: 0.7; }'],
  ['core/pricing_plan', 'li[data-included="false"] { opacity: 0.55;'],
  ['core/step_card', '.block-step-text  { line-height: 1.5; opacity: 0.85; }'],
  ['core/feature_row', '.block-frow-eyebrow { display: inline-block; font-size: 0.875rem; text-transform: uppercase; letter-spacing: 0.05em; opacity: 0.7;'],
  ['core/video', '.block-video-caption { margin: 0; padding: 0.5rem 0; font-size: 0.875rem; opacity: 0.7;'],
  ['core/media_card', '.block-mediacard-eyebrow { display: inline-block; align-self: flex-start; font-size: 0.875rem; text-transform: uppercase; letter-spacing: 0.05em; opacity: 0.7; }'],
  ['core/image', '.block-image-caption { padding: 0.5rem 0; font-size: 0.875rem; opacity: 0.7;'],
  ['core/button', '.block-button-link:hover { opacity: 0.85; }'],
  ['template/page_date', '[data-block="page-date"] { font-size: 0.875rem; opacity: 0.7; }'],
  ['core/repeater', '.tr-carousel-dot { inline-size: 24px; block-size: 24px; padding: 7px; border: 0; border-radius: 50%; background: currentColor; background-clip: content-box; opacity: 0.35;'],
  ['core/repeater', '.tr-pager .tr-pager-gap { opacity: 0.5;'],
];

/** The block's own CSS in a bundle (between its marker and the next). */
const ownCss = (bundle: string, type: string) => bundle.split(`/* ${type} */\n`)[1]?.split('\n/* ')[0] ?? '';

describe('readable secondary text (render version 29)', () => {
  it('is version 29', () => {
    expect(READABLE_TEXT_RENDER_VERSION).toBe(29);
  });

  it.each(FADED)('%s keeps its version 28 fade: %s', (type, rule) => {
    expect(css(type, V28)).toContain(rule);
  });

  it.each(FADED)('%s no longer fades from version 29: %s', (type, rule) => {
    expect(css(type, READABLE_TEXT_RENDER_VERSION)).not.toContain(rule);
  });

  it('leaves no fractional opacity on the text of the changed blocks', () => {
    const changed = [...new Set(FADED.map(([type]) => type))].filter(type => type !== 'core/repeater');
    for (const type of changed) {
      // Logos are exempt (WCAG 1.4.3): only text rules are checked.
      const own = ownCss(css(type, READABLE_TEXT_RENDER_VERSION), type).split('\n').filter(line => !/logo|img/.test(line)).join('\n');
      expect(own, type).not.toMatch(/opacity: ?0?\.\d/);
    }
  });

  it('keeps the strike-through of an excluded plan feature', () => {
    expect(css('core/pricing_plan', READABLE_TEXT_RENDER_VERSION)).toContain('li[data-included="false"] { text-decoration: line-through; }');
  });

  it('underlines a hovered button instead of fading it', () => {
    expect(css('core/button', READABLE_TEXT_RENDER_VERSION)).toContain('.block-button-link:hover { text-decoration: underline; text-underline-offset: 0.2em; }');
    // White on the darkest grey with 4.5:1 drops below AA when faded to .85 on a white page.
    expect(contrastRatio('#ffffff', '#767676')!).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio('#ffffff', mix('#767676', 0.85, '#ffffff'))!).toBeLessThan(3.5);
  });
});

/** `color` at `alpha` over `ground`, as an opaque hex colour. */
function mix(color: string, alpha: number, ground: string): string {
  const channels = (hex: string) => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
  const [c, g] = [channels(color), channels(ground)];
  return `#${c.map((value, i) => Math.round(g[i] + (value - g[i]) * alpha).toString(16).padStart(2, '0')).join('')}`;
}

describe('text over pictures (render version 29)', () => {
  const hero = (data: Record<string, unknown>): Block => ({ id: 'h', type: 'core/hero', data: { layout: 'full-image', image: '/media/a.jpg', ...data } });
  const mount = (block: Block, version: number) => {
    document.body.innerHTML = renderBlocks([block], { registry, renderVersion: version });
    return document.querySelector<HTMLElement>('[data-block="hero"]')!;
  };
  const scrimSelector = (version: number) => {
    const rule = css('core/hero', version).match(/\n([^\n{]*)::before \{ content: ""; position: absolute; inset: 0; z-index: 1;/);
    return rule?.[1];
  };

  it('puts white hero text on at least 55% black: 4.76:1 even on a white picture', () => {
    expect(contrastRatio('rgba(0,0,0,0.55)', '#ffffff')!).toBeGreaterThanOrEqual(4.5);
    // Version 28's strongest overlay (100%) was half black: 3.98:1.
    expect(contrastRatio('rgba(0,0,0,0.5)', '#ffffff')!).toBeLessThan(4.5);
    const styles = css('core/hero', READABLE_TEXT_RENDER_VERSION);
    // Over the picture (z-index 0) and under the overlay chosen (z-index 1, later), which still darkens it further.
    expect(styles).toContain('::before { content: ""; position: absolute; inset: 0; z-index: 1; background: var(--hero-scrim, rgb(0 0 0 / .55)); pointer-events: none; }');
    expect(styles).toContain('.block-hero-overlay { position: absolute; inset: 0; background: var(--hero-overlay-color, rgba(0,0,0,0.5)); opacity: var(--overlay, 0); z-index: 1; }');
    expect(styles).toContain(`${scrimSelector(READABLE_TEXT_RENDER_VERSION)} .block-btn-secondary { color: inherit; }`);
    expect(scrimSelector(V28)).toBeUndefined();
  });

  it('adds the scrim only to a full-image hero with white text', () => {
    // happy-dom misreads :empty (and so :has(... :not(:empty))): the root
    // conditions are matched as a selector, the text condition by hand.
    const selector = scrimSelector(READABLE_TEXT_RENDER_VERSION)!;
    const [root, text] = selector.split(':has(> ');
    expect(text).toBe('.block-hero-inner > .block-hero-text :is(.block-hero-eyebrow, .block-hero-heading, .block-hero-sub, .block-btn-secondary):not(:empty))');
    const scrim = (data: Record<string, unknown>) => {
      const el = mount(hero(data), READABLE_TEXT_RENDER_VERSION);
      const texts = el.querySelectorAll(':is(.block-hero-eyebrow, .block-hero-heading, .block-hero-sub, .block-btn-secondary)');
      return el.matches(root) && [...texts].some(node => node.closest('.block-hero-text')?.parentElement?.parentElement === el && node.childNodes.length > 0);
    };
    expect(scrim({ heading: 'Welcome' })).toBe(true);
    expect(scrim({ secondary_label: 'Read more', secondary_url: '/more/' })).toBe(true);
    // No text: the picture stays as it is.
    expect(scrim({})).toBe(false);
    // A chosen text colour, another layout or no picture: no white text to protect.
    expect(scrim({ heading: 'Welcome', text_color: '#111111' })).toBe(false);
    expect(scrim({ heading: 'Welcome', layout: 'centered' })).toBe(false);
    expect(scrim({ heading: 'Welcome', image: '' })).toBe(false);
  });

  it('gives the team overlay panel at least 60% black under its text: 5.74:1 on a white photo', () => {
    expect(contrastRatio('rgba(0,0,0,0.6)', '#ffffff')!).toBeGreaterThanOrEqual(4.5);
    expect(css('core/team_member', V28)).toContain('linear-gradient(transparent, var(--team-overlay-color, rgba(0,0,0,0.7)))');
    expect(css('core/team_member', READABLE_TEXT_RENDER_VERSION)).toContain('linear-gradient(transparent, rgb(0 0 0 / .6) 1rem, var(--team-overlay-color, rgba(0,0,0,0.7)))');
  });
});

describe('controls with 3:1 contrast (render version 29)', () => {
  it('shows carousel dots in the text colour, the current one filled and the others as rings', () => {
    const styles = css('core/repeater', READABLE_TEXT_RENDER_VERSION);
    expect(styles).toContain('background: radial-gradient(closest-side, transparent 55%, currentColor 60% 95%, transparent) content-box;');
    expect(styles).toContain('.tr-carousel-dot[aria-current="true"] { background: currentColor content-box; }');
    expect(ownCss(styles, 'core/repeater')).not.toContain('.tr-carousel-dot[aria-current="true"] { opacity');
    // A disabled arrow keeps its fade: inactive controls are exempt.
    expect(styles).toContain('.tr-carousel-button:disabled { opacity: 0.4;');
  });

  it('adds the control outlines to the form shell from version 29 only', () => {
    expect(formShellCss(V28)).not.toContain(FORM_CONTROLS_CSS_V29);
    expect(formShellCss(READABLE_TEXT_RENDER_VERSION)).toContain(FORM_CONTROLS_CSS_V29);
    expect(FORM_CONTROLS_CSS_V29).toContain('color-mix(in srgb, currentColor 85%, transparent)');
    // Version 28: an 18% black outline and a 25% black track on white.
    expect(contrastRatio('rgba(0,0,0,0.18)', '#ffffff')!).toBeLessThan(3);
    expect(contrastRatio('rgba(0,0,0,0.25)', '#ffffff')!).toBeLessThan(3);
  });

  it('keeps 3:1 for an 85% text-colour outline wherever the text reaches 4.5:1', () => {
    const steps = [0, 32, 64, 96, 128, 160, 192, 224, 255];
    const colors = steps.flatMap(r => steps.flatMap(g => steps.map(b => [r, g, b])));
    const hex = (c: number[]) => `#${c.map(v => v.toString(16).padStart(2, '0')).join('')}`;
    let lowest = Infinity;
    for (const ground of colors) {
      for (const text of colors) {
        if (contrastRatio(hex(text), hex(ground))! < 4.5) continue;
        lowest = Math.min(lowest, contrastRatio(`rgba(${text.join(',')},0.85)`, hex(ground))!);
      }
    }
    expect(lowest).toBeGreaterThanOrEqual(3);
  });
});

describe('platform text (render version 29)', () => {
  it('stops fading the cookie settings button and darkens the light ghost buttons', () => {
    const consent = { enabled: true, manage_button: 'floating' } as Parameters<typeof renderCookieConsent>[0];
    const v28 = renderCookieConsent(consent, undefined, 'en', { renderVersion: V28 });
    const v29 = renderCookieConsent(consent, undefined, 'en', { renderVersion: READABLE_TEXT_RENDER_VERSION });
    expect(v28).toContain('opacity:.78;transition:opacity .2s ease,transform .15s ease;');
    expect(v28).toContain('.tr-consent__btn--ghost{background:rgba(15,23,42,.05);color:#475569}');
    expect(v29).toContain('tr-consent__manage');
    expect(v29).not.toContain('opacity:.78');
    expect(v29).toContain('.tr-consent__btn--ghost{background:rgba(15,23,42,.05);color:#334155}');
    // The button over a white page: rgba(15,23,42,.72) at .78 left white at 4.1:1; unfaded it is 7.1:1.
    const button = mix('#0f172a', 0.72, '#ffffff');
    expect(contrastRatio(mix('#ffffff', 0.78, '#ffffff'), mix(button, 0.78, '#ffffff'))!).toBeLessThan(4.5);
    expect(contrastRatio('#ffffff', button)!).toBeGreaterThanOrEqual(7);
  });

  it('shows the form preview notice unfaded from version 29', () => {
    const form: Form = { id: 'f', name: 'F', actions: [], created_at: 'x', steps: [{ id: 's', blocks: [{ id: 'e', type: 'form/email', data: { name: 'email', label: 'Email' } }] }] };
    const notice = (renderVersion: number) => renderFormHtml(form, { submit_url: 'https://forms.example/api/forms/submit', submit_token: 't.t.t.t', preview: true }, { registry, pow_bits: 15, renderVersion })
      .match(/<p class="form-preview-notice"[^>]*>/)![0];
    expect(notice(V28)).toContain('opacity:0.8');
    expect(notice(READABLE_TEXT_RENDER_VERSION)).not.toContain('opacity');
  });
});
