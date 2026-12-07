import { test, expect, type Page } from '@playwright/test';
import { getPartialCompositionStarter, LATEST_RENDER_VERSION } from '@typeroll/shared';
import { gotoReady } from './helpers/ready';
import { DEFAULT_MAIN, e2eStore } from './helpers/store';

// The editor's Preview runs no block scripts. The starter header's block menu
// and a before-and-after block still look as on the published page at the
// same width: a menu button on a phone, and the slider (UX audit I008, I025,
// P006, I018). Before, the phone preview showed the links squeezed beside the
// site name, broken inside words, and two pictures side by side.
test.use({ hasTouch: true });

const id = 'script-free-preview-layout';
const svg = (width: number, height: number, fill: string) => 'data:image/svg+xml;base64,' + Buffer.from(
  `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="${width}" height="${height}" fill="${fill}"/></svg>`).toString('base64');
const labels = ['Home', 'Färg i tryck – så väljer du rätt papper', 'Ny identitet för Norrsken', 'Typsnitt vi tror på 2027', 'Portfolio'];
const shots = process.env.TYPEROLL_E2E_SHOT_DIR;

async function withSite(work: () => Promise<void>) {
  const settings = `${DEFAULT_MAIN}/settings/default`;
  const header = `${DEFAULT_MAIN}/partials/header`;
  const menu = `${DEFAULT_MAIN}/menus/primary`;
  const pageDoc = `${DEFAULT_MAIN}/pages/${id}`;
  await e2eStore.set(pageDoc, { id, title: 'Portfolio', slug: id, path: `/${id}/`, status: 'draft', content_mode: 'blocks', blocks: [
    { id: 'title', type: 'core/heading', data: { text: 'Portfolio', level: 'h1' } },
    { id: 'ba', type: 'core/before_after', data: { before_image: svg(1200, 800, '#2a6f86'), after_image: svg(1000, 1000, '#6b6478'), before_label: 'Före', after_label: 'Efter' } },
  ] });
  try {
    await e2eStore.withDocument(settings, original => ({ ...original, site_name: 'UX-test 2026-12-06 iPad – Studio Fyrkant', render_version: LATEST_RENDER_VERSION }), () =>
      e2eStore.withDocument(header, () => ({ name: 'Main header', kind: 'header', content_mode: 'blocks', status: 'published',
        blocks: getPartialCompositionStarter('header', { links: [], renderVersion: LATEST_RENDER_VERSION }) }), () =>
        e2eStore.withDocument(menu, () => ({ name: 'Main menu', locations: ['primary'], items: labels.map((label, index) => ({ id: `item-${index}`, type: 'url', href: `/${index}/`, label })) }), work)));
  } finally { await e2eStore.deleteTree(pageDoc); }
}

async function openPreview(page: Page) {
  await gotoReady(page, `/app/sites/default/pages/${id}`);
  const panels = page.getByRole('navigation', { name: 'Editor panels' });
  await panels.getByRole('button', { name: 'Preview', exact: true }).click();
  return page.frameLocator('iframe[title="Preview"]');
}

async function expectPublishedLayout(page: Page, frame: ReturnType<Page['frameLocator']>) {
  const nav = frame.locator('nav[data-block="navigation_menu"]');
  await expect(nav).toHaveAttribute('data-enhanced', 'true');
  await expect(nav.getByRole('button', { name: 'Open menu' })).toBeVisible();
  for (const label of labels) await expect(frame.getByRole('link', { name: label, exact: true })).toBeHidden();
  // The site name keeps its words whole beside the button.
  const header = await frame.locator('header').first().boundingBox();
  expect(header!.height).toBeLessThan(160);
  const slider = frame.locator('[data-block="before_after"]');
  await expect(slider).toHaveAttribute('data-enhanced', '');
  await expect(slider.locator('.block-ba-handle')).toBeVisible();
  const [before, after] = await Promise.all(['.block-ba-before', '.block-ba-after'].map(pane => slider.locator(pane).boundingBox()));
  expect(before!.x).toBe(after!.x);
  expect(before!.height).toBe(after!.height);
}

/** The preview frame as it shows: its own pixels, once its images have loaded. */
async function shoot(page: Page, path: string) {
  const frame = page.locator('iframe[title="Preview"]');
  await frame.contentFrame().locator('body').evaluate(async () => {
    await Promise.all([...document.images].map(image => image.decode().catch(() => undefined)));
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  // The frame paints a moment after it reports ready; compare until two shots agree.
  await expect(async () => {
    const first = await frame.screenshot();
    expect(Buffer.compare(first, await frame.screenshot({ path }))).toBe(0);
    expect(first.length).toBeGreaterThan(8000);
  }).toPass({ timeout: 10_000 });
}

test('the editor preview at phone width shows the menu button and the slider, as published', async ({ page }, info) => {
  await withSite(async () => {
    await page.setViewportSize({ width: 390, height: 844 });
    const frame = await openPreview(page);
    await expectPublishedLayout(page, frame);
    await shoot(page, shots ? `${shots}/p006-editor-preview-phone-390.png` : info.outputPath('editor-preview-phone.png'));

    // On an iPad, the Phone preset of the preview gives the same layout.
    await page.setViewportSize({ width: 834, height: 1194 });
    await page.getByTitle(/^Phone — mobile/).filter({ visible: true }).first().click();
    await expectPublishedLayout(page, frame);
    await shoot(page, shots ? `${shots}/i008-editor-preview-ipad-phone-frame.png` : info.outputPath('editor-preview-ipad-phone.png'));
  });
});
