// @vitest-environment happy-dom
// The organization switcher switches only on an explicit choice in its open
// menu, and says so on the page it lands on. Fetch is mocked; nothing reaches
// the network.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import OrganizationSwitcher from '../../components/OrganizationSwitcher';

const organizations = [
  { id: 'acme', name: 'Acme', role: 'owner' as const },
  { id: 'studio', name: 'Studio Fyrkant', role: 'editor' as const },
];
let root: Root | undefined;
let container: HTMLDivElement;
let request: ReturnType<typeof vi.fn>;

async function mount(currentOrgId = 'acme') {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root!.render(createElement(OrganizationSwitcher, { organizations, currentOrgId })));
}
const trigger = () => container.querySelector<HTMLButtonElement>('.organization-switcher__trigger')!;
const options = () => [...container.querySelectorAll<HTMLButtonElement>('[role="option"]')];
async function click(element: HTMLElement) { await act(async () => { element.click(); }); }

beforeEach(() => {
  request = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }));
  vi.stubGlobal('fetch', request);
  sessionStorage.clear();
});
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

describe('OrganizationSwitcher', () => {
  it('shows the current organization and keeps the menu, with Create or join, closed until asked', async () => {
    await mount();
    expect(trigger().textContent).toContain('Organization');
    expect(trigger().textContent).toContain('Acme');
    expect(trigger().getAttribute('aria-expanded')).toBe('false');
    expect(container.querySelector('a[href="/onboarding?add=1"]')).toBeNull();

    await click(trigger());
    expect(trigger().getAttribute('aria-expanded')).toBe('true');
    expect(options().map(option => option.textContent)).toEqual(['Acme', 'Studio Fyrkant']);
    expect(options()[0]!.getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(options()[0]);
    expect(container.querySelector('a[href="/onboarding?add=1"]')!.textContent).toContain('Create or join organization');
    expect(request).not.toHaveBeenCalled();
  });

  it('moves between choices with the arrow keys without switching, and closes on Escape', async () => {
    await mount();
    await click(trigger());
    await act(async () => { options()[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })); });
    expect(document.activeElement).toBe(options()[1]);
    await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    expect(options()).toHaveLength(0);
    expect(document.activeElement).toBe(trigger());
    expect(request).not.toHaveBeenCalled();
  });

  it('switches when another organization is picked and announces it after the reload', async () => {
    await mount();
    await click(trigger());
    await click(options()[0]!);
    expect(request).not.toHaveBeenCalled();
    expect(options()).toHaveLength(0);

    await click(trigger());
    await click(options()[1]!);
    expect(request).toHaveBeenCalledWith('/api/orgs/switch', expect.objectContaining({ method: 'POST', body: JSON.stringify({ orgId: 'studio' }) }));
    expect(sessionStorage.getItem('typeroll:organization-switched')).toBe('Studio Fyrkant');

    // The dashboard the switch lands on.
    await act(async () => root!.unmount());
    document.body.innerHTML = '';
    await mount('studio');
    expect(container.querySelector('[role="status"]')!.textContent).toBe('Switched to Studio Fyrkant.');
    expect(sessionStorage.getItem('typeroll:organization-switched')).toBeNull();
  });

  it('keeps the current organization and explains when the switch is refused', async () => {
    request.mockResolvedValueOnce(new Response('Not found', { status: 404 }));
    await mount();
    await click(trigger());
    await click(options()[1]!);
    expect(container.querySelector('[role="alert"]')!.textContent).toBe('Could not switch organization. Reload and try again.');
    expect(trigger().textContent).toContain('Acme');
    expect(trigger().disabled).toBe(false);
  });
});
