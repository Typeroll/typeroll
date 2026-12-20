/**
 * The focal point of a picture: the spot every crop keeps in view.
 *
 * It belongs to the media item, so one choice covers the page, every list and
 * every share of the picture. The renderer does not know the media library;
 * the image transform, which does, writes the point on the finished markup.
 * Pictures without a point render exactly as before.
 *
 * A point set on a placed block wins over the picture's own, because someone
 * chose it for that place. A list or a template has one point for many
 * pictures, so there it is only the fallback. The renderer says which case it
 * is with OWN_FOCAL_MARKER; the middle (50, 50) is the fields' default and
 * never counts as a choice.
 */
import { Parser } from 'htmlparser2';
import { BACKGROUND_VARIANTS_RENDER_VERSION } from './render-version.js';
import type { Block, BlockType } from './types.js';

export interface FocalPoint { x: number; y: number }

/** On the root of a placed block that has its own point. Never reaches a published page. */
export const OWN_FOCAL_MARKER = 'data-tr-own-focal';
const MARKER = new RegExp(`\\s${OWN_FOCAL_MARKER}(?:="")?(?=[\\s/>])`, 'g');

const percent = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100 ? Math.round(value * 10) / 10 : null;

/** A stored or submitted point as whole-tenth percentages, or null when it is none. */
export function focalPointOf(value: unknown): FocalPoint | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const x = percent((value as FocalPoint).x), y = percent((value as FocalPoint).y);
  return x === null || y === null ? null : { x, y };
}

/** Why a submitted `focal_point` is refused, or null. `null` clears the point. */
export function focalPointError(value: unknown): string | null {
  if (value === null || focalPointOf(value)) return null;
  return 'focal_point must be { x, y } in percent from the left and the top (0 to 100), or null to clear it';
}

const FOCAL_FIELDS = [['focal_x', 'focal_y'], ['background_focal_x', 'background_focal_y']] as const;

/** The block type's own focal fields, if it has them. */
export function blockFocalFields(type: Pick<BlockType, 'schema'>): readonly [string, string] | null {
  return FOCAL_FIELDS.find(([x]) => type.schema?.some(field => field.name === x)) ?? null;
}

/** Whether a block has its own point: any value but the middle, on any screen size. */
export function hasOwnFocal(data: Record<string, unknown> | undefined, type: Pick<BlockType, 'schema'>): boolean {
  const fields = blockFocalFields(type);
  return Boolean(fields?.some(name => {
    const value = data?.[name];
    const values = value && typeof value === 'object' ? Object.values(value) : [value];
    return values.some(item => item !== undefined && item !== null && item !== '' && Number.isFinite(Number(item)) && Number(item) !== 50);
  }));
}

/**
 * Whether the point of this block wins over the picture's: it has one, and the
 * picture is chosen in the block itself rather than read from a field.
 */
export function ownFocalWins(block: Pick<Block, 'data'>, type: Pick<BlockType, 'id' | 'schema'>): boolean {
  if (type.id === 'template/page_featured_image' || !hasOwnFocal(block.data, type)) return false;
  return !type.schema.some(field => field.type === 'image' && typeof block.data?.[field.name] === 'string' && (block.data[field.name] as string).includes('{{'));
}

interface FocalLookup { byUrl: { get(url: string): { focal?: FocalPoint } | undefined } }

const BG_URL = /--bg-image:(?:var\(--tr-bg-[a-f0-9]{8},\s*)?url\(([^)]*)\)/;
const unquote = (value: string) => value.trim().replace(/^(['"])(.*)\1$/, '$2');
const escapeAttr = (value: string) => value.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const position = ({ x, y }: FocalPoint) => `${x}% ${y}%`;
/** The custom properties cover a block that enlarges or positions its image with them; object-position covers every other crop. */
const declarations = (point: FocalPoint, important = '') =>
  `--focal_x:${point.x}${important};--focal_y:${point.y}${important};object-position:${position(point)}${important}`;

function hash(value: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < value.length; i++) h = Math.imul(h ^ value.charCodeAt(i), 0x01000193) >>> 0;
  return h.toString(16).padStart(8, '0');
}

function withStyle(tag: string, style: string, before: string | undefined): string {
  const next = escapeAttr([before?.trim().replace(/;$/, ''), style].filter(Boolean).join(';'));
  if (before !== undefined) return tag.replace(/(\sstyle\s*=\s*)(?:"[^"]*"|'[^']*'|[^\s>]+)/i, (_match, name: string) => `${name}"${next}"`);
  return tag.replace(/\s*\/?>$/, end => ` style="${next}"${end.startsWith(' ') || end === '>' ? end : ` ${end}`}`);
}

/** Markup in these is text or is not painted as authored. */
const INERT = new Set(['script', 'style', 'template', 'textarea', 'title', 'svg', 'math', 'iframe', 'noscript']);

/**
 * Write each picture's own focal point on the images and backgrounds that show
 * it, and remove the renderer's marker. Idempotent; an image whose author set
 * `object-position` keeps it. Backgrounds follow from the render version that
 * reads the media library for them at all.
 */
export function applyMediaFocalPoints(html: string, lookup?: FocalLookup, opts: { renderVersion?: number } = {}): string {
  if (!html) return html;
  const strip = (value: string) => value.includes(OWN_FOCAL_MARKER) ? value.replace(MARKER, '') : value;
  if (!lookup || html.length > 8 * 1024 * 1024 || !/<img\b|--bg-image:/i.test(html)) return strip(html);
  const backgrounds = (opts.renderVersion ?? 0) >= BACKGROUND_VARIANTS_RENDER_VERSION;
  const points = new Map<string, FocalPoint | null>();
  const pointOf = (url: string | undefined): FocalPoint | null => {
    if (!url) return null;
    if (!points.has(url)) points.set(url, focalPointOf(lookup.byUrl.get(url)?.focal));
    return points.get(url)!;
  };

  const edits: Array<{ start: number; end: number; text: string }> = [];
  const open: Array<{ name: string; block: boolean; own: boolean; inert: boolean; mobile?: { url: string; media: string }; after?: string }> = [];
  const parser = new Parser({
    onopentag(name, attrs) {
      const parent = open.at(-1);
      const block = 'data-presentation' in attrs || 'data-block' in attrs || 'data-template-block' in attrs;
      const own = block ? OWN_FOCAL_MARKER in attrs : parent?.own ?? false;
      const frame: (typeof open)[number] = { name, block, own, inert: (parent?.inert ?? false) || INERT.has(name) };
      open.push(frame);
      if (frame.inert) return;
      const replace = (text: string) => edits.push({ start: parser.startIndex, end: parser.endIndex + 1, text });
      const tag = () => html.slice(parser.startIndex, parser.endIndex + 1);

      if (name === 'source' && parent?.name === 'picture' && attrs.media && attrs.srcset && !/\s/.test(attrs.srcset) && !attrs.type) {
        parent.mobile = { url: attrs.srcset, media: attrs.media };
        return;
      }
      if (name === 'img') {
        if (own || /object-position\s*:/i.test(attrs.style ?? '') || 'data-tr-focal' in attrs) return;
        const point = pointOf(attrs.src);
        const mobile = parent?.name === 'picture' ? parent.mobile : undefined;
        const phone = mobile ? pointOf(mobile.url) : null;
        if (!point && !phone) return;
        let text = point ? withStyle(tag(), declarations(point), attrs.style) : tag();
        // Another picture on phones keeps its own point there.
        if (mobile && (phone?.x !== point?.x || phone?.y !== point?.y) && !/[<>{}]/.test(mobile.media)) {
          const id = hash(`${attrs.src} ${mobile.url}`);
          text = text.replace(/\s*\/?>$/, end => ` data-tr-focal="${id}"${end.startsWith(' ') || end === '>' ? end : ` ${end}`}`);
          parent!.after = `<style>@media ${mobile.media}{[data-tr-focal="${id}"]{${declarations(phone ?? { x: 50, y: 50 }, ' !important')}}}</style>`;
        }
        replace(text);
        return;
      }
      const background = backgrounds && !own && attrs.style ? BG_URL.exec(attrs.style)?.[1] : undefined;
      const point = background ? pointOf(unquote(background)) : null;
      if (!point) return;
      const style = attrs.style!.replace(/(--(?:background_)?focal_([xy]):)[\d.]+/g, (_match, property: string, axis: 'x' | 'y') => `${property}${point[axis]}`);
      if (style !== attrs.style) replace(withStyle(tag(), '', style));
    },
    onclosetag(name, implied) {
      const frame = open.pop();
      if (name === 'picture' && frame?.after && !implied) edits.push({ start: parser.endIndex + 1, end: parser.endIndex + 1, text: frame.after });
    },
  }, { decodeEntities: true });
  try { parser.end(html); } catch { return strip(html); }
  if (!edits.length) return strip(html);
  let out = '', cursor = 0;
  for (const edit of edits.sort((a, b) => a.start - b.start)) {
    if (edit.start < cursor) return strip(html);
    out += html.slice(cursor, edit.start) + edit.text; cursor = edit.end;
  }
  return strip(out + html.slice(cursor));
}
