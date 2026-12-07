// Where the page editor puts a block added from the library (F040, I020):
// the choice is explicit, defaults to "after the selected block" in that
// block's own list, and an empty list tapped in the tree wins once.
import { describe, expect, it } from 'vitest';
import { CORE_BLOCK_TYPES, type Block, type BlockType } from '@typeroll/shared';
import { defaultPlacementKey, locateBlock, placementOptions, singleFrame } from '../../lib/editor-insert-placement';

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

  it('does not offer a frame in the page editor', () => {
    const framed: Block[] = [{ id: 'frame', type: 'core/section', data: {}, children: [] }];
    expect(placementOptions(framed, null, registry, label).map((option) => option.key)).toEqual(['end']);
  });
});

// The template editor (F057): starter templates keep their title in one
// frame section, so blocks added with nothing selected go inside that frame
// and line up with the title.
describe('template insert placement', () => {
  const framed: Block[] = [{ id: 'frame', type: 'core/section', name: 'Frame', data: {}, children: [
    { id: 'title', type: 'template/page_title', data: {} },
    { id: 'body', type: 'template_content_slot', data: {} },
  ] }];
  const settings = { frame: true, endLabel: 'At the end of the template' };

  it('finds the single top-level frame only', () => {
    expect(singleFrame(framed, registry)?.id).toBe('frame');
    expect(singleFrame([...framed, { id: 'after', type: 'template_content_slot', data: {} }], registry)).toBeNull();
    expect(singleFrame([{ id: 'h', type: 'core/heading', data: {} }], registry)).toBeNull();
    expect(singleFrame([], registry)).toBeNull();
  });

  it('defaults to inside the frame when nothing is selected', () => {
    const options = placementOptions(framed, null, registry, label, null, settings);
    expect(options).toEqual([
      { key: 'frame', label: 'Inside “Frame”', target: { parent_id: 'frame' } },
      { key: 'end', label: 'At the end of the template', target: { parent_id: null } },
    ]);
    expect(defaultPlacementKey(options, framed, null)).toBe('frame');
  });

  it('keeps the end of the tree when the template has more than one top-level block', () => {
    const open: Block[] = [{ id: 'title', type: 'template/page_title', data: {} }, { id: 'body', type: 'template_content_slot', data: {} }];
    const options = placementOptions(open, null, registry, label, null, settings);
    expect(options.map((option) => option.key)).toEqual(['end']);
    expect(defaultPlacementKey(options, open, null)).toBe('end');
  });

  it('goes after a selected block, and an empty list chosen in the tree wins', () => {
    const options = placementOptions(framed, 'title', registry, label, null, settings);
    expect(options.map((option) => option.key)).toEqual(['after', 'end']);
    expect(options[0]!.target).toEqual({ parent_id: 'frame', position: 1 });
    const chosen = placementOptions(framed, null, registry, label, { parentId: 'frame', label: 'Inside “Frame”' }, settings);
    expect(defaultPlacementKey(chosen, framed, null)).toBe('slot-target');
  });
});
