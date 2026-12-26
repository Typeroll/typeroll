// `custom_styling_in_text`: a write sent text that carries styling of its own.
//
// A `style` attribute or a `<style>` element inside a block's text works, and
// migrated or specially designed pages depend on it, so the write is always
// stored. But such styling cannot be changed in the editor and does not
// follow the site's theme, and an agent that reaches for it has usually
// missed a block setting, a Style or a block type. The warning says so and
// names those, once per block.
//
// Raw HTML blocks and embeds hold markup by design (the HTML block has its
// own approval) and are not read.
import type { Block, BlockTreeWarning } from '@typeroll/shared';

const RAW_MARKUP_TYPES = new Set(['core/html', 'core/embed']);
/** Blocks named in one tree write; a migration that keeps its source's styling is not answered with hundreds of lines. */
const TREE_WARNING_LIMIT = 10;

const STYLE_ELEMENT = /<style[\s>]/gi;
const STYLE_ATTRIBUTE = /<[a-z][^<>]*\sstyle\s*=/gi;

interface Found { field: string; attributes: number; elements: number }

function count(text: string, pattern: RegExp): number {
  return text.match(pattern)?.length ?? 0;
}

/** The first text of `data` with styling in it, and the totals for the whole block. */
function stylingIn(data: unknown): Found | null {
  let found: Found | null = null;
  const visit = (value: unknown, field: string, depth: number): void => {
    if (typeof value === 'string') {
      if (!value.includes('<')) return;
      const attributes = count(value, STYLE_ATTRIBUTE), elements = count(value, STYLE_ELEMENT);
      if (!attributes && !elements) return;
      found = found
        ? { field: found.field, attributes: found.attributes + attributes, elements: found.elements + elements }
        : { field, attributes, elements };
    } else if (depth < 6 && Array.isArray(value)) {
      value.forEach((item, index) => visit(item, `${field}[${index}]`, depth + 1));
    } else if (depth < 6 && value && typeof value === 'object') {
      for (const [key, item] of Object.entries(value)) visit(item, field ? `${field}.${key}` : key, depth + 1);
    }
  };
  visit(data, '', 0);
  return found;
}

function describe(found: Found): string {
  const parts = [
    found.attributes ? `${found.attributes} style attribute${found.attributes === 1 ? '' : 's'}` : '',
    found.elements ? `${found.elements} <style> element${found.elements === 1 ? '' : 's'}` : '',
  ].filter(Boolean);
  return parts.join(' and ');
}

/**
 * The warning for one block's written data, or none. `path` is the block's
 * path in the write (`blocks[0]`), or its id for a single-block write.
 */
export function blockCustomStylingWarnings(block: Pick<Block, 'type' | 'data'> & { id?: string }, path: string): BlockTreeWarning[] {
  if (!block || RAW_MARKUP_TYPES.has(block.type)) return [];
  const found = stylingIn(block.data);
  if (!found) return [];
  return [{
    code: 'custom_styling_in_text',
    ...(block.id ? { block_id: block.id } : {}),
    path: `${path}.data.${found.field}`,
    block_type: block.type,
    field: found.field.split(/[.[]/)[0],
    message: `The text carries styling of its own (${describe(found)}). It is saved as written. Styling inside text cannot be changed in the editor and does not follow the site's theme: `
      + 'when a block setting, the block\'s style field (a site Style), another block type or a custom block type gives the same look, use that instead. '
      + 'Keep it when the page is meant to match a source exactly or the editor asked for it.',
  }];
}

/** The same for every block of a written tree, at most ten blocks. */
export function treeCustomStylingWarnings(blocks: unknown, path = 'blocks'): BlockTreeWarning[] {
  const warnings: BlockTreeWarning[] = [];
  const visit = (value: unknown, at: string): void => {
    if (!Array.isArray(value)) return;
    value.forEach((item, index) => {
      if (warnings.length >= TREE_WARNING_LIMIT || !item || typeof item !== 'object') return;
      const block = item as Block, here = `${at}[${index}]`;
      if (typeof block.type === 'string') warnings.push(...blockCustomStylingWarnings(block, here));
      visit(block.children, `${here}.children`);
      if (Array.isArray(block.slots)) block.slots.forEach((slot, number) => visit(slot, `${here}.slots[${number}]`));
    });
  };
  visit(blocks, path);
  return warnings;
}
