// @vitest-environment happy-dom
// Site settings → Extensions with nothing installed: the empty state points to
// the catalog only when the catalog lists something to choose.
import { afterEach, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import ExtensionSettings from '../../components/ExtensionSettings';

let root: Root;
afterEach(async () => { if (root) await act(async () => root.unmount()); document.body.innerHTML = ''; vi.unstubAllGlobals(); });

async function emptyState(catalog: unknown[]): Promise<{ text: string; container: Element }> {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) =>
    Response.json(String(input).endsWith('/api/extensions/catalog') ? { extensions: catalog } : { extensions: [], is_owner: true })));
  const container = document.createElement('div'); document.body.append(container); root = createRoot(container);
  await act(async () => root.render(createElement(ExtensionSettings, { siteId: 'site' })));
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
  return { text: container.querySelector('.extensions__empty')!.textContent ?? '', container };
}

it('does not point to an empty catalog', async () => {
  const { text, container } = await emptyState([]);
  expect(text).toContain('Install a private extension above.');
  expect(text).not.toMatch(/catalog/i);
  expect(container.textContent).not.toContain('Extension catalog');
  // The manual form is what works, so it is open.
  expect(container.querySelector('details.extensions__manual')?.hasAttribute('open')).toBe(true);
});

it('points to the catalog when it lists an extension', async () => {
  const { text, container } = await emptyState([{ developer_org_id: 'dev', extension_id: 'com.example.app', name: 'Example', description: 'An example.', version: '1.0.0', scopes: [], permissions: [] }]);
  expect(text).toContain('Choose one from the catalog or install a private extension above.');
  expect(container.textContent).toContain('Extension catalog');
});
