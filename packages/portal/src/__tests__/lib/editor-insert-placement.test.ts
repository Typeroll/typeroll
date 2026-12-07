// Where the page editor puts a block added from the library (F040, I020):
// the choice is explicit, defaults to "after the selected block" in that
// block's own list, and an empty list tapped in the tree wins once.
import { describe, expect, it } from 'vitest';
import { CORE_BLOCK_TYPES, type Block, type BlockType } from '@typeroll/shared';
import { defaultPlacementKey, locateBlock, placementOptions } from '../../lib/editor-insert-placement';

const registry = new Map<string, BlockType>(CORE_BLOCK_TYPES.map((type) => [type.id, type]));
const label = (block: Block) => block.name ?? block.type;

const tree: Block[] = [
  { id: 'intro', type: 'core/heading', name: 'Intro', data: { text: 'Intro' } },
  { id: 'cols', type: 'core/columns', name: 'Two columns', data: {}, slots: [[{ id: 'left-text', type: 'core/prose', name: 'Left text', data: { html: '<p>Hi</p>' } }], []] },
  { id: 'band', type: 'core/section', name: 'Band', data: {}, children: [{ id: 'inner', type: 'core/heading', name: 'Inner', data: { text: 'Inner' } }] },
  { id: 'empty-band', type: 'core/section', name: 'Empty band', data: {}, children: [] },
];

describe('insert placement', () => {
  it('locates a block in the top level, a slot and a container', () => {
    expect(locateBlock(tree, 'intro')).toEqual({ parentId: null, index: 0 });
    expect(locateBlock(tree, 'left-text')).toEqual({ parentId: 'cols', slotIndex: 0, index: 0 });
    expect(locateBlock(tree, 'inner')).toEqual({ parentId: 'band', index: 0 });
    expect(locateBlock(tree, 'missing')).toBeNull();
  });

  it('adds at the end of the page when nothing is selected', () => {
    const options = placementOptions(tree, null, registry, label);
    expect(options.map((option) => option.key)).toEqual(['end']);
    expect(defaultPlacementKey(options, tree, null)).toBe('end');
  });

  it('adds next to a selected child, in the same column', () => {
    const options = placementOptions(tree, 'left-text', registry, label);
    const key = defaultPlacementKey(options, tree, 'left-text');
    expect(key).toBe('after');
    expect(options.find((option) => option.key === key)).toEqual({ key: 'after', label: 'After “Left text”', target: { parent_id: 'cols', slot_index: 0, position: 1 } });
  });

  it('adds after a container child without asking for a slot', () => {
    const after = placementOptions(tree, 'inner', registry, label).find((option) => option.key === 'after');
    expect(after?.target).toEqual({ parent_id: 'band', position: 1 });
  });

  it('offers each column of a slot container and after it, defaulting to after when it has content', () => {
    const options = placementOptions(tree, 'cols', registry, label);
    expect(options.map((option) => option.label)).toEqual(['In Left of “Two columns”', 'In Right of “Two columns”', 'After “Two columns”', 'At the end of the page']);
    expect(options[1]!.target).toEqual({ parent_id: 'cols', slot_index: 1 });
    expect(defaultPlacementKey(options, tree, 'cols')).toBe('after');
  });

  it('defaults to inside an empty container', () => {
    const options = placementOptions(tree, 'empty-band', registry, label);
    expect(options.map((option) => option.key)).toEqual(['inside', 'after', 'end']);
    expect(defaultPlacementKey(options, tree, 'empty-band')).toBe('inside');
    expect(options[0]!.target).toEqual({ parent_id: 'empty-band' });
  });

  it('uses an empty list chosen in the Structure tree first', () => {
    const options = placementOptions(tree, 'intro', registry, label, { parentId: 'cols', slotIndex: 1, label: 'In Right of “Two columns”' });
    expect(options[0]).toEqual({ key: 'slot-target', label: 'In Right of “Two columns”', target: { parent_id: 'cols', slot_index: 1 } });
    expect(defaultPlacementKey(options, tree, 'intro')).toBe('slot-target');
  });
});
