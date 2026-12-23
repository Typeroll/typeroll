// Buttons that follow each other without a row.
//
// People who want several buttons beside each other add one after the other,
// and get them under each other. A row (a flex container with the direction
// row, wrap and a gap) is what they meant. Nothing here changes a page: the
// editor offers the row, writes report it, and a publication names the places
// where the buttons touch.

import { SLOT_BLOCK_TYPES } from './block-ids.js';
import { FLOW_CONTAINER_GAP_RENDER_VERSION, resolveRenderVersion } from './render-version.js';
import type { Block } from './types.js';

export interface ButtonRun {
  /** The buttons, in order. */
  ids: string[];
  /** Path to the first one, e.g. `blocks[0].children[2]`. */
  path: string;
  /** Where the run starts in its list. */
  index: number;
  /** The list is a flow container whose Gap does nothing below render version 43. */
  in_flow_container: boolean;
}

const isButton = (block: Block | undefined): boolean => block?.type === 'core/button';
/** Containers that stack their blocks. A grid and a row place them beside each other already. */
const isRow = (block: Block): boolean => {
  if (block.type !== 'core/container' || block.data?.layout === 'flow') return false;
  const direction = block.data?.direction;
  return direction === 'row' || !!direction && typeof direction === 'object' && Object.values(direction).includes('row')
    || Object.values(block.responsive ?? {}).some(item => item?.data_overrides?.direction === 'row');
};
const isFlow = (block: Block): boolean => block.type === 'core/container' && block.data?.layout === 'flow' && block.data?.rhythm !== 'article';

/** Every run of two or more buttons directly after each other in a list that stacks its blocks. */
export function buttonRuns(blocks: unknown, root = 'blocks'): ButtonRun[] {
  const runs: ButtonRun[] = [];
  // A tree can refer to itself before it is checked; every list is read once.
  const seen = new Set<object>();
  const visit = (list: unknown, path: string, stacks: boolean, flow: boolean): void => {
    if (!Array.isArray(list) || seen.has(list)) return;
    seen.add(list);
    for (let index = 0; stacks && index < list.length; index++) {
      if (!isButton(list[index]) || isButton(list[index - 1])) continue;
      let end = index;
      while (isButton(list[end])) end++;
      if (end - index > 1) runs.push({ ids: list.slice(index, end).map(block => String(block.id ?? '')), path: `${path}[${index}]`, index, in_flow_container: flow });
    }
    list.forEach((block: Block, index) => {
      if (!block || typeof block !== 'object') return;
      const at = `${path}[${index}]`;
      const slots = SLOT_BLOCK_TYPES.has(block.type);
      visit(block.children, `${at}.children`, slots || ['core/section', 'core/container'].includes(block.type) && !isRow(block), isFlow(block));
      if (Array.isArray(block.slots)) block.slots.forEach((slot, slotIndex) => visit(slot, `${at}.slots[${slotIndex}]`, slots, false));
    });
  };
  visit(blocks, root, true, false);
  return runs;
}

/** The runs whose buttons touch each other: a flow container has no space between its blocks below render version 43. */
export function touchingButtonRuns(blocks: unknown, renderVersion: unknown, root = 'blocks'): ButtonRun[] {
  return resolveRenderVersion(renderVersion) >= FLOW_CONTAINER_GAP_RENDER_VERSION ? [] : buttonRuns(blocks, root).filter(run => run.in_flow_container);
}

/** The row a run of buttons goes in: side by side, on more lines when they do not fit. */
export const BUTTON_ROW_DATA: Readonly<Record<string, unknown>> = Object.freeze({ direction: 'row', wrap: 'wrap', gap: 'md', align_cross: 'center', width: 'full' });

/** The tree with the run that holds `buttonId` in a row; null when that button is in no run. The input is not changed. */
export function putButtonsInRow(blocks: Block[], buttonId: string, rowId: string): Block[] | null {
  const run = buttonRuns(blocks).find(item => item.ids.includes(buttonId));
  if (!run) return null;
  let done = false;
  const wrap = (list: Block[]): Block[] => {
    const start = done ? -1 : list.findIndex(block => block.id === run.ids[0]);
    if (start >= 0) {
      done = true;
      return [...list.slice(0, start), { id: rowId, type: 'core/container', data: { ...BUTTON_ROW_DATA }, children: list.slice(start, start + run.ids.length) }, ...list.slice(start + run.ids.length)];
    }
    return list.map(block => ({ ...block, ...(block.children ? { children: wrap(block.children) } : {}), ...(block.slots ? { slots: block.slots.map(wrap) } : {}) }));
  };
  return wrap(blocks);
}
