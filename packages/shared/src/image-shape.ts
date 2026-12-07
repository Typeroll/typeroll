/**
 * Render version 31: a list's pictures share one shape (UX audit F045, F060,
 * I036). A Gallery of portrait and landscape pictures, or a list of cards
 * whose covers differ in shape, otherwise makes a ragged grid where titles
 * start at different heights.
 *
 * `image_shape` on a repeater (and its Gallery and Content type List aliases)
 * crops every item's picture to the chosen shape with object-fit: cover,
 * around the picture's focal point. "original", the default, keeps each
 * picture's own shape: it adds no attribute and no CSS at any render version,
 * so existing lists render byte for byte as before.
 */
import { IMAGE_SHAPE_RENDER_VERSION, resolveRenderVersion } from './render-version.js';
import type { Block, FieldDefinition } from './types.js';

/** Shape value → CSS aspect ratio. "original" is not listed: it sets nothing. */
export const IMAGE_SHAPES: Readonly<Record<string, string>> = {
  square: '1',
  landscape: '4/3',
  wide: '16/9',
  portrait: '3/4',
};

export const IMAGE_SHAPE_FIELD: FieldDefinition = {
  name: 'image_shape',
  type: 'select',
  label: 'Image shape',
  options: ['original', 'square', 'landscape', 'wide', 'portrait'],
  option_labels: ['Original (each picture keeps its shape)', 'Square (1:1)', 'Landscape (4:3)', 'Wide (16:9)', 'Portrait (3:4)'],
  default: 'original',
  min_render_version: IMAGE_SHAPE_RENDER_VERSION,
  help: 'Crops every picture in the list to the same shape around its focal point, so a row of portrait and landscape pictures lines up and card titles start at the same height. Original keeps each picture as it is.',
};

/** The shape a list's pictures are cropped to at a render version, or '' (original, unknown or an older version). */
export function imageShapeOf(data: Record<string, unknown> | undefined, renderVersion: unknown): string {
  const value = data?.image_shape;
  if (typeof value !== 'string' || !Object.hasOwn(IMAGE_SHAPES, value)) return '';
  return resolveRenderVersion(renderVersion) >= IMAGE_SHAPE_RENDER_VERSION ? value : '';
}

/** True when a tree has a list block whose pictures are cropped to a shape. */
export function usesImageShape(blocks: readonly Block[], isList: (type: string) => boolean, renderVersion: unknown): boolean {
  if (resolveRenderVersion(renderVersion) < IMAGE_SHAPE_RENDER_VERSION) return false;
  return blocks.some(block => (isList(block.type) && imageShapeOf(block.data, renderVersion) !== '')
    || usesImageShape(block.children ?? [], isList, renderVersion)
    || (block.slots ?? []).some(slot => usesImageShape(slot, isList, renderVersion)));
}

// The items are the list's own children, or the children of its carousel
// track, so a list nested inside an item keeps its own shape. An Image block
// (Gallery) and a Post card (Content type List) crop their picture; a card
// without a picture keeps its placeholder in the same shape. The rules set
// the picture's own properties rather than the items' variables, so an
// item's fixed or stretched image height gives way to the list's shape.
const items = (selector: string) => [
  `[data-block="repeater"][data-image-shape] > ${selector}`,
  `[data-block="repeater"][data-image-shape] > .tr-carousel-track > ${selector}`,
].join(',\n');

/** Platform CSS for lists with a shape; added to a page only when one of its lists has one. */
export const IMAGE_SHAPE_CSS = `${Object.entries(IMAGE_SHAPES).map(([shape, ratio]) => `[data-block="repeater"][data-image-shape="${shape}"] { --tr-image-shape:${ratio}; }`).join('\n')}
${items('[data-block="image"] .block-image-frame img')} { aspect-ratio:var(--tr-image-shape); height:auto; object-fit:cover; }
${items('[data-block="post_card"] .block-postcard-image')} { aspect-ratio:var(--tr-image-shape); position:static; height:auto; object-fit:cover; }`;
