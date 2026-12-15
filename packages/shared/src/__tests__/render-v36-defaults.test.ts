import { describe, expect, it } from 'vitest';
import {
  blockOutputForVersion, buildCoreBlockRegistry, CARD_HOVER_RENDER_VERSION, collectBlockAssets, contentWellCss, defaultSiteSettings,
  HEADING_HYPHENS_CSS, HEADING_MANUAL_HYPHENS_CSS, inputModalityRuntime, plannedLinksScript, postCardDateFormat, renderBlocks,
  resolvedDesignScales, SITE_LOGO_HEIGHT_ATTRIBUTE, siteLogoHeight, siteThemeCss,
} from '../index.js';
import { buildMediaLookup, transformBodyForSeo } from '../seo-transform.js';

const registry = buildCoreBlockRegistry();
const V35 = CARD_HOVER_RENDER_VERSION - 1;
const V36 = CARD_HOVER_RENDER_VERSION;
const postCardType = registry.get('core/post_card')!;
const postCardStyles = (version: number) => blockOutputForVersion(postCardType, version).styles!;
const card = (data: Record<string, unknown>, renderVersion: number, context: Record<string, unknown> = {}) =>
  renderBlocks([{ id: 'card', type: 'core/post_card', data }], { registry, renderVersion, context } as never);
const css = (type: string, renderVersion: number, data: Record<string, unknown> = {}) =>
  collectBlockAssets([{ id: 'b', type, data }], registry, { renderVersion }).css;

describe('post card hover (render version 36)', () => {
  it('no longer animates the outline colour', () => {
    expect(postCardStyles(V35)).toMatch(/transition:[^;]*outline-color/);
    expect(postCardStyles(V36)).not.toMatch(/transition:[^;]*outline-color/);
  });

  it('keeps the outline at rest in the colour the focus ring shows, so nothing flashes', () => {
    const styles = postCardStyles(V36);
    const resting = /\[data-block="post_card"\]\[data-interactive="true"\] \{[^}]*outline-color:([^;]+);/.exec(styles)?.[1];
    const focus = [...styles.matchAll(/\[data-interactive="true"\]:is\([^)]*\):has\(a:focus-visible\) \{[^}]*outline:2px solid ([^;]+);/g)].map(match => match[1]);
    expect(resting).toBe('var(--card-hover-border)');
    expect(focus.length).toBeGreaterThan(0);
    for (const colour of focus) expect(colour).toBe(resting);
  });

  it('shows hover with a border and background, and keeps the outline for keyboard focus outside the card', () => {
    const styles = postCardStyles(V36);
    expect(styles).toMatch(/:hover \{ border-color:var\(--card-hover-border\); \}/);
    expect(styles).not.toMatch(/:hover \{[^}]*outline/);
    expect(styles).toContain('outline-offset:2px');
  });

  it('writes the chosen hover effect, automatic keeping the version 34 choice', () => {
    const linked = { title: 'News', href: '/news/' };
    expect(card(linked, V35)).not.toContain('data-hover=');
    expect(card(linked, V36)).toContain('data-hover="underline"');
    expect(card({ ...linked, appearance: 'card' }, V36)).toContain('data-hover="box"');
    for (const effect of ['none', 'underline', 'background', 'border']) {
      expect(card({ ...linked, appearance: 'card', hover_effect: effect }, V36)).toContain(`data-hover="${effect}"`);
    }
  });

  it('offers hover_effect only from render version 36', () => {
    const field = postCardType.schema.find(entry => entry.name === 'hover_effect');
    expect(field?.min_render_version).toBe(V36);
    expect(field?.options).toEqual(['auto', 'none', 'underline', 'background', 'border']);
  });
});

describe('post card content (render version 36)', () => {
  it('lets image_fit contain win inside the image frame', () => {
    const rule = '[data-block="post_card"][data-fit] .block-postcard-media img { object-fit:var(--card-image-fit,cover); }';
    expect(postCardStyles(V35)).not.toContain(rule);
    expect(postCardStyles(V36)).toContain(rule);
  });

  it('omits the heading of a card without a title', () => {
    expect(card({ title: '', excerpt: 'Text' }, V35)).toContain('block-postcard-title');
    expect(card({ title: '', excerpt: 'Text' }, V36)).not.toContain('block-postcard-title');
    expect(card({ title: 'News', excerpt: 'Text' }, V36)).toContain('block-postcard-title');
  });

  it('leaves the title out of a card with an image when title_display asks, and names the image link by it', () => {
    const logo = { title: 'Partner AB', image: '/media/logo.svg', href: '/partner/', title_display: 'without_image', whole_card_link: true };
    const html = card(logo, V36);
    expect(html).not.toContain('block-postcard-title');
    expect(html).toMatch(/<a href="\/partner\/" class="block-postcard-link" aria-label="Partner AB"><img/);
    expect(card({ ...logo, image_alt: 'Partner AB logo' }, V36)).toMatch(/<a href="\/partner\/" class="block-postcard-link"><img[^>]*alt="Partner AB logo"/);
    // Without an image, or with the image hidden, the title stays.
    expect(card({ ...logo, image: '' }, V36)).toContain('block-postcard-title');
    expect(card({ ...logo, show_image: false }, V36)).toContain('block-postcard-title');
    expect(card({ ...logo, title_display: 'always' }, V36)).toContain('block-postcard-title');
    // Earlier render versions ignore the setting.
    expect(card(logo, V35)).toContain('block-postcard-title');
  });

  it('wraps the meta line between items in the small text size, and spaces the actions from the text', () => {
    const styles = postCardStyles(V36);
    expect(styles).toContain('.block-postcard-meta { flex-wrap:wrap;row-gap:.25rem;font-size:var(--type-size-sm,.875rem); }');
    expect(styles).toContain('.block-postcard-date { white-space:nowrap; }');
    expect(styles).toContain('.block-postcard-actions:not(:empty) { margin-block-start:.35rem; }');
    expect(postCardStyles(V35)).not.toContain('.block-postcard-date { white-space:nowrap; }');
  });

  it('writes the month in full on a Swedish card without a site date format', () => {
    expect(postCardDateFormat(undefined, 'sv', V36)).toBe('long');
    expect(postCardDateFormat(undefined, 'sv-FI', V36)).toBe('long');
    expect(postCardDateFormat(undefined, 'sv', V35)).toBeUndefined();
    expect(postCardDateFormat(undefined, 'en', V36)).toBeUndefined();
    expect(postCardDateFormat('numeric', 'sv', V36)).toBe('numeric');
    const context = { item: { title: 'Nyhet', published_at: '2027-04-03' }, page: { language: 'sv' } };
    expect(card({ title: 'Nyhet', href: '/a/' }, V36, context)).toContain('3 april 2027');
    expect(card({ title: 'Nyhet', href: '/a/' }, V35, context)).not.toContain('3 april 2027');
  });

  it('names the site date format in the date field help', () => {
    expect(postCardType.schema.find(entry => entry.name === 'date_field')?.help).toContain('date_format');
  });
});

describe('type and headings (render version 36)', () => {
  it('floors the small fluid type steps at 14px and 12px', () => {
    const rem = (value: string) => [...value.matchAll(/(-?[\d.]+)rem/g)].map(match => Number(match[1]));
    const before = resolvedDesignScales(undefined, undefined, true, 16, false).type_size as Record<string, string>;
    const after = resolvedDesignScales(undefined, undefined, true, 16, true).type_size as Record<string, string>;
    expect(Math.min(...rem(before.sm!))).toBeLessThan(0.875);
    expect(after.sm).toBe('0.875rem');
    expect(Math.min(...rem(after.xs!).filter(value => value > 0))).toBeGreaterThanOrEqual(0.75);
    expect(after.md).toBe(before.md);
    expect(siteThemeCss({ ...defaultSiteSettings, render_version: V36 })).toContain('--type-size-sm:0.875rem');
    expect(siteThemeCss({ ...defaultSiteSettings, render_version: V35 })).not.toContain('--type-size-sm:0.875rem');
  });

  it('stops hyphenating headings automatically', () => {
    const v35 = siteThemeCss({ ...defaultSiteSettings, render_version: V35 });
    const v36 = siteThemeCss({ ...defaultSiteSettings, render_version: V36 });
    expect(v35).toContain(HEADING_HYPHENS_CSS);
    expect(v36).not.toContain(HEADING_HYPHENS_CSS);
    expect(v36).toContain(HEADING_MANUAL_HYPHENS_CSS);
    expect(contentWellCss(V35)).toContain('font-weight:600; overflow-wrap:anywhere;');
    expect(contentWellCss(V36)).toContain('font-weight:600; overflow-wrap:break-word;');
  });
});

describe('block defaults (render version 36)', () => {
  const rules: Array<[string, string, Record<string, unknown>?]> = [
    ['core/button', 'overflow-wrap:normal'],
    ['core/heading', 'overflow-wrap:break-word'],
    ['core/section', '[data-block="section"][data-pad="lg"] { padding-block:clamp(3rem, 1.5rem + 6vw, 6rem); }'],
    ['core/container', 'margin-block-start:max(0px, 1rem - '],
    ['core/grid', '--min-item:14rem'],
    ['core/columns', '--column-child-gap'],
    ['core/hero', '@container (max-width: 45rem)'],
    ['core/testimonial', 'padding:var(--card-padding, clamp(.75rem, .5rem + 2.5%, 1.5rem))'],
    ['core/pricing_plan', 'var(--card-padding, clamp(.75rem, .5rem + 2.5%, 1.5rem))'],
    ['core/audio', 'padding:var(--card-padding, clamp(.75rem, .5rem + 2.5%, 1.5rem))'],
    ['core/navigation_links', 'padding-inline:var(--space-md,1rem)'],
  ];
  for (const [type, rule] of rules) {
    it(`gives ${type} its version 36 default only from render version 36`, () => {
      expect(css(type, V36)).toContain(rule);
      expect(css(type, V35)).not.toContain(rule);
    });
  }

  it('keeps words whole in buttons and lets running text avoid a lone last word', () => {
    expect(css('core/text', V36)).toContain('text-wrap:pretty');
    expect(css('core/text', V35)).not.toContain('text-wrap:pretty');
  });

  it('gives a clickable card an underline on hover, with the outline only for keyboard focus', () => {
    expect(css('core/grid', V36)).toContain('[data-clickable-card]:hover a[data-card-link] { text-decoration:underline;');
  });

  it('shares a fluid card padding through the content well', () => {
    expect(contentWellCss(V36)).toContain('--card-padding:clamp(.75rem, .5rem + 2.5%, 1.5rem)');
    expect(contentWellCss(V35)).not.toContain('--card-padding:clamp(');
  });
});

describe('keyboard-only focus rings (render version 36)', () => {
  it('marks the input modality from render version 36 only', () => {
    expect(inputModalityRuntime(V35)).toBe('');
    expect(inputModalityRuntime(V36)).toContain('data-tr-input');
    expect(inputModalityRuntime(V36)).toContain('pointerdown');
  });

  it('hides the focus ring after pointer input, never inside text fields', () => {
    expect(contentWellCss(V36)).toContain('html[data-tr-input="pointer"] :focus-visible:not(input,textarea,select,[contenteditable])');
    expect(contentWellCss(V35)).not.toContain('data-tr-input');
  });
});

describe('planned link dialog', () => {
  it('centres itself again after the reset removed the margin', () => {
    expect(plannedLinksScript('en')).toContain('[data-tr-planned-dialog]{margin:auto;');
  });
});

describe('site logo images (render version 36)', () => {
  const logoUrl = 'https://m.example/logo.png';
  const variants = [320, 640, 1024, 1920].flatMap(width => (['avif', 'webp'] as const).map(format => ({ width, format, cdn_url: `${logoUrl}.w${width}.${format}` })));
  // A 4:1 wordmark, 2400 x 600 px.
  const lookup = buildMediaLookup([{ id: 'logo', cdn_url: logoUrl, width: 2400, height: 600, variants }] as never);
  const logo = (renderVersion: number, data: Record<string, unknown> = {}) =>
    renderBlocks([{ id: 'logo', type: 'template/site_logo', data: { image: logoUrl, ...data } }], { registry, renderVersion, context: { site: { name: 'Acme' } } } as never);

  /** The width a browser picks at `viewport` CSS px and `dpr`: the smallest candidate covering the slot. */
  const chosenWidth = (html: string, viewport: number, dpr: number) => {
    const source = /<source type="image\/webp" srcset="([^"]+)" sizes="([^"]+)"/.exec(html)!;
    const candidates = source[1]!.split(', ').map(entry => Number(/ (\d+)w$/.exec(entry)![1])).sort((a, b) => a - b);
    const slot = source[2]!.replace(/^auto,\s*/, '').split(/,\s*/).map(part => {
      const media = /^\(max-width:\s*(\d+)px\)\s+(.+)$/.exec(part);
      return media ? (viewport <= Number(media[1]) ? media[2]! : null) : part;
    }).find(Boolean)!;
    const slotPx = slot.endsWith('vw') ? viewport * Number.parseFloat(slot) / 100 : Number.parseFloat(slot);
    return candidates.find(width => width >= slotPx * dpr) ?? candidates.at(-1)!;
  };

  it('carries its displayed height from render version 36 only', () => {
    expect(logo(V35)).not.toContain(SITE_LOGO_HEIGHT_ATTRIBUTE);
    expect(logo(V36)).toContain(`${SITE_LOGO_HEIGHT_ATTRIBUTE}="40"`);
    expect(logo(V36, { height: 'lg' })).toContain(`${SITE_LOGO_HEIGHT_ATTRIBUTE}="64"`);
    expect(logo(V36, { height_px: 52 })).toContain(`${SITE_LOGO_HEIGHT_ATTRIBUTE}="52"`);
    expect(siteLogoHeight({ height: 'sm' }, [{ height_px: 72 }])).toBe(72);
  });

  it('asks for a file of the logo width and loads first in the header', () => {
    const html = transformBodyForSeo(logo(V36), lookup, { leadingImage: false, chrome: 'header' });
    expect(html).not.toContain(SITE_LOGO_HEIGHT_ATTRIBUTE);
    expect(html).toContain('sizes="160px"');
    const img = /<img\b[^>]*>/.exec(html)![0];
    expect(img).toContain('loading="eager"');
    expect(img).toContain('fetchpriority="high"');
  });

  it('loads lazily in the footer', () => {
    const img = /<img\b[^>]*>/.exec(transformBodyForSeo(logo(V36), lookup, { leadingImage: false, chrome: 'footer' }))![0];
    expect(img).toContain('loading="lazy"');
    expect(img).not.toContain('fetchpriority');
  });

  it('never takes the leading image slot of the body', () => {
    const html = transformBodyForSeo(`${logo(V36)}<img src="/hero.webp" alt="Hero" />`, lookup);
    const [logoImg, hero] = html.match(/<img\b[^>]*>/g)!;
    expect(logoImg).not.toContain('fetchpriority');
    expect(hero).toContain('fetchpriority="high"');
  });

  it('picks the 320w file on a 390px phone instead of a much larger one', () => {
    const v35 = transformBodyForSeo(logo(V35), lookup, { leadingImage: false });
    const v36 = transformBodyForSeo(logo(V36), lookup, { leadingImage: false, chrome: 'header' });
    expect(chosenWidth(v35, 390, 2)).toBe(1024);
    expect(chosenWidth(v36, 390, 2)).toBe(320);
    expect(chosenWidth(v36, 390, 3)).toBe(640);
  });
});
