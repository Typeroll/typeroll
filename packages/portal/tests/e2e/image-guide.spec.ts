import { test, expect } from '@playwright/test';
import { gotoReady } from './helpers/ready';
import { DEFAULT_MAIN, e2eStore } from './helpers/store';

// Under a news item's image field the editor says which picture works best,
// where the site shows it and how lists crop it, read from the site's own
// template and lists, and shows the crop on the chosen picture.
const picture = 'https://images.example.org/portrait.svg';
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="800" height="1200"><rect width="800" height="1200" fill="#2563eb"/><circle cx="400" cy="360" r="150" fill="#facc15"/><rect y="900" width="800" height="300" fill="#16a34a"/></svg>';

for (const width of [390, 1280]) {
  test(`an image field says how the site crops its picture at ${width}px`, async ({ page }, info) => {
    const key = `guide-${width}`;
    const docs: Record<string, Record<string, unknown>> = {
      [`${DEFAULT_MAIN}/content_types/${key}`]: { id: key, name: key, label_singular: 'News item', label_plural: 'News', route_template: `/${key}/{slug}`, template: key, created_at: '2026-01-01T00:00:00Z',
        fields: [{ name: 'image', label: 'Picture', type: 'image' }] },
      [`${DEFAULT_MAIN}/page_templates/${key}`]: { id: key, name: key, label: 'Article', status: 'published', applies_to: 'any', created_at: '2026-01-01T00:00:00Z',
        blocks: [{ id: 'picture', type: 'template/page_featured_image', data: { field: 'image', max_height_px: 720 } }, { id: 'body', type: 'template_content_slot', data: {} }] },
      [`${DEFAULT_MAIN}/pages/${key}-list`]: { id: `${key}-list`, title: 'Latest news', slug: `${key}-list`, status: 'published', content_mode: 'blocks',
        blocks: [{ id: 'list', type: 'core/repeater', data: { source_type: 'pages', content_type: key, cols: 3, mobile_cols: 1, item_block: 'core/post_card', item_overrides: { image_aspect: 'landscape', image_fit: 'cover', focal_y: 30 } } }] },
      [`${DEFAULT_MAIN}/pages/${key}-item`]: { id: `${key}-item`, title: 'New player', slug: 'new-player', content_type: key, status: 'draft', content_mode: 'blocks', fields: { image: picture },
        blocks: [{ id: 'intro', type: 'core/prose', data: { html: '<p>Page content</p>' } }, { id: 'shot', type: 'core/image', data: { src: picture, aspect_ratio: '1:1', fit: 'cover' } }] },
    };
    await page.route(picture, route => route.fulfill({ contentType: 'image/svg+xml', body: SVG }));
    try {
      for (const [path, doc] of Object.entries(docs)) await e2eStore.set(path, doc);
      await page.setViewportSize({ width, height: 900 });
      await gotoReady(page, `/app/sites/default/pages/${key}-item`);
      const more = page.getByRole('button', { name: 'More actions', exact: true });
      if (await more.isVisible()) await more.click();
      await page.getByRole('button', { name: 'Page settings', exact: true }).click();
      const guide = page.getByTestId('image-guide');
      await expect(guide).toContainText('Best: a landscape picture (16:9)');
      await guide.getByText('Where it is shown', { exact: true }).click();
      await expect(guide.getByText('On its own page: the whole image, at most 720 px high.')).toBeVisible();
      await expect(guide.getByText('In lists (Latest news): cropped to 16:9, around the picture’s focal point (the upper part when it has none), 3 side by side on a large screen and 1 on a phone.')).toBeVisible();
      const crop = guide.locator('img');
      await crop.scrollIntoViewIfNeeded();
      const box = (await crop.boundingBox())!;
      expect(box.width / box.height).toBeCloseTo(16 / 9, 1);
      await page.screenshot({ path: info.outputPath('image-guide.png') });
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await expect(page.getByText('Lists never take it from the page’s own text.')).toBeVisible();
    } finally {
      for (const path of Object.keys(docs)) await e2eStore.delete(path).catch(() => {});
    }
  });
}
