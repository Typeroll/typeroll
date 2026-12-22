import { test, expect } from '@playwright/test';
import { gotoReady } from './helpers/ready';
import { DEFAULT_MAIN, e2eStore } from './helpers/store';

for (const width of [390, 1440]) test(`a required field stops publishing and a recommended one reminds at ${width}px`, async ({ page }, testInfo) => {
  const typeId = `needs-${width}`, id = `needs-page-${width}`;
  const file = `${DEFAULT_MAIN}/pages/${id}`, typeFile = `${DEFAULT_MAIN}/content_types/${typeId}`;
  await e2eStore.set(typeFile, { id: typeId, name: typeId, label_singular: 'News item', label_plural: 'News', route_template: `/${typeId}/{slug}`, fields: [
    { name: 'category', label: 'Category', type: 'select', options: ['First team', 'Academy'], required: true },
    { name: 'byline', label: 'Byline', type: 'text', recommended: true },
  ] });
  await e2eStore.set(file, { id, title: 'New signing', slug: id, content_type: typeId, status: 'draft', content_mode: 'blocks', blocks: [{ id: 'text', type: 'core/prose', data: { html: '<p>Body</p>' } }] });
  const publishMenu = page.locator('.pmenu__trigger');
  const panel = async (name: string) => { if (width < 800) await page.getByRole('navigation', { name: 'Editor panels' }).getByRole('button', { name, exact: true }).click(); };
  const category = page.getByLabel('Category', { exact: true });
  const status = page.getByRole('combobox', { name: 'Visibility' });
  try {
    await page.setViewportSize({ width, height: 900 });
    await gotoReady(page, `/app/sites/default/pages/${id}`);
    await panel('Details');
    await expect(category.locator('option:checked')).toHaveText('Choose…');
    await page.screenshot({ path: testInfo.outputPath(`details-${width}.png`) });

    await publishMenu.click();
    await status.selectOption('published');
    // Inside the panel: on a phone it covers the editor's own message.
    const refusal = page.locator('.pmenu__hint--error', { hasText: 'Category is required on a published page. Fill it in under Details.' });
    await expect(refusal).toBeInViewport();
    await page.screenshot({ path: testInfo.outputPath(`refused-${width}.png`) });
    expect((await e2eStore.read(file)).status).toBe('draft');
    await expect(status).toHaveValue('draft');
    await page.keyboard.press('Escape');

    await category.selectOption('Academy');
    await publishMenu.click();
    await status.selectOption('published');
    await expect.poll(async () => (await e2eStore.read(file)).status).toBe('published');
    expect((await e2eStore.read(file)).fields.category).toBe('Academy');
    await expect(page.getByText('Byline is empty. Fill it in under Details if it applies.')).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath(`reminded-${width}.png`) });

    // The content type says which of the two a field is.
    await gotoReady(page, `/app/sites/default/content-types/${typeId}`);
    const need = page.getByLabel('Must it be filled in?').first();
    await expect(need).toHaveValue('required');
    await need.selectOption('recommended');
    await need.scrollIntoViewIfNeeded();
    await page.screenshot({ path: testInfo.outputPath(`type-${width}.png`) });
    await page.getByRole('button', { name: 'Save content type', exact: true }).click();
    await expect.poll(async () => (await e2eStore.read(typeFile)).fields[0]).toMatchObject({ recommended: true });
    expect((await e2eStore.read(typeFile)).fields[0].required).toBeFalsy();

    await gotoReady(page, `/app/sites/default/pages/${id}`);
    await panel('Details');
    await category.selectOption('');
    await publishMenu.click();
    await page.locator('.pmenu__panel').getByRole('button', { name: /^Save/ }).click();
    await expect.poll(async () => (await e2eStore.read(file)).fields.category ?? null).toBeNull();
  } finally {
    await e2eStore.deleteTree(file, typeFile);
  }
});
