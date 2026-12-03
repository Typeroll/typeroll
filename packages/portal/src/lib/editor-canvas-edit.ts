// Inline edits posted by the editor canvas. The canvas runs the page's own
// markup and scripts, so its messages are untrusted input: an edit is applied
// only to a field the renderer marked inline-editable (`data-edit`) for that
// block, never to an arbitrary field such as an Embed block's `js` or `html`.
import { inlineEditableTextFields, type Block, type BlockType } from '@typeroll/shared';

export const CANVAS_EDIT_MAX_LENGTH = 100_000;

export interface AcceptedCanvasEdit {
  blockId: string;
  data: Record<string, string>;
}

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
  if (!inlineEditableTextFields(block, registry as Map<string, BlockType>).includes(field)) return null;
  return { blockId, data: { [field]: value } };
}
