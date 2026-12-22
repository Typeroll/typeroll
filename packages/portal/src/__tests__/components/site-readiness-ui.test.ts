// @vitest-environment happy-dom
// Launch readiness on the Overview speaks to an editor: plain actions, each with the screen that fixes it.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import SiteReadiness, { deliveryText } from '../../components/SiteReadiness';
import { readinessAction, withoutSettingKeys } from '../../components/readiness-actions';
import { buildSiteReadiness, READINESS_ITEM_IDS } from '../../lib/site-readiness';
import { defaultSiteSettings } from '@typeroll/shared';

const KEYS = /\b(default_og_image|og_image|seo_description|organization\.(name|logo|same_as)|cookie_consent|sitewide_noindex|ai_crawler_policy|tr-imagegen|lint_design_tokens)\b/;

/** A new site with nothing filled in, so almost every item is open. */
function emptyReport(sitewide_noindex = false) {
  return buildSiteReadiness({
    siteId: 'site', now: new Date('2026-12-01T12:00:00Z'), settings: { ...defaultSiteSettings, site_name: '', logo: undefined, favicon: undefined, sitewide_noindex, cookie_consent: undefined },
    pages: [{ id: 'about', title: 'About', slug: 'about', path: '/about/', status: 'published', content_mode: 'blocks', blocks: [], seo_description: 'x'.repeat(200) },
      { id: 'team', title: 'Team', slug: 'team', path: '/team/', status: 'published', content_mode: 'blocks', blocks: [], seo_description: 'x'.repeat(200) }] as never,
    partials: [], templates: [], contentTypes: [], blockTypes: [], media: [], apps: null, links: { links: [] }, zone: { status: 'none' } as never,
  });
}

it('never shows a settings key or an agent tool name in an action', () => {
  const report = emptyReport();
  for (const item of [...report.items, ...emptyReport(true).items].filter(entry => entry.status !== 'ok')) {
    const action = readinessAction(item, 'site');
    expect(action.text, item.id).not.toMatch(KEYS);
    expect(withoutSettingKeys(item.message), item.id).not.toMatch(KEYS);
  }
  expect(report.items.filter(entry => entry.status !== 'ok').length).toBeGreaterThan(8);
});

it('links each settings item to the field that fixes it', () => {
  const item = (id: string, extra = {}) => ({ id, status: 'suggestion' as const, message: '', fix: '', ...extra });
  expect(readinessAction(item('share_image'), 's')).toMatchObject({ href: '/app/sites/s/settings?section=seo#setting-default_og_image', hrefLabel: 'Open SEO settings' });
  expect(readinessAction(item('same_as'), 's').text).not.toMatch(/GitHub|Wikipedia/);
  expect(readinessAction(item('same_as'), 's').href).toBe('/app/sites/s/settings?section=seo#setting-organization-same_as');
  expect(readinessAction(item('favicon'), 's').href).toBe('/app/sites/s/settings?section=general#setting-favicon');
  expect(readinessAction(item('privacy_page'), 's').href).toBe('/app/sites/s/settings?section=integrations#setting-cookie_consent-privacy_policy_url');
  expect(readinessAction(item('home_description', { code: 'home_page_missing' }), 's')).toMatchObject({ href: '/app/sites/s/pages' });
  for (const id of READINESS_ITEM_IDS) expect(readinessAction(item(id), 's').text, id).toBeTypeOf('string');
});

let root: Root, container: HTMLDivElement;
beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement('div'); document.body.append(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.unstubAllGlobals(); });

it('says a missing home page blocks publishing and offers a Fix link per item', async () => {
  const report = emptyReport();
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(report), { status: 200 })));
  await act(async () => root.render(createElement(SiteReadiness, { siteId: 'site' })));
  await act(async () => { container.querySelector('button')!.click(); });
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
  expect(container.textContent).toContain('The missing home page stops publishing; nothing else here does.');
  const home = container.querySelector('[data-readiness-item="home_description"]')!;
  expect(home.textContent).toContain('Blocks publishing');
  expect(home.querySelector('a.btn')!.getAttribute('href')).toBe('/app/sites/site/pages');
  const share = container.querySelector('[data-readiness-item="share_image"]')!;
  expect(share.querySelector('a.btn')!.getAttribute('href')).toBe('/app/sites/site/settings?section=seo#setting-default_og_image');
  expect(container.textContent).not.toMatch(KEYS);
  // Few places are listed open, so the pages are named without another tap.
  expect(container.querySelector<HTMLDetailsElement>('[data-readiness-item="long_descriptions"] details')!.open).toBe(true);
});

it('server-renders CSS that hydrates unchanged, so the Overview island is not thrown away', async () => {
  // React escapes a style's text on the server; a browser reads it raw, so "&gt;" there mismatches ">" on the client.
  const { renderToString } = await import('react-dom/server');
  const html = renderToString(createElement(SiteReadiness, { siteId: 'site' }));
  const css = [...html.matchAll(/<style>([\s\S]*?)<\/style>/g)].map(match => match[1]).join('');
  expect(css.length).toBeGreaterThan(0);
  expect(css).not.toMatch(/&(gt|lt|amp|quot|#x27);/);
});

it('says whether the published site is ready to deliver, and what it cannot measure, without agent paths', () => {
  for (const status of ['passed', 'failed', 'not_measured'] as const) {
    const { heading, text } = deliveryText({ status, address: null });
    expect(heading).not.toBe('Ready');
    expect(text).toContain('Loading time on a phone, picture sizes and Safari are not measured here.');
    expect(text).not.toMatch(/\.cjs|LCP|WebKit/);
  }
  expect(deliveryText({ status: 'failed', address: null })).toMatchObject({ heading: 'Not ready to deliver', text: expect.stringContaining('You can still publish.') });
});
