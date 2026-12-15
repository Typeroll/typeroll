import { contentWidthsCss } from './site-display-settings.js';
import { designScalesCss, responsiveDesignScalesCss, resolvedDesignScales, TYPOGRAPHY_DEFAULTS, proseMeasureCss, typographyError, validColor, COLOR_TOKENS, ON_COLOR_TOKENS, ownColorKeyError, type DesignScales, type TypographySettings } from './design-tokens.js';
import { resolveBreakpointWidths } from './breakpoints.js';
import { HEADING_HYPHENS_RENDER_VERSION, HEADING_SYNTHESIS_RENDER_VERSION, HEADING_WRAP_RENDER_VERSION, SMALL_TEXT_FLOOR_RENDER_VERSION, OWN_PALETTE_RENDER_VERSION, resolveRenderVersion } from './render-version.js';
import { styleElementText } from './custom-css.js';
import { FONT_PLAN_RENDER_VERSION, FONT_ROLE_CSS, INLINE_FONT_FACES_RENDER_VERSION, MAX_FONT_PRELOADS, catalogFont, fontFallbackFacesCss, inlineFontFacesCss, plannedFallbackFace, type FontPlan } from './font-plan.js';
/** Browser-provided families never trigger a network font request. */
export const SYSTEM_FONT_STACK = "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";
const GENERIC_FAMILIES = new Set(['serif', 'sans-serif', 'monospace', 'ui-serif', 'ui-sans-serif', 'ui-monospace']);
export function isSystemFont(value: string): boolean {
  const family = value.trim().toLowerCase();
  return ['system', 'system-ui'].includes(family) || GENERIC_FAMILIES.has(family);
}
export function fontFamilyCss(value: string): string {
  const family = value.trim().toLowerCase();
  if (GENERIC_FAMILIES.has(family)) return family;
  if (isSystemFont(value)) return SYSTEM_FONT_STACK;
  // Family names are data, never CSS declarations or HTML.
  return `'${value.replace(/[\\'\r\n<>;{}]/g, '')}'`;
}

/** Values for `SiteSettings.fonts.smoothing`. */
export const FONT_SMOOTHING_VALUES = ['auto', 'antialiased'] as const;
export type FontSmoothing = (typeof FONT_SMOOTHING_VALUES)[number];
export function isFontSmoothing(value: unknown): value is FontSmoothing {
  return typeof value === 'string' && (FONT_SMOOTHING_VALUES as readonly string[]).includes(value);
}

/** Values for `SiteSettings.fonts.heading_wrap`. */
export const HEADING_WRAP_VALUES = ['balance', 'wrap'] as const;
export type HeadingWrap = (typeof HEADING_WRAP_VALUES)[number];
export function isHeadingWrap(value: unknown): value is HeadingWrap {
  return typeof value === 'string' && (HEADING_WRAP_VALUES as readonly string[]).includes(value);
}

/**
 * How H1 to H4 break into lines. From render version 14 the block defaults
 * balance them (`:where(h1,h2,h3,h4){text-wrap:balance}`), so a title does
 * not end with one word alone. `wrap` fills each line instead, as most other
 * websites do, so a migrated site breaks its headings at the same words as
 * its source. The rule is element-specific, enough to beat the zero-specificity
 * default and weaker than a style's class, so a heading style that sets
 * text-wrap still wins. Callers put it in the `styles` layer
 * (`platformLayer('styles', …)`). Unset or `balance` adds nothing; before
 * render version 14 headings are not balanced, so there is nothing to undo.
 */
export function headingWrapCss(fonts: { heading_wrap?: unknown } | undefined, renderVersion: number): string {
  return fonts?.heading_wrap === 'wrap' && renderVersion >= 14 ? 'h1,h2,h3,h4{text-wrap:wrap}' : '';
}

/**
 * Text rendering on `<body>`.
 *
 * Until render version 6 the template reset set `-webkit-font-smoothing:
 * antialiased` and `text-rendering: optimizeLegibility` on every site. On
 * macOS that drops stem darkening, so dark text on a light background draws
 * thinner and lighter than the browser default at the same weight, and a
 * migrated site looked lighter than its original. From version 6 the browser
 * default applies unless the site chooses `antialiased` (for example for light
 * text on a dark background). Older versions keep the reset's rule unless the
 * site chose a value.
 */
export function fontSmoothingCss(smoothing: unknown, renderVersion: number): string {
  if (smoothing === 'antialiased') return 'body{-webkit-font-smoothing:antialiased;-moz-osx-font-smoothing:grayscale}';
  if (smoothing === 'auto' || renderVersion >= 6) return '';
  return 'body{-webkit-font-smoothing:antialiased;text-rendering:optimizeLegibility}';
}

/** Palette colours the theme writes as `--color-*`. */
export const THEME_COLOR_KEYS = ['primary', 'secondary', 'accent', 'background', 'surface', 'text', 'text_light'] as const;
/** The base font size a site may store, in px. */
export const FONT_SIZE_BASE_RANGE = { min: 12, max: 24 } as const;

/** Why a palette colour cannot be stored, or null. Palette token names are not colours. */
export function themeColorError(key: string, value: unknown): string | null {
  if (validColor(value) && !(COLOR_TOKENS as readonly string[]).includes(value)) return null;
  return `colors.${key} must be a CSS colour: hex (#rrggbb), rgb(), hsl(), a basic colour name, var(--color-…) or color-mix()`;
}

/**
 * Why a colour of the site's own palette (`colors.blush`) cannot be stored,
 * or null. The name must be an own colour name (ownColorKeyError) and the
 * value a colour, as for the theme colours.
 */
export function ownColorError(key: string, value: unknown): string | null {
  return ownColorKeyError(key) ?? themeColorError(key, value);
}

/** True for the keys of `SiteSettings.colors` that are not the site's own colours. */
export function isThemeColorSetting(key: string): boolean {
  return (THEME_COLOR_KEYS as readonly string[]).includes(key) || (ON_COLOR_TOKENS as readonly string[]).includes(key) || key === 'surface_hover';
}

/**
 * The site's own palette colours as `--color-<key>` declarations, in stored
 * order. A key or value that could not be stored today is left out.
 */
export function ownColorsCss(stored: Partial<Record<string, unknown>>): string {
  return Object.entries(stored).flatMap(([key, value]) => {
    if (isThemeColorSetting(key) || ownColorKeyError(key)) return [];
    const color = themeColor(value);
    return color && !(COLOR_TOKENS as readonly string[]).includes(color) ? [`\n  --color-${key.replace(/_/g, '-')}:${color};`] : [];
  }).join('');
}

/** The site's own colour names colour fields may use at `renderVersion` (none before version 23). */
export function ownColorNames(stored: Partial<Record<string, unknown>> | null | undefined, renderVersion: number): Set<string> {
  if (!stored || renderVersion < OWN_PALETTE_RENDER_VERSION) return new Set();
  return new Set(Object.entries(stored).flatMap(([key, value]) => !isThemeColorSetting(key) && !ownColorKeyError(key) && themeColor(value) ? [key] : []));
}

/** Why a base font size cannot be stored, or null. */
export function fontSizeBaseError(value: unknown): string | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= FONT_SIZE_BASE_RANGE.min && value <= FONT_SIZE_BASE_RANGE.max
    ? null : `fonts.size_base must be a number from ${FONT_SIZE_BASE_RANGE.min} to ${FONT_SIZE_BASE_RANGE.max}`;
}

const THEME_COLOR_FUNCTIONS = new Set(['rgb', 'rgba', 'hsl', 'hsla', 'hwb', 'lab', 'lch', 'oklab', 'oklch', 'color', 'color-mix', 'var', 'light-dark']);
/**
 * A stored palette colour as a CSS value, or undefined. Accepts the validColor
 * grammar and plain colour expressions (other colour names and colour
 * functions) stored before colours were checked on write, so those render as
 * before. Anything else is treated as missing.
 */
function themeColor(value: unknown): string | undefined {
  if (validColor(value)) return value;
  if (typeof value !== 'string' || value.length > 200 || !/^[a-z0-9#%.,()\s/+-]+$/i.test(value)) return undefined;
  for (const match of value.matchAll(/([a-z-]*)\(/gi)) if (!THEME_COLOR_FUNCTIONS.has(match[1].toLowerCase())) return undefined;
  let depth = 0;
  for (const char of value) if ((depth += char === '(' ? 1 : char === ')' ? -1 : 0) < 0) return undefined;
  return depth === 0 ? value : undefined;
}

/** A stored base font size, or 16. Numeric strings render as before. */
function themeSizeBase(value: unknown): number | string {
  const size = typeof value === 'number' ? value : typeof value === 'string' && /^\d{1,3}(?:\.\d{1,4})?$/.test(value) ? Number(value) : NaN;
  return Number.isFinite(size) && size > 0 && size <= 100 ? value as number | string : 16;
}

/**
 * Theme tokens written into every page head from SiteSettings. Missing optional
 * values fall back so older settings documents never emit "undefined" CSS.
 * Published pages and preview emit the same block.
 */
/** Default phone type ratio from render version 14 (1.2 before). */
export const PHONE_TYPE_RATIO = 1.15;

/**
 * Render version 28: headings hyphenate long words in the page language
 * (`<html lang>`), so a long word wraps with a hyphen instead of overflowing
 * or breaking at an arbitrary letter. Only words of at least 10 letters break,
 * with 4 or more on each side. Zero specificity: a style's own CSS still wins.
 */
export const HEADING_HYPHENS_CSS = ':where(h1,h2,h3,h4,h5,h6){-webkit-hyphens:auto;hyphens:auto;hyphenate-limit-chars:10 4 4}';

/**
 * Render version 36: headings no longer hyphenate automatically. Hyphenation
 * also split names and words that fit on a line of their own; a word wider
 * than its line still breaks (overflow-wrap: break-word, block-defaults.ts).
 */
export const HEADING_MANUAL_HYPHENS_CSS = ':where(h1,h2,h3,h4,h5,h6){-webkit-hyphens:manual;hyphens:manual}';

/** Weight from which browsers synthesize bold when the family has no such face. */
const BOLD_WEIGHT = 600;
/**
 * The heaviest upright weight the heading family can show in this plan, or
 * undefined when that is unknown. A catalog family counts every weight it
 * has, so a bold the usage scan missed is not treated as missing. An
 * uploaded family counts its planned files. A font service publishes no
 * weights and a family outside the catalog loads 400–700.
 */
export function headingFamilyMaxWeight(plan: FontPlan | null | undefined): number | undefined {
  const entry = plan?.families.find(family => family.roles.includes('heading'));
  if (!entry || entry.source === 'service' || entry.source === 'system') return undefined;
  const catalog = entry.source === 'google' ? catalogFont(entry.family) : undefined;
  if (entry.source === 'google' && !catalog) return undefined;
  const weights = catalog ? [...catalog.weights, ...catalog.variable ?? []] : [...entry.weights, ...entry.variable?.weights ?? []];
  return weights.length ? Math.max(...weights) : undefined;
}

/**
 * Render version 33: when the heading family has no face of 600 or more,
 * headings show the heaviest face it has instead of the bold a browser
 * fakes by smearing the letters. Zero specificity: a style's own CSS wins.
 */
export function headingWeightSynthesisCss(plan: FontPlan | null | undefined, renderVersion: number): string {
  if (renderVersion < HEADING_SYNTHESIS_RENDER_VERSION) return '';
  const max = headingFamilyMaxWeight(plan);
  return max !== undefined && max < BOLD_WEIGHT ? ':where(h1,h2,h3,h4,h5,h6){font-synthesis-weight:none}' : '';
}

export function siteThemeCss(settings: Pick<import('./types.js').SiteSettings, 'colors' | 'fonts'> & { render_version?: unknown; design_scales?: DesignScales; typography?: TypographySettings; responsive_breakpoints?: import('./breakpoints.js').ResponsiveBreakpoints | null; content_widths?: unknown; font_plan?: FontPlan | null }): string {
  // Every value is checked here as well as on write: this text is emitted inside a <style> element.
  const stored = (settings.colors ?? {}) as Partial<Record<string, unknown>>;
  const colors = Object.fromEntries(THEME_COLOR_KEYS.map(key => [key, themeColor(stored[key])])) as Partial<Record<(typeof THEME_COLOR_KEYS)[number], string>>;
  const surfaceHover = stored.surface_hover && validColor(stored.surface_hover) ? stored.surface_hover : undefined;
  const fonts = settings.fonts ?? ({} as Partial<import('./types.js').SiteSettings['fonts']>);
  const sizeBase = themeSizeBase(fonts.size_base);
  const fluid = resolveRenderVersion(settings.render_version) >= 10;
  // Version 14: phones use a gentler type ratio unless the site chose one, so headings stay balanced.
  const validTypography = settings.typography && !typographyError(settings.typography) ? settings.typography : undefined;
  const phoneTypography = resolveRenderVersion(settings.render_version) >= 14 && validTypography?.ratio_mobile === undefined
    ? { ...validTypography, ratio_mobile: PHONE_TYPE_RATIO } : settings.typography;
  const scales = resolvedDesignScales(settings.design_scales, phoneTypography, fluid, sizeBase as number, resolveRenderVersion(settings.render_version) >= SMALL_TEXT_FLOOR_RENDER_VERSION);
  const typography = { ...TYPOGRAPHY_DEFAULTS, ...(!typographyError(settings.typography) ? settings.typography : {}) };
  // Version 14: a webfont name always carries the fallback stack, so text styled with var(--font-*) never shows the browser's default serif.
  const v14 = resolveRenderVersion(settings.render_version) >= 14;
  // Version 15: a family copied with the publication also has its own metric-matched fallback face.
  const v15 = resolveRenderVersion(settings.render_version) >= FONT_PLAN_RENDER_VERSION;
  const ownFallback = (family: string) => {
    const face = v15 ? plannedFallbackFace(settings.font_plan, family) : null;
    return face ? `${fontFamilyCss(face)}, ` : '';
  };
  const withFallback = (family: string) => v14 && !isSystemFont(family) ? `${fontFamilyCss(family)}, ${ownFallback(family)}'tr-fallback', ${SYSTEM_FONT_STACK}` : fontFamilyCss(family);
  const roleFonts = v15 ? `\n  --font-display:${fonts.display ? withFallback(fonts.display) : 'var(--font-heading)'};\n  --font-accent:${fonts.accent ? withFallback(fonts.accent) : 'var(--font-body)'};` : '';
  return styleElementText(`:root{
  --color-primary:${colors.primary};
  --color-secondary:${colors.secondary};
  --color-accent:${colors.accent};
  --color-background:${colors.background};
  --color-surface:${colors.surface ?? '#f8fafc'};
  --color-surface-hover:${surfaceHover ?? 'color-mix(in srgb,var(--color-surface) 92%,var(--color-text))'};
  --color-text:${colors.text};
  --color-text-light:${colors.text_light ?? '#64748b'};${resolveRenderVersion(settings.render_version) >= OWN_PALETTE_RENDER_VERSION ? ownColorsCss(stored) : ''}
  --font-heading:${withFallback(fonts.heading ?? 'Inter')};
  --font-body:${withFallback(fonts.body ?? 'Inter')};
  --font-mono:${fonts.mono ? fontFamilyCss(fonts.mono) : 'ui-monospace'};${roleFonts}
  ${designScalesCss(scales)}${fluid ? `\n  --type-rhythm:${typography.rhythm};\n  --measure-prose:${proseMeasureCss(typography.line_length)};\n  --section-padding:var(--space-xl);\n  --spacing-xs:var(--space-xs);--spacing-sm:var(--space-sm);--spacing-md:var(--space-md);--spacing-lg:var(--space-lg);--spacing-xl:var(--space-xl);` : ''}
  --font-size-base:${sizeBase}px;${v14 ? `\n  ${contentWidthsCss(settings.content_widths)}` : ''}
}${responsiveDesignScalesCss(scales, resolveBreakpointWidths(settings.responsive_breakpoints))}${fluid ? ':where([data-block=prose]){max-inline-size:var(--measure-prose)}' : ''}${fontSmoothingCss(fonts.smoothing, resolveRenderVersion(settings.render_version))}${v15 ? FONT_ROLE_CSS : ''}${resolveRenderVersion(settings.render_version) >= HEADING_WRAP_RENDER_VERSION ? HEADING_MANUAL_HYPHENS_CSS : resolveRenderVersion(settings.render_version) >= HEADING_HYPHENS_RENDER_VERSION ? HEADING_HYPHENS_CSS : ''}${headingWeightSynthesisCss(settings.font_plan, resolveRenderVersion(settings.render_version))}`);
}

/** Webfont families a site loads from Google Fonts (system families excluded). */
export function webFontFamilies(heading: string, body: string, mono?: string): string[] {
  return Array.from(new Set([heading, body, mono].filter((value): value is string => !!value && !isSystemFont(value))));
}

/** The Google Fonts stylesheet for these families, or null when only system fonts are used. */
export function googleFontsCssUrl(families: string[]): string | null {
  if (!families.length) return null;
  return `https://fonts.googleapis.com/css2?${families.map(family => `family=${encodeURIComponent(family)}:wght@400;500;600;700`).join('&')}&display=swap`;
}

export type FontDelivery = 'self_hosted' | 'google';
/**
 * How a published site delivers its webfonts. Self-hosted is the default: the
 * build copies the font files to the site's own origin, so a visitor's browser
 * never contacts Google before consent. `google` keeps the Google Fonts CDN.
 */
export function fontDelivery(fonts: { delivery?: unknown } | undefined): FontDelivery {
  return fonts?.delivery === 'google' ? 'google' : 'self_hosted';
}
/** Same-origin stylesheet a self-hosted publication links instead of Google Fonts. */
export const SELF_HOSTED_FONTS_CSS_PATH = '/_typeroll/fonts/fonts.css';
export const SELF_HOSTED_FONTS_DIRECTORY = '/_typeroll/fonts/';
const SELF_HOSTED_FONT_FILE = /^\/_typeroll\/fonts\/[a-f0-9]{32}\.(?:woff2|woff|ttf|otf)$/;
/** A file the publication copied to its own origin (content-hash name). */
export const isSelfHostedFontFile = (url: string) => SELF_HOSTED_FONT_FILE.test(url);

/**
 * The self-hosted font markup of a published page's <head>: files to preload
 * and the @font-face rules to inline instead of linking fonts.css (null:
 * link it). Versions 15–28 preload the body file only. From 29 up to three
 * files (fontPreloads) and the inlined rules, when the frozen plan carries
 * them; a plan frozen by an older Core keeps the single preload and the link.
 * The rules travel in publication data, so they are checked again here.
 */
export function selfHostedFontHead(plan: FontPlan | null | undefined, renderVersion: number): { preloads: string[]; facesCss: string | null } {
  if (!plan || renderVersion < FONT_PLAN_RENDER_VERSION) return { preloads: [], facesCss: null };
  const single = plan.preload?.startsWith(SELF_HOSTED_FONTS_DIRECTORY) ? [plan.preload] : [];
  if (renderVersion < INLINE_FONT_FACES_RENDER_VERSION) return { preloads: single, facesCss: null };
  const preloads = Array.isArray(plan.preloads)
    ? plan.preloads.filter(url => typeof url === 'string' && isSelfHostedFontFile(url) && url.endsWith('.woff2')).slice(0, MAX_FONT_PRELOADS)
    : single;
  return { preloads, facesCss: typeof plan.faces_css === 'string' ? inlineFontFacesCss(plan.faces_css, isSelfHostedFontFile) : null };
}
const GSTATIC_URL = /url\((['"]?)(https:\/\/fonts\.gstatic\.com\/[^'")\s]+)\1\)/g;
/** Font file URLs in a Google Fonts stylesheet; only fonts.gstatic.com is accepted. */
export function googleFontFileUrls(css: string): string[] {
  return Array.from(new Set(Array.from(css.matchAll(GSTATIC_URL), match => match[2])));
}
/** Rewrite Google font file URLs to their same-origin copies; unknown URLs are dropped with their rule. */
export function rewriteGoogleFontCss(css: string, localPaths: Map<string, string>): string {
  const rules = css.match(/@font-face\s*\{[^}]*\}/g) ?? [];
  return rules.flatMap(rule => {
    const urls = Array.from(rule.matchAll(GSTATIC_URL), match => match[2]);
    if (!urls.length || urls.some(url => !localPaths.has(url))) return [];
    return [rule.replace(GSTATIC_URL, (_, _quote, url) => `url(${localPaths.get(url)})`)];
  }).join('\n');
}

const WEBFONT_FALLBACK_FACE = "@font-face{font-family:'tr-fallback';src:local('Arial');size-adjust:107%;ascent-override:90%;descent-override:22%;line-gap-override:0%}";

/**
 * CLS guard used while a webfont loads: a size-adjusted Arial stands in with
 * Inter-like metrics. Published pages and preview emit the same rule.
 */
/**
 * From render version 14 the fallback also has a bold face, so headings stay
 * bold while the webfont loads (before, headings skipped the fallback).
 */
export function webfontFallbackCss(renderVersion: number, plan?: FontPlan | null): string {
  if (renderVersion >= FONT_PLAN_RENDER_VERSION && plan) return `${webfontFallbackCss(14)}${fontFallbackFacesCss(plan)}`;
  // From 14 only the faces: every --font-* already ends in 'tr-fallback' (siteThemeCss),
  // and this style is not in a cascade layer, so a body or h1–h6 rule here would
  // override every layered font rule, such as a card title set to the body font.
  return renderVersion >= 14
    ? `${WEBFONT_FALLBACK_FACE}@font-face{font-family:'tr-fallback';src:local('Arial Bold'),local('Arial-BoldMT');font-weight:600 900;size-adjust:107%;ascent-override:90%;descent-override:22%;line-gap-override:0%}`
    : WEBFONT_FALLBACK_CSS;
}

export const WEBFONT_FALLBACK_CSS = "@font-face{font-family:'tr-fallback';src:local('Arial');size-adjust:107%;ascent-override:90%;descent-override:22%;line-gap-override:0%}body{font-family:var(--font-body),'tr-fallback',-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif}h1,h2,h3,h4,h5,h6{font-family:var(--font-heading),'tr-fallback',-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif}";
