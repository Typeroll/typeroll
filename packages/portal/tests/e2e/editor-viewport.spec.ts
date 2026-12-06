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
