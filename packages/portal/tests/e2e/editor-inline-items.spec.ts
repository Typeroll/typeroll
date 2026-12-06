import { test, expect } from '@playwright/test';
import { gotoReady } from './helpers/ready';
import { DEFAULT_MAIN, e2eStore, PORTAL_ORIGIN } from './helpers/store';

// An inline edit of a list item's text in the canvas is stored in that item,
// the same as an edit in the panel. Text that cannot be stored in place is not
// editable there, and a double-click on it says where it is edited.
test('an item heading edited in the canvas is stored in the item', async ({ page }) => {
  const id = 'inline-item-edit';
  const pageFile = `${DEFAULT_MAIN}/pages/${id}`;
  await e2eStore.set(pageFile, { id, title: 'Inline items', slug: id, path: `/${id}/`, status: 'draft', content_mode: 'blocks', blocks: [
    { id: 'menu', type: 'core/feature_grid', data: { items: [
      { icon: 'leaf', heading: 'Rostade rödbetor', text: '<p>Med krämig getost.</p>' },
      { icon: 'fish', heading: 'Dagens fisk', text: '<p>Stekt.</p>' },
    ] } },
  ] });
  const workingCopy = async () => JSON.stringify((await (await page.request.get(`/api/sites/default/working-copy/page/${id}`)).json()).working_copy ?? null);
  try {
    await gotoReady(page, `/app/sites/default/pages/${id}`);
    const preview = page.frameLocator('iframe[title="Preview"]');
    const heading = preview.locator('[data-edit="menu:items.0.heading"]');
    await expect(heading).toHaveText('Rostade rödbetor');
    await heading.dblclick();
    await heading.fill('Rödbetssallad med chèvre');
    await heading.press('Enter');

    await expect.poll(workingCopy).toContain('Rödbetssallad med chèvre');
    expect(await workingCopy()).toContain('Dagens fisk');
    // The canvas keeps the stored text after it reloads.
    await expect(preview.locator('[data-edit="menu:items.0.heading"]')).toHaveText('Rödbetssallad med chèvre');
    await expect(preview.locator('[data-edit="menu:items.1.heading"]')).toHaveText('Dagens fisk');

    // The body is rich text: not editable in place, and the editor says where.
    await preview.getByText('Med krämig getost.').dblclick();
    await expect(page.locator('.block-editor__clip-notice')).toContainText('Edit it in the block panel');
  } finally {
    await page.request.delete(`/api/sites/default/working-copy/page/${id}`, { headers: { Origin: PORTAL_ORIGIN } });
    await e2eStore.deleteTree(pageFile);
  }
});
