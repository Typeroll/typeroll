// @vitest-environment happy-dom
// F038: the Embed block's inspector says when the embed cannot show on the
// published site: consent gating without a cookie banner, and an iframe host
// the published page does not allow.
import { afterEach, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import FieldInput, { EditedBlockTypeContext } from '../../components/FieldInput';
import { clearEmbedSettingsCache } from '../../components/EmbedFieldNotes';
import { buildCoreBlockRegistry } from '@typeroll/shared';

const embed = buildCoreBlockRegistry().get('core/embed')!;
const field = (name: string) => embed.schema.find(entry => entry.name === name)!;

let root: Root | undefined;
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined; document.body.innerHTML = ''; vi.unstubAllGlobals(); clearEmbedSettingsCache();
});
const settle = () => act(async () => { for (let step = 0; step < 5; step++) await new Promise(resolve => setTimeout(resolve, 0)); });

async function render(name: string, value: unknown, settings: { cookie_banner_enabled: boolean; iframe_allowed_hosts: string[] }) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const fetch = vi.fn(async () => Response.json(settings));
  vi.stubGlobal('fetch', fetch);
  const container = document.createElement('div'); document.body.append(container); root = createRoot(container);
  await act(async () => root!.render(createElement(EditedBlockTypeContext.Provider, { value: embed },
    createElement(FieldInput, { siteId: 'cafe', field: field(name), value, onChange: () => {} }))));
  await settle();
  return { container, fetch };
}

it('warns under "Only after…" when the cookie banner is off, with a link to Integrations', async () => {
  const { container, fetch } = await render('consent', 'optional', { cookie_banner_enabled: false, iframe_allowed_hosts: [] });
  expect(fetch).toHaveBeenCalledWith('/api/sites/cafe/embed-settings', expect.anything());
  const note = container.querySelector('[data-embed-note="consent-without-banner"]')!;
  expect(note.textContent).toMatch(/cookie banner is off/);
  expect(note.querySelector('a')?.getAttribute('href')).toBe('/app/sites/cafe/settings?section=integrations');
});

it('says nothing when the banner is on or the embed always loads', async () => {
  expect((await render('consent', 'optional', { cookie_banner_enabled: true, iframe_allowed_hosts: [] })).container.querySelector('[data-embed-note]')).toBeNull();
  await act(async () => root!.unmount()); root = undefined; clearEmbedSettingsCache();
  const always = await render('consent', 'none', { cookie_banner_enabled: false, iframe_allowed_hosts: [] });
  expect(always.container.querySelector('[data-embed-note]')).toBeNull();
  expect(always.fetch).not.toHaveBeenCalled();
});

it('names an iframe host the published page drops, with a link to Advanced', async () => {
  const html = '<iframe src="https://www.openstreetmap.org/export/embed.html"></iframe>';
  const { container } = await render('html', html, { cookie_banner_enabled: true, iframe_allowed_hosts: [] });
  const note = container.querySelector('[data-embed-note="iframe-host-blocked"]')!;
  expect(note.querySelector('code')?.textContent).toBe('www.openstreetmap.org');
  expect(note.querySelector('a')?.getAttribute('href')).toBe('/app/sites/cafe/settings?section=advanced');
  await act(async () => root!.unmount()); root = undefined; clearEmbedSettingsCache();
  const allowed = await render('html', html, { cookie_banner_enabled: true, iframe_allowed_hosts: ['www.openstreetmap.org'] });
  expect(allowed.container.querySelector('[data-embed-note]')).toBeNull();
});
