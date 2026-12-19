// @vitest-environment happy-dom
// The Notebook area and the Page notes in the portal UI: what viewers,
// editors and administrators are offered, the requests the list, form,
// answer, document and history send, and the open questions beside the
// handover checklist. Every request is a mocked fetch.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { NOTEBOOK_RECORD_TYPES, type SharePermission } from '@typeroll/shared';
import Notebook from '../../components/Notebook';
import PageNotesPanel from '../../components/PageNotesPanel';
import { HandoverStartView } from '../../components/HandoverStartView';
import { OpenQuestions } from '../../components/OpenQuestions';
import { recordTypeView } from '../../components/site-records-model';
import { answerQuestion } from '../helpers/confirm-dialog';

const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const flush = () => act(async () => { for (let i = 0; i < 6; i++) await new Promise(resolve => setTimeout(resolve, 0)); });
const type = (name: string) => NOTEBOOK_RECORD_TYPES.find(item => item.type === name)!;
const record = (id: string, data: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
  id, page_id: null, data, created_at: '2026-12-10T10:00:00.000Z', created_by: 'anna@example.com', updated_at: '2026-12-10T10:00:00.000Z', updated_by: 'anna@example.com', ...extra,
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
let container: HTMLDivElement;
let request: ReturnType<typeof vi.fn>;
let routes: Array<[RegExp, string | undefined, (url: string, body: any) => Response]>;

beforeEach(() => {
  routes = [];
  request = vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    const match = routes.find(([pattern, verb]) => pattern.test(url) && (!verb || verb === method));
    return match ? match[2](url, body) : reply(404, { error: 'Not found' });
  });
  vi.stubGlobal('fetch', request);
});
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  vi.unstubAllGlobals();
});

async function mount(element: ReturnType<typeof createElement>) {
  document.body.innerHTML = '';
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root!.render(element));
  await flush();
}
const button = (text: string, scope: ParentNode = container) => [...scope.querySelectorAll('button')].find(item => item.textContent?.trim() === text || item.getAttribute('aria-label') === text) as HTMLButtonElement | undefined;
const click = async (element: Element | undefined) => { expect(element).toBeTruthy(); await act(async () => { (element as HTMLElement).click(); }); await flush(); };
function type_(element: Element | null, value: string) {
  const input = element as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value')!.set!;
  setter.call(input, value);
  input.dispatchEvent(new Event(input instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }));
}
const field = (label: string) => {
  const found = [...container.querySelectorAll('label')].find(item => item.textContent?.replace(/\s*\(optional\)/, '').trim() === label);
  return found ? container.querySelector(`#${CSS.escape(found.htmlFor)}`) : null;
};
const calls = (method: string) => request.mock.calls.filter(call => (call[1]?.method ?? 'GET') === method).map(call => ({ url: String(call[0]), body: call[1]?.body ? JSON.parse(String(call[1].body)) : undefined }));
const notebook = (kind: string, permission: SharePermission) => createElement(Notebook, { siteId: 'bistro', view: recordTypeView(type(kind), permission) });

describe('rules in the Notebook area', () => {
  beforeEach(() => {
    routes.push([/\/records\/notebook\/rule\?/, 'GET', () => reply(200, { records: [record('r1', { text: 'Never promise delivery dates', area: 'writing', approved_by: 'Anna Berg', approved_at: '2026-12-10T10:00:00.000Z' })], next_cursor: 'r1', total: 3 })]);
  });

  it('lets a viewer read and offers nothing that changes it', async () => {
    await mount(notebook('rule', 'read'));
    expect(container.querySelector('[data-record-id="r1"]')?.textContent).toContain('Never promise delivery dates');
    expect(container.querySelector('[data-notebook-read-only]')).not.toBeNull();
    for (const label of ['Add rule', 'Edit', 'Supersede', 'Restore']) expect(button(label), label).toBeUndefined();
    expect(button('History')).toBeDefined();
    // Superseded rules are a filter, and the list pages.
    expect(container.textContent).toContain('Show superseded');
    expect(button('Show more')).toBeDefined();
  });

  it('adds a rule only with its approver, and edits or supersedes it', async () => {
    routes.push([/\/records\/notebook\/rule$/, 'POST', (_url, body) => reply(201, { record: record('r2', { ...body.data, approved_at: '2026-12-15T10:00:00.000Z' }) })]);
    await mount(notebook('rule', 'write'));
    await click(button('Add rule'));
    type_(field('Rule'), 'Write prices with VAT');
    type_(field('Area'), 'writing');
    await click(button('Add rule', container.querySelector('form')!));
    expect(calls('POST')).toHaveLength(0);
    expect(container.querySelector('[aria-invalid="true"]')?.id).toBe(field('Approved by')?.id);
    expect(container.textContent).toContain('Is required.');
    type_(field('Approved by'), 'Anna Berg');
    await click(button('Add rule', container.querySelector('form')!));
    expect(calls('POST')[0]).toEqual({ url: '/api/sites/bistro/records/notebook/rule', body: { data: { text: 'Write prices with VAT', area: 'writing', approved_by: 'Anna Berg' } } });
    expect(container.textContent).toContain('Rule added.');

    // Editors correct a rule, or supersede it: the form starts with the old text and names the record it replaces.
    expect(button('Edit', container.querySelector('[data-record-id="r1"]')!)).toBeDefined();
    await click(button('Supersede', container.querySelector('[data-record-id="r1"]')!));
    expect((field('Rule') as HTMLTextAreaElement).value).toBe('Never promise delivery dates');
    await click(button('Supersede rule'));
    expect(calls('POST')[1]?.body).toMatchObject({ supersedes: 'r1', data: { text: 'Never promise delivery dates', approved_by: 'Anna Berg' } });
  });

  it('shows the history to everyone and restore to administrators only', async () => {
    routes.push([/\/revisions\?limit=/, 'GET', () => reply(200, { revisions: [{ id: 'rev2', action: 'update', created_at: '2026-12-11T10:00:00.000Z', created_by: 'bo@example.com' }, { id: 'rev1', action: 'add', created_at: '2026-12-10T10:00:00.000Z', created_by: 'anna@example.com' }], total: 2 })]);
    routes.push([/\/revisions\/rev2\/restore$/, 'POST', () => reply(200, { record: record('r1', { text: 'Restored', area: 'writing', approved_by: 'Anna Berg' }) })]);
    await mount(notebook('rule', 'write'));
    await click(button('History'));
    expect(container.querySelector('[data-record-history="r1"]')?.textContent).toContain('bo@example.com');
    expect(button('Restore')).toBeUndefined();

    await act(async () => root!.unmount()); root = undefined;
    await mount(notebook('rule', 'admin'));
    await click(button('History'));
    expect(container.querySelectorAll('[data-record-history] button').length).toBeGreaterThan(0);
    await click(button('Restore'));
    await act(async () => answerQuestion(true));
    expect(calls('POST').map(call => call.url)).toEqual(['/api/sites/bistro/records/notebook/rule/r1/revisions/rev2/restore']);
    expect(container.querySelector('[data-record-id="r1"]')?.textContent).toContain('Restored');
  });
});

describe('questions', () => {
  it('opens on the open ones and answers in one change', async () => {
    routes.push([/\/records\/notebook\/question\?/, 'GET', () => reply(200, { records: [record('q1', { text: 'Opening hours in summer?', status: 'open', asked_of: 'Owner' })], next_cursor: null, total: 1 })]);
    routes.push([/\/records\/notebook\/question\/q1$/, 'PATCH', (_url, body) => reply(200, { record: record('q1', { text: 'Opening hours in summer?', ...body.data }, { updated_at: '2026-12-15T10:00:00.000Z' }) })]);
    await mount(notebook('question', 'write'));
    expect(String(request.mock.calls[0]![0])).toContain('filter.status=open');
    await click(button('Answer'));
    type_(container.querySelector('[data-question-answer] textarea'), '10–16 every day');
    await click(button('Save answer'));
    expect(calls('PATCH')[0]).toEqual({ url: '/api/sites/bistro/records/notebook/question/q1', body: { data: { status: 'answered', answer: '10–16 every day' }, expected_updated_at: '2026-12-10T10:00:00.000Z' } });
    // It no longer matches the open filter's list only when the list fixes it; here the filter can be changed, so it stays.
    expect(container.querySelector('[data-record-id="q1"]')?.textContent).toContain('Answered');
  });
});

describe('documents', () => {
  it('edits one section at a time and sends the time it was read', async () => {
    routes.push([/\/records\/notebook\/voice\/default$/, 'GET', () => reply(200, { document: { markdown: '## Voice and tone\n\nWarm.\n\n## Words to use and avoid\n\n## Examples\n', exists: true, headings: ['Voice and tone', 'Words to use and avoid', 'Examples'], updated_at: '2026-12-10T10:00:00.000Z', updated_by: 'anna@example.com' } })]);
    routes.push([/\/records\/notebook\/voice\/default$/, 'PATCH', (_url, body) => reply(200, { document: { markdown: `## Voice and tone\n\n${body.content}\n\n## Words to use and avoid\n\n## Examples\n`, exists: true, headings: [], updated_at: '2026-12-15T10:00:00.000Z', updated_by: 'bo@example.com' } })]);
    await mount(notebook('voice', 'write'));
    expect(container.querySelectorAll('[data-document-section]')).toHaveLength(3);
    expect(container.querySelector('[data-document-section="Voice and tone"]')?.textContent).toContain('Warm.');
    await click(button('Edit Voice and tone'));
    // One section is edited at a time.
    expect(button('Edit Examples')?.disabled).toBe(true);
    type_(container.querySelector('[data-document-section="Voice and tone"] textarea'), 'Warm and direct.');
    await click(button('Save section'));
    expect(calls('PATCH')[0]?.body).toEqual({ section: 'Voice and tone', content: 'Warm and direct.', expected_updated_at: '2026-12-10T10:00:00.000Z' });
    expect(container.querySelector('[data-document-section="Voice and tone"]')?.textContent).toContain('Warm and direct.');
  });

  it('is read-only for viewers', async () => {
    routes.push([/\/records\/notebook\/brief\/default$/, 'GET', () => reply(200, { document: { markdown: '', exists: false, headings: [], updated_at: '', updated_by: '' } })]);
    await mount(notebook('brief', 'read'));
    expect(container.querySelectorAll('[data-document-section]')).toHaveLength(5);
    expect(container.querySelectorAll('[data-document-section] button')).toHaveLength(0);
  });
});

describe('the Page notes in the editor', () => {
  it('reads this Page\'s notes and open questions and adds with the Page fixed', async () => {
    routes.push([/\/records\/notebook\/page_note\?/, 'GET', () => reply(200, { records: [record('n1', { purpose: 'Explain the lunch menu', log: [{ date: '2026-12-01', text: 'Drafted' }] }, { page_id: 'lunch' })], next_cursor: null, total: 1 })]);
    routes.push([/\/records\/notebook\/question\?/, 'GET', () => reply(200, { records: [], next_cursor: null, total: 0 })]);
    routes.push([/\/records\/notebook\/question$/, 'POST', (_url, body) => reply(201, { record: record('q9', { ...body.data, status: 'open' }, { page_id: body.page_id }) })]);
    await mount(createElement(PageNotesPanel, { siteId: 'bistro', pageId: 'lunch', permission: 'write', dark: true }));
    const urls = request.mock.calls.map(call => String(call[0]));
    expect(urls.some(url => url.includes('/page_note?') && url.includes('page_id=lunch'))).toBe(true);
    expect(urls.some(url => url.includes('/question?') && url.includes('filter.status=open') && url.includes('page_id=lunch'))).toBe(true);
    expect(container.querySelector('[data-record-id="n1"]')?.textContent).toContain('Explain the lunch menu');
    expect(container.textContent).toContain('No open questions on this Page.');
    // No Page picker: the Page is fixed.
    await click(button('Ask a question'));
    expect(container.querySelector('[data-record-form="question"] select option[value=""]')?.textContent).not.toBe('The whole Site');
    type_(field('Question'), 'Is the menu the same on Sundays?');
    await click(button('Add question', container.querySelector('[data-record-form="question"]')!));
    expect(calls('POST')[0]).toEqual({ url: '/api/sites/bistro/records/notebook/question', body: { data: { text: 'Is the menu the same on Sundays?', status: 'open' }, page_id: 'lunch' } });
    expect(container.querySelector('[data-record-id="q9"]')).not.toBeNull();
  });

  it('offers viewers nothing to change', async () => {
    routes.push([/\/records\/notebook\/(page_note|question)\?/, 'GET', () => reply(200, { records: [record('n1', { purpose: 'Explain the lunch menu' }, { page_id: 'lunch' })], next_cursor: null, total: 1 })]);
    await mount(createElement(PageNotesPanel, { siteId: 'bistro', pageId: 'lunch', permission: 'read' }));
    for (const label of ['Add note', 'Ask a question', 'Edit', 'Answer']) expect(button(label), label).toBeUndefined();
  });
});

describe('open questions beside the handover checklist', () => {
  const handover = { checklist: [{ id: 'photos', label: 'Replace the sample photos' }] };

  it('lists them next to the checklist with a link to the notebook', () => {
    const html = renderToStaticMarkup(createElement(HandoverStartView, {
      siteId: 'bistro', siteName: 'Bistro', handover, pages: [], locked: false,
      openQuestions: { questions: [{ id: 'q1', text: 'Opening hours in summer?', asked_of: 'Owner', page: { id: 'contact', title: 'Contact' } }], more: true },
    }));
    expect(html).toContain('handover-with-questions');
    expect(html).toContain('Opening hours in summer?');
    expect(html).toContain('For Owner');
    expect(html).toContain('href="/app/sites/bistro/pages/contact"');
    expect(html).toContain('1+');
    expect(html).toContain('href="/app/sites/bistro/notebook?kind=question"');
  });

  it('leaves the start view as it was without open questions', () => {
    const html = renderToStaticMarkup(createElement(HandoverStartView, { siteId: 'bistro', siteName: 'Bistro', handover, pages: [], locked: false, openQuestions: { questions: [], more: false } }));
    expect(html).not.toContain('data-open-questions');
    expect(renderToStaticMarkup(createElement(OpenQuestions, { siteId: 'bistro', questions: [], more: false }))).toContain('No open questions in the notebook.');
  });
});
