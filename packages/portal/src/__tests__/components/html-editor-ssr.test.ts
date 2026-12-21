import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import HtmlPageEditor from '../../components/HtmlPageEditor';
import { modeSwitchConfirmation } from '../../components/ContentModeSwitcher';
import type { Page } from '@typeroll/shared';

it('preserves valid CSS selectors in server-rendered HTML editor styles', () => {
  const html = renderToString(createElement(HtmlPageEditor, {
    siteId: 'site', page: { id: 'page', title: 'Test', slug: 'test', status: 'published', content_mode: 'html', html_content: '' } as Page,
    previewUrl: '/api/sites/site/preview/page', lastDeployedAt: null,
  }));
  const styles = [...html.matchAll(/<style>([\s\S]*?)<\/style>/g)].map(match => match[1]);
  const editor = styles.find(css => css.includes('.editor__actions'));
  // Style is a raw-text HTML element: entities stay literal and break both CSS and hydration.
  expect(editor).toContain('.editor__actions > span');
  expect(editor).not.toMatch(/&(?:gt|lt|quot|amp);|&#(?:x27|39);/);
});

it('uses the block editor\'s dark panels and keeps every tab on one row (UX audit F031, P008)', () => {
  const html = renderToString(createElement(HtmlPageEditor, {
    siteId: 'site', page: { id: 'page', title: 'Test', slug: 'test', status: 'published', content_mode: 'html', html_content: '' } as Page,
    previewUrl: '/api/sites/site/preview/page', lastDeployedAt: null,
  }));
  expect(html).toContain('class="editor editor--html"');
  const css = [...html.matchAll(/<style>([\s\S]*?)<\/style>/g)].map(match => match[1]).find(text => text!.includes('.editor__tabs'))!;
  expect(css).toMatch(/\.editor--html \{[^}]*color-scheme: dark;[^}]*--color-surface: #0f0f12;/);
  expect(css).toMatch(/\.editor__tabs button \{[^}]*white-space: nowrap;/);
  expect(css).not.toMatch(/\.editor__tabs \{ display: grid; grid-template-columns: repeat\(3/);
});

describe('content mode switch question (UX audit F031, I010)', () => {
  it('switches only to blocks: says the HTML stops showing, where the copy is and that there is no way back', () => {
    const text = modeSwitchConfirmation({ hasHtml: true });
    expect(text.title).toBe('Stop showing this page’s HTML and switch to blocks?');
    expect(text.body.join(' ')).toContain('Typeroll does not turn HTML into blocks.');
    expect(text.body.join(' ')).toContain('it stays in the page’s History');
    expect(text.body.join(' ')).toContain('Pages cannot be switched back to HTML mode.');
    expect(text.body.join(' ')).toContain('The live website keeps showing the HTML until the next publication.');
    expect(text.live).toBe(true);
  });

  it('says nothing is removed from a page without HTML', () => {
    expect(modeSwitchConfirmation({ hasHtml: false }).body[0]).toBe('The page has no HTML, so nothing is removed. From now on you build the page with blocks.');
  });

  it('saves unsaved edits first, or says the copy leaves them out', () => {
    const text = modeSwitchConfirmation({ hasHtml: true, hasUnsaved: true, savesFirst: true });
    expect(text.body).toContain('Your unsaved edits are saved first, so the copy in History includes them.');
    expect(text.confirmLabel).toBe('Switch to blocks');
    expect(modeSwitchConfirmation({ hasHtml: true, hasUnsaved: true }).body).toContain('Edits that are not saved are not in that copy: save them first to keep them.');
  });

  it('offers no switch to HTML mode', () => {
    const source = readFileSync(new URL('../../components/ContentModeSwitcher.tsx', import.meta.url), 'utf8');
    expect(source).not.toContain("to: 'html'");
    expect(source).not.toContain('Switch to HTML mode');
    const blockEditor = readFileSync(new URL('../../components/BlockPageEditor.tsx', import.meta.url), 'utf8');
    expect(blockEditor).not.toContain('<ContentModeSwitcher');
  });

  it('asks in the page, never with the browser\'s confirm()', () => {
    const source = readFileSync(new URL('../../components/ContentModeSwitcher.tsx', import.meta.url), 'utf8');
    expect(source).toContain('confirmInPage(');
    expect(source).not.toMatch(/(?<![\w.])confirm\(/);
  });
});

it('labels the Slug, Page order and SEO fields', () => {
  const source = readFileSync(new URL('../../components/HtmlPageEditor.tsx', import.meta.url), 'utf8');
  for (const id of ['html-page-slug', 'html-page-order', 'html-page-kind', 'html-page-seo-title', 'html-page-meta-description', 'html-page-canonical', 'html-page-json-ld'])
    expect(source).toContain(`htmlFor="${id}"`);
  expect(source).not.toMatch(/<label>(?:Slug|Page order|SEO title|Meta description)/);
});
