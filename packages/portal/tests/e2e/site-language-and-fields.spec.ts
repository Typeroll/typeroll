import { test, expect } from '@playwright/test';
import { gotoReady } from './helpers/ready';
import { DEFAULT_MAIN, e2eStore } from './helpers/store';

const settingsDoc = `${DEFAULT_MAIN}/settings/default`;

test('the site language is a choice in General and says when the live site follows', async ({ page }, info) => {
  const original = await e2eStore.read(settingsDoc);
  try {
    await e2eStore.set(settingsDoc, { ...original, language: 'en' });
    await page.setViewportSize({ width: 1280, height: 900 });
    await gotoReady(page, '/app/sites/default/settings');
    const language = page.getByLabel('Site language', { exact: true });
    await expect(language).toHaveValue('en');
    await expect(page.getByText('keeps the previous language until you deploy the site again')).toBeVisible();
    await language.selectOption('sv');
    await page.getByRole('button', { name: 'Save changes', exact: true }).click();
    await expect(page.locator('#settings-save-status')).toContainText('The live site keeps its previous language');
    expect(await e2eStore.read(settingsDoc)).toMatchObject({ language: 'sv', site_name: original.site_name });
    await page.screenshot({ path: info.outputPath('settings-language.png'), fullPage: true });
    // The SEO section no longer carries the language.
    await page.getByRole('link', { name: 'SEO', exact: true }).click();
    await expect(page.getByLabel('Site language', { exact: true })).toBeHidden();
    await expect(page.getByLabel('Ask search engines not to follow links on this site (nofollow)')).toBeVisible();
  } finally { await e2eStore.set(settingsDoc, original); }
});

test('a new site asks for its language, starting from the browser language', async ({ browser }) => {
  const context = await browser.newContext({ locale: 'sv-SE' });
  try {
    const page = await context.newPage();
    await gotoReady(page, '/app/sites/new');
    const scratch = page.locator('form[action="/api/sites/create"]:not(#demo)');
    // The labels follow the interface language, which the person may have chosen in another spec.
    const language = scratch.locator('select[name="language"]');
    await expect(language).toBeVisible();
    // The default organization's sites decide first; Swedish wins only without them.
    expect(await language.inputValue()).toMatch(/^[a-z]{2}/);
    await expect(language.locator('option[value="sv"]')).toHaveText(/svenska/);
    await expect(scratch.locator('#language-help')).toHaveText(/404/);
  } finally { await context.close(); }
});

for (const width of [390, 1280]) test(`a content type says which fields pages show and adds them at ${width}px`, async ({ page }, info) => {
  const typeId = `event-${width}`, pageId = `event-page-${width}`;
  const typeFile = `${DEFAULT_MAIN}/content_types/${typeId}`, pageFile = `${DEFAULT_MAIN}/pages/${pageId}`;
  const templateId = `event-${width}-page`;
  await e2eStore.set(typeFile, { id: typeId, name: typeId, label_singular: `Event ${width}`, label_plural: `Events ${width}`, route_template: `/events-${width}/{slug}`,
    fields: [{ name: 'datum', label: 'Datum', type: 'date' }, { name: 'plats', label: 'Plats', type: 'text' }] });
  await e2eStore.set(pageFile, { id: pageId, title: 'Vårstädning', slug: 'varstadning', content_type: typeId, status: 'draft', content_mode: 'blocks',
    fields: { datum: '2027-04-12', plats: 'Ängsbacken' }, blocks: [{ id: 'title', type: 'core/heading', data: { level: 'h1', text: 'Vårstädning' } }] });
  try {
    await page.setViewportSize({ width, height: 1000 });
    await gotoReady(page, `/app/sites/default/content-types/${typeId}`);
    const panel = page.locator('[data-fields-on-page]');
    await expect(panel).toContainText('With Page body only, pages show their own blocks and not Datum, Plats.');
    await panel.getByRole('button', { name: 'Create a template that shows Datum, Plats' }).click();
    await expect(panel.getByRole('status')).toContainText('and made it the default');
    await expect(panel).toContainText('shows every custom field');
    await expect(page.getByLabel('Default template')).toHaveValue(templateId);
    expect(await e2eStore.read(typeFile)).toMatchObject({ template: templateId });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await page.screenshot({ path: info.outputPath(`fields-on-page-${width}.png`), fullPage: true });
    const preview = await page.request.get(`/api/sites/default/preview/${pageId}`);
    expect(preview.ok()).toBe(true);
    const html = await preview.text();
    expect(html).toContain('<dt>Plats</dt><dd>Ängsbacken</dd>');
    expect(html).toMatch(/<dt>Datum<\/dt><dd>[^<]*2027<\/dd>/);
  } finally {
    await e2eStore.deleteTree(pageFile, typeFile, `${DEFAULT_MAIN}/page_templates/${templateId}`);
  }
});
