import { test, expect } from '@playwright/test';
import { gotoReady } from './helpers/ready';
import { DEFAULT_MAIN, DEFAULT_SITE, e2eStore, PORTAL_ORIGIN } from './helpers/store';

const settingsDoc = `${DEFAULT_MAIN}/settings/default`;
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=', 'base64');

// The logo and icons in General are chosen from the media library with a
// thumbnail; the settings form still saves the image address as before.
for (const width of [390, 1280]) test(`General picks the favicon from the media library at ${width}px`, async ({ page }, info) => {
  const original = await e2eStore.read(settingsDoc);
  const mediaId = `settings-favicon-${width}`, mediaDoc = `${DEFAULT_SITE}/media/${mediaId}`;
  const base = new URL(info.project.use.baseURL ?? PORTAL_ORIGIN).origin;
  const cdnUrl = `${base}/api/sites/default/media/${mediaId}/content`;
  const external = 'https://images.example.org/apple-touch.png';
  await page.route(`${cdnUrl}*`, route => route.fulfill({ contentType: 'image/png', body: PNG }));
  await page.route(external, route => route.fulfill({ contentType: 'image/png', body: PNG }));
  await e2eStore.set(mediaDoc, { filename: `${mediaId}.png`, title: `Favicon ${width}`, mime_type: 'image/png', cdn_url: cdnUrl,
    width: 512, height: 512, created_at: '2026-01-01T00:00:00Z', storage: { state: 'ready', provider: 'organization_r2' } });
  try {
    await e2eStore.set(settingsDoc, { ...original, favicon: '', apple_touch_icon: '' });
    await page.setViewportSize({ width, height: 900 });
    await gotoReady(page, '/app/sites/default/settings');
    const favicon = page.locator('#setting-favicon');
    await expect(favicon.getByText('Favicon', { exact: true })).toBeVisible();
    await expect(page.getByText('Favicon URL')).toHaveCount(0);
    await page.locator('#setting-favicon-choose').click();
    const picker = page.getByRole('dialog', { name: /from the media library/ });
    await picker.getByRole('searchbox', { name: 'Search the media library' }).fill(mediaId);
    await picker.locator('.tr-mp__tile', { hasText: `Favicon ${width}` }).click();
    await page.locator('dialog[open]').last().getByRole('button', { name: 'Choose', exact: true }).click();
    await expect(page.locator('dialog[open]')).toHaveCount(0);
    await expect(favicon.locator('.media-picker__chosen')).toBeVisible();
    await expect(page.locator('#setting-favicon-value')).toHaveValue(cdnUrl);
    await expect(page.locator('#settings-save-status')).toContainText('Unsaved changes');

    // An address typed under "Use a URL instead" is saved as typed.
    const apple = page.locator('#setting-apple_touch_icon');
    await apple.getByText('Use a URL instead', { exact: true }).click();
    await apple.getByRole('textbox', { name: 'Home screen icon (Apple) address' }).fill(external);
    await expect(apple.locator('.media-picker__chosen')).toHaveAttribute('src', external);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await page.screenshot({ path: info.outputPath(`general-icons-${width}.png`), fullPage: true });

    await page.getByRole('button', { name: 'Save changes', exact: true }).click();
    await expect(page.locator('#settings-save-status')).toHaveText('Saved.');
    expect(await e2eStore.read(settingsDoc)).toMatchObject({ favicon: cdnUrl, apple_touch_icon: external, site_name: original.site_name });
  } finally {
    await e2eStore.set(settingsDoc, original);
    await e2eStore.deleteTree(mediaDoc);
  }
});

// Design is long: the save button stays in view, and the cards have jump links and plain labels.
for (const width of [390, 1280]) test(`Design keeps its save button in view at ${width}px`, async ({ page }, info) => {
  const original = await e2eStore.read(settingsDoc);
  try {
    await page.setViewportSize({ width, height: 800 });
    await gotoReady(page, '/app/sites/default/settings?section=design');
    const save = page.getByRole('button', { name: 'Save changes', exact: true });
    await expect(page.getByRole('navigation', { name: 'Design settings' }).getByRole('link')).toHaveText(['Colors', 'Header', 'Widths', 'Space before the footer', 'Dates and motion', 'Typography', 'Images', 'Rendering']);
    await expect(page.getByText(/Render version \d/)).toHaveCount(0);
    await expect(page.getByText('text light', { exact: true })).toHaveCount(0);

    // Change a colour at the top: its hex value shows, and Save is on screen without scrolling.
    const primary = page.getByLabel('Primary', { exact: true });
    await primary.fill('#123456');
    await expect(page.locator('#design-colors [data-color-value]').first()).toHaveText('#123456');
    await expect(save).toBeInViewport();
    await expect(page.locator('#settings-save-status')).toContainText('Unsaved changes');

    // Far down the section, Save is still on screen.
    await page.getByRole('navigation', { name: 'Design settings' }).getByRole('link', { name: 'Images', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Images', exact: true })).toBeInViewport();
    await expect(save).toBeInViewport();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await page.screenshot({ path: info.outputPath(`design-sticky-save-${width}.png`) });
    await save.click();
    await expect(page.locator('#settings-save-status')).toHaveText('Saved.');
    expect((await e2eStore.read(settingsDoc)).colors.primary).toBe('#123456');
  } finally { await e2eStore.set(settingsDoc, original); }
});

test('an unknown portal address shows a branded page with a way back', async ({ page }, info) => {
  const response = await page.goto('/app/sites/default/page-templates');
  expect(response?.status()).toBe(404);
  await expect(page.getByRole('heading', { name: 'Page not found', exact: true })).toBeVisible();
  await expect(page.getByRole('img', { name: 'Typeroll' })).toBeVisible();
  await expect(page.getByText('/app/sites/default/page-templates', { exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: "Go to the site's Overview" })).toHaveAttribute('href', '/app/sites/default');
  await expect(page.getByRole('link', { name: 'Go to your sites' })).toHaveAttribute('href', '/app');
  await page.screenshot({ path: info.outputPath('not-found.png') });

  await page.goto('/app/sites/default/settings/does-not-exist');
  await expect(page.getByRole('link', { name: 'Open Site settings' })).toHaveAttribute('href', '/app/sites/default/settings');

  // API clients keep a plain answer.
  const api = await page.request.get('/api/sites/default/no-such-endpoint');
  expect(api.status()).toBe(404);
  expect(await api.text()).toBe('Not found');
});

test('the phone drawer closes with its Close button and keeps Sign out apart at the bottom', async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await gotoReady(page, '/app/sites/default/settings');
  // The title bar is opaque, so page text scrolling under it does not show through.
  const bar = page.locator('.app-shell__mobile-bar-toggle');
  expect(await bar.evaluate(el => getComputedStyle(el).backgroundColor)).toMatch(/^rgb\(/);
  expect(await bar.evaluate(el => getComputedStyle(el).backdropFilter)).toBe('none');

  const open = page.getByRole('button', { name: 'Open navigation', exact: true });
  await open.click();
  const close = page.getByRole('button', { name: 'Close navigation', exact: true });
  await expect(close).toBeInViewport();
  await expect(close).toBeFocused();
  const box = (await close.boundingBox())!;
  expect(box.width).toBeGreaterThanOrEqual(44);
  expect(box.height).toBeGreaterThanOrEqual(44);

  // Sign out is the last item, below the account card and outside the navigation list.
  const signOut = page.getByRole('button', { name: 'Sign out', exact: true });
  await expect(signOut).toBeInViewport();
  await expect(page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name: 'Sign out' })).toHaveCount(0);
  const account = (await page.getByRole('link', { name: 'Account settings' }).boundingBox())!;
  const signOutBox = (await signOut.boundingBox())!;
  expect(signOutBox.y).toBeGreaterThan(account.y);
  await page.screenshot({ path: info.outputPath('drawer.png') });

  await close.click();
  await expect.poll(() => page.locator('.app-sidebar').evaluate(el => el.getBoundingClientRect().right)).toBeLessThanOrEqual(0);
  await expect(open).toHaveAttribute('aria-expanded', 'false');
  await expect(open).toBeFocused();
});

for (const width of [390, 1280]) test(`a review link fits its box and has a Copy button at ${width}px`, async ({ page, context }, info) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.setViewportSize({ width, height: 900 });
  await gotoReady(page, '/app/sites/default');
  await page.getByRole('button', { name: 'Share a preview', exact: true }).click();
  await page.getByRole('button', { name: 'Create review link', exact: true }).click();
  const link = page.getByRole('textbox', { name: 'Preview link' });
  await expect(link).toHaveValue(/^https?:\/\//);
  const address = await link.inputValue();
  const box = (await link.boundingBox())!, card = (await page.locator('.card').filter({ has: link }).boundingBox())!;
  expect(box.x + box.width).toBeLessThanOrEqual(card.x + card.width);
  await page.getByRole('button', { name: 'Copy link', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Copied', exact: true })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(address);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  await page.screenshot({ path: info.outputPath(`review-link-${width}.png`) });
});
