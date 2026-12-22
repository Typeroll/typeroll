/**
 * A brand's frame animation in the Site logo block (`hover_animation`): the
 * frames step forward while a visitor points at the logo or reaches it with
 * the keyboard, and backwards when the pointer or focus leaves.
 *
 * The source is one SVG in the media library. Its frames are the root's direct
 * child `<g>` elements whose id or class starts with "frame", in document
 * order, each drawn in the same place; everything else at root level, such as
 * a wordmark, stands still. An SVG in an `<img>` cannot react to hover, so the
 * SVG is written into the page:
 *
 * 1. The renderer is pure and has no file, so it writes the ordinary logo
 *    image marked with LOGO_ANIMATION_ATTRIBUTE and LOGO_ANIMATION_MS_ATTRIBUTE
 *    (logoAnimationAttributes).
 * 2. The SEO transform and the previews, which have the site's media, replace
 *    that image with the inline SVG (resolveLogoAnimations). Without usable
 *    markup the marks are removed and the ordinary image stays.
 *
 * Markup is never trusted because it was stored: every document passes the
 * upload sanitizer (svg-sanitize.ts) again here, and is then rebuilt with
 * stricter rules, because it becomes part of the page's own document. No id or
 * class name from the file reaches the page, its CSS applies only inside it,
 * and timed animation, titles and accessibility attributes are left out.
 *
 * Playback is CSS only. The frames lie side by side and the strip moves one
 * frame at a time, so leaving halfway plays back the frames that were shown.
 */
import { Parser } from 'htmlparser2';
import type { BlockType } from './types.js';
import { sanitizeSvgText, svgValueIsSafe, SvgSanitizeError } from './svg-sanitize.js';

export const LOGO_ANIMATION_FIELD = 'hover_animation';
export const LOGO_ANIMATION_DURATION_FIELD = 'hover_duration_ms';
export const LOGO_ANIMATION_MIN_FRAMES = 2;
export const LOGO_ANIMATION_MAX_FRAMES = 60;
/** The sanitized markup is part of every page that shows the logo. */
export const LOGO_ANIMATION_MAX_BYTES = 100 * 1024;
export const LOGO_ANIMATION_DEFAULT_MS = 840;
export const LOGO_ANIMATION_MIN_MS = 100;
export const LOGO_ANIMATION_MAX_MS = 3000;

/** On the renderer's logo image: the address of the animation file. Never reaches the page. */
export const LOGO_ANIMATION_ATTRIBUTE = 'data-tr-hover-animation';
/** On the renderer's logo image: the playing time in ms; 0 stands still (a site with reduced motion). */
export const LOGO_ANIMATION_MS_ATTRIBUTE = 'data-tr-hover-ms';

const MAX_DEPTH = 100;

/** How long the animation plays, from the block's setting. */
export function logoAnimationDuration(value: unknown): number {
  const ms = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : NaN;
  return Number.isFinite(ms) ? Math.round(Math.min(LOGO_ANIMATION_MAX_MS, Math.max(LOGO_ANIMATION_MIN_MS, ms))) : LOGO_ANIMATION_DEFAULT_MS;
}

/** The animation file a Site logo's data names, or '' (also in the Text mode, which shows no image). */
export function logoAnimationSource(data: Record<string, unknown> | undefined): string {
  const value = data?.[LOGO_ANIMATION_FIELD];
  return data?.mode !== 'text' && typeof value === 'string' ? value.trim() : '';
}

/** The marks on the logo image, '' without an animation. */
export function logoAnimationAttributes(data: Record<string, unknown>, still: boolean, escape: (value: string) => string): string {
  const source = logoAnimationSource(data);
  return source ? ` ${LOGO_ANIMATION_ATTRIBUTE}="${escape(source)}" ${LOGO_ANIMATION_MS_ATTRIBUTE}="${still ? 0 : logoAnimationDuration(data[LOGO_ANIMATION_DURATION_FIELD])}"` : '';
}

// ─── Reading the file ────────────────────────────────────────────────────

export type LogoAnimationProblem = 'invalid_svg' | 'too_large' | 'no_size' | 'too_few_frames' | 'too_many_frames' | 'too_deep';

export interface LogoAnimation {
  ok: true;
  frames: number;
  /** The picture's own size, from width and height, else from viewBox. */
  width: number;
  height: number;
  /** Size of the sanitized markup in bytes. */
  bytes: number;
  /** What of the file is left out on the page, in plain words. */
  notes: string[];
  /** The inline SVG. `prefix` is unique on the page; `durationMs` 0 stands still. */
  markup(prefix: string, durationMs: number): string;
}
export interface UnusableLogoAnimation { ok: false; code: LogoAnimationProblem; reason: string }

interface SvgNode { name: string; attrs: Array<[string, string]>; children: Array<SvgNode | string> }

/** Elements the page's copy leaves out: timed animation ignores reduced motion, and titles would show as tooltips. */
const LEFT_OUT = new Set(['animate', 'animateTransform', 'animateMotion', 'set', 'mpath', 'title', 'desc']);
/** Attributes with no use inside a picture that is hidden from assistive technology, or with another meaning on a page. */
const LEFT_OUT_ATTRIBUTE = /^(?:aria-.*|on.*|role|focusable|lang|xml:.*|xmlns.*|version|baseProfile|requiredFeatures|requiredExtensions|systemLanguage|enable-background|type|media)$/i;
/** Attributes of the root that belong to its box; the page's copy sets its own. */
const ROOT_BOX = new Set(['width', 'height', 'viewBox', 'preserveAspectRatio', 'x', 'y', 'id', 'class', 'style', 'overflow', 'clip', 'transform', 'transform-origin', 'display', 'visibility', 'path', 'href', 'xlink:href']);
const FRAME = /^frame/i;
/** Stands for the instance's prefix until the markup is written; the sanitizer removes control characters. */
const PREFIX = '\u0001';
/** Marks the groups this module adds, so a file's own `g { … }` does not style them. */
const OWN = 'data-tr-own';

const problem = (code: LogoAnimationProblem, reason: string): UnusableLogoAnimation => ({ ok: false, code, reason });
const attr = (node: SvgNode, name: string) => node.attrs.find(([key]) => key === name)?.[1];
const escapeText = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const escapeAttribute = (value: string) => escapeText(value).replace(/"/g, '&quot;');
const number = (value: number) => String(Number(value.toFixed(4)));

function parse(svg: string): SvgNode | UnusableLogoAnimation {
  const stack: SvgNode[] = [];
  let root: SvgNode | null = null, deep = false;
  const parser = new Parser({
    onopentag(name, attributes) {
      const node: SvgNode = { name, attrs: Object.entries(attributes), children: [] };
      if (stack.length >= MAX_DEPTH) { deep = true; parser.pause(); return; }
      if (stack.length) stack[stack.length - 1]!.children.push(node); else root = node;
      stack.push(node);
    },
    onclosetag() { stack.pop(); },
    ontext(text) { stack[stack.length - 1]?.children.push(text); },
  }, { xmlMode: true, decodeEntities: true });
  parser.end(svg);
  if (deep) return problem('too_deep', `The SVG has groups inside each other more than ${MAX_DEPTH} levels deep. Export it again with fewer nested groups.`);
  return root ?? problem('invalid_svg', 'The file is not an SVG image.');
}

/** An absolute length in px, or null (percentages and relative units say nothing about the file). */
function pixels(value: string | undefined): number | null {
  const match = /^\s*(\d*\.?\d+)\s*(px|pt|mm|cm|in)?\s*$/i.exec(value ?? '');
  if (!match) return null;
  const size = Number(match[1]) * ({ pt: 4 / 3, mm: 96 / 25.4, cm: 96 / 2.54, in: 96 } as Record<string, number>)[(match[2] ?? '').toLowerCase()]! || Number(match[1]);
  return size > 0 && size <= 100_000 ? size : null;
}

function viewBoxOf(root: SvgNode): [number, number, number, number] | null {
  const parts = (attr(root, 'viewBox') ?? '').trim().split(/[\s,]+/).map(Number);
  if (parts.length === 4 && parts.every(Number.isFinite) && parts[2]! > 0 && parts[3]! > 0 && parts.every(part => Math.abs(part) <= 100_000)) return parts as [number, number, number, number];
  const width = pixels(attr(root, 'width')), height = pixels(attr(root, 'height'));
  return width && height ? [0, 0, width, height] : null;
}

// ─── Names and CSS ───────────────────────────────────────────────────────

/** Gives each id and class a new name the first time something uses it; names nobody uses never reach the page. */
class Names {
  private readonly ids = new Map<string, string>();
  private readonly classes = new Map<string, string>();
  private readonly placed = new Set<string>();
  id(name: string): string { return this.name(this.ids, name, 'i'); }
  class(name: string): string { return this.name(this.classes, name, 'c'); }
  /** The new id of the first element with this id, when something refers to it. */
  place(name: string | undefined): string | null {
    const renamed = name === undefined ? undefined : this.ids.get(name);
    if (!renamed || this.placed.has(renamed)) return null;
    this.placed.add(renamed);
    return renamed;
  }
  classesOf(value: string | undefined): string {
    return (value ?? '').split(/\s+/).flatMap(name => this.classes.get(name) ?? []).join(' ');
  }
  private name(map: Map<string, string>, name: string, kind: string): string {
    let renamed = map.get(name);
    if (!renamed) { renamed = `${PREFIX}${kind}${map.size + 1}`; map.set(name, renamed); }
    return renamed;
  }
}

/** A value with its local references renamed, or null when it is not safe on a page. */
function localValue(value: string, names: Names): string | null {
  if (!svgValueIsSafe(value)) return null;
  return value.replace(/url\s*\(\s*(["']?)#([^\s"'()#]*)\1\s*\)/gi, (_match, _quote, id: string) => `url(#${names.id(id)})`);
}

const DECLARATION = /^\s*(-{0,2}[a-z][a-z0-9-]*)\s*:\s*([^{}]+?)\s*$/i;
/** Playback belongs to the logo: a file's own CSS animation would ignore reduced motion. */
const LEFT_OUT_PROPERTY = /^(?:-webkit-|-moz-)?(?:animation|transition|will-change)/i;

/** The declarations a page may take from the file, without `!important`. */
function declarations(css: string, names: Names, skip?: (property: string, value: string) => boolean): string {
  return css.split(';').flatMap(piece => {
    const match = DECLARATION.exec(piece);
    if (!match || LEFT_OUT_PROPERTY.test(match[1]!)) return [];
    const value = localValue(match[2]!.replace(/\s*!\s*important\s*$/i, ''), names);
    if (value === null || skip?.(match[1]!.toLowerCase(), value.trim().toLowerCase())) return [];
    return [`${match[1]}:${value}`];
  }).join(';');
}

const NAME = '(?:[A-Za-z0-9_-]|[^\\u0000-\\u007f])+';
const COMPOUND = new RegExp(`^(\\*|[A-Za-z][A-Za-z0-9]*)?((?:[.#]${NAME})*)$`);

/** One selector limited to this picture, or null when it uses more than elements, classes, ids and combinators. */
function scopedSelector(selector: string, names: Names): string | null {
  const parts = selector.trim().replace(/\s*([>+~])\s*/g, ' $1 ').split(/\s+/);
  const out: string[] = [];
  for (const [index, part] of parts.entries()) {
    if (/^[>+~]$/.test(part)) { if (!index || index === parts.length - 1) return null; out.push(part); continue; }
    const match = COMPOUND.exec(part);
    if (!match || !part) return null;
    // The file's root is this picture's outermost group.
    if (index === 0 && match[1] === 'svg' && !match[2]) { if (parts.length === 1) return `.${PREFIX}s`; out.push(`.${PREFIX}s`); continue; }
    const rest = (match[2] ?? '').replace(new RegExp(`([.#])(${NAME})`, 'g'), (_name, sign: string, name: string) => sign + (sign === '.' ? names.class(name) : names.id(name)));
    out.push(`${match[1] ?? ''}${rest}${rest ? '' : `:not([${OWN}])`}`);
  }
  return out[0] === `.${PREFIX}s` ? out.join(' ') : `.${PREFIX}s ${out.join(' ')}`;
}

/** The file's `<style>` rules, applied only inside this picture. At-rules and other selectors are left out. */
function scopedCss(css: string, names: Names): { css: string; complete: boolean } {
  let complete = true, index = 0;
  const rules: string[] = [];
  while (index < css.length) {
    const open = css.indexOf('{', index), end = css.indexOf(';', index);
    if (end >= 0 && (open < 0 || end < open)) { if (css.slice(index, end).trim()) complete = false; index = end + 1; continue; }
    if (open < 0) { if (css.slice(index).trim()) complete = false; break; }
    let depth = 1, close = open + 1;
    while (close < css.length && depth) { if (css[close] === '{') depth++; else if (css[close] === '}') depth--; close++; }
    const prelude = css.slice(index, open).replace(/^[\s}]+/, ''), body = css.slice(open + 1, depth ? css.length : close - 1);
    index = close;
    if (prelude.startsWith('@') || body.includes('{')) { complete = false; continue; }
    const selectors = prelude.split(',').map(selector => scopedSelector(selector, names));
    if (selectors.some(selector => selector === null)) complete = false;
    const kept = selectors.filter((selector): selector is string => selector !== null);
    const values = declarations(body, names);
    if (kept.length && values) rules.push(`${kept.join(',')}{${values}}`);
  }
  return { css: rules.join(''), complete };
}

// ─── Building the inline picture ─────────────────────────────────────────

function buildLogoAnimation(source: string): LogoAnimation | UnusableLogoAnimation {
  let svg: string;
  try { ({ svg } = sanitizeSvgText(source)); }
  catch (error) { return problem('invalid_svg', error instanceof SvgSanitizeError ? error.message : 'The file is not an SVG image.'); }
  const bytes = new TextEncoder().encode(svg).length;
  if (bytes > LOGO_ANIMATION_MAX_BYTES) return problem('too_large', `The SVG is ${Math.ceil(bytes / 1024)} KB. An animated logo is part of every page that shows it, so it may be at most ${LOGO_ANIMATION_MAX_BYTES / 1024} KB. Simplify the shapes or use fewer frames.`);
  const root = parse(svg);
  if ('ok' in root) return root;
  const isFrame = (node: SvgNode | string): node is SvgNode => typeof node !== 'string' && node.name === 'g' &&
    (FRAME.test(attr(node, 'id') ?? '') || (attr(node, 'class') ?? '').split(/\s+/).some(name => FRAME.test(name)));
  const frames = root.children.filter(isFrame).length;
  if (frames < LOGO_ANIMATION_MIN_FRAMES) return problem('too_few_frames', `The SVG has ${frames === 1 ? 'one frame' : 'no frames'}. A frame is a group (<g>) directly under the root <svg> whose id starts with "frame", such as frame-1 and frame-2. At least ${LOGO_ANIMATION_MIN_FRAMES} are needed.`);
  if (frames > LOGO_ANIMATION_MAX_FRAMES) return problem('too_many_frames', `The SVG has ${frames} frames. At most ${LOGO_ANIMATION_MAX_FRAMES} can be used.`);
  const box = viewBoxOf(root);
  if (!box) return problem('no_size', 'The SVG has no viewBox and no width and height in pixels, so its size is unknown. Export it with a viewBox.');
  const [left, top, boxWidth, boxHeight] = box;
  const width = pixels(attr(root, 'width')), height = pixels(attr(root, 'height'));
  const size = width && height ? [width, height] as const : [boxWidth, boxHeight] as const;

  const names = new Names(), notes: string[] = [];
  let styles = '', timed = false;
  // First everything that refers to a name, so only names in use are written.
  const collect = (node: SvgNode) => {
    if (['animate', 'animateTransform', 'animateMotion', 'set'].includes(node.name)) timed = true;
    if (LEFT_OUT.has(node.name)) return;
    if (node.name === 'style') { styles += `${node.children.filter(child => typeof child === 'string').join('')}\n`; return; }
    for (const [name, value] of node.attrs) {
      if (name === 'href' || name === 'xlink:href') { if (value.startsWith('#')) names.id(value.slice(1)); }
      else if (name === 'style') declarations(value, names);
      else if (name !== 'id' && name !== 'class') localValue(value, names);
    }
    for (const child of node.children) if (typeof child !== 'string') collect(child);
  };
  collect(root);
  const sheet = scopedCss(styles, names);
  if (timed) notes.push('Timed animation inside the SVG is left out: the frames are the animation.');
  if (!sheet.complete) notes.push('Some CSS inside the SVG is left out, because only simple rules can be used on a page. Check how the logo looks in the preview, or export the colours as attributes.');
  // A file may hide its later frames, so it also works as an ordinary picture.
  const hides = /display|visibility/i.test(sheet.css);

  const attributes = (node: SvgNode, kind: 'root' | 'frame' | 'element'): string => {
    const kept: string[] = [];
    const id = names.place(attr(node, 'id'));
    if (id) kept.push(` id="${id}"`);
    const classes = [...(kind === 'root' ? [`${PREFIX}s`] : []), names.classesOf(attr(node, 'class'))].filter(Boolean).join(' ');
    if (classes) kept.push(` class="${classes}"`);
    const hidden = (property: string, value: string) => kind === 'frame' && (property === 'display' || property === 'visibility' || property === 'opacity' && Number(value) === 0);
    const style = [declarations(attr(node, 'style') ?? '', names, hidden), ...(kind === 'frame' && hides ? ['display:inline;visibility:visible'] : [])].filter(Boolean).join(';');
    if (style) kept.push(` style="${escapeAttribute(style)}"`);
    for (const [name, raw] of node.attrs) {
      if (name === 'id' || name === 'class' || name === 'style' || LEFT_OUT_ATTRIBUTE.test(name) || kind === 'root' && ROOT_BOX.has(name) || hidden(name, raw.trim().toLowerCase())) continue;
      if (name === 'href' || name === 'xlink:href') {
        // The sanitizer keeps only local references and pictures inside the file itself.
        if (raw.startsWith('#')) kept.push(` href="#${names.id(raw.slice(1))}"`);
        else if (/^data:image\/(?:png|jpeg|jpg|gif|webp|avif);base64,[a-z0-9+/=]+$/i.test(raw)) kept.push(` href="${raw}"`);
        continue;
      }
      const value = localValue(raw, names);
      if (value !== null && /^[A-Za-z][A-Za-z0-9-]*$/.test(name)) kept.push(` ${name}="${escapeAttribute(value)}"`);
    }
    return kept.join('');
  };
  const write = (node: SvgNode | string): string => typeof node === 'string' ? escapeText(node)
    : LEFT_OUT.has(node.name) || node.name === 'style' ? ''
    : `<${node.name}${attributes(node, 'element')}>${node.children.map(write).join('')}</${node.name}>`;

  const clip = ` clip-path="url(#${PREFIX}v)"`;
  let position = 0;
  const strip = root.children.filter(isFrame).map(frame => {
    const at = position++;
    return `<g ${OWN}${at ? ` transform="translate(${number(at * boxWidth)} 0)"` : ''}${clip}><g${attributes(frame, 'frame')}>${frame.children.map(write).join('')}</g></g>`;
  }).join('');
  let placed = false;
  const content = root.children.map(child => {
    if (!isFrame(child)) return typeof child === 'string' ? '' : write(child);
    if (placed) return '';
    placed = true;
    return `<g ${OWN}${clip}><g ${OWN} class="tr-logo-strip">${strip}</g></g>`;
  }).join('');
  const fit = attr(root, 'preserveAspectRatio')?.trim();
  const template = `viewBox="${[left, top, boxWidth, boxHeight].map(number).join(' ')}" width="${number(size[0])}" height="${number(size[1])}"`
    + `${fit && /^(?:none|x(?:Min|Mid|Max)Y(?:Min|Mid|Max)(?: (?:meet|slice))?)$/.test(fit) ? ` preserveAspectRatio="${fit}"` : ''} aria-hidden="true" focusable="false"`;
  const inner = `<defs ${OWN}><clipPath ${OWN} id="${PREFIX}v"><rect ${OWN} x="${number(left)}" y="${number(top)}" width="${number(boxWidth)}" height="${number(boxHeight)}"></rect></clipPath></defs>`
    + `${sheet.css ? `<style>${escapeText(sheet.css)}</style>` : ''}<g ${OWN}${attributes(root, 'root')}>${content}</g>`;
  return {
    ok: true, frames, width: Math.round(size[0]), height: Math.round(size[1]), bytes, notes,
    markup(prefix, durationMs) {
      const still = !(durationMs > 0);
      const style = `aspect-ratio:${number(size[0])}/${number(size[1])}${still ? '' : `;--tr-logo-last:${frames - 1};--tr-logo-step:-${number(boxWidth)}px;--tr-logo-end:-${number(boxWidth * (frames - 1))}px;--tr-logo-ms:${logoAnimationDuration(durationMs)}ms`}`;
      return `<svg class="tr-logo-animation"${still ? ' data-still' : ''} ${template} style="${style}">${inner}</svg>`.replaceAll(PREFIX, prefix);
    },
  };
}

const read = new Map<string, LogoAnimation | UnusableLogoAnimation>();
const REMEMBERED = 8;

/**
 * Reads an SVG as a logo animation. The source is sanitized here whatever its
 * origin. The few results a build or preview needs again are remembered.
 */
export function readLogoAnimation(source: string): LogoAnimation | UnusableLogoAnimation {
  let result = read.get(source);
  if (!result) {
    result = buildLogoAnimation(source);
    if (read.size >= REMEMBERED) read.delete(read.keys().next().value!);
    read.set(source, result);
  }
  return result;
}

// ─── Replacing the marked image ──────────────────────────────────────────

interface AnimationLookup { byUrl: { get(url: string): { animationSvg?: string } | undefined } }

const MARKED_IMAGE = new RegExp(`<img\\b[^>]*\\s${LOGO_ANIMATION_ATTRIBUTE}="[^"]*"[^>]*>`, 'gi');
const MARKS = new RegExp(`\\s(?:${LOGO_ANIMATION_ATTRIBUTE}|${LOGO_ANIMATION_MS_ATTRIBUTE})="[^"]*"`, 'gi');
const decode = (value: string) => value.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const attributeOf = (tag: string, name: string) => decode(new RegExp(`\\s${name}="([^"]*)"`, 'i').exec(tag)?.[1] ?? '');

// Visually hidden, not display:none: the text is the link's accessible name, as the image's alt text was.
const NAME_STYLE = 'position:absolute;width:1px;height:1px;margin:-1px;padding:0;overflow:hidden;clip-path:inset(50%);white-space:nowrap;border:0';

/** The addresses of the animation files a document's marked logo images name. */
export function logoAnimationUrls(html: string): string[] {
  return html.includes(LOGO_ANIMATION_ATTRIBUTE) ? [...new Set([...html.matchAll(MARKED_IMAGE)].map(match => attributeOf(match[0], LOGO_ANIMATION_ATTRIBUTE)).filter(Boolean))] : [];
}

/**
 * Replaces each marked logo image with its animation. An image whose file is
 * missing or cannot be used loses only its marks. `scope` names the part of
 * the page (header, body, footer), so the same logo in two of them gets
 * different ids.
 */
export function resolveLogoAnimations(html: string, lookup: AnimationLookup | undefined, scope = 'b'): string {
  if (!html || !html.includes(LOGO_ANIMATION_ATTRIBUTE)) return html;
  let index = 0;
  return html.replace(MARKED_IMAGE, tag => {
    const url = attributeOf(tag, LOGO_ANIMATION_ATTRIBUTE);
    const svg = url ? lookup?.byUrl.get(url)?.animationSvg : undefined;
    const animation = typeof svg === 'string' ? readLogoAnimation(svg) : null;
    if (!animation?.ok) return tag.replace(MARKS, '');
    const name = attributeOf(tag, 'alt');
    return animation.markup(`trl-${scope}${++index}-`, Number(attributeOf(tag, LOGO_ANIMATION_MS_ATTRIBUTE)) || 0)
      + (name ? `<span class="tr-logo-name" style="${NAME_STYLE}">${escapeText(name)}</span>` : '');
  });
}

// ─── CSS ─────────────────────────────────────────────────────────────────

/**
 * Playback. The frame number itself is animated and rounded to a whole one,
 * so a logo left halfway goes back through whole frames in the time it has
 * played. (Steps on the strip's position would divide what is left of the way
 * by the same number of steps and stop between frames, and WebKit does not
 * round a registered <integer>.) Browsers without registered properties or
 * round() step the position, which is the same from either end.
 */
export const LOGO_ANIMATION_CSS = `@property --tr-logo-frame { syntax:"<number>"; inherits:false; initial-value:0; }
[data-block="site-logo"] .tr-logo-animation { display:block; flex:0 1 auto; width:auto; max-width:100%; margin:0; overflow:hidden; }
@media (prefers-reduced-motion: no-preference) {
  .tr-logo-animation:not([data-still]) .tr-logo-strip { transition:transform var(--tr-logo-ms) steps(var(--tr-logo-last)); }
  [data-block="site-logo"]:focus-visible .tr-logo-animation:not([data-still]) .tr-logo-strip { --tr-logo-frame:var(--tr-logo-last); transform:translateX(var(--tr-logo-end)); }
}
@media (prefers-reduced-motion: no-preference) and (hover: hover) {
  [data-block="site-logo"]:hover .tr-logo-animation:not([data-still]) .tr-logo-strip { --tr-logo-frame:var(--tr-logo-last); transform:translateX(var(--tr-logo-end)); }
}
@supports (transition-behavior: allow-discrete) and (width: round(1px, 1px)) {
  @media (prefers-reduced-motion: no-preference) {
    [data-block="site-logo"] .tr-logo-animation.tr-logo-animation:not([data-still]) .tr-logo-strip { transition:--tr-logo-frame var(--tr-logo-ms) linear; transform:translateX(calc(round(var(--tr-logo-frame), 1) * var(--tr-logo-step))); }
  }
}`;

/** The Site logo type whose image part also names the inline picture. */
export function withAnimatedLogoPart(type: BlockType): BlockType {
  return { ...type, parts: type.parts?.map(part => part.selector === 'img' ? { ...part, selector: 'img, .tr-logo-animation' } : part) };
}

/**
 * The CSS of a page with an animated logo. `blockCss` is the Site logo's own
 * CSS at the site's render version: its image rules (heights and widths) apply
 * to the inline picture in the same way.
 */
export function logoAnimationCss(blockCss: string): string {
  const image = blockCss.split('\n').filter(line => /^\[data-block="site-logo"\][^{,]* img \{/.test(line)).map(line => line.replace(/ img \{/, ' .tr-logo-animation {'));
  return [...image, LOGO_ANIMATION_CSS].join('\n');
}
