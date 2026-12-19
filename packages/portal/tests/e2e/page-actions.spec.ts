import { test, expect } from '@playwright/test';
import { gotoReady } from './helpers/ready';
import { DEFAULT_MAIN, e2eStore } from './helpers/store';

// A customer manages pages in the browser: a new address (with the automatic
// redirect), a publication date, a duplicate and a deletion that says what
// happens to the live website.

const version = DEFAULT_MAIN;

test('the Pages list changes an address, dates, duplicates and deletes a page', async ({ page }, testInfo) => {
  const typeId = 'actions-news';
  const id = 'actions-news-post';
  const file = `${version}/pages/${id}`;
  const typeFile = `${version}/content_types/${typeId}`;
  await e2eStore.set(typeFile, { id: typeId, name: typeId, label_singular: 'Actions news', label_plural: 'Actions news', fields: [], route_template: '/actions-news/{slug}', created_at: '2026-01-01T00:00:00Z' });
  await e2eStore.set(file, { id, title: 'Sunday opening', slug: 'sunday', content_type: typeId, status: 'published', content_mode: 'blocks', blocks: [{ id: 'body', type: 'core/prose', data: { html: '<p>We open on Sundays.</p>' } }] });
  const created: string[] = [];
  try {
    await page.setViewportSize({ width: 1280, height: 900 });
    await gotoReady(page, `/app/sites/default/pages?content_type=${typeId}`);
    await page.locator('html[data-page-actions-ready]').waitFor({ state: 'attached' });

    // Address: the content type's prefix stays, an invalid slug is explained at the input.
    await page.screenshot({ path: testInfo.outputPath('pages-list.png') });
    await page.getByRole('link', { name: 'Page settings for Sunday opening' }).click();
    await expect(page).toHaveURL(new RegExp(`/pages/${id}/settings\\?return=`));
    await expect(page.getByRole('heading', { name: 'Page settings: Sunday opening', level: 1 })).toBeVisible();
    // A page of its own: it can be reloaded.
    await page.reload();
    await page.locator('astro-island:not([ssr]) .form-page').waitFor();
    const settings = page.locator('.form-page').filter({ has: page.getByLabel('Publication date') });
    const slug = settings.getByLabel('Slug', { exact: true });
    await slug.fill('Söndag öppet');
    await expect(settings.getByRole('alert')).toContainText('sondag-oppet');
    await expect(slug).toHaveAttribute('aria-invalid', 'true');
    await slug.fill('sondagar');
    await expect(settings.locator('code', { hasText: '/actions-news/sondagar' })).toBeVisible();
    await settings.getByRole('button', { name: 'Change address' }).click();
    await expect(settings.getByRole('status')).toContainText('A redirect from /actions-news/sunday was added');
    expect((await e2eStore.read(file)).slug).toBe('sondagar');
    // The page shows the new address and has nothing left to change.
    await expect(settings.getByRole('button', { name: 'Change address' })).toBeDisabled();
    await expect(settings.getByText('Address: /actions-news/sondagar')).toBeVisible();
    const redirects = await e2eStore.list(`${version}/redirects`);
    expect(redirects.some(rule => rule.from_path === '/actions-news/sunday' && rule.to_path === '/actions-news/sondagar')).toBe(true);

    // Publication date.
    await settings.getByLabel('Publication date').fill('2026-11-30');
    await settings.getByRole('button', { name: 'Save date' }).click();
    await expect(settings.getByRole('status')).toContainText('Publication date saved.');
    await page.screenshot({ path: testInfo.outputPath('page-settings.png') });
    expect((await e2eStore.read(file)).date_published).toBe('2026-11-30T00:00:00.000Z');
    for (const viewport of [{ width: 390, height: 844 }, { width: 390, height: 430 }]) {
      await page.setViewportSize(viewport);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
      await page.screenshot({ path: testInfo.outputPath(`page-settings-${viewport.width}x${viewport.height}.png`) });
    }
    await page.setViewportSize({ width: 1280, height: 900 });
    // Back to the list with its filter.
    await page.getByRole('link', { name: '← Pages' }).click();
    await expect(page).toHaveURL(new RegExp(`/pages\\?content_type=${typeId}$`));
    await expect(page.getByRole('link', { name: '/actions-news/sondagar' })).toBeVisible();

    // Duplicate opens the draft copy in the editor.
    await page.getByRole('button', { name: 'Duplicate Sunday opening' }).click();
    await expect(page).toHaveURL(/\/pages\/actions-news_sunday-opening-copy(?:[?#]|$)/);
    created.push(`${version}/pages/actions-news_sunday-opening-copy`);
    const copy = await e2eStore.read(created[0]);
    expect(copy).toMatchObject({ title: 'Sunday opening (copy)', status: 'draft', content_type: typeId });

    // Delete asks first and says what happens to the live website.
    await gotoReady(page, `/app/sites/default/pages?content_type=${typeId}`);
    await page.locator('html[data-page-actions-ready]').waitFor({ state: 'attached' });
    await page.getByRole('button', { name: 'Delete Sunday opening', exact: true }).click();
    const confirm = page.getByRole('dialog', { name: 'Delete “Sunday opening”?' });
    await expect(confirm).toContainText('The live website keeps showing it until the next publication');
    await expect(confirm).toContainText('/actions-news/sondagar');
    await page.screenshot({ path: testInfo.outputPath('delete-confirmation.png') });
    await confirm.getByRole('button', { name: 'Cancel' }).click();
    // Every row action stays inside the list, on a laptop and on a phone.
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await gotoReady(page, `/app/sites/default/pages?content_type=${typeId}`);
      await page.locator('html[data-page-actions-ready]').waitFor({ state: 'attached' });
      const trash = await page.getByRole('button', { name: 'Delete Sunday opening', exact: true }).boundingBox();
      const card = await page.locator('.pages-table-card').boundingBox();
      expect(trash!.x + trash!.width).toBeLessThanOrEqual(card!.x + card!.width);
      await page.screenshot({ path: testInfo.outputPath(`pages-list-${width}.png`), fullPage: true });
    }
    await page.setViewportSize({ width: 1280, height: 900 });
    expect(await e2eStore.get(file)).not.toBeNull();
    await page.getByRole('button', { name: 'Delete Sunday opening', exact: true }).click();
    await page.getByRole('dialog', { name: 'Delete “Sunday opening”?' }).getByRole('button', { name: 'Delete page' }).click();
    await expect(page.getByRole('link', { name: 'Sunday opening', exact: true })).toHaveCount(0);
    await expect.poll(() => e2eStore.get(file)).toBeNull();
  } finally {
    await e2eStore.deleteTree(file, typeFile, ...created);
    const redirects = await e2eStore.list(`${version}/redirects`);
    await e2eStore.delete(...redirects.filter(rule => String(rule.from_path).startsWith('/actions-news/')).map(rule => `${version}/redirects/${rule.id}`));
  }
});

test('a new content type suggests its ID and URL pattern and explains a bad ID at the input', async ({ page }) => {
  const errors: string[] = [];
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  page.on('pageerror', error => errors.push(error.message));
  try {
    await gotoReady(page, '/app/sites/default/content-types/new');
    await page.getByLabel('Singular name').fill('Nyhet ÅÄ');
    await page.getByLabel('Plural name').fill('Nyheter');
    await expect(page.getByLabel('Content type ID')).toHaveValue('nyhet-aa');
    await expect(page.getByLabel('URL pattern')).toHaveValue('/nyheter/{slug}');
    await page.getByRole('button', { name: 'Add field' }).click();
    await page.getByLabel('Label', { exact: true }).fill('Cover image');
    await expect(page.getByLabel('Field ID')).toHaveValue('cover_image');
    await page.getByRole('combobox', { name: /^Type/ }).selectOption({ label: 'Image' });
    // The destructive control is not the most prominent one.
    const remove = page.getByRole('button', { name: 'Remove field' });
    expect(await remove.evaluate(element => getComputedStyle(element).backgroundColor)).toBe('rgba(0, 0, 0, 0)');
    // A hand-typed invalid ID is refused by the browser before any request.
    await page.getByLabel('Content type ID').fill('Nyhet ÅÄ');
    expect(await page.getByLabel('Content type ID').evaluate(input => (input as HTMLInputElement).validity.patternMismatch)).toBe(true);
    await page.getByLabel('Content type ID').fill('e2e-nyhet');
    await page.getByRole('button', { name: 'Save content type' }).click();
    await expect(page).toHaveURL(/\/content-types\/e2e-nyhet$/);
    await expect(page.getByText(/^Saved\./).first()).toBeVisible();
    expect(errors.filter(text => /hydrat|#42[35]|pattern attribute/i.test(text))).toEqual([]);
  } finally {
    await e2eStore.deleteTree(`${version}/content_types/e2e-nyhet`);
  }
});
