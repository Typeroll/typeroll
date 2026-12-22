import { test, expect, type Page } from '@playwright/test';
import { gotoReady, reloadReady } from './helpers/ready';
import { DEFAULT_MAIN, e2eStore } from './helpers/store';

test.use({ hasTouch: true });

const pagesCollection = `${DEFAULT_MAIN}/pages`;

async function fits(page: Page, selector: string) {
  const box = await page.locator(selector).boundingBox();
  expect(box).not.toBeNull();
  const viewport = page.viewportSize()!;
  expect(box!.x).toBeGreaterThanOrEqual(-1);
  expect(box!.x + box!.width).toBeLessThanOrEqual(viewport.width + 1);
  expect(box!.y).toBeGreaterThanOrEqual(-1);
  expect(box!.y + box!.height).toBeLessThanOrEqual(viewport.height + 1);
}

for (const [width, height] of [[320, 568], [390, 844], [844, 390]]) {
  test(`block editor supports editing and saving at ${width}x${height}`, async ({ page }, testInfo) => {
    const id = `mobile-editor-${width}`;
    const pageDoc = `${pagesCollection}/${id}`;
    await e2eStore.set(pageDoc, { id, title: 'A long mobile page title that should stay readable', slug: id, path: `/${id}/`,
      status: 'draft', content_mode: 'blocks', blocks: [{ id: 'mobile-heading', type: 'core/heading', data: { text: 'Original heading', level: 'h1' } }] });
    try {
      await page.setViewportSize({ width, height });
      await gotoReady(page, `/app/sites/default/pages/${id}`);
      await fits(page, '.pmenu__trigger');
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      const panels = page.getByRole('navigation', { name: 'Editor panels' });
      await panels.getByRole('button', { name: 'Content', exact: true }).click();
      await page.getByRole('button', { name: 'Structure', exact: true }).click();
      await page.getByRole('button', { name: 'Edit Original heading', exact: true }).click();
      const field = page.getByLabel('Heading text', { exact: true });
      await expect(field).toBeVisible();
      await field.fill('Edited on mobile');
      await page.getByLabel('Level (semantic)', { exact: true }).selectOption('h2');
      await expect(page.locator('.block-editor__status')).toContainText('Unsaved changes');
      await panels.getByRole('button', { name: 'Content', exact: true }).tap();
      await page.getByRole('button', { name: 'Add', exact: true }).tap();
      await page.screenshot({ path: testInfo.outputPath(`mobile-library-${width}.png`) });
      await page.getByRole('button', { name: 'Text', exact: true }).tap();
      await page.getByLabel('Content', { exact: true }).fill('Added with touch');
      await expect(page.locator('.block-editor__status')).toContainText('Unsaved changes');
      // A phone's one-row top bar keeps Page settings under More actions.
      const more = page.getByRole('button', { name: 'More actions', exact: true });
      if (await more.isVisible()) await more.click();
      await page.getByRole('button', { name: 'Page settings', exact: true }).click();
      await page.getByLabel('Page title', { exact: true }).fill('Mobile draft title');
      await fits(page, '.block-editor__fields');
      await page.screenshot({ path: testInfo.outputPath(`mobile-fields-${width}.png`) });
      await page.getByRole('button', { name: 'Publish', exact: true }).click();
      await fits(page, '.pmenu__panel');
      // P036: on a phone the sheet takes the full height of the screen.
      if (width < 600 || height <= 500) {
        const sheet = (await page.locator('.pmenu__panel').boundingBox())!;
        expect(Math.round(sheet.y)).toBe(0);
        expect(Math.round(sheet.height)).toBe(height);
      }
      await page.getByRole('button', { name: 'Review changes', exact: true }).click();
      await fits(page, 'dialog.review-changes');
      // Modal: the editor behind it takes no focus.
      await expect(page.getByRole('button', { name: 'Close', exact: true })).toBeFocused();
      // Phones show one version at a time, with a switch; wider screens show both side by side.
      const versions = page.getByRole('group', { name: 'Version to show' });
      if (width <= 700) await versions.getByRole('button', { name: 'Saved', exact: true }).tap();
      else await expect(versions).toBeHidden();
      await expect(page.frameLocator('iframe[title="Saved version"]').getByRole('heading', { name: 'Original heading', exact: true })).toBeVisible();
      if (width <= 700) await versions.getByRole('button', { name: 'Unsaved changes', exact: true }).tap();
      await expect(page.frameLocator('iframe[title="Version with unsaved changes"]').getByText('Added with touch', { exact: true })).toBeVisible();
      await expect(page.getByRole('dialog', { name: 'Review changes' })).not.toContainText(/Ny:|Utkast/);
      await page.screenshot({ path: testInfo.outputPath(`mobile-review-${width}.png`) });
      await page.getByRole('button', { name: 'Close', exact: true }).click();
      // Save sits in the top bar; a phone in portrait keeps it first under More actions.
      if (width < 600) await more.click();
      await page.getByRole('button', { name: 'Save draft', exact: true }).click();
      await expect(page.locator('.block-editor__status')).toContainText('Draft. Visitors do not see it');
      if (width >= 600) await expect(page.getByRole('button', { name: 'Saved', exact: true })).toBeDisabled();
      await page.getByRole('button', { name: 'Publish', exact: true }).click();
      await expect(page.getByText('All changes saved', { exact: true })).toBeVisible();
      await page.getByRole('button', { name: 'Close publishing menu', exact: true }).click();
      await panels.getByRole('button', { name: 'Preview', exact: true }).click();
      await fits(page, '.block-editor__preview');
      const preview = page.frameLocator('iframe[title="Preview"]');
      await expect(preview.getByRole('heading', { name: 'Edited on mobile', level: 2, exact: true })).toBeVisible();
      await expect(preview.getByText('Added with touch', { exact: true })).toBeVisible();
      await expect(page.locator('.block-editor__status')).toContainText('Draft. Visitors do not see it');
      await page.screenshot({ path: testInfo.outputPath(`mobile-preview-${width}.png`) });
      // A larger screen restores simultaneous panels without losing editor state.
      await page.setViewportSize({ width: 1440, height: 900 });
      await expect(page.locator('.block-editor__blocks')).toBeVisible();
      await expect(page.locator('.block-editor__fields')).toBeVisible();
      await expect(page.locator('.block-editor__preview')).toBeVisible();
      await page.screenshot({ path: testInfo.outputPath(`desktop-restored-${width}.png`) });
      await reloadReady(page);
      await expect(page.locator('.block-editor__status')).toContainText('Draft. Visitors do not see it');
      await expect(page.getByLabel('Page title', { exact: true })).toHaveValue('Mobile draft title');
      await expect(page.frameLocator('iframe[title="Preview"]').getByRole('heading', { name: 'Edited on mobile', level: 2, exact: true })).toBeVisible();
    } finally { await e2eStore.deleteTree(pageDoc); }
  });
}

test('a news item opens on its own content on a phone, with the template out of the way', async ({ page }, testInfo) => {
  const id = `mobile-news-${testInfo.project.name}`;
  const pageDoc = `${pagesCollection}/${id}`;
  const typeDoc = `${DEFAULT_MAIN}/content_types/${id}`;
  const templateDoc = `${DEFAULT_MAIN}/page_templates/${id}`;
  await e2eStore.setMany([
    [typeDoc, { id, name: id, label_singular: 'News item', label_plural: 'News', route_template: `/${id}/{slug}`, template: id, fields: [{ name: 'category', type: 'text', label: 'Category' }] }],
    [templateDoc, { id, name: id, label: 'Article', status: 'published', applies_to: 'any', created_at: '2026-01-01T00:00:00Z', blocks: [
      { id: 'title', type: 'core/heading', name: 'Template title', data: { text: 'Template title', level: 'h2' } },
      { id: 'slot', type: 'template_content_slot', data: {} },
    ] }],
    [pageDoc, { id, title: 'New signing', slug: id, path: `/${id}/new-signing/`, status: 'draft', content_type: id, content_mode: 'blocks', fields: { category: 'Men' }, blocks: [
      { id: 'body', type: 'core/prose', name: 'Article text', data: { html: '<p>Long article text.</p>'.repeat(60) } },
    ] }],
  ]);
  try {
    await page.setViewportSize({ width: 390, height: 844 });
    await gotoReady(page, `/app/sites/default/pages/${id}`);
    const panels = page.getByRole('navigation', { name: 'Editor panels' });
    await panels.getByRole('button', { name: 'Content', exact: true }).tap();
    const content = page.locator('#block-editor-blocks');

    // The template is one closed line below the page's own blocks.
    await expect(content.getByText('Template “Article”', { exact: true })).toBeVisible();
    await expect(content.getByText('Template title', { exact: true })).toBeHidden();

    // A block's actions wait under its row menu, at touch size.
    const duplicate = content.locator('.block-editor__tree-actions [data-label="Duplicate"]');
    await expect(duplicate).toBeHidden();
    await content.getByRole('button', { name: 'Actions for Article text', exact: true }).tap();
    await expect(duplicate).toBeVisible();
    expect((await duplicate.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await expect(content.getByTitle('Delete', { exact: true })).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath('news-content.png') });

    // The first row opens what the item itself holds; the rarely changed groups are closed.
    await content.getByRole('button', { name: /^News item/ }).tap();
    await expect(page.getByLabel('Page title', { exact: true })).toHaveValue('New signing');
    await expect(page.getByLabel('Category', { exact: true })).toHaveValue('Men');
    await expect(page.getByLabel('SEO title', { exact: true })).toBeHidden();
    await expect(page.getByLabel('Page order', { exact: true })).toBeHidden();
    await page.screenshot({ path: testInfo.outputPath('news-details.png') });

    // WebKit on iOS never scrolls a frame again once it has had pointer-events: none,
    // nor a frame that lies under one, so no preview frame may get it or cover the shown one.
    await page.evaluate(() => {
      const seen: string[] = [];
      (window as unknown as { frameProblems: string[] }).frameProblems = seen;
      const check = () => {
        const frames = [...document.querySelectorAll<HTMLIFrameElement>('.block-editor__canvas iframe')];
        for (const frame of frames) if (getComputedStyle(frame).pointerEvents === 'none') seen.push('pointer-events');
        const shown = frames.find(frame => getComputedStyle(frame).opacity !== '0');
        for (const frame of frames) if (shown && frame !== shown && Number(getComputedStyle(frame).zIndex) >= Number(getComputedStyle(shown).zIndex)) seen.push('covered');
      };
      new MutationObserver(check).observe(document.querySelector('.block-editor__canvas')!, { subtree: true, childList: true, attributes: true });
      check();
    });
    await page.getByLabel('Category', { exact: true }).fill('Women');
    await page.getByLabel('Page title', { exact: true }).fill('New signing confirmed');
    await panels.getByRole('button', { name: 'Preview', exact: true }).tap();
    await expect(page.locator('.block-editor__status')).toContainText('Unsaved changes');
    await expect(page.locator('.block-editor__canvas-status')).toHaveCount(0);
    expect(await page.evaluate(() => (window as unknown as { frameProblems: string[] }).frameProblems)).toEqual([]);
    // The phone's own width, unscaled.
    await expect.poll(async () => Math.round((await page.locator('iframe[title="Preview"]').first().boundingBox())!.width)).toBe(390);
  } finally { await e2eStore.deleteTree(pageDoc, typeDoc, templateDoc); }
});

test('HTML editor fits a phone and switches between editing and preview', async ({ page }, testInfo) => {
  const pageDoc = `${pagesCollection}/mobile-html-editor`;
  await e2eStore.set(pageDoc, { id: 'mobile-html-editor', title: 'HTML mobile page', slug: 'mobile-html-editor',
    path: '/mobile-html-editor/', status: 'draft', content_mode: 'html', html_content: '<h1>HTML mobile preview</h1>' });
  try {
    await page.setViewportSize({ width: 320, height: 568 });
    await gotoReady(page, '/app/sites/default/pages/mobile-html-editor');
    await fits(page, '.pmenu__trigger');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
    const panels = page.getByRole('navigation', { name: 'Editor panels' });
    await panels.getByRole('button', { name: 'Edit', exact: true }).click();
    await page.getByRole('button', { name: 'SEO', exact: true }).click();
    await fits(page, '.editor__sidebar');
    await page.screenshot({ path: testInfo.outputPath('html-mobile-edit.png') });
    await panels.getByRole('button', { name: 'Preview', exact: true }).click();
    await fits(page, '.editor__preview-pane');
    await expect(page.frameLocator('iframe[title="Page preview"]').getByRole('heading', { name: 'HTML mobile preview', exact: true })).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath('html-mobile-preview.png') });
  } finally { await e2eStore.deleteTree(pageDoc); }
});
