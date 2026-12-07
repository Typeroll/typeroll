// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import { act, createElement, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { Media } from '@typeroll/shared';
import SharingImageField, { SHARING_IMAGE_HELP } from '../../components/SharingImageField';

let root: Root | undefined;
const library = { id: 'card', filename: 'card.jpg', title: 'Card', cdn_url: 'https://cms.example.com/api/sites/site/media/card/content',
  created_at: '2026-01-01T00:00:00Z', mime_type: 'image/jpeg', width: 1200, height: 630, storage: { state: 'ready' } } as unknown as Media;
const external = 'https://images.example.org/share.png';

afterEach(async () => { if (root) await act(async () => root!.unmount()); root = undefined; document.body.innerHTML = ''; vi.unstubAllGlobals(); });
const flush = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
const button = (container: Element, name: string) => [...container.querySelectorAll('button')].find(item => item.textContent?.trim() === name) as HTMLButtonElement | undefined;

/** The field in a page form that keeps its value, reporting every change. */
async function render(initial: string | undefined, theme: 'light' | 'dark' = 'dark') {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const changes: string[] = [];
  function Form() {
    const [value, setValue] = useState(initial);
    return createElement(SharingImageField, { id: 'og', siteId: 'site', theme, value, onChange: (next: string) => { changes.push(next); setValue(next); } });
  }
  const container = document.createElement('div'); document.body.append(container); root = createRoot(container);
  await act(async () => root!.render(createElement(Form)));
  return { container, changes };
}

it('labels the field in plain words and explains where the image is shown', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ media: [], next_cursor: null })));
  const { container } = await render(undefined);
  const label = container.querySelector('label[for="og"]');
  expect(label?.textContent).toBe('Sharing image');
  expect(container.textContent).toContain(SHARING_IMAGE_HELP);
  expect(SHARING_IMAGE_HELP).toContain('shared on social media and in link previews');
  expect(SHARING_IMAGE_HELP).toContain('default share image');
  const group = container.querySelector('[role="group"]')!;
  expect(document.getElementById(group.getAttribute('aria-describedby')!)?.textContent).toBe(SHARING_IMAGE_HELP);
  // The label points at the library button; nothing is chosen yet.
  expect(document.getElementById('og')?.textContent).toBe('Choose image');
  expect(button(container, 'Remove')).toBeUndefined();
  expect(container.querySelector('img')).toBeNull();
});

it('stores the chosen library image address, as image fields do, and removes it', async () => {
  const fetcher = vi.fn(async (_url: string) => Response.json({ media: [library], next_cursor: null }));
  vi.stubGlobal('fetch', fetcher);
  const { container, changes } = await render('');
  await act(async () => document.getElementById('og')!.click()); await flush();
  expect(String(fetcher.mock.calls[0]![0])).toBe('/api/sites/site/media/search?type=image');
  await act(async () => document.querySelector<HTMLButtonElement>('.tr-mp__tile')!.click());
  await act(async () => button([...document.querySelectorAll('dialog')].at(-1)!, 'Choose')!.click()); await flush();
  expect(changes).toEqual([library.cdn_url]);
  expect(document.getElementById('og')?.textContent).toBe('Change image');
  expect(container.querySelector<HTMLImageElement>('.media-picker__chosen')?.getAttribute('src')).toBeTruthy();
  await act(async () => button(container, 'Remove')!.click());
  expect(changes).toEqual([library.cdn_url, '']);
  expect(container.querySelector('.media-picker__chosen')).toBeNull();
});

it('keeps an external address working: shown, editable as an address and removable', async () => {
  const fetcher = vi.fn(async () => Response.json({ media: [], next_cursor: null }));
  vi.stubGlobal('fetch', fetcher);
  const { container, changes } = await render(external, 'light');
  // An external address is not a library file, so nothing is looked up.
  expect(fetcher).not.toHaveBeenCalled();
  expect(container.querySelector<HTMLImageElement>('.media-picker__chosen')?.getAttribute('src')).toBe(external);
  // Outside the portal's `.field` rule, which would stretch the hidden upload input.
  expect(container.querySelector('.field')).toBeNull();
  const details = container.querySelector('details')!;
  expect(details.querySelector('summary')?.textContent).toBe('Use a URL instead');
  const address = details.querySelector<HTMLInputElement>('input')!;
  expect(address.getAttribute('aria-label')).toBe('Sharing image address');
  expect(address.value).toBe(external);
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(address, 'https://images.example.org/other.jpg');
    address.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(changes).toEqual(['https://images.example.org/other.jpg']);
  expect(container.querySelector<HTMLImageElement>('.media-picker__chosen')?.getAttribute('src')).toBe('https://images.example.org/other.jpg');
  await act(async () => button(container, 'Remove')!.click());
  expect(changes.at(-1)).toBe('');
});
