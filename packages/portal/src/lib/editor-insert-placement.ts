// Where the page editor puts a block added from the library: the choice is
// shown above the library, so an insert never lands somewhere unexpected.
//
// - A block chosen in the Structure tree with "Add block here" (an empty
//   container or column) is the target until something is inserted.
// - With a block selected: after it, in the same list (so an image added
//   while a text in a column is selected lands in that column), or inside it
//   when it is a container. An empty container defaults to inside.
// - Otherwise at the end of the page. The template editor first offers the
//   inside of a single top-level frame (a starter template's section around
//   the title), so new blocks line up with the title instead of landing
//   after the frame at full width.

import type { Block, BlockType } from '@typeroll/shared';
import type { ContentT } from '../components/content-i18n';

/** The block-tree position the add and insert-template routes take. */
export interface InsertTarget { parent_id: string | null; slot_index?: number; position?: number }

export interface PlacementOption { key: string; label: string; target: InsertTarget }

/** An empty list in the Structure tree that someone tapped to fill. */
export interface SlotTarget { parentId: string | null; slotIndex?: number; label: string }

export interface BlockLocation { parentId: string | null; slotIndex?: number; index: number }

/** The list a block is in (top level, a container's children or a slot) and its index there. */
export function locateBlock(blocks: readonly Block[], id: string, parentId: string | null = null, slotIndex?: number): BlockLocation | null {
  for (let index = 0; index < blocks.length; index++) {
    const block = blocks[index]!;
    if (block.id === id) return { parentId, ...(slotIndex === undefined ? {} : { slotIndex }), index };
    if (block.children) {
      const found = locateBlock(block.children, id, block.id);
      if (found) return found;
    }
    for (let slot = 0; slot < (block.slots?.length ?? 0); slot++) {
      const found = locateBlock(block.slots![slot]!, id, block.id, slot);
      if (found) return found;
    }
  }
  return null;
}

function findById(blocks: readonly Block[], id: string): Block | null {
  for (const block of blocks) {
    if (block.id === id) return block;
    const inner = findById(block.children ?? [], id) ?? (block.slots ?? []).reduce<Block | null>((hit, slot) => hit ?? findById(slot, id), null);
    if (inner) return inner;
  }
  return null;
}

/** A block's name in quotation marks, the language's own; long names are cut. */
const quoted = (label: string, t?: ContentT) => {
  const name = label.length > 40 ? `${label.slice(0, 39)}…` : label;
  return t ? t('content.editor.quoted', { name }) : `“${name}”`;
};

/** A slot container's slots, by label. */
export function slotNames(block: Block, type: BlockType | undefined, t?: ContentT): string[] {
  const count = Math.max(block.slots?.length ?? 0, type?.slot_count ?? 0);
  return Array.from({ length: count }, (_, index) => type?.slot_labels?.[index] ?? (t ? t('content.editor.column_n', { n: index + 1 }) : `Column ${index + 1}`));
}

/** Whether new blocks can go inside the block as children (a repeater without an item block repeats its children). */
export function takesChildren(block: Block, type: BlockType | undefined): boolean {
  return type?.container === true || (type?.container === 'repeater' && Array.isArray(block.children) && !block.data?.item_block);
}

export interface PlacementSettings {
  /** The last option's label; the page editor's is "At the end of the page". */
  endLabel?: string;
  /** With nothing selected, offer (and default to) the inside of a single top-level frame. */
  frame?: boolean;
  /** The interface language's words; English without it. */
  t?: ContentT;
}

/** The only top-level block, when it is a container that takes children (a starter template's frame section). */
export function singleFrame(blocks: readonly Block[], registry: ReadonlyMap<string, BlockType>): Block | null {
  if (blocks.length !== 1) return null;
  const block = blocks[0]!;
  return takesChildren(block, registry.get(block.type)) ? block : null;
}

export function placementOptions(
  blocks: readonly Block[],
  selectedId: string | null,
  registry: ReadonlyMap<string, BlockType>,
  labelOf: (block: Block) => string,
  slotTarget: SlotTarget | null = null,
  settings: PlacementSettings = {},
): PlacementOption[] {
  const options: PlacementOption[] = [];
  const { t } = settings;
  if (slotTarget) {
    options.push({
      key: 'slot-target', label: slotTarget.label,
      target: { parent_id: slotTarget.parentId, ...(slotTarget.slotIndex === undefined ? {} : { slot_index: slotTarget.slotIndex }) },
    });
  }
  const selected = selectedId ? findById(blocks, selectedId) : null;
  const location = selected ? locateBlock(blocks, selected.id) : null;
  if (selected && location) {
    const type = registry.get(selected.type);
    const name = quoted(labelOf(selected), t);
    if (type?.container === 'slots' || selected.slots) {
      slotNames(selected, type, t).forEach((slot, index) => options.push({ key: `slot:${index}`, label: t ? t('content.editor.insert.in_slot', { slot, name }) : `In ${slot} of ${name}`, target: { parent_id: selected.id, slot_index: index } }));
    } else if (takesChildren(selected, type)) {
      options.push({ key: 'inside', label: t ? t('content.editor.insert.inside', { name }) : `Inside ${name}`, target: { parent_id: selected.id } });
    }
    options.push({
      key: 'after', label: t ? t('content.editor.insert.after', { name }) : `After ${name}`,
      target: { parent_id: location.parentId, ...(location.slotIndex === undefined ? {} : { slot_index: location.slotIndex }), position: location.index + 1 },
    });
  }
  const frame = !selected && settings.frame ? singleFrame(blocks, registry) : null;
  if (frame) options.push({ key: 'frame', label: t ? t('content.editor.insert.inside', { name: quoted(labelOf(frame), t) }) : `Inside ${quoted(labelOf(frame))}`, target: { parent_id: frame.id } });
  options.push({ key: 'end', label: settings.endLabel ?? (t ? t('content.editor.insert.end') : 'At the end of the page'), target: { parent_id: null } });
  return options;
}

/** The option used unless the person picks another. */
export function defaultPlacementKey(options: readonly PlacementOption[], blocks: readonly Block[], selectedId: string | null): string {
  if (options.some(option => option.key === 'slot-target')) return 'slot-target';
  if (options.some(option => option.key === 'frame')) return 'frame';
  const selected = selectedId ? findById(blocks, selectedId) : null;
  const empty = !!selected && (selected.children?.length ?? 0) === 0 && (selected.slots ?? []).every(slot => slot.length === 0);
  const inside = options.find(option => option.key === 'inside' || option.key.startsWith('slot:'));
  if (inside && empty) return inside.key;
  return options.find(option => option.key === 'after')?.key ?? 'end';
}
