// @vitest-environment happy-dom
// The comma-separated options of a select field: typing must keep commas and
// spaces, and Save must send each typed option. Every API call is a mocked fetch.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import FormEditor, { parseOptionsText } from '../../components/FormEditor';

let root: Root, container: HTMLDivElement, saved: Array<Record<string, any>>;
const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const optionsInput = () => [...container.querySelectorAll('label.field')]
  .find((label) => label.querySelector('span')?.textContent === 'Options (comma-separated)')!
  .querySelector('input') as HTMLInputElement;

/** Types one character at a time, as a phone keyboard does. */
async function type(input: HTMLInputElement, text: string) {
  for (const char of text) {
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, input.value + char);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
  }
}

async function mount(options: string[] = []) {
  await act(async () => root.render(createElement(FormEditor, {
    siteId: 's',
    formId: 'signup',
    initialForm: {
      name: 'Signup', submit_text: 'Send', success_message: 'Thanks', success_redirect_url: '', partial_ttl_days: 7,
      has_steps: false, steps: [], allow_back: null, show_progress: false, required_marker: false, actions: [],
    },
    fields: [{ name: 'event', label: 'Event', type: 'select', required: false, placeholder: '', options }],
    fieldsEditable: true,
    stepWarnings: [],
    hasConnector: false,
    canWrite: true,
    canManageActions: false,
  })));
}

beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  saved = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith('/form-capabilities')) return reply(200, { actions: [] });
    if (url.endsWith('/forms/signup') && init?.method === 'PUT') { saved.push(JSON.parse(String(init.body))); return reply(200, { ok: true }); }
    throw new Error(`unexpected ${url}`);
  }));
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.unstubAllGlobals(); });

it('parses comma-separated options into trimmed, non-empty values', () => {
  expect(parseOptionsText(' Vårstädning, Midsommar på ängen ,, Höstmarknad, ')).toEqual(['Vårstädning', 'Midsommar på ängen', 'Höstmarknad']);
});

it('keeps commas and spaces while typing and saves three options', async () => {
  await mount();
  const input = optionsInput();
  await type(input, 'Vårstädning, Midsommar på ängen, Höstmarknad');
  expect(input.value).toBe('Vårstädning, Midsommar på ängen, Höstmarknad');

  await act(async () => [...container.querySelectorAll('button')].find((button) => button.textContent === 'Save')!.click());
  await act(async () => { await Promise.resolve(); });
  expect(saved).toHaveLength(1);
  expect(saved[0]!.fields[0].options).toEqual(['Vårstädning', 'Midsommar på ängen', 'Höstmarknad']);
});

it('keeps a trailing comma and space until the field loses focus, then tidies the text', async () => {
  await mount(['A']);
  const input = optionsInput();
  await type(input, ', ');
  expect(input.value).toBe('A, ');
  await act(async () => { input.dispatchEvent(new FocusEvent('focusout', { bubbles: true })); });
  expect(input.value).toBe('A');
});

it('follows the field when the fields are reordered', async () => {
  await act(async () => root.render(createElement(FormEditor, {
    siteId: 's',
    formId: 'signup',
    initialForm: {
      name: 'Signup', submit_text: 'Send', success_message: 'Thanks', success_redirect_url: '', partial_ttl_days: 7,
      has_steps: false, steps: [], allow_back: null, show_progress: false, required_marker: false, actions: [],
    },
    fields: [
      { name: 'first', label: 'First', type: 'select', required: false, placeholder: '', options: ['One', 'Two'] },
      { name: 'second', label: 'Second', type: 'radio', required: false, placeholder: '', options: ['Yes', 'No'] },
    ],
    fieldsEditable: true, stepWarnings: [], hasConnector: false, canWrite: true, canManageActions: false,
  })));
  const values = () => [...container.querySelectorAll('label.field')]
    .filter((label) => label.querySelector('span')?.textContent === 'Options (comma-separated)')
    .map((label) => (label.querySelector('input') as HTMLInputElement).value);
  expect(values()).toEqual(['One, Two', 'Yes, No']);
  await act(async () => (container.querySelector('button[title="Move down"]') as HTMLButtonElement).click());
  expect(values()).toEqual(['Yes, No', 'One, Two']);
});
