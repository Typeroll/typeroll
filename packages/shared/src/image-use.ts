/**
 * Where an image field is shown, and how the image is cropped there.
 *
 * An editor who uploads a picture for a news item sees a field, not the page
 * template and the lists that show it. These functions read the same block
 * settings as the renderer (a content type's page template, every list of the
 * type, composed block types, and a block's own image) and describe the
 * result per screen size: the whole image or a crop, its shape, the part that
 * is kept and how many stand side by side. The editor shows the text at the
 * image field; the API and MCP return it with the content type.
 *
 * It reads settings, not rendered pixels. A site's own CSS can change a
 * picture further. A block type made for the site usually crops with CSS of its
 * own (block-image-css.ts); one whose CSS does not say is reported as `custom`
 * rather than guessed at.
 */
import { BREAKPOINT_ORDER, resolveBreakpointWidths, resolveResponsive, type Breakpoint, type BreakpointWidths } from './breakpoints.js';
import { isComposedBlockType, withFieldDefaults } from './composed-blocks.js';
import { ownImageCrop, type OwnImageCrop } from './block-image-css.js';
import { IMAGE_SHAPES, imageShapeOf } from './image-shape.js';
import { listedContentTypes } from './page-source.js';
import { blockFocalFields } from './media-focal.js';
import { expandBlockAlias } from './render-blocks.js';
import { fieldDefaultAt, resolveRenderVersion } from './render-version.js';
import { CONTENT_WIDTH_DEFAULTS, contentWidthsError, type ContentWidths } from './site-display-settings.js';
import type { Block, BlockType, ContentType } from './types.js';

type Registry = Parameters<typeof expandBlockAlias>[1];

export interface ImageFrame {
  /** `whole`: never cropped. `cropped`: cut to fill its frame. `custom`: decided by the block type's own markup. */
  shown: 'whole' | 'cropped' | 'custom';
  /** The shape of the crop, such as 16:9. Absent when it follows the text or the screen. */
  ratio?: string;
  max_height_px?: number;
}

export interface ImageUseSize extends ImageFrame {
  /** Screen width from which this applies, in px. */
  from_px: number;
  /** Cards side by side, for a list in columns. */
  per_row?: number;
}

export interface ImagePlace { kind: 'page' | 'template' | 'partial'; id: string; name: string }

export interface ImageUse {
  /** `page`: the item's own page. `list`: a list or card on other pages. `block`: one block's own image. */
  kind: 'page' | 'list' | 'block';
  /** Where the lists are. Empty for `page` and `block`. */
  places: ImagePlace[];
  sizes: ImageUseSize[];
  /**
   * The point the crop keeps, in percent from the left and the top, for a
   * picture without a focal point of its own. A block's own point (kind
   * `block`, not the middle) also goes before the picture's.
   */
  focal?: { x: number; y: number };
  /** The point comes from the block type, so a picture's own focal point goes before it. */
  type_focal?: true;
  /** What a missing image leaves: nothing, or a placeholder. */
  missing?: 'omit' | 'placeholder';
}

export interface ImageGuide {
  uses: ImageUse[];
  /** A picture that works everywhere the field is shown. */
  recommended?: { ratio?: string; min_width_px: number };
  /** The same in plain English, one sentence per line. */
  summary: string[];
}

export interface ImageUseSettings {
  renderVersion?: unknown;
  responsiveBreakpoints?: unknown;
  contentWidths?: unknown;
}

const isCoreType = (type: Pick<BlockType, 'id'>): boolean => /^(?:core|template)\//.test(type.id);

const ASPECT_NAMES: Readonly<Record<string, string>> = { landscape: '16:9', square: '1:1', portrait: '3:4' };
const FULL_WIDTH = 1920;
const BINDING = /^\s*\{\{\{?\s*([\w.]+)\s*\}?\}\}\s*$/;

/** A block's settings as the renderer reads them at one screen size. */
function reader(block: Block, type: BlockType, renderVersion: number, bp: Breakpoint): (name: string) => unknown {
  return name => {
    const field = type.schema?.find(candidate => candidate.name === name);
    const raw = block.data?.[name] ?? (field ? fieldDefaultAt(field, renderVersion) : undefined);
    return resolveResponsive(raw as never, bp);
  };
}

const positive = (value: unknown): number | undefined => {
  const number = Number(value);
  return value !== '' && value != null && Number.isFinite(number) && number > 0 ? number : undefined;
};
const ratioOf = (value: unknown): string | undefined => {
  const name = String(value ?? '');
  return ASPECT_NAMES[name] ?? (/^\d+:\d+$/.test(name) ? name : undefined);
};
/** An aspect and a fit: cropped only when the picture has to fill a frame of another shape. */
const framed = (ratio: string | undefined, fit: unknown): ImageFrame =>
  ratio && fit === 'cover' ? { shown: 'cropped', ratio } : { shown: 'whole' };

/** How a core block shows the image of `field`, or null when it does not show it. */
function frameOf(type: BlockType, field: string, get: (name: string) => unknown, renderVersion: number): ImageFrame | null {
  switch (type.id) {
    case 'core/post_card': {
      if (get('show_image') === false) return null;
      const sizing = get('image_sizing');
      if (sizing === 'stretch' || (sizing === 'fixed' && positive(get('image_height_px')))) return { shown: get('image_fit') === 'cover' ? 'cropped' : 'whole' };
      return framed(ratioOf(get('image_aspect')), get('image_fit'));
    }
    case 'core/image': {
      if ((positive(get('scale_percent')) ?? 100) > 100) return { shown: 'cropped' };
      return framed(ratioOf(get('aspect_ratio')), get('fit'));
    }
    case 'template/page_featured_image': {
      const max = positive(get('max_height_px')), frame = framed(ratioOf(get('aspect_ratio')), get('fit'));
      // A height limit on a picture that fills its width cuts off the rest.
      if (max && get('fit') === 'cover' && frame.shown === 'whole') return { shown: 'cropped', max_height_px: max };
      return { ...frame, ...(max ? { max_height_px: max } : {}) };
    }
    case 'core/hero':
      if (get('layout') === 'full-image') return get('image_fit') === 'contain' ? { shown: 'whole' } : { shown: 'cropped' };
      // Before render version 31 the ratio shaped the section, not its picture.
      return framed(renderVersion >= 31 ? ratioOf(get('aspect_ratio')) : undefined, get('image_fit'));
    case 'core/feature_row': return framed(ratioOf(get('image_aspect')), get('image_fit'));
    case 'core/team_member': return framed(ratioOf(get('photo_aspect')), 'cover');
    case 'core/media_card': return { shown: get('image_fit') === 'cover' ? 'cropped' : 'whole' };
    case 'core/logo_item': return { shown: 'whole' };
    case 'core/section':
    case 'core/cta': return field === 'background_image' ? { shown: 'cropped' } : null;
    case 'core/container': return field === 'background_image' ? { shown: get('background_fit') === 'contain' ? 'whole' : 'cropped' } : null;
    default: return { shown: 'custom' };
  }
}

function focalOf(get: (name: string) => unknown): { x: number; y: number } {
  const at = (name: string) => {
    const raw = get(`focal_${name}`) ?? get(`background_focal_${name}`);
    const value = raw === '' || raw == null ? NaN : Number(raw);
    return Number.isFinite(value) ? Math.min(100, Math.max(0, value)) : 50;
  };
  return { x: at('x'), y: at('y') };
}

/** One entry per screen size at which something changes. */
function mergeSizes(sizes: ImageUseSize[]): ImageUseSize[] {
  const same = (a: ImageUseSize, b: ImageUseSize) => a.shown === b.shown && a.ratio === b.ratio && a.max_height_px === b.max_height_px && a.per_row === b.per_row;
  return sizes.filter((size, index) => index === 0 || !same(size, sizes[index - 1]!));
}

/** The least width of a card in a grid list, below which the list drops a column (block-defaults.ts). */
const minimumItem = (typeId: string) => typeId === 'core/logo_item' ? 112 : typeId.startsWith('core/') && typeId !== 'core/image' ? 224 : 160;
const GAP = 24;

/** Screen widths to describe: each site breakpoint, and 768 px where lists leave their phone columns. */
function steps(widths: BreakpointWidths): Array<{ bp: Breakpoint; from: number; at: number }> {
  const starts = BREAKPOINT_ORDER.map(bp => ({ bp, from: widths[bp] }));
  if (!starts.some(start => start.from === 768)) {
    const before = [...starts].reverse().find(start => start.from < 768)!;
    starts.push({ bp: before.bp, from: 768 });
  }
  return starts.sort((a, b) => a.from - b.from).map(start => ({ ...start, at: start.from || 390 }));
}

function columnsAt(list: Block, type: BlockType, itemType: string, renderVersion: number, bp: Breakpoint, screen: number, width: number): number | undefined {
  const get = reader(list, type, renderVersion, bp);
  const layout = String(get('layout') ?? 'grid');
  if (layout === 'list') return 1;
  if (!['grid', 'masonry', 'carousel'].includes(layout)) return undefined;
  const raw = list.data?.cols;
  const perScreen = raw !== null && typeof raw === 'object';
  const columns = screen < 768 && !perScreen && layout !== 'carousel' ? positive(get('mobile_cols')) ?? 1 : positive(get('cols')) ?? 3;
  if (layout !== 'grid' || renderVersion < 14) return columns;
  const least = positive(get('min_item_width_px')) ?? minimumItem(itemType);
  const room = Math.min(screen - 32, width);
  return Math.max(1, Math.min(columns, Math.floor((room + GAP) / (least + GAP))));
}

interface Found { kind: 'page' | 'list' | 'block'; field: string; use: Omit<ImageUse, 'places' | 'kind'>; width: number }
/** The content type field an expression such as `page.image` reads, if any. */
type Env = (path: string) => string | undefined;

class Reader {
  readonly version: number;
  readonly steps: ReturnType<typeof steps>;
  readonly widths: Required<ContentWidths>;
  found: Found[] = [];
  /** The crop that the CSS of the composed type around the current blocks gives its pictures. */
  private around: OwnImageCrop | null = null;

  constructor(readonly registry: Registry, settings: ImageUseSettings, readonly typeId: string, readonly fields: ReadonlySet<string>, readonly partials: ReadonlyMap<string, readonly Block[]>) {
    this.version = resolveRenderVersion(settings.renderVersion);
    this.steps = steps(resolveBreakpointWidths(settings.responsiveBreakpoints));
    const own = settings.contentWidths && !contentWidthsError(settings.contentWidths) ? settings.contentWidths as ContentWidths : {};
    this.widths = { ...CONTENT_WIDTH_DEFAULTS, ...own };
  }

  describe(block: Block, type: BlockType, imageField: string, columns?: (bp: Breakpoint, screen: number) => number | undefined, shape?: string): Omit<ImageUse, 'places' | 'kind'> | null {
    const sizes: ImageUseSize[] = [];
    const own = isCoreType(type) ? (type.id === 'core/image' ? this.around : null) : ownImageCrop(type, imageField);
    for (const step of this.steps) {
      const frame = own ? { shown: 'cropped' as const, ...(own.ratio ? { ratio: own.ratio } : {}) } : shape && ['core/image', 'core/post_card'].includes(type.id)
        ? { shown: 'cropped' as const, ratio: IMAGE_SHAPES[shape]!.includes('/') ? IMAGE_SHAPES[shape]!.replace('/', ':') : `${IMAGE_SHAPES[shape]}:1` }
        : frameOf(type, imageField, reader(block, type, this.version, step.bp), this.version);
      if (!frame) continue;
      const perRow = columns?.(step.bp, step.at);
      sizes.push({ from_px: step.from, ...frame, ...(perRow ? { per_row: perRow } : {}) });
    }
    if (!sizes.length) return null;
    const get = reader(block, type, this.version, 'desktop');
    return {
      sizes: mergeSizes(sizes),
      ...(sizes.some(size => size.shown === 'cropped') ? { focal: own?.position ?? focalOf(get) } : {}),
      ...(own?.position ? { type_focal: true as const } : {}),
      ...(type.id === 'core/post_card' ? { missing: get('missing_image') === 'placeholder' ? 'placeholder' as const : 'omit' as const } : {}),
    };
  }

  /** The widest the picture gets on any screen, in CSS px. */
  shownWidth(width: number, columns?: (bp: Breakpoint, screen: number) => number | undefined): number {
    return Math.max(...this.steps.map((step, index) => Math.min(this.steps[index + 1]?.from ?? FULL_WIDTH, width) / (columns?.(step.bp, step.at) ?? 1)));
  }

  widthOf(block: Block, type: BlockType, around: number): number {
    const get = reader(block, type, this.version, 'desktop');
    const px = positive(get('max_width_px')) ?? (type.id === 'core/image' ? positive(get('max_width')) : undefined);
    if (px) return Math.min(px, type.id === 'core/section' ? FULL_WIDTH : around);
    const name = String(get('width') ?? '');
    if (type.id === 'core/section') return name === 'full' ? FULL_WIDTH : this.widths[name as keyof ContentWidths] ?? around;
    if (type.id === 'template/page_featured_image' || type.id === 'core/image') return Math.min(around, ({ narrow: 512, normal: 768, wide: 1024 } as Record<string, number>)[name] ?? around);
    return type.id === 'core/container' ? Math.min(around, this.widths[name as keyof ContentWidths] ?? around) : around;
  }

  add(kind: 'page' | 'list', field: string | undefined, use: Omit<ImageUse, 'places' | 'kind'> | null, width: number, columns?: (bp: Breakpoint, screen: number) => number | undefined): void {
    if (field && use && this.fields.has(field)) this.found.push({ kind, field, use, width: this.shownWidth(width, columns) });
  }

  tree(blocks: readonly Block[] | undefined, env: Env, kind: 'page' | 'list', width: number, columns?: (bp: Breakpoint, screen: number) => number | undefined, depth = 0): void {
    if (!Array.isArray(blocks) || depth > 24) return;
    for (const source of blocks) {
      if (!source || typeof source !== 'object') continue;
      const expanded = expandBlockAlias(source, this.registry);
      if (!expanded) continue;
      const { block, blockType: type } = expanded;
      const data = block.data ?? {};
      const inner = this.widthOf(block, type, width);

      if (type.id === 'core/global_block') {
        this.tree(this.partials.get(String(data.global_block_id ?? '')), env, kind, inner, columns, depth + 1);
        continue;
      }
      if (type.container === 'repeater') { this.list(block, type, env, inner, depth); continue; }
      if (type.id === 'template/page_featured_image') {
        if (kind === 'page') for (const [name, fallback] of [['field', 'og_image'], ['mobile_field', '']] as const) {
          const field = String(data[name] ?? fallback);
          if (field) this.add('page', env(`page.${field}`), this.describe(block, type, 'image', columns), inner, columns);
        }
        continue;
      }
      if (isComposedBlockType(type)) {
        const props = withFieldDefaults(type.schema, data);
        this.composed(type, path => path.startsWith('props.') ? this.bound(props[path.slice(6)], env) : env(path), kind, inner, columns, depth + 1);
      } else {
        for (const [name, value] of Object.entries(data)) {
          if (typeof value !== 'string' || !value.includes('{{')) continue;
          const isImage = type.schema?.some(field => field.name === name && field.type === 'image');
          const field = this.bound(value, env);
          if (isImage && field) this.add(kind, field, this.describe(block, type, name, columns), inner, columns);
          // HTML that shows the picture. A site's own block without an image only reads the field, to show or hide something.
          else if (!isImage && (isCoreType(type) || /<img\b|background/i.test(type.template ?? ''))) for (const match of value.matchAll(/\{\{\{?\s*[#&]?\s*([\w.]+)/g)) this.add(kind, env(match[1]!), this.custom(columns), inner, columns);
        }
      }
      // A grid's children share its width; a column count set here is not per item of a list.
      this.tree(block.children, env, kind, inner, columns, depth + 1);
      for (const slot of block.slots ?? []) this.tree(slot, env, kind, inner, columns, depth + 1);
    }
  }

  /** The blocks of a composed type, whose own CSS can crop the pictures in them. */
  composed(type: BlockType, env: Env, kind: 'page' | 'list', width: number, columns: ((bp: Breakpoint, screen: number) => number | undefined) | undefined, depth: number): void {
    const before = this.around;
    this.around = ownImageCrop(type) ?? before;
    this.tree(type.composition, env, kind, width, columns, depth);
    this.around = before;
  }

  bound(value: unknown, env: Env): string | undefined {
    const match = typeof value === 'string' ? BINDING.exec(value) : null;
    return match ? env(match[1]!) : undefined;
  }

  custom(columns?: (bp: Breakpoint, screen: number) => number | undefined): Omit<ImageUse, 'places' | 'kind'> {
    return { sizes: mergeSizes(this.steps.map(step => { const perRow = columns?.(step.bp, step.at); return { from_px: step.from, shown: 'custom' as const, ...(perRow ? { per_row: perRow } : {}) }; })) };
  }

  list(block: Block, type: BlockType, env: Env, width: number, depth: number): void {
    const data = block.data ?? {};
    const source = String(data.source_type ?? 'static');
    const listed = source === 'pages' ? listedContentTypes(data, this.version) : ['related', 'backlinks'].includes(source) ? [String(data.content_type ?? '')] : [];
    const ofType = listed.includes(this.typeId) || (source === 'pages' && this.typeId === 'page' && !listed.filter(Boolean).length);
    const itemEnv: Env = path => path.startsWith('item.') ? (ofType ? path.slice(5) : undefined) : env(path);
    const itemId = String(data.item_block ?? '');
    const itemType = itemId ? expandBlockAlias({ id: '', type: itemId, data: {} }, this.registry) : undefined;
    const columns = (bp: Breakpoint, screen: number) => columnsAt(block, type, itemId, this.version, bp, screen, width);
    if (!itemId) { this.tree(block.children, itemEnv, 'list', width, columns, depth + 1); return; }
    if (!itemType || !ofType) return;
    const overrides = (data.item_overrides && typeof data.item_overrides === 'object' ? data.item_overrides : {}) as Record<string, unknown>;
    const item: Block = { ...itemType.block, data: { ...itemType.block.data, ...overrides } };
    const shape = imageShapeOf(data, this.version);
    // An item's own field fills the block's field of the same name, unless the list sets it.
    const fieldFor = (name: string) => overrides[name] === undefined ? name : this.bound(overrides[name], itemEnv);
    if (itemType.blockType.id === 'core/post_card') {
      const field = overrides.image === undefined ? String(reader(item, itemType.blockType, this.version, 'desktop')('image_field') || 'image') : this.bound(overrides.image, itemEnv);
      this.add('list', field, this.describe(item, itemType.blockType, 'image', columns, shape), width, columns);
    } else if (isComposedBlockType(itemType.blockType)) {
      this.composed(itemType.blockType, path => path.startsWith('props.') ? fieldFor(path.slice(6)) : itemEnv(path), 'list', width, columns, depth + 1);
    } else {
      for (const field of itemType.blockType.schema ?? []) if (field.type === 'image') this.add('list', fieldFor(field.name), this.describe(item, itemType.blockType, field.name, columns, shape), width, columns);
    }
  }
}

const PHONE = 640;
const columnText = (use: ImageUse): string => {
  const phone = use.sizes[0]?.per_row, wide = use.sizes[use.sizes.length - 1]?.per_row;
  if (!phone || !wide || (phone === 1 && wide === 1)) return '';
  return phone === wide ? `, ${wide} side by side` : `, ${wide} side by side on a large screen and ${phone} on a phone`;
};
function frameText(size: ImageFrame): string {
  if (size.shown === 'custom') return 'shaped by the site’s own block';
  if (size.shown === 'cropped') return size.ratio ? `cropped to ${size.ratio}` : size.max_height_px ? `cropped when it is taller than ${size.max_height_px} px` : 'cropped to fill its space, which changes with the screen and the text';
  return `the whole image${size.max_height_px ? `, at most ${size.max_height_px} px high` : ''}`;
}
function keptText(use: ImageUse): string {
  if (!use.focal) return '';
  const { x, y } = use.focal;
  const vertical = y < 45 ? 'upper part' : y > 55 ? 'lower part' : '', horizontal = x < 45 ? 'left side' : x > 55 ? 'right side' : '';
  const part = [vertical, horizontal].filter(Boolean).join(' and the ') || 'middle';
  if (use.kind === 'block' && blockPointWins(use)) return `, keeping the ${part}`;
  return `, around the picture’s focal point (the ${part} when it has none)`;
}
/** Whether a placed block has chosen its own point; the middle is the default, not a choice. */
export function blockPointWins(use: Pick<ImageUse, 'kind' | 'focal' | 'type_focal'>): boolean {
  return use.kind === 'block' && !use.type_focal && Boolean(use.focal && (use.focal.x !== 50 || use.focal.y !== 50));
}
function sizesText(use: ImageUse): string {
  const frames = use.sizes.filter((size, index) => index === 0 || frameText(size) !== frameText(use.sizes[index - 1]!));
  const text = frames.length === 1 ? frameText(frames[0]!)
    : frames.map((size, index) => `${frameText(size)} ${index === 0 ? (frames[1]!.from_px <= PHONE ? 'on a phone' : `below ${frames[1]!.from_px} px`) : `from ${size.from_px} px`}`).join(', ');
  return `${text}${keptText(use)}`;
}
function placesText(places: readonly ImagePlace[]): string {
  const names = [...new Set(places.map(place => place.kind === 'template' ? `pages with the template ${place.name}` : place.name))];
  return names.length > 3 ? `${names.slice(0, 2).join(', ')} and ${names.length - 2} more` : names.join(', ').replace(/, ([^,]*)$/, ' and $1');
}

/** The plain-English lines and the recommended picture for a set of uses. */
export function imageGuide(uses: ImageUse[], width = 0, optional = true): ImageGuide {
  const summary = uses.map(use => {
    const text = sizesText(use);
    if (use.kind === 'page') return `On its own page: ${text}.`;
    if (use.kind === 'list') return `In lists (${placesText(use.places)}): ${text}${columnText(use)}.`;
    return `${text.charAt(0).toUpperCase()}${text.slice(1)}.`;
  });
  const ratios = uses.flatMap(use => use.sizes.flatMap(size => size.shown === 'cropped' && size.ratio ? [size.ratio] : []));
  const ratio = [...new Set(ratios)].sort((a, b) => ratios.filter(value => value === b).length - ratios.filter(value => value === a).length)[0];
  const known = uses.some(use => use.sizes.some(size => size.shown !== 'custom'));
  if (!known) return { uses, summary };
  // Twice the shown width is sharp on a phone or a high-density screen; more than 1600 px only pays off edge to edge.
  const least = width >= FULL_WIDTH ? FULL_WIDTH : Math.min(1600, Math.max(400, Math.ceil(width / 50) * 100));
  const [across, down] = (ratio ?? '').split(':').map(Number);
  const direction = !ratio ? '' : across! > down! ? `a landscape picture (${ratio})` : across === down ? `a square picture (${ratio})` : `a portrait picture (${ratio})`;
  summary.push(`Best: ${direction ? `${direction}, ` : 'any shape, '}at least ${least} px wide${new Set(ratios).size > 1 ? ', with the subject in the middle' : ''}. Other pictures work too.`);
  if (optional) {
    const lists = uses.filter(use => use.kind === 'list' && use.missing);
    if (lists.some(use => use.missing === 'placeholder')) summary.push('Without an image, some lists show a placeholder.');
    else if (lists.length) summary.push('Without an image, the lists show the text only.');
  }
  return { uses, recommended: { ...(ratio ? { ratio } : {}), min_width_px: least }, summary };
}

export interface ImageUseDocument extends ImagePlace { blocks: readonly Block[] | undefined; published?: boolean }

export interface ImageUseInput extends ImageUseSettings {
  contentType: Pick<ContentType, 'id' | 'fields'>;
  registry: Registry;
  /** The blocks of the template the type's pages use. */
  template?: readonly Block[];
  /** Everything that can hold a list of the type: pages, templates and global blocks. */
  documents: readonly ImageUseDocument[];
  /** Global blocks by id, for a template that places one. */
  partials?: ReadonlyMap<string, readonly Block[]>;
}

/** For each image field of a content type that something shows: where, and how it is cropped there. */
export function contentTypeImageGuides(input: ImageUseInput): Record<string, ImageGuide> {
  const imageFields = input.contentType.fields.filter(field => field.type === 'image');
  if (!imageFields.length) return {};
  const names = new Set(imageFields.map(field => field.name));
  const found: Array<Found & { place?: ImagePlace; published?: boolean }> = [];
  const read = (blocks: readonly Block[] | undefined, env: Env, partials: ReadonlyMap<string, readonly Block[]>) => {
    const walk = new Reader(input.registry, input, input.contentType.id, names, partials);
    walk.tree(blocks, env, 'page', walk.widths.wide);
    return walk.found;
  };
  found.push(...read(input.template, path => path.startsWith('page.') ? path.slice(5).replace(/^fields\./, '') : undefined, input.partials ?? new Map()).filter(item => item.kind === 'page'));
  for (const { blocks, published, ...place } of input.documents) {
    // A global block is listed under its own name, not once for every page that places it.
    for (const item of read(blocks, () => undefined, new Map())) found.push({ ...item, place, published });
  }
  const guides: Record<string, ImageGuide> = {};
  for (const name of names) {
    const own = found.filter(item => item.field === name);
    // Drafts count only until something is published: visitors do not see them.
    const visible = own.some(item => item.place && item.published !== false) ? own.filter(item => !item.place || item.published !== false) : own;
    const groups = new Map<string, ImageUse>();
    for (const item of visible) {
      const key = `${item.kind}:${JSON.stringify(item.use)}`;
      const group = groups.get(key) ?? { kind: item.kind, places: [], ...item.use };
      if (item.place && !group.places.some(place => place.kind === item.place!.kind && place.id === item.place!.id)) group.places.push(item.place);
      groups.set(key, group);
    }
    if (!groups.size) continue;
    const uses = [...groups.values()].sort((a, b) => Number(b.kind === 'page') - Number(a.kind === 'page') || b.places.length - a.places.length);
    const width = Math.max(...visible.map(item => item.width));
    guides[name] = imageGuide(uses, width, !imageFields.find(field => field.name === name)!.required);
  }
  return guides;
}

/**
 * How one placed block shows the picture in its own image field; null for a
 * core block that decides it itself. `registry` needs the types that a composed
 * type is built from.
 */
export function blockImageGuide(block: Block, field: string, registry: Registry, settings: ImageUseSettings): ImageGuide | null {
  const expanded = expandBlockAlias(block, registry);
  // A logo is shown small and whole: there is nothing to prepare for.
  if (!expanded || expanded.blockType.container === 'repeater' || expanded.blockType.id === 'core/logo_item') return null;
  const walk = new Reader(registry, settings, '', new Set(), new Map());
  let use = isComposedBlockType(expanded.blockType) ? composedUse(expanded.block, expanded.blockType, field, registry, settings) : walk.describe(expanded.block, expanded.blockType, field);
  if (!use && !isCoreType(expanded.blockType)) use = walk.custom();
  if (!use || (isCoreType(expanded.blockType) && use.sizes.some(size => size.shown === 'custom'))) return null;
  const { missing: _missing, ...shown } = use;
  return imageGuide([{ kind: 'block', places: [], ...shown }], walk.widthOf(expanded.block, expanded.blockType, walk.widths.normal), false);
}

/** A composed type shows its picture in one of the blocks it is built from. */
function composedUse(block: Block, type: BlockType, field: string, registry: Registry, settings: ImageUseSettings): Omit<ImageUse, 'places' | 'kind'> | null {
  const walk = new Reader(registry, settings, '', new Set([field]), new Map());
  walk.tree([{ ...block, type: type.id, data: { ...block.data, [field]: `{{page.${field}}}` } }], path => path === `page.${field}` ? field : undefined, 'page', walk.widths.normal);
  const uses = walk.found.filter(item => item.field === field).map(item => item.use);
  const use = uses.find(item => item.sizes.some(size => size.shown !== 'custom')) ?? uses[0];
  // The point of a block inside the type is the type's, not a choice made for this picture.
  return use ? { ...use, ...(use.focal ? { type_focal: true as const } : {}) } : null;
}

export interface ImageLayoutFields {
  /** The settings that shape and crop the picture, by role. Only those the block type has. */
  shape?: string;
  fit?: string;
  focal?: readonly [string, string];
  /** The settings matter only with a picture: a background. */
  background: boolean;
}

const LAYOUT_FIELDS: Readonly<Record<string, { image: string; shape?: string; fit?: string; background?: boolean }>> = {
  'core/image': { image: 'src', shape: 'aspect_ratio', fit: 'fit' },
  'core/hero': { image: 'image', shape: 'aspect_ratio', fit: 'image_fit' },
  'core/post_card': { image: 'image', shape: 'image_aspect', fit: 'image_fit' },
  'core/feature_row': { image: 'image', shape: 'image_aspect', fit: 'image_fit' },
  'core/team_member': { image: 'photo', shape: 'photo_aspect' },
  'core/media_card': { image: 'image', fit: 'image_fit' },
  // The picture comes from a page field, so the settings belong to the choice of that field.
  'template/page_featured_image': { image: 'field', shape: 'aspect_ratio', fit: 'fit' },
  'core/container': { image: 'background_image', fit: 'background_fit', background: true },
  'core/section': { image: 'background_image', background: true },
  'core/cta': { image: 'background_image', background: true },
};

/** The shape, fit and focal point settings that belong to a block's picture in `field`, so a form can show them beside it. */
export function imageLayoutFields(type: BlockType, field: string): ImageLayoutFields | null {
  const known = LAYOUT_FIELDS[type.id];
  if (!known || known.image !== field) return null;
  const has = (name: string | undefined) => name && type.schema.some(candidate => candidate.name === name) ? name : undefined;
  const shape = has(known.shape), fit = has(known.fit), focal = blockFocalFields(type);
  return { ...(shape ? { shape } : {}), ...(fit ? { fit } : {}), ...(focal ? { focal } : {}), background: known.background === true };
}
