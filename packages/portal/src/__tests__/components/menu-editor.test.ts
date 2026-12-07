// Server render of the portal menu editor and its save helpers. The tree
// operations themselves are covered in menu-tree.test.ts.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { Menu } from '@typeroll/shared';
import MenuEditor, { autoAddHelp, conflictKind, menuSaveBody, takenLocationNote, type MenuEditorPage } from '../../components/MenuEditor';
import { menuCounts, menuCountText, menuLocationLabel, menuUpdatedDate } from '../../components/menu-list-model';

const pages: MenuEditorPage[] = [
  { id: 'about', title: 'About us', path: '/about/', parent: null, status: 'published' },
  { id: 'team', title: 'Team', path: '/about/team/', parent: 'about', status: 'published' },
  { id: 'draft', title: 'Coming soon', path: '/soon/', parent: null, status: 'draft' },
];

const menu: Menu = {
  id: 'main', name: 'Main', locations: ['primary'], updated_at: '2026-11-01T10:00:00.000Z',
  items: [
    { id: 'item-1', type: 'page', page_id: 'about', children: [{ id: 'item-2', type: 'children', page_id: 'about' }] },
    { id: 'item-3', type: 'url', label: 'Shop', href: 'https://shop.example' },
    { id: 'item-4', type: 'page', page_id: 'draft' },
  ],
};

const render = (canEdit = true) => renderToString(createElement(MenuEditor, {
  siteId: 'site', menu, pages, takenLocations: { footer: 'Footer links' }, canEdit,
}));

describe('MenuEditor', () => {
  it('shows each item with the page title, its type and level controls', () => {
    const html = render();
    expect(html).toContain('About us');
    expect(html).toContain('Children of About us');
    expect(html).toContain('Shop');
    expect(html).toContain("Page&#x27;s children");
    expect(html).toContain('draft: hidden until published');
    // The first item cannot move up or out; the nested one cannot go deeper under nothing.
    expect(html).toMatch(/<button[^>]*aria-label="Move About us up"[^>]*disabled=""/);
    expect(html).toMatch(/<button[^>]*aria-label="Move About us out one level"[^>]*disabled=""/);
    expect(html).not.toMatch(/<button[^>]*aria-label="Move Shop under the item above"[^>]*disabled=""/);
  });

  it('marks a location another menu fills and explains how to show the menu', () => {
    const html = render();
    expect(html).toContain('Used by “Footer links”; choosing it moves it here');
    expect(html).toContain('location:primary');
    expect(html).toContain('Navigation links');
  });

  it('previews only what visitors get', () => {
    const html = render();
    const preview = html.slice(html.indexOf('menu-editor__preview'));
    expect(preview).toContain('Team');
    expect(preview).not.toContain('Coming soon');
  });

  it('keeps its stylesheet as raw text so hydration matches', () => {
    const css = [...render().matchAll(/<style>([\s\S]*?)<\/style>/g)].map((match) => match[1]).find((text) => text!.includes('.menu-editor__row'));
    expect(css).toContain('[aria-expanded="true"]');
    expect(css).not.toMatch(/&(?:gt|lt|quot|amp);/);
  });

  it('is read-only without write access', () => {
    const html = render(false);
    expect(html).not.toContain('Save menu');
    expect(html).not.toContain('Add items');
    expect(html).not.toContain('Delete this menu');
  });
});

describe('menu save helpers', () => {
  it('moves a chosen location another menu fills', () => {
    const draft = { name: 'Huvudmeny', locations: ['primary', 'footer'], auto_add_pages: false, items: [] };
    expect(menuSaveBody(draft, 'T1', { footer: 'Footer links' })).toMatchObject({ locations: ['primary', 'footer'], take_locations: true });
    expect(menuSaveBody(draft, 'T1', { mobile: 'Mobile menu' })).not.toHaveProperty('take_locations');
    expect(takenLocationNote('Footer links', true)).toBe(' Used by “Footer links”; will move to this menu when you save');
  });

  it('sends the whole menu with the updated_at it was read at', () => {
    expect(menuSaveBody({ name: ' Main ', locations: ['primary'], auto_add_pages: true, items: [] }, 'T1')).toEqual({
      name: 'Main', locations: ['primary'], auto_add_pages: true, items: [], expected_updated_at: 'T1',
    });
  });

  it('tells a stale save from a taken location', () => {
    expect(conflictKind('The menu was saved by someone else after you read it. Read it again and reapply your change.')).toBe('stale');
    expect(conflictKind('The location "primary" is already filled by the menu "Other" (other). Remove it from that menu first; a location shows one menu.')).toBe('location');
  });
});

describe('menu pages', () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const portal = path.resolve(here, '../..');

  it('links Menus from the site sidebar', () => {
    const layout = fs.readFileSync(path.join(portal, 'layouts/AppLayout.astro'), 'utf8');
    expect(layout).toContain('href={`/app/sites/${siteId}/menus`}');
  });

  it('creates menus through the form route and opens them in the editor', () => {
    const list = fs.readFileSync(path.join(portal, 'pages/app/sites/[siteId]/menus/index.astro'), 'utf8');
    expect(list).toContain('action={`/api/sites/${siteId}/menus/create`}');
    expect(list).toContain('href={`/app/sites/${siteId}/menus/${menu.id}`}');
    const editor = fs.readFileSync(path.join(portal, 'pages/app/sites/[siteId]/menus/[menuId].astro'), 'utf8');
    expect(editor).toContain('<MenuEditor client:load');
  });
});

describe('automatic pages and content type records', () => {
  it('explains what auto-add leaves out at the site\'s render version', () => {
    expect(autoAddHelp(31)).toMatch(/records of content types such as news posts\.$/);
    expect(autoAddHelp(30)).toMatch(/added too until the site uses render version 31/);
  });

  it('previews a news post in the menu only below render version 31', () => {
    const withPost: MenuEditorPage[] = [...pages, { id: 'post', title: 'Julbord', path: '/nyheter/julbord/', parent: null, status: 'published', content_type: 'nyhet' }];
    const auto = { ...menu, auto_add_pages: true };
    // The preview section only; the add panel still offers the post to link by hand.
    const preview = (renderVersion: number) => renderToString(createElement(MenuEditor, { siteId: 'site', menu: auto, pages: withPost, takenLocations: {}, canEdit: true, renderVersion }))
      .split('What visitors get once published')[1]!.split('Where it shows')[0]!;
    expect(preview(30)).toContain('Julbord');
    expect(preview(31)).not.toContain('Julbord');
  });
});

describe('menu counts, marks and wording (UX audit F047, I028)', () => {
  const site: MenuEditorPage[] = [
    { id: 'home', title: 'Home', path: '/', parent: null, status: 'published' },
    { id: 'about', title: 'About us', path: '/about/', parent: null, status: 'published' },
    { id: 'contact', title: 'Contact', path: '/contact/', parent: null, status: 'published' },
    { id: 'draft', title: 'Coming soon', path: '/soon/', parent: null, status: 'draft' },
  ];

  it('counts what visitors get: automatic pages in, unpublished pages out', () => {
    const auto: Menu = { id: 'primary', name: 'Main menu', locations: ['primary'], auto_add_pages: true, items: [{ id: 'i1', type: 'page', page_id: 'home' }] };
    const counts = menuCounts(auto, site, 31);
    expect(counts).toEqual({ items: 1, shown: 3, automatic: 2, hidden: 0 });
    expect(menuCountText(counts)).toEqual({ main: '3 entries on the site', detail: '1 item in the menu · 2 pages added automatically' });
    const withDraft: Menu = { ...auto, auto_add_pages: false, items: [{ id: 'i1', type: 'page', page_id: 'about' }, { id: 'i2', type: 'page', page_id: 'draft' }] };
    expect(menuCountText(menuCounts(withDraft, site, 31))).toEqual({ main: '1 entry on the site', detail: '2 items in the menu · 1 not shown until its page is published' });
    expect(menuCountText(menuCounts({ ...withDraft, items: [withDraft.items[0]!] }, site, 31))).toEqual({ main: '1 item', detail: null });
  });

  it('dates a change in the site\'s date format, language and time zone', () => {
    // 23:30 UTC on 6 December is already 7 December in Stockholm.
    expect(menuUpdatedDate('2026-12-06T23:30:00.000Z', { language: 'sv' })).toBe('7 dec. 2026');
    expect(menuUpdatedDate('2026-12-06T10:00:00.000Z', { language: 'en', date_format: 'iso' })).toBe('2026-12-06');
    expect(menuUpdatedDate('2026-12-06T10:00:00.000Z', { language: 'en-GB', date_format: 'long', time_zone: 'Europe/London' })).toBe('6 December 2026');
    expect(menuUpdatedDate(undefined, {})).toBe('—');
  });

  it('names locations in words', () => {
    expect(menuLocationLabel('primary')).toBe('Primary');
    expect(menuLocationLabel('sidebar')).toBe('sidebar');
  });

  it('marks pages already in the menu in the add list and notes automatic pages', () => {
    const auto: Menu = { id: 'primary', name: 'Main menu', locations: ['primary'], auto_add_pages: true, items: [{ id: 'i1', type: 'page', page_id: 'about' }] };
    const html = renderToString(createElement(MenuEditor, { siteId: 'site', menu: auto, pages: site, takenLocations: {}, canEdit: true, renderVersion: 31 }));
    const add = html.split('Add items')[1]!.split('Preview')[0]!;
    expect(add).toMatch(/aria-label="About us \/about\/, already in the menu"/);
    expect(add.match(/In the menu/g)).toHaveLength(1);
    expect(html).toContain('1 more page is added automatically (see Preview)');
    expect(html).toContain('Main menu fills the Primary location.');
    expect(html).toContain('(the Primary location)');
  });

  it('gives item actions 44px targets and sets Remove apart from the level controls', () => {
    const css = [...render().matchAll(/<style>([\s\S]*?)<\/style>/g)].map((match) => match[1]).find((text) => text!.includes('.menu-editor__row'))!;
    expect(css).toMatch(/\.menu-editor__actions button, \.menu-editor__handle \{[^}]*width: 44px; height: 44px;/);
    expect(css).toMatch(/\.menu-editor__actions \.menu-editor__remove \{ margin-left: 12px;/);
    expect(render()).toMatch(/<button type="button" class="menu-editor__remove" aria-label="Remove Shop"/);
  });
});
