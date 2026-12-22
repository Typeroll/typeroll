/**
 * Navigation links in the heading font (`font: "heading"`) at menu sizes.
 *
 * A narrow or heavy heading face is drawn for large text: letters close up
 * below about 24px and a menu becomes hard to read. The write is kept and
 * warned about, and only when the face is known to be narrow or heavy; a
 * family nothing is known about says nothing.
 */
import type { BlockTreeWarning } from './block-tree-warnings.js';
import { catalogFont, fontFileWeightRange, isCondensedFamily, type SiteFontFile } from './font-plan.js';

/** Below this text size (px) a narrow or heavy face is hard to read in a menu. */
export const NAVIGATION_HEADING_FONT_MIN_PX = 24;

type LibraryFace = Pick<SiteFontFile, 'family' | 'weight' | 'condensed' | 'width_class'>;

/** Catalog families whose only weight is drawn heavy although it is numbered 400. */
const HEAVY_FAMILIES = new Set([
  'abril fatface', 'alfa slab one', 'archivo black', 'black ops one', 'bungee', 'changa one', 'fugaz one', 'gravitas one',
  'lilita one', 'luckiest guy', 'paytone one', 'ramabhadra', 'titan one',
]);
/** Family names that say the face is heavy: "Brand Black", "Example Fatface", "… Extra Bold". */
const HEAVY_FAMILY_NAME = /\b(?:black|heavy|fatface|extra ?bold|ultra ?bold)\b/i;
const HEAVY_WEIGHT = 800;

/** Whether a family is known to be narrow or heavy: from the site's uploaded files, the catalog or its name. Null when neither is known. */
export function displayFaceKind(family: unknown, library: readonly LibraryFace[] = []): 'narrow' | 'heavy' | null {
  const name = typeof family === 'string' ? family.trim() : '';
  if (!name) return null;
  if (isCondensedFamily(name, library)) return 'narrow';
  const key = name.toLowerCase();
  const files = library.filter(file => file.family.trim().toLowerCase() === key);
  // The lightest file of an uploaded family decides, whatever the family is called.
  if (files.length) return Math.min(...files.map(file => fontFileWeightRange(file)[0])) >= HEAVY_WEIGHT ? 'heavy' : null;
  if (HEAVY_FAMILIES.has(key)) return 'heavy';
  const catalog = catalogFont(name);
  if (catalog) return Math.min(...catalog.weights) >= HEAVY_WEIGHT ? 'heavy' : null;
  return HEAVY_FAMILY_NAME.test(name) ? 'heavy' : null;
}

/** The smallest text size (px) the block sets, or null when it sets none and inherits the body text size. */
function smallestSize(value: unknown): number | null {
  const values = value && typeof value === 'object' && !Array.isArray(value) ? Object.values(value) : [value];
  const sizes = values.map(entry => typeof entry === 'string' && entry.trim() ? Number(entry) : entry).filter((entry): entry is number => typeof entry === 'number' && Number.isFinite(entry));
  return sizes.length ? Math.min(...sizes) : null;
}

export interface SmallNavigationHeadingFont { block_id?: string; path: string; size: number | null }

type RawBlock = { id?: unknown; type?: unknown; data?: Record<string, unknown> | null; children?: unknown; slots?: unknown };

/** The block when it shows links in the heading font below the size; null otherwise, or when a link style of its own decides the look. */
export function smallNavigationHeadingFont(block: RawBlock, path: string): SmallNavigationHeadingFont | null {
  if (block.type !== 'core/navigation_links' || block.data?.font !== 'heading') return null;
  const partStyles = block.data.part_styles;
  if (partStyles && typeof partStyles === 'object' && (partStyles as Record<string, unknown>).link) return null;
  const size = smallestSize(block.data.font_size_px);
  if (size !== null && size >= NAVIGATION_HEADING_FONT_MIN_PX) return null;
  return { ...(typeof block.id === 'string' && block.id ? { block_id: block.id } : {}), path: `${path}.data.font`, size };
}

/** Every such block in a tree, children and slots included. `root` is the tree's path in the write. */
export function smallNavigationHeadingFonts(value: unknown, root = 'blocks'): SmallNavigationHeadingFont[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((block, index) => {
    if (!block || typeof block !== 'object' || Array.isArray(block)) return [];
    const at = `${root}[${index}]`;
    const raw = block as RawBlock;
    const own = smallNavigationHeadingFont(raw, at);
    return [
      ...(own ? [own] : []),
      ...smallNavigationHeadingFonts(raw.children, `${at}.children`),
      ...(Array.isArray(raw.slots) ? raw.slots.flatMap((slot, s) => smallNavigationHeadingFonts(slot, `${at}.slots[${s}]`)) : []),
    ];
  });
}

/** `navigation_heading_font_small` warnings for the blocks found, given the site's heading family and uploaded fonts. */
export function navigationHeadingFontWarnings(found: readonly SmallNavigationHeadingFont[], headingFamily: unknown, library: readonly LibraryFace[] = []): BlockTreeWarning[] {
  const kind = found.length ? displayFaceKind(headingFamily, library) : null;
  if (!kind) return [];
  return found.map(({ block_id, path, size }) => ({
    code: 'navigation_heading_font_small' as const, ...(block_id ? { block_id } : {}), block_type: 'core/navigation_links', path, field: 'font',
    message: `The links use the heading font "${(headingFamily as string).trim()}", a ${kind} face, at ${size === null ? 'the body text size' : `${size}px`}. Below about ${NAVIGATION_HEADING_FONT_MIN_PX}px it is hard to read in a menu. Set font to "body", or font_size_px to ${NAVIGATION_HEADING_FONT_MIN_PX} or more.`,
  }));
}
