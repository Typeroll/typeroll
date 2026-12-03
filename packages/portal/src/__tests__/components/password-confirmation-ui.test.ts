// @vitest-environment happy-dom
// Creating an API key or token after an older sign-in: the form shows a
// password field, sends the password once and never asks to sign in again.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, createElement, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import ApiKeyManager from '../../components/ApiKeyManager';
import OrgApiKeyManager from '../../components/OrgApiKeyManager';
import PersonalApiToken from '../../components/PersonalApiToken';

let root: Root | undefined;
let container: HTMLDivElement;
const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
const password = () => container.querySelector<HTMLInputElement>('input[type="password"]');
async function type(target: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(target, value);
    target.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
async function submit() {
  await act(async () => { container.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
  await settle();
}

afterEach(async () => { await act(async () => root?.unmount()); document.body.innerHTML = ''; vi.unstubAllGlobals(); });

const key = { id: 'k1', name: 'CI', created_at: '2026-12-03T00:00:00.000Z', created_by: 'owner@example.test' };
const forms: Array<[string, ReactElement, string]> = [
  ['Site API key', createElement(ApiKeyManager, { siteId: 'site', initialKeys: [] }), '/api/sites/site/api-keys'],
  ['Organization API key', createElement(OrgApiKeyManager, { initialKeys: [] }), '/api/orgs/api-keys'],
  ['personal API token', createElement(PersonalApiToken, { organizations: [] }), '/api/account/api-tokens'],
];

describe('confirming the password in the form', () => {
  it.each(forms)('%s', async (_name, element, url) => {
    const request = vi.fn(async (_url: string, init?: RequestInit) => {
      const sent = (JSON.parse(String(init?.body)) as { password?: string }).password;
      return sent === 'right password' ? reply(200, { token: 'shown-once', key })
        : reply(403, sent === undefined ? { error: 'Confirm your password to continue.', code: 'password_required' } : { error: 'That password is not correct.', code: 'password_incorrect' });
    });
    vi.stubGlobal('fetch', request);
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    await act(async () => root!.render(element));
    if (!container.querySelector('form')) await act(async () => { [...container.querySelectorAll('button')].find(item => item.textContent?.includes('New key'))!.click(); });
    await type(container.querySelector<HTMLInputElement>('form input:not([type="checkbox"])')!, 'CI');
    expect(password()).toBeNull();
    await submit();
    expect(container.textContent).toContain('Confirm your password to continue.');
    expect(container.querySelector('a[href*="login"]')).toBeNull();
    await type(password()!, 'wrong password');
    await submit();
    expect(container.textContent).toContain('That password is not correct.');
    expect(password()!.value).toBe('');
    await type(password()!, 'right password');
    await submit();
    expect(container.textContent).toContain('shown-once');
    expect(password()).toBeNull();
    expect(request.mock.calls.map(call => [call[0], (JSON.parse(String(call[1]?.body)) as { password?: string }).password]))
      .toEqual([[url, undefined], [url, 'wrong password'], [url, 'right password']]);
  });
});
