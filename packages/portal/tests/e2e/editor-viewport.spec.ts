import { test, expect, type Page } from '@playwright/test';
import { gotoReady } from './helpers/ready';
import { DEFAULT_MAIN, e2eStore } from './helpers/store';

// On a tablet the editor is exactly one viewport tall: only its panels scroll.
// A field low in the Settings panel that gets focus (as iOS does when the
// keyboard opens) must scroll that panel, never the window, so the header
// and the panel tabs stay on screen.
test.use({ hasTouch: true });

async function layout(page: Page) {
  return page.evaluate(() => ({
    scrollHeight: document.documentElement.scrollHeight,
    innerHeight: window.innerHeight,
    scrollY: window.scrollY,
    mainScroll: document.querySelector('.app-main--bare')!.scrollTop,
    editorScroll: document.querySelector('.block-editor')!.scrollTop,
    bodyScroll: document.querySelector('.block-editor__body')!.scrollTop,
    topbar: Math.round(document.querySelector('.block-editor__topbar')!.getBoundingClientRect().top),
    tabs: document.querySelector('.block-editor__mobile-nav')!.getBoundingClientRect().top,
  }));
}

test('the block editor stays one viewport tall on an iPad in portrait when a low field gets focus', async ({ page }, info) => {
  const typeId = `viewport-posts-${info.project.name}`;
  const id = `viewport-post-${info.project.name}`;
  const typeFile = `${DEFAULT_MAIN}/content_types/${typeId}`;
  const pageFile = `${DEFAULT_MAIN}/pages/${id}`;
  const details = Array.from({ length: 10 }, (_, index) => ({ name: `detail_${index}`, type: 'text', label: `Detail ${index}` }));
  await e2eStore.set(typeFile, { id: typeId, name: typeId, label_singular: 'Post', label_plural: 'Posts', route_template: `/${typeId}/{slug}`,
    fields: [{ name: 'cover', type: 'image', label: 'Cover image' }, ...details, { name: 'customer', type: 'text', label: 'Customer' }] });
  await e2eStore.set(pageFile, { id, title: 'Viewport post', slug: id, status: 'draft', content_type: typeId, content_mode: 'blocks',
    blocks: [{ id: 'heading', type: 'core/heading', data: { text: 'Viewport heading', level: 'h2' } }] });
  try {
    await page.setViewportSize({ width: 834, height: 1194 });
    await gotoReady(page, `/app/sites/default/pages/${id}`);
    await page.getByRole('button', { name: 'Page settings', exact: true }).click();
    const customer = page.getByLabel('Customer', { exact: true });
    await expect(customer).toBeAttached();

    let state = await layout(page);
    expect(state.scrollHeight).toBeLessThanOrEqual(state.innerHeight);

    await customer.focus();
    await customer.evaluate(element => element.scrollIntoView({ block: 'end' }));
    await customer.fill('Norrsken Energi');
    await expect(customer).toBeInViewport();
    state = await layout(page);
    expect(state).toMatchObject({ scrollY: 0, mainScroll: 0, editorScroll: 0, bodyScroll: 0, topbar: 0 });
    expect(state.scrollHeight).toBeLessThanOrEqual(state.innerHeight);
    expect(state.tabs).toBeGreaterThan(0);
    await expect(page.locator('.block-editor__exit')).toBeInViewport();
    await expect(page.getByRole('navigation', { name: 'Editor panels' })).toBeInViewport();

    // The window itself does not scroll either.
    await page.evaluate(() => window.scrollTo(0, 600));
    expect((await layout(page)).scrollY).toBe(0);
    await page.screenshot({ path: info.outputPath('ipad-portrait-settings.png') });
  } finally {
    await e2eStore.delete(pageFile);
    await e2eStore.delete(typeFile);
  }
});

// The header, footer and page-template editor uses the same one-panel layout
// on a tablet: full-width Structure with readable names, a real preview of
// the header on a page, and the inspector as its own panel.
test('the header editor shows one panel at a time with a preview on an iPad in portrait', async ({ page }, info) => {
  const headerFile = `${DEFAULT_MAIN}/partials/header`;
  const original = await e2eStore.get(headerFile);
  const named = (id: string, name: string, type: string, data: Record<string, unknown>, children?: unknown[]) => ({ id, name, type, data, ...(children ? { children } : {}) });
  await e2eStore.set(headerFile, { name: 'Main header', kind: 'header', content_mode: 'blocks', status: 'published', blocks: [
    named('hdr-section', 'Header section', 'core/section', {}, [
      named('hdr-container', 'Header container', 'core/container', {}, [
        named('hdr-title', 'Site name heading', 'core/heading', { text: 'Viewport Studio header', level: 'h2' }),
        named('hdr-nav', 'Navigation for desktop', 'core/navigation', { links: [{ label: 'Home', href: '/' }] }),
      ]),
    ]),
  ] });
  try {
    await page.setViewportSize({ width: 834, height: 1194 });
    await gotoReady(page, '/app/sites/default/partials/header');
    await page.screenshot({ path: info.outputPath('ipad-portrait-header-open.png') });

    const panels = page.getByRole('navigation', { name: 'Editor panels' });
    await expect(panels).toBeVisible();
    // The save model is stated where the person edits.
    await expect(page.getByText('Saves as you edit', { exact: false }).first()).toBeVisible();

    // Structure fills the width, so every name is readable in full.
    await panels.getByRole('button', { name: 'Blocks', exact: true }).click();
    await page.getByRole('button', { name: 'Structure', exact: true }).click();
    const names = page.locator('.block-editor__tree-row .block-editor__block-name');
    await expect(names).toHaveCount(4);
    for (const name of ['Header section', 'Header container', 'Site name heading', 'Navigation for desktop']) {
      const row = page.getByRole('button', { name: `Edit ${name}`, exact: true });
      await expect(row).toBeVisible();
      expect(await row.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
    }
    await expect(page.locator('#block-editor-preview')).toBeHidden();

    // The preview shows the header on a page of the site.
    await panels.getByRole('button', { name: 'Preview', exact: true }).click();
    await expect(page.locator('#block-editor-blocks')).toBeHidden();
    const preview = page.frameLocator('iframe[title="Header preview"]');
    await expect(preview.getByRole('heading', { name: 'Viewport Studio header' })).toBeVisible();
    await page.screenshot({ path: info.outputPath('ipad-portrait-header-preview.png') });

    // Selecting a block opens it in the inspector panel.
    await panels.getByRole('button', { name: 'Blocks', exact: true }).click();
    await page.getByRole('button', { name: 'Edit Site name heading', exact: true }).click();
    await panels.getByRole('button', { name: 'Edit block', exact: true }).click();
    await expect(page.getByLabel('Heading text')).toBeVisible();
    await page.getByLabel('Heading text').fill('Viewport Studio edited');
    await page.getByLabel('Heading text').press('Tab');
    await expect.poll(async () => (await e2eStore.read(headerFile)).blocks[0].children[0].children[0].data.text).toBe('Viewport Studio edited');
    await panels.getByRole('button', { name: 'Preview', exact: true }).click();
    await expect(preview.getByRole('heading', { name: 'Viewport Studio edited' })).toBeVisible();

    // Each save keeps the version before it; History restores one.
    await page.getByRole('button', { name: 'History', exact: true }).click();
    await expect(panels.getByRole('button', { name: 'History', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByRole('region', { name: 'History' }).getByRole('button', { name: 'Restore' }).first()).toBeVisible();

    // Still one viewport tall: only the panels scroll.
    const state = await page.evaluate(() => ({ scrollHeight: document.documentElement.scrollHeight, innerHeight: window.innerHeight }));
    expect(state.scrollHeight).toBeLessThanOrEqual(state.innerHeight);
    await page.screenshot({ path: info.outputPath('ipad-portrait-header-edited.png') });
  } finally {
    if (original) await e2eStore.set(headerFile, original);
    else await e2eStore.delete(headerFile);
  }
});
