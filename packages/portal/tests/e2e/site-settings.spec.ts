import { test, expect } from '@playwright/test';
import { gotoReady } from './helpers/ready';
import { DEFAULT_MAIN, e2eStore } from './helpers/store';
const settingsDoc = `${DEFAULT_MAIN}/settings/default`;

test('sections retain edits and save only the selected section', async ({ page }, info) => {
  const original = await e2eStore.read(settingsDoc);
  try {
    await page.setViewportSize({ width: 1280, height: 900 });
    await gotoReady(page, '/app/sites/default/settings');
    await expect(page.locator('#site-settings-form')).toHaveAttribute('novalidate', '');
    await expect(page.getByRole('heading', { name: 'Identity' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Colors', exact: true })).toBeHidden();
    await page.getByLabel('Site name', { exact: true }).fill('Unsaved identity');
    await page.getByRole('link', { name: 'SEO', exact: true }).click();
    await page.getByLabel('Default meta description').fill('Saved separately');
    await page.getByRole('button', { name: 'Save changes', exact: true }).click();
    await expect(page.locator('#settings-save-status')).toContainText('Saved.');
    const afterSeo = await e2eStore.read(settingsDoc);
    expect(afterSeo.site_name).toBe(original.site_name);
    expect(afterSeo.default_meta_description).toBe('Saved separately');
    await page.getByRole('link', { name: /^General/ }).click();
    await expect(page.getByLabel('Site name', { exact: true })).toHaveValue('Unsaved identity');
    await expect(page.locator('#settings-save-status')).toContainText('Unsaved changes');
    await page.getByRole('button', { name: 'Save changes', exact: true }).click();
    await expect(page.locator('#settings-save-status')).toContainText('Saved.');
    expect((await e2eStore.read(settingsDoc)).site_name).toBe('Unsaved identity');
    await page.screenshot({ path: info.outputPath('settings-desktop.png'), fullPage: true });
    await page.reload();
    await expect(page.getByLabel('Site name', { exact: true })).toHaveValue('Unsaved identity');
  } finally { await e2eStore.set(settingsDoc, original); }
});

for (const width of [375, 767, 768]) test(`settings navigation at ${width}px`, async ({ page }, info) => {
  await page.setViewportSize({ width, height: 900 });
  await gotoReady(page, '/app/sites/default/settings?section=design');
  await expect(page.getByRole('heading', { name: 'Colors', exact: true })).toBeVisible();
  if (width < 768) {
    await expect(page.getByLabel('Settings section', { exact: true })).toHaveValue('design');
    await page.getByLabel('Settings section', { exact: true }).selectOption('access');
  } else await page.getByRole('link', { name: 'Access & AI', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'AI agent instructions' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Colors', exact: true })).toBeHidden();
  await page.screenshot({ path: info.outputPath(`settings-access-${width}.png`), fullPage: true });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  // Not the load event: it waits for the previews' fonts from the internet.
  await page.goBack({ waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('heading', { name: 'Colors', exact: true })).toBeVisible();
});

test('a preview that updates late adds no step to the browser history', async ({ page }) => {
  await page.route('**/api/sites/default/fonts', async route => { await new Promise(resolve => setTimeout(resolve, 1500)); await route.continue(); });
  const fonts = page.waitForResponse('**/api/sites/default/fonts');
  await gotoReady(page, '/app/sites/default/settings?section=design');
  await page.getByRole('link', { name: 'Access & AI', exact: true }).click();
  const steps = await page.evaluate(() => history.length);
  await fonts;
  const previews = page.locator('iframe[title^="Typography at"]');
  await expect(previews.first()).toHaveAttribute('srcdoc', /\/api\/preview-fonts\//);
  expect(await page.evaluate(() => history.length)).toBe(steps);
  await page.goBack({ waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('heading', { name: 'Colors', exact: true })).toBeVisible();
});

test('save failure keeps edits and shows an actionable inline error', async ({ page }) => {
  await gotoReady(page, '/app/sites/default/settings');
  await page.getByLabel('Site name', { exact: true }).fill('Keep my edits');
  await page.route('**/api/sites/default/settings', route => route.fulfill({ status: 409, body: 'Settings changed. Reload before saving.' }));
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.locator('#settings-save-status')).toHaveText('Settings changed. Reload before saving.');
  await expect(page.getByLabel('Site name', { exact: true })).toHaveValue('Keep my edits');
});


test('edits during saving remain unsaved and label clicks affect the right control', async ({ page }) => {
  await gotoReady(page, '/app/sites/default/settings?section=integrations');
  const consent = page.getByRole('checkbox', { name: 'Enable cookie consent on this site' });
  const checked = await consent.isChecked();
  await page.getByText('Enable cookie consent on this site', { exact: true }).click();
  await expect(consent).toBeChecked({ checked: !checked });
  await page.getByRole('link', { name: /^General/ }).click();
  await page.getByLabel('Site name', { exact: true }).fill('First edit');
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/sites/default/settings', async route => {
    await gate;
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ saved: true, section: 'general' }) });
  });
  try {
    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect(page.locator('#settings-save-status')).toHaveText('Saving…');
    await page.getByLabel('Site name', { exact: true }).fill('Newer edit');
  } finally { release(); }
  await expect(page.locator('#settings-save-status')).toContainText('newer unsaved changes');
  await expect(page.getByLabel('Site name', { exact: true })).toHaveValue('Newer edit');
});
