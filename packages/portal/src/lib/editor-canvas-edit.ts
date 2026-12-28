// Inline edits posted by the editor canvas. The canvas runs the page's own
// markup and scripts, so its messages are untrusted input: an edit is applied
// only to a field the renderer marked inline-editable (`data-edit`) for that
// block, never to an arbitrary field such as an Embed block's `js` or `html`.
// A static repeater's item texts are marked `items.{index}.{field}` and are
// written back into that item of the authored block.
import { inlineEditableTextFields, inlineRepeaterItemPatch, type Block, type BlockType } from '@typeroll/shared';
import type { ContentT } from '../components/content-i18n';

export const CANVAS_EDIT_MAX_LENGTH = 100_000;

export interface AcceptedCanvasEdit {
  blockId: string;
  data: Record<string, unknown>;
}

const ITEM_FIELD = /^items\.(\d{1,6})\.([^.]+)$/;

/** The block-data patch for a canvas `edit` message, or null to ignore it. */
export function acceptedCanvasEdit(
  message: Record<string, unknown>,
  lookup: (blockId: string) => Block | null | undefined,
  registry: ReadonlyMap<string, BlockType>,
): AcceptedCanvasEdit | null {
  const { block_id: blockId, field, value } = message;
  if (message.type !== 'edit' || typeof blockId !== 'string' || typeof field !== 'string' || typeof value !== 'string') return null;
  if (value.length > CANVAS_EDIT_MAX_LENGTH) return null;
  const block = lookup(blockId);
  if (!block) return null;
  const itemField = ITEM_FIELD.exec(field);
  if (itemField) {
    const patch = inlineRepeaterItemPatch(block, registry as Map<string, BlockType>, Number(itemField[1]), itemField[2]!, value);
    return patch ? { blockId, data: patch } : null;
  }
  if (!inlineEditableTextFields(block, registry as Map<string, BlockType>).includes(field)) return null;
  return { blockId, data: { [field]: value } };
}

/**
 * What the editor tells the author when the canvas could not take an edit in
 * place (`edit_locked` from the canvas, or an edit it had to refuse).
 */
export function canvasEditLockedNote(lock: unknown, t?: ContentT): string {
  if (t) return t(lock === 'source' ? 'content.editor.canvas.locked_source' : 'content.editor.canvas.locked_panel');
  return lock === 'source'
    ? 'This text comes from the listed pages. Edit it on the page it comes from; the list settings are in the panel.'
    : 'This text can’t be edited in place. Edit it in the block panel on the right.';
}
