import { test, expect, type Page } from '@playwright/test';
import { gotoReady } from './helpers/ready';
import { DEFAULT_MAIN, e2eStore, PORTAL_ORIGIN } from './helpers/store';

// A block selected in the canvas is deleted with Delete/Backspace and
// duplicated with ⌘D/Ctrl+D, as in the Structure tree; the inspector has a
// Delete button. Deleting asks nothing: the notice offers Undo.
const id = 'editor-delete';
const pageFile = `${DEFAULT_MAIN}/pages/${id}`;

async function blockIds(page: Page): Promise<string[]> {
  const body = await (await page.request.get(`/api/sites/default/working-copy/page/${id}`)).json() as { working_copy?: { fields?: { blocks?: Array<{ id: string }> } } };
  return (body.working_copy?.fields?.blocks ?? []).map(block => block.id);
}

test.beforeEach(async () => {
  await e2eStore.set(pageFile, { id, title: 'Delete blocks', slug: id, path: `/${id}/`, status: 'draft', content_mode: 'blocks', blocks: [
    { id: 'keep', type: 'core/heading', data: { text: 'Keep this heading', level: 'h2' } },
    { id: 'drop', type: 'core/heading', data: { text: 'Delete this heading', level: 'h2' } },
  ] });
});

test.afterEach(async ({ page }) => {
  await page.request.delete(`/api/sites/default/working-copy/page/${id}`, { headers: { Origin: PORTAL_ORIGIN } });
  await e2eStore.deleteTree(pageFile);
});

test('Delete in the canvas deletes the selected block without asking, and Undo restores it', async ({ page }) => {
  let dialogs = 0;
  page.on('dialog', dialog => { dialogs += 1; void dialog.dismiss(); });
  await gotoReady(page, `/app/sites/default/pages/${id}`);
  const preview = page.frameLocator('iframe[title="Preview"]');
  await preview.getByText('Delete this heading').click();
  await expect(page.getByLabel('Heading text', { exact: true })).toHaveValue('Delete this heading');
  await preview.locator('body').press('Delete');

  const notice = page.locator('.block-editor__clip-notice');
  await expect(notice).toContainText('Deleted Delete this heading.');
  await expect.poll(() => blockIds(page)).toEqual(['keep']);
  await expect(preview.getByText('Delete this heading')).toHaveCount(0);
  expect(dialogs).toBe(0);

  await notice.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect.poll(() => blockIds(page)).toEqual(['keep', 'drop']);
  await expect(preview.getByText('Delete this heading')).toBeVisible();
});

test('⌘D in the canvas duplicates the selected block and the inspector deletes it', async ({ page }) => {
  await gotoReady(page, `/app/sites/default/pages/${id}`);
  const preview = page.frameLocator('iframe[title="Preview"]');
  await preview.getByText('Keep this heading').click();
  await expect(page.getByLabel('Heading text', { exact: true })).toHaveValue('Keep this heading');
  await preview.locator('body').press('ControlOrMeta+d');
  await expect.poll(async () => (await blockIds(page)).length).toBe(3);

  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect.poll(async () => (await blockIds(page)).length).toBe(2);
  await expect(page.locator('.block-editor__clip-notice')).toContainText('Deleted Keep this heading.');
});
