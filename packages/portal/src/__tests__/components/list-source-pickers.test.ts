// @vitest-environment happy-dom
// A list's "Category pages for field" and "Also list these content types"
// settings (core/page_list, core/repeater) are chosen by name from the
// site's content types; the stored values stay field names and type ids.
import { afterEach, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import FieldInput, { EditedBlockDataContext, EditedBlockTypeContext } from '../../components/FieldInput';
import { toggleContentType } from '../../components/ListSourcePickers';
import { buildCoreBlockRegistry } from '@typeroll/shared';

const listBlock = buildCoreBlockRegistry().get('core/page_list')!;
const field = (name: string) => listBlock.schema.find(entry => entry.name === name)!;
const TYPES = [
  { id: 'page', label_plural: 'Pages', fields: [] },
  { id: 'videos', label_plural: 'Videos', fields: [
    { name: 'topics', label: 'Topics', type: 'multiselect', options: ['sport'], taxonomy: 'topics' },
    { name: 'kind', label: 'Kind', type: 'select', options: ['a', 'b'] },
    { name: 'speaker', label: 'Speaker', type: 'page_ref' },
    { name: 'place', label: 'Place', type: 'text' },
    { name: 'cover', label: 'Cover', type: 'image' },
  ] },
  { id: 'articles', label_plural: 'Articles', fields: [] },
  { id: 'press', label_plural: 'Press releases', fields: [] },
];

let root: Root | undefined;
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined; document.body.innerHTML = ''; vi.unstubAllGlobals();
});
const settle = () => act(async () => { for (let step = 0; step < 5; step++) await new Promise(resolve => setTimeout(resolve, 0)); });

async function render(name: string, value: unknown, data: Record<string, unknown> = { content_type: 'videos' }, fail = false) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const fetch = vi.fn(async (url: string) => fail ? new Response('nope', { status: 500 })
    : url.endsWith('/taxonomies') ? Response.json({ taxonomies: [{ id: 'topics', label: 'Topics' }] }) : Response.json({ content_types: TYPES }));
  vi.stubGlobal('fetch', fetch);
  const onChange = vi.fn();
  const container = document.createElement('div'); document.body.append(container); root = createRoot(container);
  await act(async () => root!.render(createElement(EditedBlockTypeContext.Provider, { value: listBlock },
    createElement(EditedBlockDataContext.Provider, { value: data }, createElement(FieldInput, { siteId: 'cafe', field: field(name), value, onChange })))));
  await settle();
  return { container, fetch, onChange };
}

it('offers the list content type’s choice, reference and text fields for category pages', async () => {
  const { container, fetch, onChange } = await render('category_field', 'gone');
  expect(fetch).toHaveBeenCalledWith('/api/sites/cafe/content-types', expect.anything());
  const select = container.querySelector('select')!;
  expect(container.querySelector('label')?.textContent).toBe('Category pages for field');
  expect(container.querySelector('label')?.getAttribute('for')).toBe(select.id);
  expect(container.textContent).toContain('Each value of this field gets a page of its own');
  expect([...select.options].map(option => [option.value, option.textContent])).toEqual([
    ['', 'None'], ['topics', 'Topics — Topics tags'], ['kind', 'Kind (choice)'], ['speaker', 'Speaker (reference)'], ['place', 'Place (text)'],
    ['gone', 'gone (not a field of Videos)'],
  ]);
  await act(async () => { select.value = 'topics'; select.dispatchEvent(new Event('change', { bubbles: true })); });
  expect(onChange).toHaveBeenCalledWith('topics');
  await act(async () => { select.value = ''; select.dispatchEvent(new Event('change', { bubbles: true })); });
  expect(onChange).toHaveBeenLastCalledWith(undefined);
});

it('falls back to typing the field name when the content types cannot be loaded', async () => {
  const { container } = await render('category_field', 'topics', { content_type: 'videos' }, true);
  expect(container.querySelector<HTMLInputElement>('input[type="text"]')?.value).toBe('topics');
  expect(container.textContent).toContain('could not be loaded');
});

it('lists the site’s other content types as a checklist, keeping stored ids and their order', async () => {
  const { container, onChange } = await render('content_types', ['press', 'retired']);
  const group = container.querySelector('fieldset')!;
  expect(group.querySelector('legend')?.textContent).toBe('Also list these content types');
  const boxes = [...group.querySelectorAll('label')].map(label => [label.textContent, label.querySelector('input')!.checked]);
  // Not the list's own type, not plain Pages; an unknown stored id stays visible.
  expect(boxes).toEqual([['Articles', false], ['Press releases', true], ['retired (missing)', true]]);
  const articles = group.querySelectorAll('input')[0]!;
  await act(async () => { articles.click(); });
  expect(onChange).toHaveBeenLastCalledWith(['press', 'retired', 'articles']);
  const retired = group.querySelectorAll('input')[2]!;
  await act(async () => { retired.click(); });
  expect(onChange).toHaveBeenLastCalledWith(['press']);
});

it('keeps the stored order and clears the setting when nothing is checked', () => {
  expect(toggleContentType(['b', 'a'], 'c', true)).toEqual(['b', 'a', 'c']);
  expect(toggleContentType(['b', 'a'], 'a', true)).toEqual(['b', 'a']);
  expect(toggleContentType(['b', 'a'], 'b', false)).toEqual(['a']);
});

it('leaves other blocks’ fields of the same name alone', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', vi.fn());
  const container = document.createElement('div'); document.body.append(container); root = createRoot(container);
  await act(async () => root!.render(createElement(EditedBlockTypeContext.Provider, { value: buildCoreBlockRegistry().get('core/heading')! },
    createElement(FieldInput, { siteId: 'cafe', field: { name: 'category_field', type: 'text', label: 'Category pages for field' }, value: 'x', onChange: () => {} }))));
  expect(container.querySelector('input[type="text"]')).not.toBeNull();
  expect(container.querySelector('select')).toBeNull();
});
