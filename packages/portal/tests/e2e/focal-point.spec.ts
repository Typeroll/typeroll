import { test, expect } from '@playwright/test';
import { gotoReady } from './helpers/ready';
import { DEFAULT_MAIN, DEFAULT_SITE, e2eStore } from './helpers/store';

// An Image block on an ordinary page: its shape and fit stand under the
// picture, and the focal point is marked on the picture itself. It follows the
// picture everywhere until the block gets a point of its own.
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="800"><rect width="1200" height="800" fill="#2563eb"/><circle cx="240" cy="200" r="130" fill="#facc15"/><rect x="900" y="560" width="200" height="160" fill="#ef4444"/></svg>';

for (const width of [390, 1280]) {
  test(`a picture's focal point is set beside the picture at ${width}px`, async ({ page }, info) => {
    const id = `focal-${width}`, media = `${DEFAULT_SITE}/media/${id}`, doc = `${DEFAULT_MAIN}/pages/${id}`;
    const src = `/api/sites/default/media/${id}/content`;
    await e2eStore.set(media, { id, filename: 'team.svg', cdn_url: src, mime_type: 'image/svg+xml', width: 1200, height: 800, created_at: '2026-01-01T00:00:00Z' });
    await e2eStore.set(doc, { id, title: 'Our team', slug: id, status: 'draft', content_mode: 'blocks',
      blocks: [{ id: 'shot', type: 'core/image', data: { src, alt: 'The team', aspect_ratio: 'auto', fit: 'contain', focal_x: 50, focal_y: 50 } }] });
    await page.route(`**/media/${id}/content*`, route => route.fulfill({ contentType: 'image/svg+xml', body: SVG }));
    // The editor offers a picture's details only for a stored file; this fixture has no storage connection.
    await page.route(`**/api/sites/default/media/${id}`, async route => {
      if (route.request().method() !== 'GET') return route.fallback();
      const response = await route.fetch();
      await route.fulfill({ response, json: { ...await response.json(), storage: { state: 'ready', provider: 'organization_r2' } } });
    });
    try {
      await page.setViewportSize({ width, height: 900 });
      await gotoReady(page, `/app/sites/default/pages/${id}`);
      const phone = width < 1000;
      if (!phone) await page.getByRole('button', { name: 'Structure', exact: true }).click();
      await page.getByRole('button', { name: /^Edit (The team|team\.svg)$/ }).first().click();
      if (phone && await page.getByRole('button', { name: 'Edit block', exact: true }).isVisible()) await page.getByRole('button', { name: 'Edit block', exact: true }).click();

      const crop = page.getByTestId('image-crop').first();
      // The whole picture is shown: there is no crop to steer.
      await expect(crop.getByRole('button', { name: 'Set focal point', exact: true })).toHaveCount(0);
      await crop.getByLabel(/^Aspect ratio/).selectOption('1:1');
      await crop.getByLabel(/^Image fit/).selectOption('cover');
      await expect(crop.getByTestId('image-guide')).toContainText('1:1');
      // On a desktop the editor sets one screen size; the same shape can be used on all of them.
      if (!phone) await crop.getByRole('button', { name: 'Use this shape on all screen sizes', exact: true }).click();
      await expect(crop.getByText(/^Cropped to 1:1, around the picture’s focal point/)).toBeVisible();
      await expect(crop.getByRole('button', { name: 'Use this shape on all screen sizes', exact: true })).toHaveCount(0);
      await crop.getByLabel(/^Aspect ratio/).scrollIntoViewIfNeeded();
      await page.screenshot({ path: info.outputPath('shape.png') });
      await crop.getByRole('button', { name: 'Set focal point', exact: true }).click();

      // The point is saved on the picture only once its library record has loaded; until then it would go to the block.
      await expect(crop.getByRole('radio', { name: 'Everywhere the picture is shown', exact: true })).toBeChecked();
      const stage = crop.locator('.tr-focal__stage');
      await stage.scrollIntoViewIfNeeded();
      const box = (await stage.boundingBox())!;
      expect(box.width / box.height).toBeCloseTo(1.5, 1);
      await stage.click({ position: { x: box.width * 0.2, y: box.height * 0.25 } });
      await expect(crop.getByText('Saved on the picture.', { exact: false })).toBeVisible();
      expect((await e2eStore.read(media)).focal_point).toEqual({ x: 20, y: 25 });
      const preview = page.frameLocator('iframe[title="Preview"]').locator('[data-block="image"] img');
      await expect(preview).toHaveCSS('object-position', '20% 25%');
      // The shape chosen just before arrives too, not only the point. On a phone the preview is in another tab and has no size.
      if (!phone) await expect.poll(() => preview.evaluate(img => Math.round(100 * img.clientWidth / img.clientHeight))).toBe(100);
      await page.screenshot({ path: info.outputPath('picture.png') });

      // A point of its own for this block only, moved from the keyboard.
      await crop.getByRole('radio', { name: /^Only in this block/ }).check();
      const dot = crop.getByRole('button', { name: /^Focal point: 20% from the left/ });
      await dot.focus();
      for (let i = 0; i < 6; i++) await page.keyboard.press('Shift+ArrowRight');
      await expect(preview).toHaveCSS('object-position', '80% 25%');
      expect((await e2eStore.read(media)).focal_point).toEqual({ x: 20, y: 25 });
      await page.screenshot({ path: info.outputPath('block.png') });
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);

      await crop.getByRole('radio', { name: 'Everywhere the picture is shown' }).check();
      await expect(preview).toHaveCSS('object-position', '20% 25%');

      // The file's details show the same point.
      await page.getByRole('button', { name: 'Edit team.svg', exact: true }).last().click();
      const dialog = page.getByRole('dialog');
      await expect(dialog.getByRole('button', { name: 'Focal point: 20% from the left, 25% from the top' })).toBeVisible();
      await page.screenshot({ path: info.outputPath('details.png') });
      await dialog.getByRole('button', { name: 'Clear the focal point', exact: true }).click();
      await dialog.getByRole('button', { name: 'Save', exact: true }).click();
      await expect(dialog.getByText('Saved.', { exact: true })).toBeVisible();
      expect((await e2eStore.read(media)).focal_point ?? null).toBeNull();
    } finally {
      await e2eStore.deleteTree(doc).catch(() => {});
      await e2eStore.delete(media).catch(() => {});
    }
  });
}
