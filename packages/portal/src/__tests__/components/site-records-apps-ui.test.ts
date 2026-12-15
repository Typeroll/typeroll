// @vitest-environment happy-dom
// An app's record types in the Notebook area: the generic list and form
// built from the app's declaration, who keeps the records, read-only types
// of a disabled or uninstalled app, and the log listed newest first. Every
// request is a mocked fetch.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NOTEBOOK_RECORD_TYPES, extensionRecordTypeDefinition, type SiteRecordTypeDefinition } from '@typeroll/shared';
import Notebook from '../../components/Notebook';
import { appRecordNote, listQuery, listsNewestFirst, recordTypeView } from '../../components/site-records-model';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const flush = () => act(async () => { for (let i = 0; i < 6; i++) await new Promise(resolve => setTimeout(resolve, 0)); });

const app = { id: 'com.example.directory', name: 'Directory app', installation_id: 'inst_1', status: 'enabled' as const };
const contact: SiteRecordTypeDefinition = extensionRecordTypeDefinition('com.example.directory', {
  type: 'contact', label: 'Contact person', description: 'Who to call at a listed business.', shape: 'entry',
  schema: { type: 'object', additionalProperties: false, required: ['business'], properties: {
    business: { type: 'string', title: 'Business', maxLength: 200 }, phone: { type: 'string', title: 'Phone', maxLength: 40 },
  } },
  sensitive: ['phone'], title_field: 'business',
}, app);

let root: Root | undefined;
let container: HTMLDivElement;
let request: ReturnType<typeof vi.fn>;

beforeEach(() => {
  request = vi.fn(async (url: string, init?: RequestInit) => {
    if ((init?.method ?? 'GET') === 'POST') return reply(201, { record: { id: 'c2', page_id: null, data: JSON.parse(String(init!.body)).data, created_at: '', created_by: '', updated_at: '', updated_by: '' } });
    return reply(200, { records: [{ id: 'c1', page_id: null, data: { business: 'Bakery' }, hidden_fields: ['phone'], created_at: '2026-12-10T10:00:00.000Z', created_by: 'anna', updated_at: '2026-12-10T10:00:00.000Z', updated_by: 'anna' }], next_cursor: null, total: 1 });
  });
  vi.stubGlobal('fetch', request);
});
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  vi.unstubAllGlobals();
});

async function mount(definition: SiteRecordTypeDefinition, permission: 'read' | 'write' | 'admin') {
  document.body.innerHTML = '';
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root!.render(createElement(Notebook, { siteId: 'bistro', view: recordTypeView(definition, permission) })));
  await flush();
}
const button = (text: string) => [...container.querySelectorAll('button')].find(item => item.textContent?.trim() === text);

describe('an app\'s record types in the Notebook area', () => {
  it('lists and adds records with the generic list and form, named by the app', async () => {
    await mount(contact, 'write');
    expect(String(request.mock.calls[0]![0])).toBe('/api/sites/bistro/records/com.example.directory/contact?limit=20');
    expect(container.querySelector('[data-record-id="c1"]')?.textContent).toContain('Bakery');
    expect(container.querySelector('[data-app-records="com.example.directory"]')?.textContent).toContain('Kept by Directory app');
    await act(async () => button('Add contact person')!.click());
    await flush();
    const labels = [...container.querySelectorAll('label')].map(label => label.textContent?.replace(/\s*\(optional\)/, '').trim());
    expect(labels).toEqual(expect.arrayContaining(['Business', 'Phone']));
  });

  it('offers nothing that changes the records of an uninstalled app, and says when they go', async () => {
    const uninstalled = { ...contact, app: { ...app, status: 'uninstalled' as const }, read_only: { reason: 'app_uninstalled' as const, delete_after: '2027-01-14T10:00:00.000Z' } };
    expect(recordTypeView(uninstalled, 'admin')).toMatchObject({ writable: false, restorable: false });
    await mount(uninstalled, 'admin');
    expect(button('Add contact person')).toBeUndefined();
    expect(button('Edit')).toBeUndefined();
    expect(container.querySelector('[data-app-records]')?.textContent).toMatch(/was uninstalled.*then they are deleted/);
    expect(appRecordNote({ ...contact, read_only: { reason: 'app_disabled' } })).toContain('is disabled');
    expect(appRecordNote(NOTEBOOK_RECORD_TYPES[0]!)).toBeNull();
  });

  it('lists the log newest first', async () => {
    const log = NOTEBOOK_RECORD_TYPES.find(type => type.type === 'log')!;
    expect(listsNewestFirst(log)).toBe(true);
    expect(listsNewestFirst(contact)).toBe(false);
    expect(listQuery({ order: 'newest', limit: 5 })).toBe('?limit=5&order=newest');
    await mount(log, 'write');
    expect(String(request.mock.calls[0]![0])).toBe('/api/sites/bistro/records/notebook/log?limit=20&order=newest');
  });
});
