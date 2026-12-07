import { test, expect, type Page } from '@playwright/test';
import { gotoReady } from './helpers/ready';
import { DEFAULT_MAIN, e2eStore } from './helpers/store';

// The template and global block editor deletes a block without asking, as the
// page editor does: Delete/Backspace on the selected block or the Delete
// button in the block panel, then Undo in the notice. A field edit typed just
// before the deletion is saved first, and Backspace in a text field only edits
// the text.
const partialFile = `${DEFAULT_MAIN}/partials/delete-strip`;
const templateFile = `${DEFAULT_MAIN}/page_templates/delete-layout`;
const heading = (id: string, text: string) => ({ id, type: 'core/heading', data: { text, level: 'h2' } });

async function storedBlocks(file: string): Promise<Array<{ id: string; data: Record<string, unknown> }>> {
  return ((await e2eStore.read(file)) as { blocks?: Array<{ id: string; data: Record<string, unknown> }> }).blocks ?? [];
}

function countDialogs(page: Page): () => number {
  let dialogs = 0;
  page.on('dialog', dialog => { dialogs += 1; void dialog.dismiss(); });
  return () => dialogs;
}

test.beforeEach(async () => {
  await e2eStore.setMany([
    [partialFile, { name: 'Delete strip', kind: 'free', content_mode: 'blocks', status: 'published', blocks: [heading('keep', 'Keep this heading'), heading('drop', 'Delete this heading')] }],
    [templateFile, { name: 'delete-layout', label: 'Delete layout', status: 'published', created_at: '2026-01-01T00:00:00Z', blocks: [heading('tpl-keep', 'Template title'), heading('tpl-drop', 'Template note'), { id: 'slot', type: 'template_content_slot', data: {} }] }],
  ]);
});

test.afterEach(async () => {
  await e2eStore.deleteTree(partialFile, templateFile);
});

test('Delete removes the selected block of a global block without asking, and Undo restores it', async ({ page }) => {
  const dialogs = countDialogs(page);
  await gotoReady(page, '/app/sites/default/partials/delete-strip');
  await page.getByRole('button', { name: 'Structure', exact: true }).click();
  await page.getByRole('button', { name: 'Edit Delete this heading', exact: true }).click();
  await expect(page.getByLabel('Heading text', { exact: true })).toHaveValue('Delete this heading');

  // Backspace in a text field edits the text, not the block tree.
  // End does not move the caret in a macOS text field: place it at the end directly.
  await page.getByLabel('Heading text', { exact: true }).evaluate((input: HTMLInputElement) => { input.focus(); input.setSelectionRange(input.value.length, input.value.length); });
  await page.getByLabel('Heading text', { exact: true }).press('Backspace');
  await expect(page.getByLabel('Heading text', { exact: true })).toHaveValue('Delete this headin');
  await expect.poll(async () => (await storedBlocks(partialFile)).map(block => block.id)).toEqual(['keep', 'drop']);

  await page.getByRole('button', { name: 'Edit Delete this headin', exact: true }).focus();
  await page.keyboard.press('Delete');
  const notice = page.locator('.block-editor__clip-notice');
  await expect(notice).toContainText('Deleted Delete this headin.');
  await expect.poll(async () => (await storedBlocks(partialFile)).map(block => block.id)).toEqual(['keep']);
  expect(dialogs()).toBe(0);

  await notice.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect.poll(async () => (await storedBlocks(partialFile)).map(block => block.id)).toEqual(['keep', 'drop']);
  await expect(page.getByRole('button', { name: 'Edit Delete this headin', exact: true })).toBeVisible();
});

test('the block panel deletes a template block after saving an edit typed just before', async ({ page }) => {
  const dialogs = countDialogs(page);
  await gotoReady(page, '/app/sites/default/templates/delete-layout');
  await page.getByRole('button', { name: 'Structure', exact: true }).click();
  await page.getByRole('button', { name: 'Edit Template note', exact: true }).click();
  await page.getByLabel('Heading text', { exact: true }).fill('Template note edited');
  // Delete at once, inside the field's autosave delay.
  await page.getByRole('button', { name: 'Delete', exact: true }).click();

  const notice = page.locator('.block-editor__clip-notice');
  await expect(notice).toContainText('Deleted Template note edited.');
  await expect.poll(async () => (await storedBlocks(templateFile)).map(block => block.id)).toEqual(['tpl-keep', 'slot']);
  expect(dialogs()).toBe(0);

  await notice.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect.poll(async () => (await storedBlocks(templateFile)).find(block => block.id === 'tpl-drop')?.data.text).toBe('Template note edited');

  // ⌘D / Ctrl+D duplicates the selected block; Undo after a later change points elsewhere.
  await page.getByRole('button', { name: 'Edit Template title', exact: true }).click();
  await page.keyboard.press('Backspace');
  await expect(notice).toContainText('Deleted Template title.');
  await page.getByRole('button', { name: 'Edit Template note edited', exact: true }).click();
  await page.keyboard.press('ControlOrMeta+d');
  await expect.poll(async () => (await storedBlocks(templateFile)).length).toBe(3);
  await notice.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(notice).toContainText('Undo no longer applies');
  expect((await storedBlocks(templateFile)).some(block => block.id === 'tpl-keep')).toBe(false);
});
