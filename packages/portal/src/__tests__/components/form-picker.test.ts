// @vitest-environment happy-dom
// F037 / P027: the Form block's inspector lists the site's forms by name
// (storing the form's id, as before), links to Forms to create or edit one,
// flags a stored id that matches no form, says what an empty submit label
// does, and names its alignment options in plain words.
import { afterEach, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import FieldInput, { EditedBlockDataContext, EditedBlockTypeContext } from '../../components/FieldInput';
import { clearSiteFormsCache, formOptionLabels } from '../../components/FormPicker';
import { buildCoreBlockRegistry } from '@typeroll/shared';

const formBlock = buildCoreBlockRegistry().get('core/form')!;
const field = (name: string) => formBlock.schema.find(entry => entry.name === name)!;
const FORMS = [
  { id: 'anmalan', name: 'Anmälan', submit_text: 'Skicka anmälan' },
  { id: 'kontakt', name: 'Kontakt' },
];

let root: Root | undefined;
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined; document.body.innerHTML = ''; vi.unstubAllGlobals(); clearSiteFormsCache();
});
const settle = () => act(async () => { for (let step = 0; step < 5; step++) await new Promise(resolve => setTimeout(resolve, 0)); });

async function render(name: string, value: unknown, options: { forms?: unknown[]; fail?: boolean; data?: Record<string, unknown> } = {}) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const fetch = vi.fn(async () => options.fail ? new Response('nope', { status: 500 }) : Response.json({ forms: options.forms ?? FORMS }));
  vi.stubGlobal('fetch', fetch);
  const onChange = vi.fn();
  const container = document.createElement('div'); document.body.append(container); root = createRoot(container);
  const input = createElement(FieldInput, { siteId: 'cafe', field: field(name), value, onChange });
  await act(async () => root!.render(createElement(EditedBlockTypeContext.Provider, { value: formBlock },
    options.data ? createElement(EditedBlockDataContext.Provider, { value: options.data }, input) : input)));
  await settle();
  return { container, fetch, onChange };
}

it('labels the form field in plain words, without the MCP tool name', () => {
  expect(field('form_id').label).toBe('Form');
  expect(JSON.stringify(formBlock.schema)).not.toContain('create_form');
});

it('lists the site\'s forms by name and stores the chosen form\'s id', async () => {
  const { container, fetch, onChange } = await render('form_id', '');
  expect(fetch).toHaveBeenCalledWith('/api/sites/cafe/forms', expect.anything());
  const select = container.querySelector<HTMLSelectElement>('select[data-form-picker]')!;
  expect([...select.options].map(option => [option.value, option.textContent])).toEqual([
    ['', 'Choose a form…'], ['anmalan', 'Anmälan'], ['kontakt', 'Kontakt'],
  ]);
  expect(container.querySelector('label')?.getAttribute('for')).toBe(select.id);
  await act(async () => {
    select.value = 'anmalan';
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
  expect(onChange).toHaveBeenCalledWith('anmalan');
});

it('links to Forms to create a form, and to the chosen form to edit it', async () => {
  const { container } = await render('form_id', 'anmalan');
  expect(container.querySelector('[data-form-picker-link="create"]')?.getAttribute('href')).toBe('/app/sites/cafe/forms?new=1');
  expect(container.querySelector('[data-form-picker-link="edit"]')?.getAttribute('href')).toBe('/app/sites/cafe/forms/anmalan');
  expect(container.querySelector('[data-form-picker-note="submit-text"]')?.textContent).toContain('Skicka anmälan');
  expect(container.querySelector('[data-form-picker-note="not-found"]')).toBeNull();
});

it('keeps a stored id that matches no form and says so', async () => {
  const { container, onChange } = await render('form_id', 'anmalna');
  const select = container.querySelector<HTMLSelectElement>('select[data-form-picker]')!;
  expect(select.value).toBe('anmalna');
  expect(select.selectedOptions[0]?.textContent).toBe('anmalna (not found)');
  expect(select.getAttribute('aria-invalid')).toBe('true');
  expect(container.querySelector('[data-form-picker-note="not-found"]')?.textContent).toContain('“anmalna”');
  expect(onChange).not.toHaveBeenCalled();
});

it('says when the site has no forms yet', async () => {
  const { container } = await render('form_id', '', { forms: [] });
  expect(container.querySelector('select[data-form-picker] option')?.textContent).toBe('No forms yet');
  expect(container.querySelector('[data-form-picker-note="empty"]')).not.toBeNull();
  expect(container.querySelector('[data-form-picker-link="create"]')).not.toBeNull();
});

it('falls back to typing the id when the forms cannot be read', async () => {
  const { container, onChange } = await render('form_id', 'kontakt', { fail: true });
  expect(container.querySelector('select')).toBeNull();
  const input = container.querySelector<HTMLInputElement>('input[type="text"]')!;
  expect(input.value).toBe('kontakt');
  expect(container.querySelector('[data-form-picker-note="unavailable"]')).not.toBeNull();
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    setter.call(input, 'kontakt2');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(onChange).toHaveBeenCalledWith('kontakt2');
});

it('tells two forms with one name apart by id', () => {
  expect([...formOptionLabels([{ id: 'a', name: 'Kontakt' }, { id: 'b', name: 'Kontakt' }, { id: 'c', name: 'Nyhetsbrev' }]).values()])
    .toEqual(['Kontakt (a)', 'Kontakt (b)', 'Nyhetsbrev']);
});

it('shows the chosen form\'s button text as the submit label placeholder and explains an empty label', async () => {
  const { container } = await render('submit_label', '', { data: { form_id: 'anmalan' } });
  const input = container.querySelector<HTMLInputElement>('input')!;
  expect(input.placeholder).toBe('Skicka anmälan');
  expect(container.querySelector('.field-help')?.textContent).toMatch(/Leave empty to use the button text set on the form/);
  expect(input.getAttribute('aria-describedby')).toBe(container.querySelector('.field-help')?.id);
});

it('shows the submit label help without a placeholder when no form is chosen', async () => {
  const { container, fetch } = await render('submit_label', '');
  expect(container.querySelector<HTMLInputElement>('input')!.placeholder).toBe('');
  expect(container.querySelector('.field-help')).not.toBeNull();
  expect(fetch).not.toHaveBeenCalled();
});

it('names the alignment and button width options in plain words and stores the same values', async () => {
  for (const [name, expected] of [
    ['align', [['start', 'Left'], ['center', 'Center'], ['end', 'Right']]],
    ['submit_align', [['start', 'Left'], ['center', 'Center'], ['end', 'Right']]],
    ['submit_width', [['auto', 'Fit the text'], ['full', 'Full width']]],
  ] as const) {
    const { container } = await render(name, field(name).default);
    expect([...container.querySelector('select')!.options].map(option => [option.value, option.textContent])).toEqual(expected);
    await act(async () => root!.unmount()); root = undefined; document.body.innerHTML = '';
  }
});
