/**
 * F037 / P027: the Form block's inspector lists the site's forms by name
 * instead of asking for the id from create_form, flags a stored id that
 * matches no form, and links to Forms to create one.
 */
import { test, expect } from '@playwright/test';
import { gotoReady } from './helpers/ready';
import { DEFAULT_MAIN, DEFAULT_SITE, e2eStore } from './helpers/store';

test('the Form block picks one of the site\'s forms by name and flags an unknown id', async ({ page }) => {
  const id = `e2epicker${Date.now()}`;
  const formDoc = `${DEFAULT_SITE}/forms/${id}`;
  const pageDoc = `${DEFAULT_MAIN}/pages/${id}`;
  await e2eStore.set(formDoc, {
    name: 'Picker signup', actions: [], created_at: new Date().toISOString(), submit_text: 'Send signup',
    steps: [{ id: 'main', blocks: [{ id: 'email', type: 'form/email', data: { name: 'email', label: 'Email', required: true } }] }],
  });
  await e2eStore.set(pageDoc, {
    id, title: 'Form picker', slug: id, status: 'draft', content_mode: 'blocks',
    blocks: [{ id: 'form', type: 'core/form', data: { form_id: `${id}-typo` } }],
  });
  try {
    await page.setViewportSize({ width: 1440, height: 1000 });
    await gotoReady(page, `/app/sites/default/pages/${id}`);
    await page.getByRole('button', { name: 'Structure', exact: true }).click();
    await page.getByRole('button', { name: /^Edit /, exact: false }).first().click();

    const picker = page.getByRole('combobox', { name: 'Form', exact: true });
    await expect(picker).toHaveValue(`${id}-typo`);
    await expect(picker.locator('option:checked')).toHaveText(`${id}-typo (not found)`);
    await expect(page.locator('[data-form-picker-note="not-found"]')).toBeVisible();
    await expect(page.getByText('create_form')).toHaveCount(0);
    await expect(page.locator('[data-form-picker-link="create"]')).toHaveAttribute('href', '/app/sites/default/forms?new=1');

    await picker.selectOption({ label: 'Picker signup' });
    await expect(picker).toHaveValue(id);
    await expect(page.locator('[data-form-picker-note="not-found"]')).toHaveCount(0);
    await expect(page.locator('[data-form-picker-note="submit-text"]')).toContainText('Send signup');
    await expect(page.locator('[data-form-picker-link="edit"]')).toHaveAttribute('href', `/app/sites/default/forms/${id}`);
    await expect(page.getByText('Leave empty to use the button text set on the form.')).toBeVisible();
    await expect(page.frameLocator('iframe[title="Preview"]').getByRole('button', { name: 'Send signup' })).toBeVisible();

    // "Create form…" opens the new-form panel at once.
    await gotoReady(page, '/app/sites/default/forms?new=1');
    await expect(page.getByRole('heading', { name: 'New form' })).toBeVisible();
  } finally {
    await e2eStore.deleteTree(pageDoc);
    await e2eStore.deleteTree(formDoc);
  }
});
