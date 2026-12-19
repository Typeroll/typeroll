import { expect, test } from '@playwright/test';
import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { DEFAULT_MAIN } from './helpers/store';
import { localFixtureDocuments, writeFixtureTree } from './seed-store.mjs';

// Render version 37: core/embed keeps its height while loading and shows its
// fallback content when the iframe does not load, has no allowed address, or a
// script widget draws nothing. Built as a static publication and served from a
// routed origin, with the third-party frames answered (or not) by the test.
const settingsFile = `${DEFAULT_MAIN}/settings/default`;
const pageFile = `${DEFAULT_MAIN}/pages/embed-fallback`;
const template = fileURLToPath(new URL('../../../site-template/', import.meta.url));
const STATIC = 'https://embed-fallback.test';
const run = promisify(execFile);
const fallback = (name: string) => `<p>Open the <a href="https://vendor.example/${name}">${name} widget</a>.</p>`;
const embed = (id: string, data: Record<string, unknown>) => ({ id, type: 'core/embed', data: { fallback: fallback(id), ...data } });

test('an embed shows its fallback when it does not load, and keeps its height', async ({ page }) => {
  test.setTimeout(180_000);
  const out = mkdtempSync(path.join(os.tmpdir(), 'tr-embed-fallback-'));
  const fixtures = mkdtempSync(path.join(os.tmpdir(), 'tr-embed-fallback-fixtures-'));
  const base = new Map(localFixtureDocuments());
  const settings = base.get(settingsFile) as Record<string, unknown>;
  const documents: Array<[string, Record<string, unknown>]> = [
    [settingsFile, { ...settings, render_version: 37, custom_css: '', iframe_allowed_hosts: ['frames.example.org'] }],
    [pageFile, { id: 'embed-fallback', title: 'Embeds', slug: 'embed-fallback', path: '/embed-fallback/', status: 'published', content_mode: 'blocks', blocks: [
      embed('loads', { html: '<iframe src="https://frames.example.org/loads" title="Loads" width="300" height="200"></iframe>' }),
      embed('hangs', { html: '<iframe src="https://frames.example.org/hangs" title="Hangs" width="300" height="200"></iframe>' }),
      embed('late', { html: '<iframe src="https://frames.example.org/late" title="Late" width="300" height="200"></iframe>' }),
      embed('blocked', { html: '<iframe src="https://not-allowed.example.org/x" title="Blocked" width="300" height="200"></iframe>' }),
      embed('resized', { html: '<iframe src="https://frames.example.org/resized" title="Resized" width="300" height="900"></iframe>', fallback: '' }),
      embed('resized-reserved', { html: '<iframe src="https://frames.example.org/resized" title="Resized reserved" width="300" height="900"></iframe>', reserved_height: '300px', fallback: '' }),
      embed('resized-fallback', { html: '<iframe src="https://frames.example.org/resized" title="Resized with fallback" width="300" height="900"></iframe>' }),
      embed('waiting', { html: '<iframe src="https://frames.example.org/waiting" title="Waiting" width="300" height="500"></iframe>', consent: 'optional', fallback: '' }),
      embed('script', { html: '<div class="widget"></div>', reserved_height: '240px' }),
      { id: 'plain', type: 'core/embed', data: { html: '<iframe src="https://frames.example.org/loads" title="Plain" width="300" height="180"></iframe>' } },
    ] }],
  ];
  try {
    writeFixtureTree(fixtures, new Map([...base, ...documents]));
    await run(process.execPath, [path.join(template, '../../node_modules/astro/bin/astro.mjs'), 'build', '--outDir', out], {
      cwd: template, timeout: 120_000, maxBuffer: 64 * 1024 * 1024, env: { ...process.env, TYPEROLL_FIXTURES_DIR: fixtures,
        TYPEROLL_ORG_ID: 'default', TYPEROLL_SITE_ID: 'default', TYPEROLL_VERSION_ID: 'main', TYPEROLL_SITE_URL: STATIC },
    });
    const html = readFileSync(path.join(out, 'embed-fallback/index.html'), 'utf8');
    expect(html).toContain('core/embed fallback');
    await page.route(`${STATIC}/**`, async route => {
      const pathname = new URL(route.request().url()).pathname;
      const file = path.resolve(out, `.${pathname.endsWith('/') ? `${pathname}index.html` : pathname}`);
      if (!file.startsWith(`${out}${path.sep}`)) return route.abort();
      try { await route.fulfill({ body: readFileSync(file), contentType: file.endsWith('.css') ? 'text/css' : file.endsWith('.js') ? 'text/javascript' : 'text/html' }); }
      catch { await route.fulfill({ status: 404, body: '' }); }
    });
    let releaseLate = () => {};
    const late = new Promise<void>(resolve => { releaseLate = resolve; });
    await page.route('https://frames.example.org/**', async route => {
      const name = new URL(route.request().url()).pathname.slice(1);
      if (name === 'hangs') return; // never answered
      if (name === 'late') await late;
      await route.fulfill({ contentType: 'text/html', body: `<!doctype html><p>${name} frame</p>` });
    });
    await page.route('https://vendor.example/**', route => route.fulfill({ body: '' }));
    await page.setViewportSize({ width: 390, height: 2400 });
    // The page's load event waits for the frame that never answers.
    await page.goto(`${STATIC}/embed-fallback/`, { waitUntil: 'domcontentloaded' });
    const block = (id: string) => page.locator(`[data-source-block-id="${id}"]`);
    const shown = (id: string) => block(id).locator('[data-tr-embed-fallback]');
    // Whole pixels: Firefox lays a 500px block out as 499.9998.
    const height = async (id: string) => Math.round((await block(id).boundingBox())!.height);

    // An iframe the published page drops (host not allowed) shows its fallback at once.
    await expect(shown('blocked')).toBeVisible({ timeout: 2_000 });
    await expect(block('blocked').locator('iframe')).toBeHidden();
    // The reserved height holds the space of a script widget that draws nothing.
    expect(await height('script')).toBeGreaterThanOrEqual(240);
    expect(await height('plain')).toBeGreaterThanOrEqual(180);
    // An iframe waiting for consent is not on the page yet; its height is kept.
    await expect(block('waiting').locator('iframe')).toHaveCount(0);
    expect(await height('waiting')).toBeGreaterThanOrEqual(500);
    // A vendor script that makes a loaded iframe lower leaves no empty space, except an authored height.
    for (const id of ['resized', 'resized-reserved', 'resized-fallback']) {
      await expect(page.frameLocator(`[data-source-block-id="${id}"] iframe`).getByText('resized frame')).toBeVisible();
      await block(id).locator('iframe').evaluate((frame: HTMLIFrameElement) => { frame.style.height = '200px'; });
    }
    for (const id of ['resized', 'resized-fallback']) expect(await height(id), id).toBeLessThan(260);
    const reserved = await height('resized-reserved');
    expect(reserved).toBeGreaterThanOrEqual(300);
    expect(reserved).toBeLessThan(360);
    await expect(block('plain')).not.toHaveAttribute('data-tr-embed-state', /.*/);
    // After a few seconds without a load the fallback replaces the iframe; a loaded one stays.
    await expect(shown('hangs')).toBeVisible({ timeout: 10_000 });
    await expect(block('hangs')).toHaveAttribute('data-tr-embed-state', 'fallback');
    await expect(block('hangs').locator('iframe')).toBeHidden();
    expect(await height('hangs')).toBeGreaterThanOrEqual(200);
    await expect(shown('script')).toBeVisible();
    await expect(shown('late')).toBeVisible();
    await expect(shown('loads')).toBeHidden();
    await expect(block('loads').locator('iframe')).toBeVisible();
    await expect(page.frameLocator('[data-source-block-id="loads"] iframe').getByText('loads frame')).toBeVisible();
    // An iframe that loads after all comes back and hides the fallback.
    releaseLate();
    await expect(shown('late')).toBeHidden({ timeout: 10_000 });
    await expect(block('late')).toHaveAttribute('data-tr-embed-state', 'loaded');
    await expect(page.frameLocator('[data-source-block-id="late"] iframe').getByText('late frame')).toBeVisible();
    await expect(shown('hangs').getByRole('link', { name: 'hangs widget' })).toHaveAttribute('href', 'https://vendor.example/hangs');
  } finally {
    rmSync(out, { recursive: true, force: true }); rmSync(fixtures, { recursive: true, force: true });
  }
});
