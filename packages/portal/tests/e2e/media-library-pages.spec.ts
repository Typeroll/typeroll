import { test, expect } from '@playwright/test';
import { gotoReady } from './helpers/ready';
import { DEFAULT_SITE, e2eStore } from './helpers/store';

// A library with more files than one page: the rest loads while scrolling, and search covers files that are not loaded.
const FILES = 130;
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=', 'base64');

for (const width of [390, 1280]) test(`a large library loads as you scroll and is searched whole at ${width}px`, async ({ page }, info) => {
  await page.setViewportSize({ width, height: 844 });
  const base = new URL(info.project.use.baseURL ?? 'http://127.0.0.1:4322').origin;
  const ids = Array.from({ length: FILES }, (_, i) => `paged-fixture-${String(i).padStart(3, '0')}`);
  // Newest first, and newer than every other fixture file.
  const media = ids.map((id, i) => [`${DEFAULT_SITE}/media/${id}`, { filename: `${id}.jpg`, mime_type: 'image/jpeg', cdn_url: `${base}/api/sites/default/media/${id}/content`,
    created_at: new Date(Date.UTC(2031, 0, 1) - i * 60_000).toISOString(), storage: { state: 'ready', provider: 'organization_r2' } }] as [string, Record<string, unknown>]);
  await page.route('**/api/sites/default/media/*/content*', route => route.fulfill({ contentType: 'image/png', body: PNG }));
  await page.route('**/api/sites/default/media/upload-status', route => route.fulfill({ json: { enabled: true } }));
  await page.route('**/api/sites/default/media/preparation', route => route.fulfill({ json: { state: 'complete', completed: 0, total: 0 } }));
  await e2eStore.setMany(media);
  try {
    await gotoReady(page, '/app/sites/default/media');
    const items = page.locator('.media__item');
    const total = Number((await page.locator('[data-media-count]').textContent())!.match(/\d+/)![0]);
    expect(total).toBeGreaterThanOrEqual(FILES);
    expect(await items.count()).toBe(60);
    if (process.env.TYPEROLL_E2E_SCREENSHOTS) await page.screenshot({ path: `${process.env.TYPEROLL_E2E_SCREENSHOTS}/library-${width}.png` });

    await expect(async () => {
      await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
      expect(await items.count()).toBe(total);
    }).toPass();
    await expect(page.getByRole('button', { name: 'Show more files' })).toHaveCount(0);
    expect(new Set(await items.locator('[title^="paged-fixture"]').allTextContents()).size).toBe(FILES);

    // Opened again with only its first page, the library still finds its oldest file.
    await gotoReady(page, '/app/sites/default/media');
    await page.getByRole('searchbox', { name: 'Search the media library' }).fill(ids.at(-1)!);
    await expect(items).toHaveCount(1);
    await expect(items).toContainText(`${ids.at(-1)}.jpg`);
    await expect(page.locator('.media__more')).toHaveText('');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  } finally {
    await e2eStore.delete(...media.map(([path]) => path));
  }
});
