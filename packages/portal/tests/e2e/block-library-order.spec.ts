/**
 * The block library (F008, P009, I005) and the template editor's insert place (F057):
 *   - the block types come first, the site's templates and global blocks next
 *     and the organization's Collection last
 *   - a site template the collection also holds keeps both cards, each saying so
 *   - on an iPad-wide panel a collection thumbnail stays small
 *   - with nothing selected, a template whose blocks sit in one frame section
 *     gets new blocks inside that frame
 * The collection is answered by a route (with a tall thumbnail), so nothing
 * depends on what the organization has saved.
 */
import { test, expect, type Page } from '@playwright/test';
import { gotoReady } from './helpers/ready';
import { DEFAULT_MAIN, PORTAL_ORIGIN, e2eStore } from './helpers/store';

const TALL_THUMB = '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="1600"><rect width="400" height="1600" fill="#f3e8d8"/></svg>';

async function mockCollection(page: Page, twinName: string): Promise<void> {
  const entry = (id: string, name: string, extra: Record<string, unknown> = {}) => ({
    id, kind: 'section', name, category: 'E2E', source: { type: 'site', site_id: 'default' }, updated_at: '2026-01-01T00:00:00Z',
    summary: { styles: 0, block_types: 0, media: 0 }, ...extra,
  });
  await page.route(url => url.pathname === '/api/sites/default/collection', route => route.fulfill({ json: { entries: [
    entry('e2e-twin', twinName),
    entry('e2e-tall', 'Tall menu layout', { preview_url: '/e2e-collection-thumbs/tall.svg', description: 'A long menu' }),
  ] } }));
  await page.route('**/e2e-collection-thumbs/**', route => route.fulfill({ contentType: 'image/svg+xml', body: TALL_THUMB }));
}

test('the block library lists the blocks first and the Collection last, and explains twins', async ({ page }, info) => {
  const id = 'library-order';
  const twinName = `E2E library twin ${Date.now() % 100000}`;
  const pageFile = `${DEFAULT_MAIN}/pages/${id}`;
  await e2eStore.set(pageFile, { id, title: 'Library order', slug: id, path: `/${id}/`, status: 'draft', content_mode: 'blocks', blocks: [
    { id: 'intro', type: 'core/heading', data: { text: 'Intro', level: 'h2' } },
  ] });
  const created = await page.request.post('/api/sites/default/block-templates', {
    headers: { Origin: PORTAL_ORIGIN },
    data: { name: twinName, kind: 'section', blocks: [{ id: 'h', type: 'core/heading', data: { text: 'Twin', level: 'h2' } }] },
  });
  expect(created.ok()).toBe(true);
  const templateId = (await created.json()).block_template.id as string;
  try {
    await mockCollection(page, twinName);
    await page.setViewportSize({ width: 1440, height: 900 });
    await gotoReady(page, `/app/sites/default/pages/${id}`);
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    const library = page.locator('#block-editor-blocks');
    await expect(library.locator('[data-library-group="collection"]')).toBeVisible();
    const groups = await library.locator('[data-library-group]').evaluateAll(elements => elements.map(element => element.getAttribute('data-library-group')));
    expect(groups.slice(0, 3)).toEqual(['layout', 'content', 'media']);
    expect(groups.at(-1)).toBe('collection');
    expect(groups.indexOf('templates')).toBeGreaterThan(groups.indexOf('media'));

    // Both cards of the twin stay, each saying where the other one is.
    const siteCard = library.locator('[data-library-group="templates"] .block-library__item', { hasText: twinName });
    await expect(siteCard).toContainText('Also in Collection');
    const collectionCard = library.locator('[data-library-group="collection"] .block-library__item', { hasText: twinName });
    await expect(collectionCard).toContainText('Also in this site’s Templates');
    // Near namesakes say how they differ.
    await expect(library.getByRole('button', { name: 'Testimonial One quote', exact: true })).toBeVisible();
    await expect(library.getByRole('button', { name: 'Testimonials Several quotes', exact: true })).toBeVisible();

    // The search still finds blocks by the words people use, and says when nothing matches.
    const search = page.getByRole('searchbox', { name: 'Search blocks' });
    await search.fill('faq');
    await expect(library.getByRole('button', { name: 'Accordion', exact: true })).toBeVisible();
    await search.fill('zzqx');
    await expect(page.getByText('No blocks match “zzqx”.', { exact: true })).toBeVisible();
    await search.fill('');
    await page.screenshot({ path: info.outputPath('library-order-desktop.png') });

    // iPad portrait: one panel at a time; the tall thumbnail is capped.
    await page.setViewportSize({ width: 834, height: 1194 });
    const thumb = library.locator('[data-library-group="collection"] .block-library__item', { hasText: 'Tall menu layout' }).locator('img');
    await thumb.scrollIntoViewIfNeeded();
    await expect.poll(async () => (await thumb.boundingBox())?.height ?? 0).toBeGreaterThan(0);
    expect((await thumb.boundingBox())!.height).toBeLessThanOrEqual(130);
    const heading = library.getByRole('button', { name: 'Heading', exact: true });
    expect((await heading.boundingBox())!.y).toBeLessThan((await library.locator('[data-library-group="collection"]').boundingBox())!.y);
    await page.screenshot({ path: info.outputPath('library-order-ipad.png'), fullPage: true });
  } finally {
    await page.goto('about:blank');
    await page.request.delete(`/api/sites/default/block-templates/${templateId}`, { headers: { Origin: PORTAL_ORIGIN } });
    await page.request.delete(`/api/sites/default/working-copy/page/${id}`, { headers: { Origin: PORTAL_ORIGIN } });
    await e2eStore.deleteTree(pageFile);
  }
});

test('the template editor adds blocks inside the template’s frame when nothing is selected', async ({ page }) => {
  const templateFile = `${DEFAULT_MAIN}/page_templates/library-frame`;
  await e2eStore.set(templateFile, { name: 'library-frame', label: 'Framed layout', status: 'draft', created_at: '2026-01-01T00:00:00Z', blocks: [
    { id: 'frame', type: 'core/section', name: 'Title frame', data: { width: 'narrow' }, children: [
      { id: 'title', type: 'template/page_title', data: { level: 'h1' } },
      { id: 'body', type: 'template_content_slot', data: {} },
    ] },
  ] });
  const stored = async () => ((await e2eStore.read(templateFile)) as { blocks: Array<{ id: string; type: string; children?: Array<{ id: string; type: string }> }> }).blocks;
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await gotoReady(page, '/app/sites/default/templates/library-frame');
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    const placement = page.getByLabel('Insert', { exact: true });
    await expect(placement.locator('option:checked')).toHaveText('Inside “Title frame”');
    await expect(placement.locator('option')).toHaveText(['Inside “Title frame”', 'At the end of the template']);
    await page.getByRole('button', { name: 'Button', exact: true }).click();
    await expect.poll(async () => (await stored()).map(block => block.id)).toEqual(['frame']);
    await expect.poll(async () => (await stored())[0]!.children!.map(block => block.type)).toEqual(['template/page_title', 'template_content_slot', 'core/button']);

    // With a block selected, the next one goes after it, in the same frame.
    await page.getByRole('button', { name: 'Structure', exact: true }).click();
    await page.getByRole('button', { name: /^Edit Page title/ }).click();
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    await expect(placement.locator('option:checked')).toHaveText(/^After /);
    await page.getByRole('button', { name: 'Text', exact: true }).click();
    await expect.poll(async () => (await stored())[0]!.children!.map(block => block.type)).toEqual(['template/page_title', 'core/prose', 'template_content_slot', 'core/button']);
  } finally {
    await page.goto('about:blank');
    await e2eStore.deleteTree(templateFile);
  }
});
