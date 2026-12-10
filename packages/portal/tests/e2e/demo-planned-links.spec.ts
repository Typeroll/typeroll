/**
 * Planned links on a demo site (Site.kind "demo"): a link to a page the site
 * does not have yet keeps its look and hover, but a click, Enter or Space
 * opens an accessible "not built yet" dialog in the page language instead of
 * navigating to a missing page. Checked in the real frozen publication build
 * and in a preview link, in Chromium and WebKit (CROSS_ENGINE_TESTS).
 */
import { test, expect, type Page, type Locator, type FrameLocator } from '@playwright/test';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { CORE_BLOCK_TYPES } from '@typeroll/shared';
import { createStaticPublicationProject, projectStaticPublication, sealPublicationProject } from '../../../../scripts/lib/static-publication.mjs';
import { DEFAULT_MAIN, DEFAULT_SITE, e2eStore } from './helpers/store';

const STATIC = 'https://gif-demo.test';
// Asynchronous, so the browser connection stays responsive during the build.
const run = promisify(execFile);

const blocks = [
  { id: 'nav', type: 'core/navigation', data: { links: [{ label: 'Om oss', href: '/om-oss/' }, { label: 'Nyheter', href: '/nyheter/' }, { label: 'Matcher', href: '/matcher/' }] } },
  { id: 'cta', type: 'core/button', data: { label: 'Bli medlem', href: '/bli-medlem/' } },
  { id: 'card', type: 'core/post_card', data: { title: 'Senaste matchen', href: '/matcher/senaste/' } },
  { id: 'prose', type: 'core/prose', data: { html: '<p>Läs <a href="/om-oss/">om föreningen</a> och <a href="/historia/">vår historia</a>.</p>' } },
];

async function expectDialogFlow(page: Page, scope: Page | FrameLocator, link: Locator, builtLink: Locator, startUrl: string) {
  const dialog = scope.getByRole('dialog', { name: 'Den här sidan är inte byggd än' });
  await expect(link).toHaveAttribute('aria-haspopup', 'dialog');
  // The same cursor as a link to a built page (WebKit reports the link cursor as "auto").
  const cursor = (target: Locator) => target.evaluate(el => getComputedStyle(el).cursor);
  expect(await cursor(link)).toBe(await cursor(builtLink));

  // Click: no navigation, a modal dialog with the wording and focus on Close.
  await link.click();
  await expect(dialog).toBeVisible();
  await expect(dialog).toHaveAttribute('aria-modal', 'true');
  await expect(dialog).toContainText('Den ingår i planen för webbplatsen och kommer senare.');
  const close = dialog.getByRole('button', { name: 'Stäng' });
  await expect(close).toBeFocused();
  expect(page.url()).toBe(startUrl);
  // Escape closes it and gives focus back to the link.
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(link).toBeFocused();

  // Enter on the focused link opens it; Close closes it.
  await page.keyboard.press('Enter');
  await expect(dialog).toBeVisible();
  // The page behind is inert: Tab does not leave the dialog for a page link.
  await page.keyboard.press('Tab');
  expect(await scope.locator('body').evaluate(() => {
    const active = document.activeElement;
    return !active || active === document.body || Boolean(active.closest('[data-tr-planned-dialog]'));
  })).toBe(true);
  await close.click();
  await expect(dialog).toBeHidden();
  await expect(link).toBeFocused();

  // Space works too, like on a button.
  await page.keyboard.press(' ');
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  expect(page.url()).toBe(startUrl);
}

test('a published demo opens a "not built yet" dialog for planned links and navigates the others', async ({ page }) => {
  test.setTimeout(180_000);
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'tr-demo-planned-e2e-'));
  const dir = path.join(temp, 'project');
  try {
    const input = {
      site: { name: 'GIF Sundsvall', kind: 'demo' }, settings: { site_name: 'GIF Sundsvall', language: 'sv', fonts: { delivery: 'google' } },
      pages: [
        { id: 'home', title: 'Hem', slug: '', status: 'published', content_mode: 'blocks', blocks },
        { id: 'om-oss', title: 'Om oss', slug: 'om-oss', status: 'published', content_mode: 'html', html_content: '<h1>Om oss</h1>' },
      ], contentTypes: [], forms: [], extensions: [], partials: [], blockTypes: [], pageTemplates: [], media: [], redirects: [],
    };
    const frozen = projectStaticPublication(input, { siteUrl: STATIC, coreCommit: 'a'.repeat(40), publishedAt: '2026-12-10T00:00:00Z', noindex: true, coreBlockTypes: CORE_BLOCK_TYPES });
    await createStaticPublicationProject(frozen, dir);
    await fs.symlink(path.resolve('../../node_modules'), path.join(dir, 'node_modules'), 'dir');
    await fs.writeFile(path.join(dir, 'package-lock.json'), '{"lockfileVersion":3}');
    await sealPublicationProject(dir);
    await run(process.execPath, ['scripts/build.mjs'], { cwd: dir, env: {}, timeout: 120_000, maxBuffer: 64 * 1024 * 1024 });
    const report = JSON.parse(await fs.readFile(path.join(dir, '.publication-work/seo-report.json'), 'utf8'));
    expect(report.passed).toBe(true);
    expect(report.warnings.filter((issue: { code: string }) => issue.code === 'internal_target_planned').map((issue: { message: string }) => issue.message.split(' is linked')[0].replace('Planned page on a demo site: ', '')).sort())
      .toEqual(['/bli-medlem/', '/historia/', '/matcher/', '/matcher/senaste/', '/nyheter/']);
    const out = path.join(dir, 'dist');
    await page.route(`${STATIC}/**`, async route => {
      const pathname = new URL(route.request().url()).pathname;
      const file = path.resolve(out, `.${pathname.endsWith('/') ? `${pathname}index.html` : pathname}`);
      if (!file.startsWith(`${out}${path.sep}`)) return route.abort();
      try { await route.fulfill({ body: readFileSync(file), contentType: file.endsWith('.css') ? 'text/css' : file.endsWith('.js') ? 'text/javascript' : 'text/html' }); }
      catch { await route.fulfill({ status: 404, contentType: 'text/html', body: '<h1>Missing</h1>' }); }
    });
    await page.goto(`${STATIC}/`);
    const nav = page.getByRole('navigation', { name: 'Main navigation' });
    const planned = nav.getByRole('link', { name: 'Nyheter' });
    const built = nav.getByRole('link', { name: 'Om oss' });
    // Same look as an ordinary link of the same menu, hover included.
    const style = (link: Locator) => link.evaluate(el => { const s = getComputedStyle(el); return [s.color, s.textDecorationLine, s.fontWeight, s.cursor].join('|'); });
    expect(await style(planned)).toBe(await style(built));
    await planned.hover(); const plannedHover = await style(planned);
    await built.hover(); expect(plannedHover).toBe(await style(built));

    await expectDialogFlow(page, page, planned, built, `${STATIC}/`);
    // Buttons, post cards and prose links share the same behaviour.
    for (const name of ['Bli medlem', 'Senaste matchen', 'vår historia']) {
      await page.getByRole('link', { name }).click();
      await expect(page.getByRole('dialog')).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog')).toBeHidden();
    }
    expect(page.url()).toBe(`${STATIC}/`);
    // A link to a built page still navigates.
    await built.click();
    await page.waitForURL(`${STATIC}/om-oss/`);
    await expect(page.getByRole('heading', { name: 'Om oss' })).toBeVisible();
    await expect(page.locator('script[data-tr-planned-links]')).toHaveCount(0);
  } finally {
    await fs.rm(temp, { recursive: true, force: true });
  }
});

test('a preview link of a demo shows the same planned links', async ({ page, baseURL }) => {
  const id = `e2edemoplanned${Date.now()}`;
  const pageDoc = `${DEFAULT_MAIN}/pages/${id}`;
  const site = await e2eStore.read(DEFAULT_SITE);
  try {
    await e2eStore.setMany([
      [DEFAULT_SITE, { ...site, kind: 'demo' }],
      [pageDoc, {
        title: 'Planerat', slug: id, path: `/${id}`, content_mode: 'blocks', status: 'published', language: 'sv',
        content_type: 'page', fields: {}, date_updated: new Date().toISOString(),
        blocks: [{ id: 'links', type: 'core/prose', data: { html: `<p><a href="/${id}-kommer-senare/">Kommer senare</a> <a href="/${id}/">Den här sidan</a></p>` } }],
      }],
    ]);
    const link = await page.request.post('/api/sites/default/preview-link', { headers: { Origin: new URL(baseURL!).origin }, data: { path: id } });
    expect(link.status(), await link.text()).toBe(200);
    const { url } = await link.json() as { url: string };
    await page.goto(`${url}${url.includes('?') ? '&' : '?'}consent=necessary`);
    const frame = page.frameLocator('#preview');
    const planned = frame.getByRole('link', { name: 'Kommer senare' });
    await expect(planned).toBeVisible();
    const shellUrl = page.url();
    await expectDialogFlow(page, frame, planned, frame.getByRole('link', { name: 'Den här sidan' }), shellUrl);
    // The preview's navigation bridge still moves the shell for built pages.
    await frame.getByRole('link', { name: 'Den här sidan' }).click();
    await page.waitForURL(current => current.pathname === `/preview/default/${id}/` && current.searchParams.has('t'));
  } finally {
    await e2eStore.set(DEFAULT_SITE, site);
    await e2eStore.deleteTree(pageDoc);
  }
});
