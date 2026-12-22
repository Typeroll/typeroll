/**
 * Save in the page editors' top bar (UX audit F011, F063):
 *   - a visible Save beside Publish, a disabled "Saved" when nothing is unsaved
 *   - ⌘S / Ctrl+S saves, also while a text field has focus
 *   - an undo back to the saved page leaves nothing to save
 *   - the HTML page editor has the same Save
 */
import { test, expect, type Page } from '@playwright/test';
import { gotoReady, reloadReady } from './helpers/ready';
import { DEFAULT_MAIN, e2eStore, PORTAL_ORIGIN } from './helpers/store';

const workingCopy = async (page: Page, id: string) => (await (await page.request.get(`/api/sites/default/working-copy/page/${id}`)).json()).working_copy ?? null;

test('the block editor saves from its top bar and with ⌘S', async ({ page }, info) => {
  const id = 'editor-save-button';
  const pageFile = `${DEFAULT_MAIN}/pages/${id}`;
  await e2eStore.set(pageFile, { id, title: 'Save button', slug: id, path: `/${id}/`, status: 'draft', content_mode: 'blocks', blocks: [
    { id: 'save-heading', name: 'Save heading', type: 'core/heading', data: { text: 'Before saving', level: 'h2' } },
  ] });
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await gotoReady(page, `/app/sites/default/pages/${id}`);
    const saved = page.getByRole('button', { name: 'Saved', exact: true });
    const save = page.getByRole('button', { name: 'Save draft', exact: true });
    const status = page.locator('.block-editor__status');
    await expect(saved).toBeDisabled();

    await page.getByRole('button', { name: 'Structure', exact: true }).click();
    await page.getByRole('button', { name: 'Edit Save heading', exact: true }).click();
    const field = page.getByLabel('Heading text', { exact: true });
    await field.fill('Saved from the top bar');
    await expect(save).toBeEnabled();
    await expect(status).toContainText('Unsaved changes');
    await expect(status).not.toContainText('Publish');
    // Beside Publish, in the same row.
    const saveBox = (await save.boundingBox())!;
    const publishBox = (await page.getByRole('button', { name: 'Publish', exact: true }).boundingBox())!;
    expect(Math.abs(saveBox.y - publishBox.y)).toBeLessThan(8);
    expect(saveBox.x).toBeLessThan(publishBox.x);
    await page.screenshot({ path: info.outputPath('save-unsaved.png') });
    await save.click();
    await expect(saved).toBeDisabled();
    await expect(status).toContainText('Draft. Visitors do not see it');
    await expect.poll(async () => (await e2eStore.read(pageFile)).blocks[0].data.text).toBe('Saved from the top bar');
    expect(await workingCopy(page, id)).toBeNull();

    // ⌘S (Ctrl+S) while the text field still has focus.
    await field.fill('Saved with the keyboard');
    await expect(save).toBeEnabled();
    await field.press('ControlOrMeta+s');
    await expect(saved).toBeDisabled();
    await expect.poll(async () => (await e2eStore.read(pageFile)).blocks[0].data.text).toBe('Saved with the keyboard');
    await page.screenshot({ path: info.outputPath('save-saved.png') });
  } finally {
    await page.request.delete(`/api/sites/default/working-copy/page/${id}`, { headers: { Origin: PORTAL_ORIGIN } });
    await e2eStore.deleteTree(pageFile);
  }
});

test('an undo back to the saved page leaves nothing to save', async ({ page }) => {
  const id = 'editor-save-undo';
  const pageFile = `${DEFAULT_MAIN}/pages/${id}`;
  await e2eStore.set(pageFile, { id, title: 'Undo to saved', slug: id, path: `/${id}/`, status: 'draft', content_mode: 'blocks', blocks: [
    { id: 'undo-heading', name: 'Undo heading', type: 'core/heading', data: { text: 'Only heading', level: 'h2' } },
  ] });
  try {
    await page.setViewportSize({ width: 1280, height: 720 });
    await gotoReady(page, `/app/sites/default/pages/${id}`);
    const status = page.locator('.block-editor__status');
    await page.getByRole('button', { name: 'Structure', exact: true }).click();
    await page.getByRole('button', { name: 'Edit Undo heading', exact: true }).click();
    await page.locator('.block-editor').focus();
    await page.keyboard.press('ControlOrMeta+d');
    await expect(page.locator('.block-editor__tree-row')).toHaveCount(2);
    await expect(status).toContainText('Unsaved changes');

    await page.keyboard.press('ControlOrMeta+z');
    await expect(page.locator('.block-editor__tree-row')).toHaveCount(1);
    await expect(status).not.toContainText('Unsaved changes');
    await expect(status).toContainText('Draft. Visitors do not see it');
    await expect(page.getByRole('button', { name: 'Saved', exact: true })).toBeDisabled();
    expect(await workingCopy(page, id)).toBeNull();

    // Still saved after a reload: no draft to recover.
    await reloadReady(page);
    await expect(page.getByRole('button', { name: 'Continue autosaved draft', exact: true })).toHaveCount(0);
    await expect(page.locator('.block-editor__status')).toContainText('Draft. Visitors do not see it');
  } finally {
    await page.request.delete(`/api/sites/default/working-copy/page/${id}`, { headers: { Origin: PORTAL_ORIGIN } });
    await e2eStore.deleteTree(pageFile);
  }
});

test('the HTML page editor saves from its top bar and with ⌘S', async ({ page }, info) => {
  const id = 'html-editor-save-button';
  const pageFile = `${DEFAULT_MAIN}/pages/${id}`;
  await e2eStore.set(pageFile, { id, title: 'HTML save', slug: id, path: `/${id}/`, status: 'draft', content_mode: 'html', html_content: '<h1>HTML save</h1>' });
  try {
    await page.setViewportSize({ width: 1280, height: 900 });
    await gotoReady(page, `/app/sites/default/pages/${id}`);
    const saved = page.getByRole('button', { name: 'Saved', exact: true });
    const save = page.getByRole('button', { name: 'Save draft', exact: true });
    await expect(saved).toBeDisabled();
    const title = page.getByLabel('Page title', { exact: true }).first();
    await title.fill('HTML save renamed');
    await expect(save).toBeEnabled();
    await page.screenshot({ path: info.outputPath('html-save-unsaved.png') });
    await save.click();
    await expect(saved).toBeDisabled();
    await expect.poll(async () => (await e2eStore.read(pageFile)).title).toBe('HTML save renamed');

    await title.fill('HTML saved with the keyboard');
    await expect(save).toBeEnabled();
    await title.press('ControlOrMeta+s');
    await expect(saved).toBeDisabled();
    await expect.poll(async () => (await e2eStore.read(pageFile)).title).toBe('HTML saved with the keyboard');
  } finally {
    await page.request.delete(`/api/sites/default/working-copy/page/${id}`, { headers: { Origin: PORTAL_ORIGIN } });
    await e2eStore.deleteTree(pageFile);
  }
});
