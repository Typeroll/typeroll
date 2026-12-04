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

/** Returned when a new page looks like the start of a series that should be structured content. */
export interface RepeatedPageWarning {
  code: 'repeated_page_without_type' | 'repeated_layout_without_template';
  message: string;
  /** Pages the new one resembles. */
  similar_page_ids: string[];
}

/** The third page of a kind is early enough to change course, and late enough to be a pattern. */
const SERIES = 3;

const folder = (address: string | null) => address ? address.replace(/\/+$/, '').split('/').slice(0, -1).join('/') : '';

/**
 * Asks, as the page is created, whether it belongs to a series: pages in the
 * same folder or with the same layout, without a content type or template.
 * Never blocks; the answer may be that they only look alike.
 */
export function repeatedPageWarning(page: Page, type: ContentType, pages: readonly Page[], addressOf: (page: Page) => string | null): RepeatedPageWarning | null {
  if (page.content_mode !== 'blocks' || page.template || type.template) return null;
  const others = pages.filter(other => other.id !== page.id && (other.content_type ?? 'page') === type.id && other.content_mode === 'blocks' && !other.template);
  const shape = pageShape(page.blocks);
  const alike = shape.length < MIN_BLOCKS ? [] : others.filter(other => pageShape(other.blocks).join('\n') === shape.join('\n'));
  if (type.id !== 'page') {
    if (alike.length < SERIES - 1) return null;
    return { code: 'repeated_layout_without_template', similar_page_ids: alike.slice(0, 5).map(other => other.id),
      message: `${alike.length} other pages of "${type.id}" have the same blocks and no template. Create a page template for the shared layout and set it on the content type before adding more.` };
  }
  const parent = folder(addressOf(page));
  const siblings = parent ? others.filter(other => folder(addressOf(other)) === parent) : [];
  const similar = siblings.length >= alike.length ? siblings : alike;
  // Top-level pages often share an opening; ask for one more before calling it a series.
  if (similar.length < (similar === siblings ? SERIES - 1 : SERIES)) return null;
  const why = similar === siblings ? `${similar.length} other ordinary pages are in ${parent}/` : `${similar.length} other ordinary pages have the same blocks`;
  return { code: 'repeated_page_without_type', similar_page_ids: similar.slice(0, 5).map(other => other.id),
    message: `${why}. If they are of one kind, such as articles, events, staff or products, stop and create a content type with fields and a template, then move them with change_page_content_type. If they are not, continue.` };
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
