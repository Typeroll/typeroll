import { expect, it } from 'vitest';
import { blockTreeWarnings, buttonRuns, putButtonsInRow, touchingButtonRuns, type Block } from '@typeroll/shared';
import { publicationButtonWarnings } from '../../lib/publishing/content-preflight';

const button = (id: string): Block => ({ id, type: 'core/button', data: { label: id } });
const text: Block = { id: 'text', type: 'core/prose', data: { html: '<p>x</p>' } };
const box = (data: Record<string, unknown>, children: Block[], id = 'box'): Block => ({ id, type: 'core/container', data, children });
const ids = (blocks: Block[]) => buttonRuns(blocks).map(run => run.ids);

it('finds buttons that stand under each other, wherever they are, and leaves rows and grids alone', () => {
  expect(ids([text, button('a'), button('b'), text, button('c')])).toEqual([['a', 'b']]);
  expect(ids([box({ layout: 'flow' }, [text, button('a'), button('b'), button('c')])])).toEqual([['a', 'b', 'c']]);
  expect(ids([{ id: 's', type: 'core/section', data: {}, children: [button('a'), button('b')] }])).toEqual([['a', 'b']]);
  expect(ids([{ id: 'c', type: 'core/columns', data: {}, slots: [[button('a'), button('b')], [button('c')]] }])).toEqual([['a', 'b']]);
  for (const row of [box({ direction: 'row' }, [button('a'), button('b')]), box({ direction: { mobile: 'column', desktop: 'row' } }, [button('a'), button('b')]),
    { id: 'g', type: 'core/grid', data: {}, children: [button('a'), button('b')] } as Block]) expect(ids([row]), JSON.stringify(row.data)).toEqual([]);
  // The direction does nothing in a flow container.
  expect(ids([box({ layout: 'flow', direction: 'row' }, [button('a'), button('b')])])).toEqual([['a', 'b']]);
});

it('puts exactly that run in a row and keeps every block and the input', () => {
  const tree = [text, box({ layout: 'flow' }, [button('a'), text, button('b'), button('c'), text])], before = structuredClone(tree);
  const result = putButtonsInRow(tree, 'c', 'row')!;
  expect(tree).toEqual(before);
  expect(result[1]!.children!.map(block => block.id)).toEqual(['a', 'text', 'row', 'text']);
  expect(result[1]!.children![2]).toMatchObject({ type: 'core/container', data: { direction: 'row', wrap: 'wrap', gap: 'md' }, children: [{ id: 'b' }, { id: 'c' }] });
  expect(buttonRuns(result)).toEqual([]);
  expect(putButtonsInRow(result, 'c', 'again')).toBeNull();
  expect(putButtonsInRow(tree, 'a', 'row')).toBeNull();
});

it('warns on a write, and before publishing only where the buttons touch', () => {
  const flow = [box({ layout: 'flow' }, [button('a'), button('b')])], stacked = [button('a'), button('b')];
  expect(blockTreeWarnings(flow)).toContainEqual(expect.objectContaining({ code: 'buttons_without_row', block_id: 'a', path: 'blocks[0].children[0]' }));
  expect(touchingButtonRuns(flow, 42)).toHaveLength(1);
  expect(touchingButtonRuns(flow, 43)).toEqual([]);
  expect(touchingButtonRuns(stacked, 42)).toEqual([]);
  const publication = (render_version: number, blocks: Block[]) => ({ settings: { render_version }, pages: [{ id: 'board', blocks }] as any, partials: [], pageTemplates: [] });
  expect(publicationButtonWarnings(publication(42, flow))).toEqual([expect.stringContaining('page board')]);
  expect(publicationButtonWarnings(publication(43, flow))).toEqual([]);
  expect(publicationButtonWarnings(publication(42, stacked))).toEqual([]);
});
