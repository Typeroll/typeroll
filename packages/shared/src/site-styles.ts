/**
 * Site style library: named, author-created styles stored in
 * `SiteSettings.styles`. See docs/plans/design-system-and-render-versions.md.
 *
 * - Element roles (body, h1–h6, link) style every matching element on the
 *   site. They are emitted as CSS custom properties that platform CSS reads
 *   with its previous values as fallbacks, so a site without styles renders
 *   exactly as before.
 * - Every other style is a class (`s-<id>`) an author selects on a block.
 *   The class lands on the block's semantic element.
 *
 * Values are structured and validated; no style can inject arbitrary CSS
 * except the optional `css` field, which is scoped to the style's selector.
 */

import type { BreakpointWidths } from './breakpoints.js';
import { apcaContrast, contrastRatio, formatContrast, onColorApca, onColorWcag, parseColor, textContrast, ON_DARK, ON_LIGHT, type TextContrast, type TextSpec, type TextUse } from './contrast.js';

export const STYLE_ELEMENT_ROLES = ['body', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'link'] as const;
export type StyleElementRole = typeof STYLE_ELEMENT_ROLES[number];
/** Standard class roles: created by default, chosen per block. */
export const STYLE_CLASS_ROLES = ['lead', 'eyebrow', 'small', 'quote', 'button', 'button_secondary', 'section'] as const;
export type StyleClassRole = typeof STYLE_CLASS_ROLES[number];
export type StyleRole = StyleElementRole | StyleClassRole;

/**
 * Kinds of element a style can be chosen for: a block's `style` field
 * (`style_target`) and a block part (`BlockPart.target`, block-parts.ts)
 * list the styles of their kind.
 */
export const STYLE_TARGETS = ['text', 'heading', 'list', 'button', 'container', 'link', 'image'] as const;
export type StyleTarget = typeof STYLE_TARGETS[number];

export const STYLE_BREAKPOINTS = ['tablet', 'laptop', 'desktop', 'wide'] as const;
export type StyleBreakpoint = typeof STYLE_BREAKPOINTS[number];

export { PALETTE_TOKENS, ON_COLOR_TOKENS, COLOR_TOKENS } from './design-tokens.js';
import { PALETTE_TOKENS, ON_COLOR_TOKENS, COLOR_TOKENS, TOKEN_SCALES, colorCss as siteColorCss, isOwnColorName, validColor, scaleCss, scaleValue, spacingCss } from './design-tokens.js';
import { heroVideoFile, mediaAddress, videoFileAddress } from './block-media.js';
import { BUTTON_SURFACE_COLORS_RENDER_VERSION, HEADING_LEADING_RENDER_VERSION, OWN_PALETTE_RENDER_VERSION, OWN_TEXT_SIZE_RENDER_VERSION, STYLE_CSS_SIZE_RENDER_VERSION } from './render-version.js';

export interface StyleBorder {
  width?: string;
  style?: 'solid' | 'dashed' | 'dotted' | 'none';
  color?: string;
  sides?: 'all' | 'top' | 'right' | 'bottom' | 'left' | 'block' | 'inline';
}

export interface StyleProps {
  /** A font role; display and accent fall back to heading and body before render version 15. */
  font?: 'heading' | 'body' | 'mono' | 'display' | 'accent' | 'inherit';
  size?: string;
  weight?: number;
  line_height?: string;
  letter_spacing?: string;
  transform?: 'none' | 'uppercase' | 'lowercase' | 'capitalize';
  italic?: boolean;
  color?: string;
  background?: string;
  align?: 'left' | 'center' | 'right' | 'start' | 'end' | 'justify';
  decoration?: 'none' | 'underline';
  space_before?: string;
  space_after?: string;
  padding?: string;
  max_width?: string;
  radius?: string;
  border?: StyleBorder;
  /** 0 (invisible) to 1 (opaque). */
  opacity?: number;
  /** A shadow preset; `none` removes one the block draws (e.g. an outline button's inset ring). */
  shadow?: StyleShadow;
  /** Space between the children of a flex or grid element: one length, or row and column. */
  gap?: string;
}

/**
 * A button style's colours on one kind of surface (render version 37). Each
 * is a colour token, a colour or a colour of the site's own palette, as in
 * StyleProps; any left out is derived (see `buttonSurfaceColors`).
 */
export interface StyleSurfaceColors {
  background?: string;
  color?: string;
  hover_background?: string;
  hover_color?: string;
}

/** The colours a button style's dark-surface set (`on_dark`) holds. */
export const STYLE_SURFACE_COLOR_KEYS = ['background', 'color', 'hover_background', 'hover_color'] as const;

export const STYLE_SHADOWS = { none: 'none', sm: '0 1px 2px rgb(0 0 0 / .08)', md: '0 4px 12px rgb(0 0 0 / .12)', lg: '0 12px 32px rgb(0 0 0 / .16)' } as const;
export type StyleShadow = keyof typeof STYLE_SHADOWS;

export interface SiteStyle {
  /** Stable slug; the class is `s-<id>`. */
  id: string;
  /** Author-chosen display name. */
  name: string;
  /** Standard role, when this is one of the default styles. */
  role?: StyleRole;
  /** Block kinds that may select this style (ignored for element roles). */
  targets: StyleTarget[];
  description?: string;
  /** Mobile-first base values. */
  base: StyleProps;
  /** Overrides from each breakpoint upward. */
  at?: Partial<Record<StyleBreakpoint, StyleProps>>;
  hover?: Pick<StyleProps, 'color' | 'background' | 'decoration'>;
  /** Link role only: colour of visited links. Browsers allow only colours under `:visited`. */
  visited?: Pick<StyleProps, 'color'>;
  /**
   * Button styles only (render version 37): the colours on a dark surface, a
   * section or container whose background is dark or that is set to dark.
   * `base` and `hover` are the colours on light surfaces. Colours left out
   * are derived so text and background reach 4.5:1.
   */
  on_dark?: StyleSurfaceColors;
  /** Advanced CSS. `&` is the style's selector; only declarations and nested
   *  `&…` rules are allowed. */
  css?: string;
  /**
   * Block parts this style applies to on every instance by default, as
   * `<block type id>.<part name>` (e.g. `core/rich_heading.link`). An
   * instance's own choice (`part_styles`, or a style class on the element)
   * wins. See block-parts.ts.
   */
  parts?: string[];
  /**
   * Where the style's text sits when the style sets no background of its
   * own: a colour token or a hex colour, e.g. `primary` for text on a dark
   * band. Contrast checks only; it is never rendered or published.
   */
  surface?: string;
  updated_at?: string;
}

export const STYLE_ID_PATTERN = /^[a-z][a-z0-9-]{0,47}$/;
/** A block part reference: `<block type id>.<part name>`, e.g. `core/rich_heading.link`. */
export const BLOCK_PART_REF_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}(?:\/[a-z0-9][a-z0-9_-]{0,63})?\.[a-z][a-z0-9_]{0,31}$/;
/** Most block parts one style may apply to site-wide. */
export const MAX_STYLE_PARTS = 32;

const LENGTH = /^(?:0|-?(?:\d+|\d*\.\d+)(?:px|rem|em|%|vw|vh|ch))$/;
const CLAMP = /^(?:clamp|min|max)\([0-9a-z.%+\-*/,\s()]+\)$/;
const NUMBER = /^(?:\d+|\d*\.\d+)$/;

const isLength = (value: unknown): value is string => typeof value === 'string' && (LENGTH.test(value.trim()) || CLAMP.test(value.trim()));
const isColor = validColor;
const isSpacing = (value: unknown): value is string => typeof value === 'string' && value.trim().split(/\s+/).length <= 4 && value.trim().split(/\s+/).every(part => (isLength(part) || !!scaleValue('space', part)));

/** Every style property, in the order generated CSS writes them. */
export const STYLE_PROP_KEYS = ['font', 'size', 'weight', 'line_height', 'letter_spacing', 'transform', 'italic', 'color', 'background', 'align', 'decoration', 'space_before', 'space_after', 'padding', 'max_width', 'radius', 'border', 'opacity', 'shadow', 'gap'] as const;

/**
 * Which colours of the site's own palette (`colors.blush`) a style may name.
 * A write passes the site's names at its render version (ownColorNames: none
 * before version 23), so an unknown name is refused. `'any'` reads stored
 * styles without the palette: a name is kept, and renders only where the
 * site has the colour from version 23.
 */
export interface StyleValidationOptions {
  colorNames?: ReadonlySet<string> | 'any';
}

function propsErrors(props: unknown, where: string, colorNames?: StyleValidationOptions['colorNames']): string[] {
  if (props == null) return [];
  if (typeof props !== 'object' || Array.isArray(props)) return [`${where} must be an object`];
  const p = props as Record<string, unknown>;
  const errors: string[] = [];
  const known = new Set<string>(STYLE_PROP_KEYS);
  for (const key of Object.keys(p)) if (!known.has(key)) errors.push(`${where}.${key} is not a style property`);
  const check = (key: string, ok: (value: unknown) => boolean, expected: string) => {
    if (p[key] !== undefined && !ok(p[key])) errors.push(`${where}.${key} must be ${expected}`);
  };
  check('font', v => ['heading', 'body', 'mono', 'display', 'accent', 'inherit'].includes(v as string), 'heading, body, mono, display, accent or inherit');
  check('size', v => isLength(v) || !!scaleValue('type_size', v), 'a CSS length (px, rem, em, %, vw, ch) or clamp()');
  check('weight', v => Number.isInteger(v) && (v as number) >= 100 && (v as number) <= 900 && (v as number) % 100 === 0, '100–900 in steps of 100');
  check('line_height', v => typeof v === 'string' && (NUMBER.test(v) || isLength(v) || !!scaleValue('leading', v)), 'a number such as "1.5" or a length');
  check('letter_spacing', v => v === 'normal' || isLength(v), 'a length such as "0.08em" or "normal"');
  check('transform', v => ['none', 'uppercase', 'lowercase', 'capitalize'].includes(v as string), 'none, uppercase, lowercase or capitalize');
  check('italic', v => typeof v === 'boolean', 'true or false');
  const ownColor = (value: unknown) => isOwnColorName(value) && (colorNames === 'any' || !!colorNames?.has(value));
  const colorOk = (value: unknown) => isColor(value) || ownColor(value);
  const colorExpected = (value: unknown) => isOwnColorName(value)
    ? `a colour token (${COLOR_TOKENS.join(', ')}), a hex/rgb/hsl colour or a colour of the site's own palette; the site has no colour "${value}" usable by name (colors.${value}, render version ${OWN_PALETTE_RENDER_VERSION})`
    : `a colour token (${COLOR_TOKENS.join(', ')}) or a hex/rgb/hsl colour`;
  check('color', colorOk, colorExpected(p.color));
  check('background', colorOk, colorExpected(p.background));
  check('align', v => ['left', 'center', 'right', 'start', 'end', 'justify'].includes(v as string), 'left, center, right, start, end or justify');
  check('decoration', v => ['none', 'underline'].includes(v as string), 'none or underline');
  for (const key of ['space_before', 'space_after', 'max_width', 'radius']) check(key, v => isLength(v) || (['space_before', 'space_after'].includes(key) && !!scaleValue('space', v)), 'a CSS length or spacing step');
  check('padding', isSpacing, 'one to four CSS lengths');
  check('opacity', v => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1, 'a number from 0 to 1');
  check('shadow', v => typeof v === 'string' && Object.hasOwn(STYLE_SHADOWS, v), `one of ${Object.keys(STYLE_SHADOWS).join(', ')}`);
  check('gap', v => isSpacing(v) && (v as string).trim().split(/\s+/).length <= 2, 'one or two CSS lengths');
  if (p.border !== undefined) {
    const b = p.border as Record<string, unknown>;
    if (!b || typeof b !== 'object' || Array.isArray(b)) errors.push(`${where}.border must be an object`);
    else {
      if (b.width !== undefined && !isLength(b.width)) errors.push(`${where}.border.width must be a CSS length`);
      if (b.style !== undefined && !['solid', 'dashed', 'dotted', 'none'].includes(b.style as string)) errors.push(`${where}.border.style must be solid, dashed, dotted or none`);
      if (b.color !== undefined && !colorOk(b.color)) errors.push(`${where}.border.color must be a colour`);
      if (b.sides !== undefined && !['all', 'top', 'right', 'bottom', 'left', 'block', 'inline'].includes(b.sides as string)) errors.push(`${where}.border.sides must be all, top, right, bottom, left, block or inline`);
    }
  }
  return errors;
}

function cssFieldError(css: unknown): string | null {
  if (css === undefined || css === '') return null;
  if (typeof css !== 'string') return 'css must be a string';
  if (css.length > 8000) return 'css is limited to 8000 characters';
  if (/<|@import|@charset|expression\s*\(|javascript:|behavior\s*:/i.test(css)) return 'css may not contain markup, @import or script URLs';
  let depth = 0;
  for (const char of css) {
    if (char === '{') depth += 1;
    if (char === '}') depth -= 1;
    if (depth < 0) return 'css has an unmatched "}"';
  }
  if (depth !== 0) return 'css has an unmatched "{"';
  return null;
}

/** Validate an untrusted style. Returns the normalized style or errors. */
/** Every stored SiteStyle field. A publication projects all of them except updated_at (scripts/lib/static-publication.mjs). */
export const SITE_STYLE_FIELDS = ['id', 'name', 'role', 'targets', 'description', 'base', 'at', 'hover', 'visited', 'on_dark', 'css', 'parts', 'surface', 'updated_at'] as const;
/**
 * Stored style fields that never reach a publication: build engines older
 * than this Core refuse a style with a field they do not know.
 */
export const UNPUBLISHED_STYLE_FIELDS = ['surface', 'updated_at'] as const;
const SURFACE_HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;

export function validateSiteStyle(input: unknown, options: StyleValidationOptions = {}): { style?: SiteStyle; errors: string[] } {
  const { colorNames } = options;
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { errors: ['style must be an object'] };
  const s = input as Record<string, unknown>;
  const errors: string[] = [];
  const known = new Set<string>(SITE_STYLE_FIELDS);
  for (const key of Object.keys(s)) if (!known.has(key)) errors.push(`${key} is not a style field`);
  if (typeof s.id !== 'string' || !STYLE_ID_PATTERN.test(s.id)) errors.push('id must start with a letter and contain only a-z, 0-9 and - (max 48)');
  if (typeof s.name !== 'string' || !s.name.trim() || s.name.length > 80) errors.push('name is required (max 80 characters)');
  const roles: readonly string[] = [...STYLE_ELEMENT_ROLES, ...STYLE_CLASS_ROLES];
  if (s.role !== undefined && !roles.includes(s.role as string)) errors.push(`role must be one of ${roles.join(', ')}`);
  const targets = s.targets === undefined ? [] : s.targets;
  if (!Array.isArray(targets) || targets.some(t => !(STYLE_TARGETS as readonly string[]).includes(t))) errors.push(`targets must list ${STYLE_TARGETS.join(', ')}`);
  if (s.description !== undefined && (typeof s.description !== 'string' || s.description.length > 300)) errors.push('description must be text (max 300 characters)');
  errors.push(...propsErrors(s.base ?? {}, 'base', colorNames));
  if (s.at !== undefined) {
    if (!s.at || typeof s.at !== 'object' || Array.isArray(s.at)) errors.push('at must be an object');
    else for (const [bp, props] of Object.entries(s.at as Record<string, unknown>)) {
      if (!(STYLE_BREAKPOINTS as readonly string[]).includes(bp)) errors.push(`at.${bp} is not a breakpoint (${STYLE_BREAKPOINTS.join(', ')})`);
      else errors.push(...propsErrors(props, `at.${bp}`, colorNames));
    }
  }
  if (s.hover !== undefined) {
    errors.push(...propsErrors(s.hover, 'hover', colorNames));
    for (const key of Object.keys((s.hover ?? {}) as object)) if (!['color', 'background', 'decoration'].includes(key)) errors.push(`hover supports only color, background and decoration`);
  }
  if (s.visited !== undefined) {
    errors.push(...propsErrors(s.visited, 'visited', colorNames));
    for (const key of Object.keys((s.visited ?? {}) as object)) if (key !== 'color') errors.push('visited supports only color');
    if (s.role !== 'link') errors.push('visited applies to the link role only');
  }
  if (s.on_dark !== undefined) {
    if (!s.on_dark || typeof s.on_dark !== 'object' || Array.isArray(s.on_dark)) errors.push('on_dark must be an object with background, color, hover_background and hover_color');
    else {
      for (const [key, value] of Object.entries(s.on_dark as Record<string, unknown>)) {
        if (!(STYLE_SURFACE_COLOR_KEYS as readonly string[]).includes(key)) errors.push(`on_dark.${key} is not a colour of the set; on_dark has ${STYLE_SURFACE_COLOR_KEYS.join(', ')}`);
        else if (value !== undefined) errors.push(...propsErrors({ color: value }, 'on_dark', colorNames).map(error => error.replace('on_dark.color', `on_dark.${key}`)));
      }
      if (!isButtonStyle({ role: s.role as StyleRole | undefined, targets: Array.isArray(targets) ? targets as StyleTarget[] : [] })) errors.push('on_dark applies to button styles only: add button to targets');
    }
  }
  const cssError = cssFieldError(s.css);
  if (cssError) errors.push(cssError);
  if (s.parts !== undefined) {
    if (!Array.isArray(s.parts) || s.parts.length > MAX_STYLE_PARTS) errors.push(`parts must be a list of at most ${MAX_STYLE_PARTS} block parts`);
    else {
      for (const ref of s.parts) if (typeof ref !== 'string' || !BLOCK_PART_REF_PATTERN.test(ref)) errors.push(`parts: ${JSON.stringify(ref)} is not a block part; write <block type>.<part>, e.g. core/rich_heading.link (read_block_type lists a block's parts)`);
      if (s.role && (STYLE_ELEMENT_ROLES as readonly string[]).includes(s.role as string) && s.parts.length) errors.push(`parts: a ${s.role} element role already styles every matching element; give the part a class style instead`);
    }
  }
  if (s.surface !== undefined && !((COLOR_TOKENS as readonly unknown[]).includes(s.surface) || (typeof s.surface === 'string' && SURFACE_HEX.test(s.surface)))) {
    errors.push(`surface must be a colour token (${COLOR_TOKENS.join(', ')}) or a hex colour such as "#0b1f3a": the background the style's text is checked against`);
  }
  if (errors.length) return { errors };
  return {
    errors: [],
    style: {
      id: s.id as string,
      name: (s.name as string).trim(),
      ...(s.role ? { role: s.role as StyleRole } : {}),
      targets: [...new Set(targets as StyleTarget[])],
      ...(s.description ? { description: s.description as string } : {}),
      base: (s.base ?? {}) as StyleProps,
      ...(s.at ? { at: s.at as SiteStyle['at'] } : {}),
      ...(s.hover ? { hover: s.hover as SiteStyle['hover'] } : {}),
      ...(s.visited ? { visited: s.visited as SiteStyle['visited'] } : {}),
      ...(onDarkOf(s.on_dark) ? { on_dark: onDarkOf(s.on_dark) } : {}),
      ...(s.css ? { css: s.css as string } : {}),
      ...(Array.isArray(s.parts) && s.parts.length ? { parts: [...new Set(s.parts as string[])] } : {}),
      ...(typeof s.surface === 'string' ? { surface: s.surface } : {}),
      ...(typeof s.updated_at === 'string' ? { updated_at: s.updated_at } : {}),
    },
  };
}

/** The set colours of a validated `on_dark`, or undefined when it sets none. */
function onDarkOf(value: unknown): StyleSurfaceColors | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const set = Object.fromEntries(STYLE_SURFACE_COLOR_KEYS.flatMap(key => typeof (value as Record<string, unknown>)[key] === 'string' ? [[key, (value as Record<string, string>)[key]]] : []));
  return Object.keys(set).length ? set as StyleSurfaceColors : undefined;
}

/** A style for buttons: a standard button role, or one that targets buttons. */
export function isButtonStyle(style: Pick<SiteStyle, 'role' | 'targets'>): boolean {
  return style.role === 'button' || style.role === 'button_secondary' || (style.targets ?? []).includes('button');
}

/** Errors that concern the library as a whole (duplicate ids, roles or block parts). */
export function siteStyleLibraryErrors(styles: SiteStyle[]): string[] {
  const errors: string[] = [];
  const ids = new Set<string>();
  const roles = new Set<string>();
  const parts = new Map<string, string>();
  for (const style of styles) {
    if (ids.has(style.id)) errors.push(`Duplicate style id "${style.id}"`);
    ids.add(style.id);
    if (style.role) {
      if (roles.has(style.role)) errors.push(`More than one style has the role "${style.role}"`);
      roles.add(style.role);
    }
    for (const ref of style.parts ?? []) {
      const owner = parts.get(ref);
      if (owner) errors.push(`Both "${owner}" and "${style.id}" apply to the block part ${ref}; a part takes one site-wide style`);
      else parts.set(ref, style.id);
    }
  }
  return errors;
}

// ── Colour and contrast ─────────────────────────────────────────────────

export type PaletteToken = typeof PALETTE_TOKENS[number];
export type OnColorToken = typeof ON_COLOR_TOKENS[number];
/** Palette colours plus the optional explicit text colours on primary, secondary and accent. */
export type SiteColors = Partial<Record<PaletteToken | OnColorToken, string>>;

/**
 * From this render version the automatic on_* text colour is chosen by APCA
 * instead of the WCAG 2 ratio. An explicit `colors.on_*` applies on every
 * version.
 */
export const APCA_ON_COLOR_RENDER_VERSION = 8;

const ON_COLOR_VALUE = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;

/** An explicit on_* colour: an opaque hex colour (#rgb or #rrggbb), so its contrast can be measured. */
export function isOnColorValue(value: unknown): value is string {
  return typeof value === 'string' && ON_COLOR_VALUE.test(value.trim());
}

/** The palette colour an on_* token is text on: on_primary → primary. */
export function onColorBase(token: OnColorToken): PaletteToken {
  return token.slice(3) as PaletteToken;
}

/**
 * Near-black or white, whichever reads better on `background`: by the WCAG 2
 * ratio before render version 8 (the output those versions always had), by
 * APCA from version 8. WCAG 2 overrates dark text on mid-dark saturated
 * colours: on #00a19c it picks #111827 (5.56:1, Lc 44) over white (3.19:1,
 * Lc 63.9).
 */
export function onColor(background: string | undefined, renderVersion = 1): string {
  return renderVersion >= APCA_ON_COLOR_RENDER_VERSION ? onColorApca(background) : onColorWcag(background);
}

/** The text colour an on_* token renders with: the site's explicit choice, else the automatic one. */
export function onColorValue(token: OnColorToken, colors: SiteColors, renderVersion = 1): string {
  const explicit = colors[token];
  return isOnColorValue(explicit) ? explicit.trim() : onColor(colors[onColorBase(token)], renderVersion);
}

/** Resolve a style colour (token or literal) to a concrete colour string. */
export function resolveStyleColor(value: string | undefined, colors: SiteColors, renderVersion = 1): string | undefined {
  if (!value) return undefined;
  if ((ON_COLOR_TOKENS as readonly string[]).includes(value)) return onColorValue(value as OnColorToken, colors, renderVersion);
  if ((PALETTE_TOKENS as readonly string[]).includes(value)) return colors[value as PaletteToken];
  // From render version 23 a colour of the site's own palette is used by name.
  if (renderVersion >= OWN_PALETTE_RENDER_VERSION && isOwnColorName(value)) {
    const own = (colors as unknown as Record<string, unknown>)[value];
    return typeof own === 'string' ? own : undefined;
  }
  return value;
}

/**
 * A style's text size in px, for the contrast it needs, or null (16px is
 * then assumed). A named step (xl) is its size on the standard scale
 * (TOKEN_SCALES, 24px for xl), and clamp(), min() or max() its first length,
 * the smallest a fluid size starts from.
 */
function pxSize(size: string | undefined): number | null {
  if (!size) return null;
  const value = size.trim();
  if (Object.hasOwn(TOKEN_SCALES.type_size, value)) return pxSize(TOKEN_SCALES.type_size[value as keyof typeof TOKEN_SCALES.type_size]);
  const fluid = value.match(/^(?:clamp|min|max)\(\s*(\d*\.?\d+(?:px|rem|em))\s*,/);
  if (fluid) return pxSize(fluid[1]);
  const m = value.match(/^(\d*\.?\d+)(px|rem|em)$/);
  if (!m) return null;
  return m[2] === 'px' ? Number(m[1]) : Number(m[1]) * 16;
}

const HEADING_ROLES: readonly string[] = ['h1', 'h2', 'h3', 'h4', 'h5', 'h6'];

/**
 * How a style's text is read, for the contrast it needs. Headings, eyebrows
 * and buttons are non-body text; small text is secondary (sub-fluent); body
 * text, leads, quotes, links and sections are body text. A style without a
 * standard role is non-body text only when it can be chosen for headings and
 * buttons alone.
 */
export function styleTextUse(style: Pick<SiteStyle, 'role' | 'targets'>): TextUse {
  const role = style.role ?? '';
  if (HEADING_ROLES.includes(role) || ['eyebrow', 'button', 'button_secondary'].includes(role)) return 'content';
  if (role === 'small') return 'sub_fluent';
  if (role) return 'body';
  return style.targets.length && style.targets.every(target => target === 'heading' || target === 'button') ? 'content' : 'body';
}

export interface StyleContrastOptions {
  /** Site render version: decides the automatic on_* colours. */
  renderVersion?: number;
  /**
   * Where the style's text sits besides the site background: one entry per
   * block part it styles (see `partContrastSurfaces` in block-parts.ts). A
   * surface gives the text and background colour the part has when the style
   * sets neither, and how its text is read.
   */
  surfaces?: readonly StyleContrastSurface[];
  /** Measure only on `surfaces`, not also as a class style on the site background. */
  surfacesOnly?: boolean;
}

/** The text and background a style's text has where it is used, when the style sets neither. */
export interface StyleContrastSurface {
  /** Shown in messages, e.g. `core/hero.primary_button`. */
  label: string;
  /** Colour token or colour of the text when the style sets none (default `text`). */
  color?: string;
  /** Colour token or colour behind the text when the style sets none (default `background`). */
  background?: string;
  /** How the text is read; defaults to the style's own use (`styleTextUse`). */
  use?: TextUse;
}

export interface StyleContrastReport {
  /** Fails both APCA and WCAG 2 AA: the style is refused. */
  errors: string[];
  /** Fails APCA but meets WCAG 2 AA: accepted, reported. */
  warnings: string[];
}

/**
 * Text contrast of a style against the site's colours, at every breakpoint
 * and on hover.
 *
 * APCA decides (`requiredContrast`, by the text's use, size and weight). A
 * style that misses its APCA level but meets WCAG 2 AA is accepted with a
 * warning: WCAG 2 AA is the legal baseline many sites must meet, and every
 * style accepted before APCA stays accepted. A style that fails both is
 * clearly unreadable and refused. Messages give both measures.
 *
 * With `surfaces`, the style is also measured where each block part it
 * styles sits, e.g. on a primary button's `primary` background unless the
 * style sets its own.
 */
export function styleContrastReport(style: SiteStyle, colors: SiteColors, opts: StyleContrastOptions = {}): StyleContrastReport {
  const renderVersion = opts.renderVersion ?? 1;
  const report: StyleContrastReport = { errors: [], warnings: [] };
  const ownUse = styleTextUse(style);
  const defaultWeight = HEADING_ROLES.includes(style.role ?? '') ? 700 : 400;
  const reported = new Set<string>();
  const check = (where: string, colorToken: string, backgroundToken: string, props: StyleProps, use: TextUse) => {
    const fg = resolveStyleColor(colorToken, colors, renderVersion);
    const bg = resolveStyleColor(backgroundToken, colors, renderVersion);
    const measured = textContrast(fg, bg, { use, px: pxSize(props.size), weight: props.weight ?? defaultWeight });
    if (!measured || measured.apca_pass) return;
    const { required } = measured;
    const pair = `${style.name} (${where}): ${measured.text} on ${measured.background} is ${formatContrast(measured)}`;
    if (reported.has(pair)) return;
    reported.add(pair);
    if (!measured.wcag_pass) {
      // Measured on the site background because the style names no background: it may be meant for a dark band.
      const onPage = backgroundToken === 'background' && !props.background && !style.surface && !where.includes(' on ');
      const fix = onPage
        ? ` Choose a text colour with more contrast, give the style a background, or, if it is only used on another background such as a dark band, set its surface to that colour (e.g. surface: "primary"; checks only, never rendered).`
        : ' Choose a text colour with more contrast or a different background.';
      report.errors.push(`${pair}. ${required.label} needs APCA Lc ${required.lc} or WCAG 2 ${required.wcag}:1.${fix}`);
      return;
    }
    let hint = '';
    if ((ON_COLOR_TOKENS as readonly string[]).includes(colorToken) && !isOnColorValue(colors[colorToken as OnColorToken])) {
      const apcaChoice = onColor(bg, APCA_ON_COLOR_RENDER_VERSION);
      if (apcaChoice !== fg) hint = ` Render version ${APCA_ON_COLOR_RENDER_VERSION} chooses ${apcaChoice} for ${colorToken} here; or set colors.${colorToken}.`;
    }
    report.warnings.push(`${pair}: below APCA Lc ${required.lc} for ${required.label}, accepted because it meets WCAG 2 AA (${required.wcag}:1).${hint}`);
  };
  const surfaces: Array<{ label?: string; color: string; background: string; use: TextUse }> = [
    // `surface`: where the style's text sits when it sets no background (checks only).
    ...(opts.surfacesOnly && opts.surfaces?.length ? [] : [{ color: 'text', background: style.surface ?? 'background', use: ownUse }]),
    ...(opts.surfaces ?? []).map(surface => ({ label: surface.label, color: surface.color ?? 'text', background: surface.background ?? 'background', use: surface.use ?? ownUse })),
  ];
  const layers: [string, StyleProps][] = [['base', style.base], ...STYLE_BREAKPOINTS.filter(bp => style.at?.[bp]).map(bp => [bp, style.at![bp]!] as [string, StyleProps])];
  for (const surface of surfaces) {
    const at = (where: string) => surface.label ? `${where} on ${surface.label}` : where;
    let props: StyleProps = {};
    for (const [where, layer] of layers) {
      props = { ...props, ...layer };
      check(at(where), props.color ?? surface.color, props.background ?? surface.background, props, surface.use);
    }
    if (style.visited?.color) check(at('visited'), style.visited.color, props.background ?? surface.background, props, surface.use);
    if (style.hover?.color || style.hover?.background) {
      check(at('hover'), style.hover.color ?? props.color ?? surface.color, style.hover.background ?? props.background ?? surface.background, props, surface.use);
    }
  }
  return report;
}

/** Contrast errors for a style: text that fails both APCA and WCAG 2 AA. See `styleContrastReport`. */
export function styleContrastErrors(style: SiteStyle, colors: SiteColors, opts: StyleContrastOptions = {}): string[] {
  return styleContrastReport(style, colors, opts).errors;
}

export interface OnColorContrast extends TextContrast {
  token: OnColorToken;
  /** True when the site set the colour; false for the automatic choice. */
  explicit: boolean;
}

/**
 * The on_* text colours a site renders with and their contrast on their
 * palette colour, measured as text on a button (16px at weight 600, APCA
 * Lc 60).
 */
export function onColorContrasts(colors: SiteColors, renderVersion = 1): OnColorContrast[] {
  return ON_COLOR_TOKENS.flatMap(token => {
    const measured = textContrast(onColorValue(token, colors, renderVersion), colors[onColorBase(token)], ON_COLOR_TEXT);
    return measured ? [{ ...measured, token, explicit: isOnColorValue(colors[token]) }] : [];
  });
}

/** The text on_* colours are measured for: button text, 16px at weight 600. */
export const ON_COLOR_TEXT: TextSpec = { use: 'content', px: 16, weight: 600 };

/**
 * Warnings for explicit on_* colours that do not reach the button level
 * (APCA Lc 60 at 16px/600). The colour is kept: it is the site's choice.
 */
export function onColorWarnings(colors: SiteColors, renderVersion = 1): string[] {
  return onColorContrasts(colors, renderVersion).filter(item => item.explicit && !item.apca_pass).map(item => {
    const automatic = onColor(item.background, renderVersion);
    const alternative = automatic.toLowerCase() === item.text.toLowerCase() ? '' : ` The automatic choice would be ${automatic} (${formatContrast({ lc: apcaContrast(automatic, item.background) ?? 0, wcag: contrastRatio(automatic, item.background) ?? 0 })}).`;
    return `colors.${item.token} ${item.text} on ${onColorBase(item.token)} ${item.background} is ${formatContrast(item)}, below APCA Lc ${item.required.lc} for ${item.required.label} such as buttons.${alternative}`;
  });
}

// ── Button colours per surface (render version 37) ──────────────────────

/** A section's or container's surface for buttons: automatic (from its background), light or dark. */
export const SURFACE_TONES = ['auto', 'light', 'dark'] as const;
export type SurfaceTone = typeof SURFACE_TONES[number];

/** WCAG 2 ratio every derived dark-surface pair reaches, and the level below which an author's own pair is reported. */
export const BUTTON_SURFACE_CONTRAST = 4.5;
/** WCAG 2 ratio between a derived hover background and its resting background, so hover visibly changes the button. */
export const BUTTON_HOVER_CHANGE = 1.2;

/** An opaque colour whose contrast can be measured, as #rrggbb, or null. */
function measurable(value: string | undefined, colors: SiteColors, renderVersion: number): string | null {
  const rgba = parseColor(resolveStyleColor(value, colors, renderVersion));
  if (!rgba || rgba[3] < 1) return null;
  return `#${rgba.slice(0, 3).map(channel => Math.round(channel).toString(16).padStart(2, '0')).join('')}`;
}

const ratio = (a: string | null, b: string | null) => a && b ? contrastRatio(a, b) ?? 0 : 0;

/**
 * Whether a background is a light or a dark surface for buttons, or null when
 * it cannot be measured (a gradient stop, an image, an unknown colour). It is
 * dark when white text is the better choice on it, by the measure that picks
 * the site's automatic on_* colours (APCA from render version 8), and white
 * also reaches 4.5:1 on it; so derived dark-surface colours always read.
 */
export function surfaceToneOf(background: string | undefined, colors: SiteColors, renderVersion: number): 'light' | 'dark' | null {
  const bg = measurable(background, colors, renderVersion);
  if (!bg) return null;
  return onColor(bg, renderVersion) === ON_DARK && ratio(ON_DARK, bg) >= BUTTON_SURFACE_CONTRAST ? 'dark' : 'light';
}

/**
 * The surface a section or container gives the buttons in it: its own choice
 * (`surface_tone` light or dark), else measured from its background colour,
 * else from both stops of its gradient when they agree. Null when it has no
 * background to measure: it then takes the surface around it.
 */
export function blockSurfaceTone(data: { surface_tone?: unknown; background?: unknown; background_gradient?: unknown }, colors: SiteColors, renderVersion: number): 'light' | 'dark' | null {
  if (data.surface_tone === 'light' || data.surface_tone === 'dark') return data.surface_tone;
  if (typeof data.background === 'string' && data.background.trim() && !data.background.includes('{{')) return surfaceToneOf(data.background.trim(), colors, renderVersion);
  const gradient = data.background_gradient as { from?: unknown; to?: unknown } | undefined;
  if (gradient && typeof gradient === 'object' && typeof gradient.from === 'string' && typeof gradient.to === 'string') {
    const from = surfaceToneOf(gradient.from, colors, renderVersion);
    return from && from === surfaceToneOf(gradient.to, colors, renderVersion) ? from : null;
  }
  return null;
}

/** A colour laid over a block's background or media: its colour, its opacity (0–1) and whether it covers the block evenly. */
export interface SurfaceOverlay {
  color: string;
  opacity: number;
  even: boolean;
}

/**
 * The surface under an overlay (render version 37). `base` is the block's
 * background colour; without one that can be measured (an image, a video or
 * the surface around lies under the overlay) the overlay counts only when it
 * is dark over white, the lightest anything under it can be. An overlay that
 * does not cover evenly counts only when the covered and uncovered parts agree.
 */
export function overlaidSurfaceTone(base: string | undefined, overlay: SurfaceOverlay | null, colors: SiteColors, renderVersion: number): 'light' | 'dark' | null {
  const paper = base ? measurable(base, colors, renderVersion) : null;
  const opacity = overlay && Number.isFinite(overlay.opacity) ? Math.min(1, Math.max(0, overlay.opacity)) : 0;
  if (!overlay || opacity === 0) return paper ? surfaceToneOf(paper, colors, renderVersion) : null;
  const layer = parseColor(overlay.color);
  if (!layer) return null;
  const ink = `#${layer.slice(0, 3).map(channel => Math.round(channel).toString(16).padStart(2, '0')).join('')}`;
  const amount = layer[3] * opacity;
  if (!paper) return overlay.even && surfaceToneOf(mix('#ffffff', ink, amount), colors, renderVersion) === 'dark' ? 'dark' : null;
  const covered = surfaceToneOf(mix(paper, ink, amount), colors, renderVersion);
  return overlay.even || covered === surfaceToneOf(paper, colors, renderVersion) ? covered : null;
}

const filled = (value: unknown) => typeof value === 'string' && !!value.trim() && !value.includes('{{');
/** Every value of a field that may differ per screen size. */
const everyValue = (value: unknown): unknown[] => value && typeof value === 'object' && !Array.isArray(value) ? Object.values(value) : [value];

/**
 * The surface a hero gives its buttons (render version 37): `surface_tone`,
 * else its background colour under its overlay (overlay_opacity, in
 * overlay_color or the default half-black). Over its image (layout Image
 * behind the text) or background video only a dark, even overlay counts.
 * Null with a plate behind the text, whose colours the buttons sit on.
 */
export function heroSurfaceTone(data: Record<string, unknown>, colors: SiteColors, renderVersion: number, motion?: unknown): 'light' | 'dark' | null {
  if (data.surface_tone === 'light' || data.surface_tone === 'dark') return data.surface_tone;
  if (filled(data.text_panel) && data.text_panel !== 'none') return null;
  const video = motion !== 'reduced' && !!heroVideoFile(data.video_url);
  const image = !!mediaAddress(data.image) && everyValue(data.layout).includes('full-image');
  const opacity = Number(data.overlay_opacity ?? 0) / 100;
  const color = filled(data.overlay_color) ? String(data.overlay_color).trim() : 'rgba(0,0,0,0.5)';
  const even = !['gradient', 'spot'].includes(String(data.overlay_style));
  return overlaidSurfaceTone(video || image || !filled(data.background) ? undefined : String(data.background).trim(), { color, opacity, even }, colors, renderVersion);
}

/**
 * The surface a call to action gives its buttons (render version 37):
 * `surface_tone`, else its background colour, the primary colour when it
 * sets none. Over its background video only a dark, even darkening
 * (background_overlay, in overlay_color or black) counts; over its
 * background image without one it is not measured.
 */
export function ctaSurfaceTone(data: Record<string, unknown>, colors: SiteColors, renderVersion: number, motion?: unknown): 'light' | 'dark' | null {
  if (data.surface_tone === 'light' || data.surface_tone === 'dark') return data.surface_tone;
  if (filled(data.text_panel) && data.text_panel !== 'none') return null;
  const sources = Array.isArray(data.background_video_sources) ? data.background_video_sources : [];
  const video = motion !== 'reduced' && (!!videoFileAddress(data.background_video) || sources.some(source => !!source && typeof source === 'object' && !!videoFileAddress((source as { src?: unknown }).src)));
  if (!video) return data.image_position === 'background' && mediaAddress(data.background_image) ? null : surfaceToneOf(filled(data.background) ? String(data.background).trim() : 'primary', colors, renderVersion);
  const opacity = Number(data.background_overlay ?? 40) / 100;
  const color = filled(data.overlay_color) ? String(data.overlay_color).trim() : '#000000';
  return overlaidSurfaceTone(undefined, { color, opacity, even: !['gradient', 'spot'].includes(String(data.overlay_style)) }, colors, renderVersion);
}

/**
 * The surface a block gives the buttons in it (render version 37): sections
 * and containers (blockSurfaceTone), heroes and calls to action. Null for
 * other blocks, and where it cannot be told: the surface around applies.
 * `motion` is the site's motion setting; reduced shows no background video.
 */
export function surfaceToneOfBlock(type: string, data: Record<string, unknown>, colors: SiteColors, renderVersion: number, motion?: unknown): 'light' | 'dark' | null {
  if (type === 'core/section' || type === 'core/container') return blockSurfaceTone(data, colors, renderVersion);
  if (type === 'core/hero') return heroSurfaceTone(data, colors, renderVersion, motion);
  if (type === 'core/cta') return ctaSurfaceTone(data, colors, renderVersion, motion);
  return null;
}

/** The first candidate with 4.5:1 on `background`, else near-black or white, else black or white. */
function readableOn(background: string, candidates: readonly (string | undefined)[], colors: SiteColors, renderVersion: number): string {
  const bg = measurable(background, colors, renderVersion);
  if (!bg) return candidates.find(Boolean) ?? ON_LIGHT;
  for (const candidate of candidates) if (candidate && ratio(measurable(candidate, colors, renderVersion), bg) >= BUTTON_SURFACE_CONTRAST) return candidate;
  const automatic = onColor(bg, renderVersion);
  if (ratio(automatic, bg) >= BUTTON_SURFACE_CONTRAST) return automatic;
  return ratio('#000000', bg) >= ratio('#ffffff', bg) ? '#000000' : '#ffffff';
}

/** `amount` (0–1) of `ink` mixed into `paper`, as #rrggbb. */
function mix(paper: string, ink: string, amount: number): string {
  const a = parseColor(paper)!, b = parseColor(ink)!;
  return `#${[0, 1, 2].map(i => Math.round(a[i] * (1 - amount) + b[i] * amount).toString(16).padStart(2, '0')).join('')}`;
}

/** A hover background that visibly differs from `background` and keeps 4.5:1 for `text` (or a readable replacement). */
function hoverOf(background: string, text: string, colors: SiteColors, renderVersion: number): { background: string; color: string } {
  const bg = measurable(background, colors, renderVersion);
  const ink = measurable(text, colors, renderVersion);
  if (!bg) return { background, color: text };
  // Toward the text colour on a light background; toward white on a dark one.
  const toward = onColor(bg, renderVersion) === ON_DARK ? '#ffffff' : ink && ratio(ink, bg) >= BUTTON_SURFACE_CONTRAST ? ink : ON_LIGHT;
  for (const amount of [0.12, 0.2, 0.3, 0.45]) {
    const next = mix(bg, toward, amount);
    if (ratio(next, bg) < BUTTON_HOVER_CHANGE) continue;
    return { background: next, color: readableOn(next, [text], colors, renderVersion) };
  }
  const next = mix(bg, toward, 0.6);
  return { background: next, color: readableOn(next, [text], colors, renderVersion) };
}

/** The resolved dark-surface colours of a button style, and which of them the author chose. */
export interface ButtonSurfaceColors extends Required<StyleSurfaceColors> {
  explicit: Array<typeof STYLE_SURFACE_COLOR_KEYS[number]>;
}

/**
 * A button style's colours on a dark surface: its own `on_dark` colours,
 * with the rest derived. A solid button (an opaque background) turns light
 * on a dark surface, its background colour becoming the text when that
 * reads; a transparent or outline button keeps no background and gets white
 * text, filling white on hover. Derived pairs reach 4.5:1 (WCAG 2) and the
 * hover background differs visibly. Null for a style that is not for
 * buttons or that sets no colours to start from.
 */
export function buttonSurfaceColors(style: SiteStyle, colors: SiteColors, renderVersion: number): ButtonSurfaceColors | null {
  if (!isButtonStyle(style)) return null;
  const own = style.on_dark ?? {};
  if (!style.base.background && !style.base.color && !Object.keys(own).length) return null;
  const surfaceBg = measurable('background', colors, renderVersion);
  const light = surfaceBg && surfaceToneOf(surfaceBg, colors, renderVersion) === 'light' && ratio(ON_LIGHT, surfaceBg) >= BUTTON_SURFACE_CONTRAST ? 'background' : '#ffffff';
  const solidBg = style.base.background && style.base.background !== 'transparent';
  const brand = [style.base.background, style.base.color, 'primary'].filter((value): value is string => !!value && value !== 'transparent');
  const solid = () => {
    const color = readableOn(light, brand, colors, renderVersion);
    const hover = hoverOf(light, color, colors, renderVersion);
    return { background: light, color, hover_background: hover.background, hover_color: hover.color };
  };
  const outline = () => ({ background: 'transparent', color: ON_DARK, hover_background: light, hover_color: readableOn(light, brand, colors, renderVersion) });
  let derived = solidBg ? solid() : outline();
  // A light text colour of the author's own reads on the dark surface itself, not on a light button.
  if (own.color && !own.background && derived.background !== 'transparent' && ratio(measurable(own.color, colors, renderVersion), measurable(derived.background, colors, renderVersion)) < BUTTON_SURFACE_CONTRAST && surfaceToneOf(own.color, colors, renderVersion) === 'light') derived = outline();
  const background = own.background ?? derived.background;
  const color = own.color ?? (own.background ? readableOn(own.background, [derived.color, ...brand], colors, renderVersion) : derived.color);
  let hoverBackground = own.hover_background ?? derived.hover_background;
  if (!own.hover_background && own.background) hoverBackground = own.background === 'transparent' ? light : hoverOf(own.background, color, colors, renderVersion).background;
  const hoverColor = own.hover_color ?? (hoverBackground === 'transparent' ? color : readableOn(hoverBackground, [own.hover_background || own.background ? color : derived.hover_color, color, ...brand], colors, renderVersion));
  return {
    background, color, hover_background: hoverBackground, hover_color: hoverColor,
    explicit: STYLE_SURFACE_COLOR_KEYS.filter(key => own[key] !== undefined),
  };
}

/**
 * Warnings for a button style's dark-surface colours: only a pair with a
 * colour the author chose (text on background, hover text on hover
 * background) that stays below 4.5:1. Derived colours are never reported:
 * they always reach it. A pair with a transparent background sits on the
 * section itself and is not measured.
 */
export function buttonSurfaceWarnings(style: SiteStyle, colors: SiteColors, renderVersion = 1): string[] {
  if (!style.on_dark || !Object.keys(style.on_dark).length) return [];
  const set = buttonSurfaceColors(style, colors, renderVersion);
  if (!set) return [];
  const warnings: string[] = [];
  const pair = (label: string, text: 'color' | 'hover_color', background: 'background' | 'hover_background') => {
    if (!set.explicit.includes(text) && !set.explicit.includes(background)) return;
    const fg = measurable(set[text], colors, renderVersion);
    const bg = measurable(set[background], colors, renderVersion);
    const measured = ratio(fg, bg);
    if (!fg || !bg || measured >= BUTTON_SURFACE_CONTRAST) return;
    warnings.push(`${style.name} (on dark surfaces, ${label}): on_dark.${text} ${set[text]} on on_dark.${background} ${set[background]} is WCAG 2 ${measured.toFixed(2)}:1, below ${BUTTON_SURFACE_CONTRAST}:1. Choose colours with more contrast, or remove them to use derived colours that reach it.`);
  };
  pair('text', 'color', 'background');
  pair('hover', 'hover_color', 'hover_background');
  if (renderVersion < BUTTON_SURFACE_COLORS_RENDER_VERSION) warnings.push(`${style.name}: on_dark colours render from render version ${BUTTON_SURFACE_COLORS_RENDER_VERSION}; this site renders with version ${renderVersion}.`);
  return warnings;
}

const DARK_SURFACE = ':where([data-surface="dark"])';
const LIGHT_IN_DARK = ':where([data-surface="dark"] [data-surface="light"])';
/**
 * The third level: a dark surface inside a light one inside a dark one. Its
 * rules follow the light ones, so the innermost surface wins by order (the
 * selectors add no specificity).
 */
const DARK_IN_LIGHT_IN_DARK = ':where([data-surface="dark"] [data-surface="light"] [data-surface="dark"])';

/**
 * Render version 37: a button style's rules on dark surfaces, for the same
 * selectors as its other rules, and its light colours again on a light
 * surface inside a dark one, and its dark colours again on a dark surface
 * inside that light one (three levels). The surface selectors add no
 * specificity, so these follow the style's own rules and the innermost
 * surface wins by order.
 */
function surfaceRules(style: SiteStyle, selectors: readonly string[], colors: SiteColors, renderVersion: number): string[] {
  const set = buttonSurfaceColors(style, colors, renderVersion);
  if (!set) return [];
  const colorCss = (value: string) => siteColorCss(value, renderVersion) || value;
  const under = (scope: string, suffix = '') => selectors.map(one => `${scope} ${one}${suffix}`).join(',');
  const border = style.base.border?.color && style.base.border.style !== 'none' ? `;border-color:${colorCss(set.color)}` : '';
  const dark = (scope: string) => [
    `${under(scope)}{background-color:${colorCss(set.background)};color:${colorCss(set.color)}${border}}`,
    `${under(scope, ':hover')}{background-color:${colorCss(set.hover_background)};color:${colorCss(set.hover_color)}${border ? `;border-color:${colorCss(set.hover_color)}` : ''}}`,
  ];
  const restore = (props: Pick<StyleProps, 'color' | 'background'>, withBorder: boolean) => [
    props.background && siteColorCss(props.background, renderVersion) ? `background-color:${siteColorCss(props.background, renderVersion)}` : '',
    props.color && siteColorCss(props.color, renderVersion) ? `color:${siteColorCss(props.color, renderVersion)}` : '',
    withBorder && style.base.border?.color && siteColorCss(style.base.border.color, renderVersion) ? `border-color:${siteColorCss(style.base.border.color, renderVersion)}` : '',
  ].filter(Boolean).join(';');
  const rest = restore(style.base, !!border);
  const hover = restore({ background: style.hover?.background ?? style.base.background, color: style.hover?.color ?? style.base.color }, !!border);
  return [
    ...dark(DARK_SURFACE),
    ...(rest ? [`${under(LIGHT_IN_DARK)}{${rest}}`] : []),
    ...(hover ? [`${under(LIGHT_IN_DARK, ':hover')}{${hover}}`] : []),
    ...dark(DARK_IN_LIGHT_IN_DARK),
  ];
}

// ── CSS generation ──────────────────────────────────────────────────────


const fontCss = (value: NonNullable<StyleProps['font']>) => value === 'inherit' ? 'inherit'
  : value === 'mono' ? "var(--font-mono, ui-monospace), monospace"
  : value === 'display' ? "var(--font-display, var(--font-heading)), -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif"
  : value === 'accent' ? "var(--font-accent, var(--font-body)), -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif"
  : `var(--font-${value}), -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif`;

function declarations(p: StyleProps, renderVersion?: number): string[] {
  const out: string[] = [];
  // A colour's CSS, or '' for a name of the site's own palette below render version 23 (the declaration is left out).
  const colorCss = (value: string) => siteColorCss(value, renderVersion);
  if (p.font) out.push(`font-family:${fontCss(p.font)}`);
  if (p.size) out.push(`font-size:${scaleCss('type_size', p.size)}`);
  if (p.weight) out.push(`font-weight:${p.weight}`);
  if (p.line_height) out.push(`line-height:${scaleCss('leading', p.line_height)}`);
  if (p.letter_spacing) out.push(`letter-spacing:${p.letter_spacing}`);
  if (p.transform) out.push(`text-transform:${p.transform}`);
  if (p.italic !== undefined) out.push(`font-style:${p.italic ? 'italic' : 'normal'}`);
  if (p.color && colorCss(p.color)) out.push(`color:${colorCss(p.color)}`);
  if (p.background && colorCss(p.background)) out.push(`background-color:${colorCss(p.background)}`);
  if (p.align) out.push(`text-align:${p.align}`);
  if (p.decoration) out.push(`text-decoration:${p.decoration}`, ...(p.decoration === 'underline' ? ['text-underline-offset:.15em'] : []));
  if (p.space_before) out.push(`margin-block-start:${scaleCss('space', p.space_before)}`);
  if (p.space_after) out.push(`margin-block-end:${scaleCss('space', p.space_after)}`);
  if (p.padding) out.push(`padding:${spacingCss(p.padding)}`);
  if (p.max_width) out.push(`max-width:${p.max_width}`);
  if (p.radius) out.push(`border-radius:${p.radius}`);
  if (p.border) {
    const b = p.border;
    const value = `${b.width ?? '1px'} ${b.style ?? 'solid'} ${b.color && colorCss(b.color) ? colorCss(b.color) : 'currentColor'}`;
    const side = b.sides && b.sides !== 'all' ? `-${b.sides}` : '';
    out.push(`border${side}:${value}`);
  }
  if (p.opacity !== undefined) out.push(`opacity:${p.opacity}`);
  if (p.shadow) out.push(`box-shadow:${STYLE_SHADOWS[p.shadow]}`);
  if (p.gap) out.push(`gap:${spacingCss(p.gap)}`);
  return out;
}

/** Element roles become custom properties read by platform CSS. */
function roleVariables(role: StyleElementRole, p: StyleProps, renderVersion?: number): string[] {
  const out: string[] = [];
  const colorCss = (value: string) => siteColorCss(value, renderVersion);
  if (role === 'body') {
    if (p.size) out.push(`--body-size:${scaleCss('type_size', p.size)}`);
    if (p.line_height) out.push(`--body-leading:${scaleCss('leading', p.line_height)}`, `--body-leading-text:${scaleCss('leading', p.line_height)}`);
    if (p.color && colorCss(p.color)) out.push(`--body-color:${colorCss(p.color)}`);
    if (p.font) out.push(`--body-font:${fontCss(p.font)}`);
    return out;
  }
  if (role === 'link') {
    if (p.color && colorCss(p.color)) out.push(`--link-color:${colorCss(p.color)}`);
    if (p.decoration) out.push(`--link-decoration:${p.decoration}`);
    if (p.weight) out.push(`--link-weight:${p.weight}`);
    return out;
  }
  if (p.size) out.push(`--type-${role}:${scaleCss('type_size', p.size)}`, `--${role}-size:${scaleCss('type_size', p.size)}`);
  if (p.weight) out.push(`--${role}-weight:${p.weight}`);
  if (p.line_height) out.push(`--${role}-leading:${scaleCss('leading', p.line_height)}`);
  if (p.letter_spacing) out.push(`--${role}-tracking:${p.letter_spacing}`);
  if (p.transform) out.push(`--${role}-transform:${p.transform}`);
  if (p.italic !== undefined) out.push(`--${role}-style:${p.italic ? 'italic' : 'normal'}`);
  if (p.color && colorCss(p.color)) out.push(`--${role}-color:${colorCss(p.color)}`);
  if (p.font) out.push(`--${role}-font:${fontCss(p.font)}`);
  return out;
}

export function styleClassName(id: string): string {
  return `s-${id}`;
}

function scopedCss(css: string, selector: string): string {
  // Bare declarations apply to the style itself; `&` stands for its selector.
  const trimmed = css.trim();
  if (!trimmed) return '';
  if (!trimmed.includes('{')) return `${selector}{${trimmed}}`;
  return trimmed.replace(/&/g, selector);
}

/**
 * The rules of a class style for the given selectors: base values, each
 * breakpoint upward, hover and the scoped advanced CSS. Each selector must be
 * one complex selector (no top-level comma), since hover and `&` attach to it.
 * Block parts reuse this with their own selectors (block-parts.ts).
 */
export function styleRules(style: SiteStyle, selectors: readonly string[], breakpoints: BreakpointWidths, renderVersion?: number, colors?: SiteColors): string[] {
  const rules: string[] = [];
  const selector = selectors.join(',');
  // Native grids size both auto-fill tracks and centered flex cells from
  // --container-gap. Keep that calculation in step with the visible Style
  // gap, including its column value when row and column spacing differ.
  const gridGap = (props: StyleProps) => props.gap
    ? `${selectors.map(one => `[data-block="grid"]${one}`).join(',')}{--container-gap:${spacingCss(props.gap.trim().split(/\s+/).at(-1)!)};gap:var(--gap_px,${spacingCss(props.gap)})}`
    : '';
  // Render version 25: the text size leaves out an element with its own size (data-own-size, render-blocks.ts).
  const ownSize = (renderVersion ?? 1) >= OWN_TEXT_SIZE_RENDER_VERSION;
  // Render version 28: the exclusion adds no specificity, so the style's own CSS (`css`) still overrides its size.
  const notOwn = (renderVersion ?? 1) >= STYLE_CSS_SIZE_RENDER_VERSION ? ':where(:not([data-own-size]))' : ':not([data-own-size])';
  const block = (decls: string[]) => {
    const size = ownSize ? decls.filter(decl => decl.startsWith('font-size:')) : [];
    const rest = decls.filter(decl => !size.includes(decl));
    // Where the block sets no size of its own (a size only from a larger screen), the style's size still applies.
    const own = size.map(decl => `font-size:var(--font_size_px,${decl.slice('font-size:'.length)})`);
    return [rest.length ? `${selector}{${rest.join(';')}}` : '', size.length ? `${selectors.map(one => `${one}${notOwn}`).join(',')}{${size.join(';')}}` : '',
      own.length ? `${selectors.map(one => `${one}[data-own-size]`).join(',')}{${own.join(';')}}` : ''].join('');
  };
  const base = declarations(style.base, renderVersion);
  if (base.length) rules.push(block(base));
  if (style.base.gap) rules.push(gridGap(style.base));
  for (const bp of STYLE_BREAKPOINTS) {
    const props = style.at?.[bp];
    const decls = props ? declarations(props, renderVersion) : [];
    if (props && decls.length) rules.push(`@media (min-width:${breakpoints[bp]}px){${block(decls)}${gridGap(props)}}`);
  }
  if (style.hover) {
    const hover = declarations(style.hover, renderVersion);
    if (hover.length) rules.push(`${selectors.map(one => `${one}:hover`).join(",")}{${hover.join(";")}}`);
  }
  // Render version 37: a button style's colours on dark surfaces, before its own CSS, which still wins.
  if (colors && (renderVersion ?? 1) >= BUTTON_SURFACE_COLORS_RENDER_VERSION) rules.push(...surfaceRules(style, selectors, colors, renderVersion ?? 1));
  if (style.css) for (const one of selectors) rules.push(scopedCss(style.css, one));
  return rules;
}

export interface SiteStylesCssOptions {
  breakpoints: BreakpointWidths;
  /** Site palette, used to derive the on_* text colours (explicit `on_*` values win). */
  colors: SiteColors;
  /** Site render version (render-version.ts); version 2 adds role defaults and a readable --color-primary-fg, version 3 palette-derived theme tokens, version 8 the APCA choice of on_* colours. */
  renderVersion?: number;
}

/**
 * Class roles a block part uses by default when no style is chosen (render
 * version 2): a heading's eyebrow and subtitle get `tr-role-eyebrow` and
 * `tr-role-lead`, styled by the site's first style with that role.
 */
export const STYLE_DEFAULT_ROLE_CLASSES: readonly StyleClassRole[] = ['eyebrow', 'lead'];

// Layout ancestry must not turn editorial headings into component titles.
// These selectors follow the block that owns the heading, not every ancestor.
const EDITORIAL_HEADING = ':where([data-block="heading"],[data-block="rich_heading"],[data-block="prose"]) :is(h1,h2,h3,h4,h5,h6)';
const OPENING_HEADING = ':where([data-block="container"],[data-block="semantic-container"],.block-section-inner,.block-columns-col) > :is(h1,h2,h3,h4,h5,h6):first-child, :where([data-block="container"],[data-block="semantic-container"],.block-section-inner,.block-columns-col) > :where([data-block="heading"],[data-block="rich_heading"]):first-child :is(h1,h2,h3,h4,h5,h6), :where([data-block="container"],[data-block="semantic-container"],.block-section-inner,.block-columns-col) > [data-block="prose"]:first-child > :is(h1,h2,h3,h4,h5,h6):first-child';
const PAGE_OPENING_HEADING = '.page-content--blocks > :where([data-block="heading"],[data-block="rich_heading"]):first-child :is(h1,h2,h3,h4,h5,h6), .page-content--blocks > [data-block="prose"]:first-child > :is(h1,h2,h3,h4,h5,h6):first-child';

/**
 * CSS for a site's style library and its on_* text colours. Empty for a
 * site on render version 1 without styles or explicit on_* colours. Class
 * styles get an id-level specificity boost so a chosen style wins over the
 * block's own default appearance (but not over `!important` utilities).
 */

export function siteStylesCss(input: readonly unknown[] | undefined, opts: SiteStylesCssOptions): string {
  // Re-validate: stored data is rendered into a <style> element.
  const renderVersion = opts.renderVersion ?? 1;
  // Own colour names render from render version 23; before it such a style stays out, as before.
  const colorNames = renderVersion >= OWN_PALETTE_RENDER_VERSION ? 'any' as const : undefined;
  const styles = (Array.isArray(input) ? input : []).flatMap(value => validateSiteStyle(value, { colorNames }).style ?? []);
  const v2 = renderVersion >= 2;
  // An explicit on_* colour is the site's choice and applies on every version.
  const explicit = new Set(ON_COLOR_TOKENS.filter(token => isOnColorValue(opts.colors[token])));
  if (!styles.length && !v2 && !explicit.size) return '';
  const defaultRoles = new Set<string>();
  const rootByBp = new Map<string, string[]>();
  const rules: string[] = [];
  if (renderVersion === 10) rules.push(
    ':is([data-block="container"],[data-block="semantic-container"])[data-rhythm="article"] > :is([data-block="heading"],[data-block="rich_heading"]){margin-block:var(--heading_before_px,0px) var(--heading_after_px,0px)}',
    ':where([data-block="container"],[data-block="semantic-container"],.block-section-inner) > :is(h1,h2,h3,h4,h5,h6):first-child, :where([data-block="container"],[data-block="semantic-container"],.block-section-inner) > :is([data-block="heading"],[data-block="rich_heading"],[data-block="prose"]):first-child :is(h1,h2,h3,h4,h5,h6):first-child{margin-block-start:0}',
    '[data-block]:not(:where([data-block="heading"],[data-block="rich_heading"],[data-block="prose"],[data-block="container"],[data-block="semantic-container"],[data-block="section"],[data-block="template_content_slot"])) :where(h1,h2,h3,h4,h5,h6){margin-block:0}',
  );
  if (renderVersion >= 11) rules.push(
    ':is([data-block="container"],[data-block="semantic-container"])[data-rhythm="article"] > :is([data-block="heading"],[data-block="rich_heading"]){margin-block:0}',
    // From version 14 a heading in running text sits much closer to the text it introduces.
    `${EDITORIAL_HEADING}:not(#\\#){margin-block:var(--heading_before_px,calc(${renderVersion >= 14 ? '1.6em' : '1em'} * var(--type-rhythm,1))) var(--heading_after_px,calc(${renderVersion >= 14 ? '.35em' : '.5em'} * var(--type-rhythm,1)))}`,
    `[data-block]:not(:where([data-block="heading"],[data-block="rich_heading"],[data-block="prose"],[data-block="container"],[data-block="semantic-container"],[data-block="section"],[data-block="template_content_slot"])) :where(h1,h2,h3,h4,h5,h6):not(:where([data-block="heading"] *,[data-block="rich_heading"] *,[data-block="prose"] *)){margin-block:0}`,
    `:where(${OPENING_HEADING}):is(h1,h2,h3,h4,h5,h6):not(#\\#){margin-block-start:0}`,
  );
  // From version 18 a heading that opens the page itself has no space above it either:
  // its 1.6em top margin collapsed through <main> and moved the whole page down.
  if (renderVersion >= 18) rules.push(
    `:where(${PAGE_OPENING_HEADING}):is(h1,h2,h3,h4,h5,h6):not(#\\#){margin-block-start:0}`,
  );

  const media = (bp: StyleBreakpoint) => `@media (min-width:${opts.breakpoints[bp]}px)`;
  const pushRoot = (key: string, decls: string[]) => { if (decls.length) rootByBp.set(key, [...(rootByBp.get(key) ?? []), ...decls]); };
  for (const style of styles) {
    const role = style.role as StyleElementRole | undefined;
    if (role && (STYLE_ELEMENT_ROLES as readonly string[]).includes(role)) {
      const spacing = (props: StyleProps) => /^h[1-6]$/.test(role) ? [props.space_before ? `margin-block-start:${scaleCss('space', props.space_before)}` : '', props.space_after ? `margin-block-end:${scaleCss('space', props.space_after)}` : ''].filter(Boolean).join(';') : '';
      const selector = `${role}:not(#\\#)`;
      // Role rhythm belongs to editorial flow, not to component-owned titles.
      const rhythmSelector = renderVersion >= 11
        ? `:where([data-block="heading"],[data-block="rich_heading"],[data-block="prose"]) ${selector}, :where(.page-content) ${selector}:not(:where([data-block] *))`
        : renderVersion >= 10
        ? `:where([data-block="heading"], [data-block="prose"], .page-content) ${selector}:not(:where([data-block]:not([data-block="heading"]):not([data-block="prose"]):not([data-block="container"]):not([data-block="semantic-container"]):not([data-block="rich_heading"]):not([data-block="section"]):not([data-block="template_content_slot"]) *))`
        : selector;
      const opening = ':where([data-block="container"], [data-block="semantic-container"], .block-section-inner) > :where(h1,h2,h3,h4,h5,h6):first-child, :where([data-block="container"], [data-block="semantic-container"], .block-section-inner) > :where([data-block="heading"], [data-block="rich_heading"], [data-block="prose"]):first-child :where(h1,h2,h3,h4,h5,h6):first-child';
      const rhythm = (value: string) => /^\d+(?:\.\d+)?em$/.test(value) ? `calc(${value} * var(--type-rhythm,1))` : scaleCss('space',value);
      const emitSpacing = (props: StyleProps) => {
        if (renderVersion < 10) return spacing(props) ? `${selector}{${spacing(props)}}` : '';
        if (!/^h[1-6]$/.test(role)) return '';
        if (renderVersion >= 11) {
          const targets = `:is(${rhythmSelector})`;
          return [
            props.space_before ? `${targets}:not(:where(${OPENING_HEADING})){margin-block-start:var(--heading_before_px,${rhythm(props.space_before)})}` : '',
            props.space_after ? `${targets}{margin-block-end:var(--heading_after_px,${rhythm(props.space_after)})}` : '',
          ].join('');
        }
        return [props.space_before ? `${rhythmSelector}:not(:where(${opening})){margin-block-start:${rhythm(props.space_before)}}` : '', props.space_after ? `${rhythmSelector}{margin-block-end:${rhythm(props.space_after)}}` : ''].join('');
      };
      if (emitSpacing(style.base)) rules.push(emitSpacing(style.base));
      for (const bp of STYLE_BREAKPOINTS) if (style.at?.[bp] && emitSpacing(style.at[bp]!)) rules.push(`${media(bp)}{${emitSpacing(style.at[bp]!)}}`);
      // Match ordinary site a:hover rules, without the class-style ID boost.
      // Explicit block/part hover rules retain their higher specificity.
      // Visited before hover, so hover still wins on a visited link. :where() keeps
      // block link colours (navigation, headings) as they are, like --link-color.
      if (role === 'link' && style.visited) {
        const visited = declarations(style.visited, renderVersion);
        if (visited.length) rules.push(`:where(a):visited,:where([data-block="prose"]) a:visited{${visited.join(';')}}`);
      }
      if (role === 'link' && style.hover) {
        const hover = declarations(style.hover, renderVersion);
        // The TOC's active/neutral state has a more specific base colour.
        // Hover still applies there; explicit part styles retain their ID boost.
        if (hover.length) rules.push(`a:hover,[data-block="table_of_contents"] a:hover{${hover.join(';')}}`);
      }
      pushRoot('base', roleVariables(role, style.base, renderVersion));
      for (const bp of STYLE_BREAKPOINTS) if (style.at?.[bp]) pushRoot(bp, roleVariables(role, style.at[bp]!, renderVersion));
      continue;
    }
    const selectors = [`.${styleClassName(style.id)}:not(#\\#)`];
    if (v2 && role && (STYLE_DEFAULT_ROLE_CLASSES as readonly string[]).includes(role) && !defaultRoles.has(role)) {
      defaultRoles.add(role);
      selectors.push(`.tr-role-${role}:not(#\\#)`);
    }
    rules.push(...styleRules(style, selectors, opts.breakpoints, renderVersion, opts.colors));
  }
  // Version 14: the heading right after the breadcrumbs opens the page. After
  // the role rules, which have the same specificity.
  if (renderVersion >= 14) rules.push(':where([data-block="breadcrumbs"] + :is([data-block="heading"],[data-block="rich_heading"])) :is(h1,h2,h3,h4,h5,h6):not(#\\#){margin-block-start:0}');
  const root: string[] = [];
  pushRoot('base', ON_COLOR_TOKENS.map(token => `--color-${token.replace('_', '-')}:${onColorValue(token, opts.colors, renderVersion)}`));
  if (rootByBp.get('base')?.length) root.push(`:root{${rootByBp.get('base')!.join(';')}}`);
  // Zero specificity, so a site's own values still win.
  if (v2 || explicit.has('on_primary')) root.push(`:where(:root){--color-primary-fg:var(--color-on-primary)}`);
  // An explicit on_secondary also reaches secondary buttons before version 3 defines the token.
  if (renderVersion < 3 && explicit.has('on_secondary')) root.push(`:where(:root){--color-secondary-fg:var(--color-on-secondary)}`);
  // Version 3: theme tokens blocks reference but no version defined, derived
  // from the palette instead of each block's hard-coded fallback grey.
  if (renderVersion >= 3) root.push(`:where(:root){--color-bg:var(--color-background);--color-bg-subtle:var(--color-surface);--color-border:color-mix(in srgb,var(--color-text) 18%,var(--color-background));--color-secondary-fg:var(--color-on-secondary)}`);
  for (const bp of STYLE_BREAKPOINTS) if (rootByBp.get(bp)?.length) root.push(`${media(bp)}{:root{${rootByBp.get(bp)!.join(';')}}}`);
  return [...root, ...rules].join('\n');
}

/** Styles a block of the given kind may select, for editor pickers. */
export function stylesForTarget(styles: readonly SiteStyle[] | undefined, target: StyleTarget): SiteStyle[] {
  return (styles ?? []).filter(style => !(STYLE_ELEMENT_ROLES as readonly string[]).includes(style.role ?? '') && style.targets.includes(target));
}

// ── Standard styles ─────────────────────────────────────────────────────

/**
 * The default library every new site starts with. Sizes cover phones
 * (base), tablets and desktops; colours reference the site palette so a new
 * brand colour flows through. Text colours meet WCAG AA on the default
 * background.
 */
export const STANDARD_STYLES: readonly SiteStyle[] = [
  { id: 'body', name: 'Body text', role: 'body', targets: [], base: { size: 'md', line_height: 'relaxed', color: 'text' } },
  ...(['3xl','2xl','xl','lg','md','sm'] as const).map((size, i): SiteStyle => ({ id: `h${i+1}`, name: `Heading ${i+1}`, role: `h${i+1}` as StyleElementRole, targets: [], base: { size, weight: i < 2 ? 700 : 600, line_height: i < 2 ? '1.2' : 'snug', space_before: '1.6em', space_after: '0.35em' } })),
  { id: 'link', name: 'Link', role: 'link', targets: [], base: { color: 'primary', decoration: 'underline' } },
  { id: 'lead', name: 'Lead', role: 'lead', targets: ['text'], description: 'Introductory paragraph.', base: { size: 'lg', line_height: 'normal' } },
  { id: 'eyebrow', name: 'Eyebrow', role: 'eyebrow', targets: ['text', 'heading'], base: { size: 'sm', weight: 700, line_height: 'snug', letter_spacing: '0.12em', transform: 'uppercase', color: 'primary', space_after: 'sm' } },
  { id: 'small', name: 'Small text', role: 'small', targets: ['text', 'list'], base: { size: 'sm', line_height: 'normal', color: 'text_light' } },
  { id: 'quote', name: 'Quote', role: 'quote', targets: ['text'], description: 'One line of text that is a quote. Add the block part Text · Quotes to give quotes in running text this look.', base: { size: 'lg', line_height: 'normal', italic: true, padding: 'none none none md', border: { width: '3px', style: 'solid', color: 'primary', sides: 'left' } } },
  { id: 'button', name: 'Button', role: 'button', targets: ['button'], description: 'Primary call to action.', base: { background: 'primary', color: 'on_primary', weight: 600, padding: '0.75rem 1.25rem', radius: '0.5rem', decoration: 'none' } },
  { id: 'button-secondary', name: 'Secondary button', role: 'button_secondary', targets: ['button'], description: 'Secondary action next to a primary button.', base: { background: 'transparent', color: 'primary', weight: 600, padding: '0.6875rem 1.1875rem', radius: '0.5rem', decoration: 'none', border: { width: '1px', style: 'solid', color: 'primary' } } },
  { id: 'section', name: 'Section', role: 'section', targets: ['container'], description: 'Vertical rhythm for a page section.', base: { padding: 'xl lg' } },
];

/** The style library a newly created site starts with. */
export function newSiteStyles(): SiteStyle[] {
  return STANDARD_STYLES.map(style => structuredClone(style));
}

/** From this render version the standard heading roles space 1.6em before and 0.35em after. */
const HEADING_SPACING_RENDER_VERSION = 14;

/**
 * The standard styles for a site at `renderVersion`: what restoring or adding
 * standard styles writes to an existing site. Below render version 14 the
 * heading roles keep the spacing those sites were created with (1em before,
 * 0.5em after), and below render version 28 H1 and H2 keep line height
 * `tight` (1.1), so restoring them leaves the site's output unchanged. A new
 * site starts at the latest version with `newSiteStyles()`.
 */
export function standardStylesFor(renderVersion: number | undefined): SiteStyle[] {
  const version = renderVersion ?? 1;
  const styles = newSiteStyles();
  if (version >= HEADING_LEADING_RENDER_VERSION) return styles;
  return styles.map(style => {
    if (!/^h[1-6]$/.test(style.role ?? '')) return style;
    const base = { ...style.base };
    if (style.role === 'h1' || style.role === 'h2') base.line_height = 'tight';
    if (version < HEADING_SPACING_RENDER_VERSION) Object.assign(base, { space_before: '1em', space_after: '0.5em' });
    return { ...style, base };
  });
}
