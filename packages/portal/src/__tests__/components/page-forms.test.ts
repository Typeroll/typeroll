// @vitest-environment happy-dom
// Forms that used to be browser prompts or dialogs: the version menu and the
// new branch page, the redirect row, an Extension block's preview values and
// the DNS record page.
import { act, createElement, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SiteVersion } from '@typeroll/shared';
import FormsManager from '../../components/FormsManager';
import ExtensionPreviewContext, { parsePreviewContext } from '../../components/ExtensionPreviewContext';
import MigrationUrls, { redirectTargetError } from '../../components/MigrationUrls';
import NewBranchForm from '../../components/NewBranchForm';
import { SiteDnsRecordPage } from '../../components/SiteDnsRecords';
import VersionPicker, { diffLines, syncConfirmation, type VersionDiff } from '../../components/VersionPicker';
import { answerQuestion, openQuestion } from '../helpers/confirm-dialog';

let root: Root | undefined, container: HTMLElement;
let calls: Array<{ method: string; url: string; body: unknown }>;
let answer: (method: string, url: string) => Response;
const reload = vi.fn(), replace = vi.fn();

const reply = (status: number, body: unknown) => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
const mount = async (element: ReactElement) => {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root!.render(element));
};
const button = (text: string) => [...container.querySelectorAll('button')].find(item => item.textContent!.includes(text) || item.getAttribute('aria-label') === text)!;
const click = (element: Element) => act(async () => { (element as HTMLElement).click(); });
const type = (element: HTMLInputElement | HTMLTextAreaElement, value: string) => act(async () => {
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), 'value')!.set!.call(element, value);
  element.dispatchEvent(new Event('input', { bubbles: true }));
});
const submit = (form: Element) => act(async () => { form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
function at(path: string) {
  const url = new URL(path, 'https://portal.example');
  vi.stubGlobal('location', { href: url.href, pathname: url.pathname, search: url.search, reload, replace });
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  calls = []; reload.mockReset(); replace.mockReset(); sessionStorage.clear();
  document.cookie = 'typeroll_version=; path=/; max-age=0';
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    const body = init?.body instanceof FormData ? Object.fromEntries(init.body) : init?.body ? JSON.parse(String(init.body)) as unknown : undefined;
    // The version menu reads the Site's version list when it opens; that read is not one of the menu's actions.
    if (method === 'GET' && /\/versions$/.test(url)) return listed ? reply(200, { versions: listed }) : reply(503, {});
    calls.push({ method, url, body });
    return answer(method, url);
  }));
});
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined; document.body.innerHTML = ''; vi.unstubAllGlobals();
});

let listed: SiteVersion[] | null = null;
beforeEach(() => { listed = null; });
const main = { id: 'main', name: 'Main', kind: 'main' } as SiteVersion;
const branch = { id: 'spring', name: 'Spring', kind: 'branch', robots_blocked: true } as SiteVersion;
const none = { added: [], modified: [], deleted: [] };
const diff = (over: Partial<VersionDiff> = {}): VersionDiff => ({ pages: { added: ['a'], modified: ['b', 'c'], deleted: [] }, partials: none, redirects: none, contentTypes: none, pageTemplates: none, settings: 'modified', totalChanges: 4, ...over });

describe('version menu', () => {
  const open = async (props: { canManage: boolean; current?: string }) => {
    at('/app/sites/cafe/pages?q=menu');
    await mount(createElement(VersionPicker, { siteId: 'cafe', versions: [main, branch], currentVersionId: props.current ?? 'spring', canManage: props.canManage }));
    await click(container.querySelector('button')!);
  };

  it('shows branch actions only to people who may manage branches', async () => {
    await open({ canManage: false });
    expect(container.querySelectorAll('[role="option"]')).toHaveLength(2);
    expect(container.querySelector('a')).toBeNull();
    expect(container.textContent).not.toMatch(/Promote|Reset|Delete|New branch/);
  });

  it('lists the versions the API lists now, with a merged branch marked', async () => {
    listed = [main, { ...branch, last_merged_at: '2026-01-01T12:00:00.000Z' }, { id: 'autumn', name: 'Autumn', kind: 'branch' } as SiteVersion];
    await open({ canManage: false });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    expect([...container.querySelectorAll('[role="option"]')].map(option => option.textContent)).toEqual(['Mainproduction', 'Springbranch · merged · robots-blocked', 'Autumnbranch']);
  });

  it('keeps the list it was given when the versions cannot be read', async () => {
    await open({ canManage: false });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    expect([...container.querySelectorAll('[role="option"]')].map(option => option.textContent)).toEqual(['Mainproduction', 'Springbranch · robots-blocked']);
  });

  it('links New branch to its page and back to this one', async () => {
    await open({ canManage: true, current: 'main' });
    expect(container.querySelector('a')!.getAttribute('href')).toBe('/app/sites/cafe/branches/new?return=%2Fapp%2Fsites%2Fcafe%2Fpages%3Fq%3Dmenu');
    expect(container.textContent).not.toMatch(/Promote|Reset|Delete/);
  });

  it('asks before promoting with what differs, and promotes only after yes', async () => {
    answer = (method) => reply(200, method === 'GET' ? diff() : {});
    await open({ canManage: true });
    await click(button('Promote to main'));
    expect(openQuestion()!.textContent).toContain('Pages: 1 added, 2 changed');
    expect(calls.map(call => call.method)).toEqual(['GET']);
    await act(async () => answerQuestion(false));
    expect(calls).toHaveLength(1);
    await click(button('Promote to main'));
    await act(async () => answerQuestion(true));
    expect(calls.at(-1)).toMatchObject({ method: 'POST', url: '/api/sites/cafe/versions/spring/promote' });
    expect(reload).toHaveBeenCalledOnce();
  });

  it('asks nothing when the branch has no changes', async () => {
    answer = () => reply(200, diff({ pages: none, settings: 'unchanged', totalChanges: 0 }));
    await open({ canManage: true });
    await click(button('Reset from main'));
    expect(openQuestion()).toBeNull();
    expect(container.querySelector('[role="alert"]')!.textContent).toBe('This branch has no changes compared with Main.');
  });

  it('shows a refused deletion in the menu', async () => {
    answer = () => reply(403, { error: 'Administrator access is required.' });
    await open({ canManage: true });
    await click(button('Delete this branch'));
    expect(openQuestion()!.querySelector('h2')!.textContent).toBe('Delete the branch “Spring”?');
    await act(async () => answerQuestion(true));
    expect(container.querySelector('[role="alert"]')!.textContent).toBe('Administrator access is required.');
    expect(reload).not.toHaveBeenCalled();
  });

  it('describes a reset as a loss and a promotion as live', () => {
    expect(diffLines(diff())).toEqual(['Pages: 1 added, 2 changed', 'Site settings: changed']);
    expect(syncConfirmation('reset', 'Spring', diff())).toMatchObject({ danger: true, confirmLabel: 'Discard 4 changes' });
    expect(syncConfirmation('promote', 'Spring', diff({ totalChanges: 1 }))).toMatchObject({ live: true, confirmLabel: 'Promote 1 change' });
  });
});

describe('new branch page', () => {
  const mountForm = () => mount(createElement(NewBranchForm, { siteId: 'cafe', base: { id: 'main', name: 'Main' }, returnTo: '/app/sites/cafe/pages' }));
  it('creates the branch, opens it and returns where the person was', async () => {
    at('/app/sites/cafe/branches/new');
    answer = () => reply(201, { version: { id: 'spring-redesign' } });
    await mountForm();
    await submit(container.querySelector('form')!);
    expect(container.querySelector('[role="alert"]')!.textContent).toBe('Enter a name for the branch.');
    expect(calls).toEqual([]);
    await type(container.querySelector('input')!, ' Spring redesign ');
    await submit(container.querySelector('form')!);
    expect(calls).toEqual([{ method: 'POST', url: '/api/sites/cafe/versions', body: { name: 'Spring redesign', base: 'main' } }]);
    expect(document.cookie).toContain('typeroll_version=spring-redesign');
    expect(replace).toHaveBeenCalledWith('/app/sites/cafe/pages');
  });
  it('shows the server’s refusal at the field and stays', async () => {
    at('/app/sites/cafe/branches/new');
    answer = () => reply(409, { error: 'A branch with this name exists.' });
    await mountForm();
    await type(container.querySelector('input')!, 'Spring');
    await submit(container.querySelector('form')!);
    expect(container.querySelector('[role="alert"]')!.textContent).toBe('A branch with this name exists.');
    expect(container.querySelector('input')!.value).toBe('Spring');
    expect(replace).not.toHaveBeenCalled();
  });
});

describe('redirect row', () => {
  const coverage = { urls: [{ id: 'u1', path: '/old', sources: ['sitemap'], status: 'unhandled' }], summary: { total: 1, migrated: 0, redirected: 0, excluded: 0, unhandled: 1, matched_draft: 0 } };
  it('validates the target, shows the server’s error and reports what was saved', async () => {
    let refuse = true;
    answer = (method) => method === 'GET' ? reply(200, coverage) : refuse ? reply(400, 'A redirect loop: /new redirects to /old.') : reply(200, '');
    await mount(createElement(MigrationUrls, { siteId: 'cafe', initial: coverage as never }));
    await click(button('Add redirect'));
    const form = container.querySelector('form')!, input = form.querySelector('input')!;
    expect(form.querySelector('label')!.textContent).toBe('Redirect /old to');
    await submit(form);
    expect(form.querySelector('[role="alert"]')!.textContent).toContain('Enter the path');
    await type(input, '/new');
    await submit(form);
    expect(form.querySelector('[role="alert"]')!.textContent).toBe('A redirect loop: /new redirects to /old.');
    expect(input.value).toBe('/new');
    refuse = false;
    await submit(form);
    expect(calls.find(call => call.method === 'POST')!.body).toEqual({ from_path: '/old', to_path: '/new', status_code: '301' });
    expect(container.querySelector('form')).toBeNull();
    expect(container.querySelector('.migration-saved')!.textContent).toBe('/old now redirects to /new.');
  });
  it('accepts paths and full addresses only', () => {
    expect(redirectTargetError('/old', '/new?x=1')).toBeNull();
    expect(redirectTargetError('/old', '/')).toBeNull();
    expect(redirectTargetError('/old', 'https://example.com/new')).toBeNull();
    for (const bad of ['', 'new', '//evil.example', '/a b', '/old', 'https://']) expect(redirectTargetError('/old', bad), bad).not.toBeNull();
  });
});

describe('URL values for an Extension preview', () => {
  it('applies valid values and explains invalid ones at the field', async () => {
    const onApply = vi.fn();
    await mount(createElement(ExtensionPreviewContext, { values: {}, onApply }));
    await type(container.querySelector('textarea')!, '{"city": 3}');
    await click(button('Apply to the preview'));
    expect(container.querySelector('[role="alert"]')!.textContent).toBe('Every value must be a string, in quotes.');
    expect(onApply).not.toHaveBeenCalled();
    await type(container.querySelector('textarea')!, '{"city": "oslo"}');
    await click(button('Apply to the preview'));
    expect(onApply).toHaveBeenCalledWith({ city: 'oslo' });
    expect(parsePreviewContext('')).toEqual({ values: {} });
    expect(parsePreviewContext('[]')).toHaveProperty('error');
    expect(parsePreviewContext('{')).toHaveProperty('error');
  });
});

describe('deleting a form', () => {
  const form = { id: 'contact', name: 'Contact', kind: 'form', field_count: 1, step_count: 1, has_steps: true, action_count: 0, submission_count: 2, created_at: '2026-01-01T00:00:00Z' };
  it.each([[false, '/api/sites/cafe/forms/contact'], [true, '/api/sites/cafe/forms/contact?delete_submissions=true']])('asks once, with the submissions as a choice (%s)', async (checked, url) => {
    answer = () => reply(200, {});
    await mount(createElement(FormsManager, { siteId: 'cafe', initialForms: [form], canWrite: true, canDeleteSubmissions: true }));
    await click(button('Delete form Contact'));
    await act(async () => answerQuestion(true, { checked }));
    expect(calls).toEqual([{ method: 'DELETE', url, body: undefined }]);
  });
  it('does not offer to delete submissions to people who may not', async () => {
    await mount(createElement(FormsManager, { siteId: 'cafe', initialForms: [form], canWrite: true }));
    await click(button('Delete form Contact'));
    expect(openQuestion()!.querySelector('input')).toBeNull();
    await act(async () => answerQuestion(false));
    expect(calls).toEqual([]);
  });
});

describe('DNS record page', () => {
  const record = { id: 'r1', type: 'A', name: 'www', fqdn: 'www.example.com', content: '203.0.113.10', priority: null, data: null, ttl: 1, proxied: false, proxiable: true, comment: null, protection: null, editable: true, version: 'v1', modified_on: '' };
  const serve = (records: unknown[], status: object = { state: 'available' }) => (_method: string, url: string) => reply(200, url.endsWith('/records') ? { records, quota: null, zone: 'example.com', scope: 'zone', scope_host: null } : status);
  const page = (recordId?: string) => mount(createElement(SiteDnsRecordPage, { siteId: 'cafe', level: 'edit', recordId }));

  it.each([
    ['a locked record', [{ ...record, editable: false, protection: { kind: 'organization', reason: 'Managed by your organization.' } }], undefined, 'Managed by your organization.'],
    ['a record that is gone', [], undefined, 'This record does not exist any more.'],
    ['a domain managed elsewhere', [record], { state: 'dns_external', message: 'Managed elsewhere.', action: null }, 'Managed elsewhere.'],
  ])('explains %s and links back, without a form', async (_name, records, status, text) => {
    at('/app/sites/cafe/settings/dns/r1');
    answer = serve(records, status);
    await page('r1');
    expect(container.querySelector('form')).toBeNull();
    expect(container.querySelector('[role="alert"]')!.textContent).toBe(text);
    expect(container.querySelector('a')!.getAttribute('href')).toBe('/app/sites/cafe/settings/dns');
  });

  it('restores against the version the restore was offered for', async () => {
    at('/app/sites/cafe/settings/dns/r1?restore=1');
    sessionStorage.setItem('typeroll-dns-restore:cafe', JSON.stringify({ text: '', restore: 'edit', record, previous: { type: 'A', name: 'www.example.com', content: '203.0.113.1', ttl: 1 } }));
    const read = serve([{ ...record, content: '203.0.113.99', version: 'v2' }]);
    answer = (method, url) => method === 'PATCH' ? reply(409, { error: 'Changed', code: 'dns_record_version_conflict', details: { current: { ...record, content: '203.0.113.99', version: 'v2' } } }) : read(method, url);
    await page('r1');
    expect(calls.every(call => call.method === 'GET')).toBe(true);
    expect([...container.querySelectorAll<HTMLInputElement>('input')].map(input => input.value)).toContain('203.0.113.1');
    await submit(container.querySelector('form')!);
    expect(calls.at(-1)).toMatchObject({ method: 'PATCH', body: { record_version: 'v1', content: '203.0.113.1' } });
    expect(container.querySelector('[data-dns-conflict]')!.textContent).toContain('203.0.113.99');
    expect(replace).not.toHaveBeenCalled();
  });
});
