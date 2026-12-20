import { test, expect, type Page } from '@playwright/test';
import { gotoReady, reloadReady } from './helpers/ready';
import { DEFAULT_MAIN, e2eStore, PORTAL_ORIGIN } from './helpers/store';

// The page editor's canvas, Structure tree and chrome: the canvas keeps the
// previous render while the next one loads (F007); empty blocks show an empty
// state and inserts say where they go (F040, I020); a page's template blocks
// show around its own in Structure (F057); a phone gets one compact top bar
// and keeps the chosen preview width (P005, P036, I025); empty buttons are not
// drawn in the canvas (I007).

type StoredBlock = { id: string; type: string; slots?: StoredBlock[][]; children?: StoredBlock[] };

async function draftBlocks(page: Page, id: string): Promise<StoredBlock[]> {
  const body = await (await page.request.get(`/api/sites/default/working-copy/page/${id}`)).json() as { working_copy?: { fields?: { blocks?: StoredBlock[] } } };
  return body.working_copy?.fields?.blocks ?? [];
}

async function cleanup(page: Page, id: string, ...files: string[]) {
  await page.goto('about:blank');
  await page.request.delete(`/api/sites/default/working-copy/page/${id}`, { headers: { Origin: PORTAL_ORIGIN } });
  await e2eStore.deleteTree(`${DEFAULT_MAIN}/pages/${id}`, ...files);
}

test('the canvas keeps the previous render, scroll position and selection while an edit loads', async ({ page }, info) => {
  const id = 'canvas-double-buffer';
  await e2eStore.set(`${DEFAULT_MAIN}/pages/${id}`, { id, title: 'Double buffer', slug: id, path: `/${id}/`, status: 'draft', content_mode: 'blocks', blocks: [
    ...Array.from({ length: 40 }, (_, index) => ({ id: `para-${index}`, type: 'core/prose', data: { html: `<p>Paragraph ${index} with enough words to take a line or two in the canvas.</p>` } })),
    { id: 'target', type: 'core/heading', data: { text: 'Original heading', level: 'h2' } },
  ] });
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await gotoReady(page, `/app/sites/default/pages/${id}`);
    const canvas = page.locator('iframe[title="Preview"]');
    const preview = page.frameLocator('iframe[title="Preview"]');
    await expect(canvas).toHaveAttribute('aria-busy', 'false');
    await preview.getByText('Original heading').click();
    await expect(page.getByLabel('Heading text', { exact: true })).toHaveValue('Original heading');
    await preview.locator('html').evaluate(() => window.scrollTo(0, 400));
    await expect.poll(() => preview.locator('html').evaluate(() => window.scrollY)).toBe(400);

    // Hold the next render back, so the loading frame can be observed.
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    await page.route('**/api/sites/default/preview/**', async route => {
      if (route.request().resourceType() === 'document') await held;
      await route.continue();
    });
    await page.getByLabel('Heading text', { exact: true }).fill('Edited heading');
    await expect(page.locator('iframe[title="Preview (updating)"]')).toHaveCount(1);
    await expect(page.locator('.block-editor__canvas-status')).toHaveText('Updating preview…');
    // The previous render stays on screen, where it was, with the selection.
    await expect(preview.getByText('Original heading')).toBeVisible();
    expect(await preview.locator('html').evaluate(() => window.scrollY)).toBe(400);
    await expect(canvas).toHaveAttribute('aria-busy', 'true');
    await page.screenshot({ path: info.outputPath('canvas-updating.png') });
    release();

    await expect(preview.getByText('Edited heading')).toBeVisible();
    await expect(page.locator('.block-editor__canvas iframe')).toHaveCount(1);
    await expect(canvas).toHaveAttribute('aria-busy', 'false');
    await expect(page.locator('.block-editor__canvas-status')).toHaveCount(0);
    expect(await preview.locator('html').evaluate(() => window.scrollY)).toBe(400);
    await expect(preview.locator('[data-block-id="target"]')).toHaveAttribute('data-tr-editor-highlight', 'selected');
  } finally {
    await cleanup(page, id);
  }
});

test('empty blocks show what to add, and inserts go where the editor says', async ({ page }, info) => {
  const id = 'canvas-empty-insert';
  await e2eStore.set(`${DEFAULT_MAIN}/pages/${id}`, { id, title: 'Empty and insert', slug: id, path: `/${id}/`, status: 'draft', content_mode: 'blocks', blocks: [
    { id: 'cols', type: 'core/columns', name: 'Two columns', data: {}, slots: [[{ id: 'left-text', type: 'core/heading', name: 'Left text', data: { text: 'Left column text', level: 'h2' } }], []] },
    { id: 'hero', type: 'core/hero', data: { heading: 'Hero heading', primary_label: 'See our work', primary_url: '/work', secondary_label: '', secondary_url: '' } },
  ] });
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await gotoReady(page, `/app/sites/default/pages/${id}`);
    const preview = page.frameLocator('iframe[title="Preview"]');
    await expect(page.locator('iframe[title="Preview"]')).toHaveAttribute('aria-busy', 'false');
    // The empty right column says so; the hero's empty secondary button is not drawn.
    await expect(preview.locator('[data-block-id="cols"] > .block-columns-col').nth(1)).toHaveAttribute('data-empty-label', 'Right');
    await expect(preview.locator('[data-block-id="hero"] .block-btn-primary')).toBeVisible();
    await expect(preview.locator('[data-block-id="hero"] .block-btn-secondary')).toBeHidden();

    // A block added while a child is selected lands next to it, in its column.
    await page.getByRole('button', { name: 'Structure', exact: true }).click();
    // A nested row is narrow: its actions cover the end of the name, so click where the name starts.
    await page.getByRole('button', { name: 'Edit Left text', exact: true }).click({ position: { x: 4, y: 8 } });
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    const placement = page.getByLabel('Insert', { exact: true });
    await expect(placement.locator('option:checked')).toHaveText('After “Left text”');
    // A search that finds nothing says so.
    const search = page.getByRole('searchbox', { name: 'Search blocks' });
    await search.fill('zzqx');
    await expect(page.getByText('No blocks match “zzqx”.', { exact: true })).toBeVisible();
    await search.fill('');
    await page.getByRole('button', { name: 'Image', exact: true }).click();
    await expect.poll(async () => (await draftBlocks(page, id))[0]?.slots?.[0]?.map(block => block.type)).toEqual(['core/heading', 'core/image']);

    // "Add block here" in the empty right column makes it the place for the next block.
    await page.getByRole('button', { name: 'Structure', exact: true }).click();
    await page.getByRole('button', { name: 'Add block here: In Right of “Two columns”', exact: true }).click();
    await expect(placement.locator('option:checked')).toHaveText('In Right of “Two columns”');
    await page.screenshot({ path: info.outputPath('insert-placement.png') });
    await page.getByRole('button', { name: 'Video', exact: true }).click();
    await expect.poll(async () => (await draftBlocks(page, id))[0]?.slots?.[1]?.map(block => block.type)).toEqual(['core/video']);

    // The new, empty video shows its name and what to add, in the canvas and the tree.
    const video = preview.locator('[data-block-type="core/video"]');
    await expect(video).toHaveAttribute('data-empty-label', 'Video');
    await expect(video).toHaveAttribute('data-empty-action', 'Add a video');
    expect((await video.boundingBox())!.height).toBeGreaterThan(60);
    await page.getByRole('button', { name: 'Structure', exact: true }).click();
    await expect(page.locator('.block-editor__tree-row', { hasText: 'Video' }).locator('.block-editor__empty-badge')).toHaveText('Empty');
    await page.screenshot({ path: info.outputPath('empty-video.png') });
  } finally {
    await cleanup(page, id);
  }
});

test('Structure shows the page’s own blocks, with its template closed below them', async ({ page }) => {
  const id = 'canvas-template-tree';
  const templateFile = `${DEFAULT_MAIN}/page_templates/tree-frame`;
  await e2eStore.setMany([
    [templateFile, { id: 'tree-frame', name: 'tree-frame', label: 'Campaign layout', status: 'published', created_at: '2026-01-01T00:00:00Z', blocks: [
      { id: 'tpl-title', type: 'core/heading', name: 'Campaign title', data: { text: 'Campaign title', level: 'h2' } },
      { id: 'slot', type: 'template_content_slot', data: {} },
      { id: 'tpl-button', type: 'core/button', name: 'Campaign button', data: { label: 'Book now', href: '/book' } },
    ] }],
    [`${DEFAULT_MAIN}/pages/${id}`, { id, title: 'Template tree', slug: id, path: `/${id}/`, status: 'draft', content_mode: 'blocks', template: 'tree-frame', blocks: [
      { id: 'own', type: 'core/heading', name: 'Own heading', data: { text: 'Own heading', level: 'h2' } },
    ] }],
  ]);
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await gotoReady(page, `/app/sites/default/pages/${id}`);
    await page.getByRole('button', { name: 'Structure', exact: true }).click();
    const blocks = page.locator('#block-editor-blocks');
    // Closed until asked for: the page is edited without its template.
    const templateTitle = blocks.getByText('Campaign title', { exact: true });
    await expect(templateTitle).toBeHidden();
    await blocks.getByText('Template “Campaign layout”', { exact: true }).click();
    await expect(templateTitle).toBeVisible();
    await expect(blocks.getByRole('link', { name: 'Edit template', exact: true })).toHaveAttribute('href', '/app/sites/default/templates/tree-frame');
    await expect(page.getByRole('list', { name: 'Template blocks: above this page’s content' })).toContainText('Campaign title');
    await expect(page.getByRole('list', { name: 'Template blocks: below this page’s content' })).toContainText('Campaign button');
    // Read-only: no edit button for the template's blocks; the page's own block keeps its own.
    await expect(page.getByRole('button', { name: 'Edit Campaign title', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Edit Own heading', exact: true })).toBeVisible();
    const order = await blocks.locator('.block-editor__template-row, .block-editor__block-name').allTextContents();
    expect(order).toEqual(['Own heading', 'Campaign title', 'Campaign button']);
  } finally {
    await cleanup(page, id, templateFile);
  }
});

for (const [width, height] of [[390, 664], [844, 390]] as const) {
  test(`a phone gets one compact top bar and keeps the chosen preview width at ${width}x${height}`, async ({ page }, info) => {
    const id = `canvas-phone-chrome-${width}`;
    await e2eStore.set(`${DEFAULT_MAIN}/pages/${id}`, { id, title: 'A long page title on a small phone screen', slug: id, path: `/${id}/`, status: 'draft', content_mode: 'blocks', blocks: [
      { id: 'heading', type: 'core/heading', data: { text: 'Phone heading', level: 'h2' } },
    ] });
    try {
      await page.setViewportSize({ width, height });
      await gotoReady(page, `/app/sites/default/pages/${id}`);
      const topbar = page.locator('.block-editor__topbar');
      expect((await topbar.boundingBox())!.height).toBeLessThanOrEqual(56);
      // No separate device bar: the preview width is a choice in the panel row.
      const panels = page.getByRole('navigation', { name: 'Editor panels' });
      await panels.getByRole('button', { name: 'Preview', exact: true }).click();
      await expect(page.locator('.block-editor__mobile-devices')).toBeHidden();
      const width_ = panels.getByLabel('Preview width', { exact: true });
      await expect(width_).toHaveValue('mobile');
      await width_.selectOption('laptop');
      await page.screenshot({ path: info.outputPath(`phone-chrome-${width}.png`) });

      // Redo and Page settings are under More actions.
      await page.getByRole('button', { name: 'More actions', exact: true }).click();
      await page.getByRole('button', { name: 'Page settings', exact: true }).click();
      await expect(page.getByLabel('Page title', { exact: true })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Page settings', exact: true })).toBeHidden();

      await reloadReady(page);
      await expect(page.getByRole('navigation', { name: 'Editor panels' }).getByLabel('Preview width', { exact: true })).toHaveValue('laptop');
    } finally {
      await cleanup(page, id);
    }
  });
}
