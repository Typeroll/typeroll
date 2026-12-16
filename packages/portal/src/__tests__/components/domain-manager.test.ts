// @vitest-environment happy-dom
// The custom-domain panel shows the DNS records a pending hostname waits for,
// such as an ownership TXT record, as records to add rather than as an error.
// Older servers send no records and keep the CNAME instructions. Every request
// is a mocked fetch.

import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import DomainManager, { DOMAIN_REMOVAL_NO_PUBLISH_TEXT } from '../../components/DomainManager';

const reply = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
const flush = () => act(async () => { for (let i = 0; i < 5; i++) await new Promise(resolve => setTimeout(resolve, 0)); });

let root: Root | undefined;
let container: HTMLDivElement;

beforeEach(() => { container = document.createElement('div'); document.body.appendChild(container); });
afterEach(() => { act(() => root?.unmount()); root = undefined; container.remove(); vi.unstubAllGlobals(); });

async function render(domain: unknown, canPublish?: boolean) {
  vi.stubGlobal('fetch', vi.fn(async () => reply({ domain })));
  root = createRoot(container);
  act(() => root!.render(createElement(DomainManager, { siteId: 'bakery', ...(canPublish === undefined ? {} : { canPublish }) })));
  await flush();
  return container.textContent ?? '';
}

const base = { hostname: 'shop.example.com', status: 'pending', dns_target: 'customers.example-sites.test', verified_at: null, failure_reason: null, alias: null };

it('lists the records to add, with the ownership record and notes, instead of an error', async () => {
  const text = await render({ ...base,
    requirements: [
      { phase: 'validation', type: 'TXT', name: '_verify.shop.example.com', content: 'verify=abc123', status: 'required' },
      { phase: 'traffic', type: 'CNAME', name: 'shop.example.com', content: 'customers.example-sites.test', status: 'configured' },
    ],
    notes: ['The ownership record was not found yet.'] });
  expect(text).toContain('add this DNS record');
  expect(text).toContain('_verify.shop.example.com');
  expect(text).toContain('verify=abc123');
  expect(text).toContain('Add (proves ownership)');
  expect(text).toContain('✓ Found');
  expect(text).toContain('The ownership record was not found yet.');
  expect(text).toContain('Point your DNS');
  expect(text).not.toContain('DNS error');
  expect(text).not.toContain('CNAME  shop  →');
});

it('keeps the CNAME instructions when the server reports no records', async () => {
  const text = await render(base);
  expect(text).toContain('CNAME  shop  →  customers.example-sites.test');
  expect(text).not.toContain('DNS error');
});

it('sets a domain without publishing for a person who may not publish', async () => {
  const bodies: unknown[] = [];
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => { if (init?.method === 'POST') bodies.push(JSON.parse(String(init.body))); return reply({ domain: null }); }));
  root = createRoot(container);
  act(() => root!.render(createElement(DomainManager, { siteId: 'bakery', canPublish: false })));
  await flush();
  expect(container.querySelector('input[type="checkbox"]')).toBeNull();
  expect(container.textContent).toContain('The domain is set without publishing.');
  const input = container.querySelector('input[type="text"], input:not([type])') as HTMLInputElement;
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  act(() => { setValue.call(input, 'shop.example.com'); input.dispatchEvent(new Event('input', { bubbles: true })); });
  const submit = [...container.querySelectorAll('button')].find(button => button.textContent === 'Use this domain')!;
  expect(submit).toBeTruthy();
  await act(async () => { submit.click(); });
  await flush();
  expect(bodies).toEqual([{ hostname: 'shop.example.com', prefer: 'apex', auto_deploy: false }]);
});

it('offers Remove domain only to people who may publish, since removal changes what is live', async () => {
  expect(await render({ ...base, status: 'verified' })).toContain('Remove domain');
  act(() => root?.unmount());
  const text = await render({ ...base, status: 'verified' }, false);
  expect([...container.querySelectorAll('button')].map(button => button.textContent)).not.toContain('Remove domain');
  expect(text).toContain(DOMAIN_REMOVAL_NO_PUBLISH_TEXT);
});
