// Finds content types whose pages repeat one layout without a shared template.
//
// Such pages were usually imported one by one. A change to the layout then
// means a change on every page, and the pages drift apart.

import type { Block, ContentType, Page } from '@typeroll/shared';

/** Fewer pages than this are no pattern yet. */
export const MIN_PAGES = 5;
const MIN_BLOCKS = 3;
const MIN_SHARE = 0.6;

export interface MissingTemplate {
  content_type: string;
  label: string;
  /** Live block pages of the type without a template. */
  pages: number;
  /** How many of them share `shape`. */
  same_shape: number;
  /** The shared top-level blocks, in order. */
  shape: string[];
  examples: string[];
}

/** Top-level blocks in order. Repeats count once, so a longer text has the same shape as a short one. */
function pageShape(blocks: readonly Block[] | undefined): string[] {
  return (blocks ?? []).map(block => block.type).filter((type, index, all) => type !== all[index - 1]);
}

export function missingTemplates(types: readonly ContentType[], pages: readonly Page[]): MissingTemplate[] {
  const found: MissingTemplate[] = [];
  for (const type of types) {
    // Ordinary pages are meant to differ.
    if (type.id === 'page' || type.template) continue;
    const own = pages.filter(page => page.content_type === type.id && !page.template && page.content_mode === 'blocks'
      && (page.status === 'published' || page.status === 'unlisted'));
    const shapes = new Map<string, { shape: string[]; pages: Page[] }>();
    for (const page of own) {
      const shape = pageShape(page.blocks);
      if (shape.length < MIN_BLOCKS) continue;
      const key = shape.join('\n');
      const entry = shapes.get(key) ?? { shape, pages: [] };
      entry.pages.push(page);
      shapes.set(key, entry);
    }
    const largest = [...shapes.values()].sort((a, b) => b.pages.length - a.pages.length)[0];
    if (!largest || largest.pages.length < MIN_PAGES || largest.pages.length < own.length * MIN_SHARE) continue;
    found.push({ content_type: type.id, label: type.label_plural || type.name, pages: own.length, same_shape: largest.pages.length,
      shape: largest.shape, examples: largest.pages.slice(0, 3).map(page => page.id) });
  }
  return found;
}
