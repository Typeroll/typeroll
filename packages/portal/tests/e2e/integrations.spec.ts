/**
 * The Integrations page on the default site: connect a tool, use it in a form,
 * add a tool from a description file and remove it again.
 */
import { test, expect, type Page } from '@playwright/test';
import { answerConfirmation, confirmation } from './helpers/confirm';

const KEY = 'abcdef0123456789'.repeat(2) + '-us21';
const card = (page: Page, id: string) => page.locator(`[data-integration="${id}"]`);

async function openCard(page: Page, id: string) {
  // Retried: a click before the island hydrates does nothing.
  await expect(async () => {
    if (await card(page, id).locator('form').count() === 0) await card(page, id).getByRole('button', { name: /^(Connect|Edit)$/ }).click();
    await expect(card(page, id).locator('form')).toBeVisible({ timeout: 1000 });
  }).toPass({ timeout: 15_000 });
}

test('connect a tool, use it in a form and disconnect it', async ({ page }) => {
  const formId = `news${Date.now()}`;
  await page.goto('/app/sites/default/settings/integrations');
  expect(await page.evaluate(async (id) => (await fetch('/api/sites/default/forms', { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id, name: 'News', fields: [{ name: 'email', type: 'email', label: 'Email', required: true }] }) })).status, formId)).toBe(201);
  await page.getByRole('searchbox').fill('mailch');
  await expect(page.locator('[data-integration]')).toHaveCount(1);
  await openCard(page, 'mailchimp');
  const key = card(page, 'mailchimp').getByLabel('API key (forms)');
  await key.fill('not a key');
  await card(page, 'mailchimp').getByRole('button', { name: 'Save' }).click();
  await expect(card(page, 'mailchimp').getByRole('alert')).toContainText('not a valid API key');
  await key.fill(KEY);
  await card(page, 'mailchimp').getByRole('button', { name: 'Save' }).click();
  await expect(card(page, 'mailchimp').getByText('Ready for forms', { exact: true })).toBeVisible();
  await expect(card(page, 'mailchimp').getByRole('status')).toContainText('Saved. Add it to a form under Forms → Actions.');
  await expect(key).toHaveValue('');
  await page.screenshot({ path: 'test-results/integrations-connected.png' });

  await page.goto(`/app/sites/default/forms/${formId}`);
  await expect(async () => {
    await page.getByRole('tab', { name: /^Actions/ }).click();
    await expect(page.getByRole('combobox').filter({ hasText: 'Another action' })).toBeVisible({ timeout: 1000 });
  }).toPass({ timeout: 15_000 });
  await page.getByRole('combobox').filter({ hasText: 'Another action' }).selectOption('connector:mailchimp');
  await page.getByLabel('Audience ID').fill('a1b2c3d4e5');
  // The email field is chosen from the form's own fields.
  await expect(page.getByLabel('Email field')).toHaveValue('email');
  await page.screenshot({ path: 'test-results/integrations-form-action.png' });
  const saved = page.waitForResponse((r) => r.url().includes(`/forms/${formId}`) && r.request().method() !== 'GET');
  await page.getByRole('button', { name: /^Save/ }).click();
  expect((await saved).ok()).toBe(true);

  await page.goto('/app/sites/default/settings/integrations');
  await openCard(page, 'mailchimp');
  await expect(card(page, 'mailchimp').getByRole('link', { name: 'News' })).toBeVisible();
  await card(page, 'mailchimp').getByRole('button', { name: 'Disconnect' }).click();
  await expect(confirmation(page)).toContainText('1 form will stop sending');
  await answerConfirmation(page, 'Disconnect');
  await expect(card(page, 'mailchimp').getByText('Ready for forms', { exact: true })).toBeHidden();

  // The action stays, says why it does nothing, and the form can still be saved.
  await page.goto(`/app/sites/default/forms/${formId}`);
  await expect(async () => {
    await page.getByRole('tab', { name: /^Actions/ }).click();
    await expect(page.getByText('This tool is not connected, so nothing is sent.')).toBeVisible({ timeout: 1000 });
  }).toPass({ timeout: 15_000 });
  expect(await page.evaluate(async (id) => (await fetch(`/api/sites/default/forms/${id}`, { method: 'DELETE' })).ok, formId)).toBe(true);
});

test('add a tool from its description file', async ({ page }) => {
  const id = `probe_${Date.now()}`;
  const description = { schema: 1, id, name: 'Probe chat', group: 'support', connection: [{ key: 'site', label: 'Site code', pattern: '^[a-z]{2,10}$' }],
    tag: { consent: 'functional', placement: 'body_end', html: '<script async src="https://chat.example.com/{{site}}.js"></script>' } };
  // The development user is no organization member, so the organization's
  // answers are played here; connectors.test.ts covers who may do what.
  let installed = false;
  let values: Record<string, string> = {};
  const checked = (body: any) => JSON.stringify(body).includes('{{other}}') ? { status: 400, json: { error: 'tag.html uses {{other}}, which is not in connection' } } : null;
  await page.route('**/api/sites/default/integrations', async (route) => {
    const data = await (await route.fetch()).json();
    const tool = { id, name: 'Probe chat', group: 'support', source: 'organization', does: ['pages'], configured: Boolean(values.site), on_site: Boolean(values.site), in_forms: null, forms: [],
      fields: [{ key: 'site', label: 'Site code', secret: false, used_for: ['pages'], value: values.site ?? '', set: Boolean(values.site) }] };
    await route.fulfill({ json: { ...data, enabled: true, can_install: true, integrations: installed ? [...data.integrations, tool] : data.integrations } });
  });
  await page.route('**/api/orgs/integrations', async (route) => {
    const refused = checked(route.request().postDataJSON());
    if (!refused) installed = true;
    await route.fulfill(refused ?? { json: { connector: description, replaced: false } });
  });
  await page.route(`**/api/orgs/integrations/${id}`, async (route) => { installed = false; await route.fulfill({ json: { ok: true } }); });
  await page.route(`**/api/sites/default/integrations/${id}`, async (route) => {
    values = route.request().method() === 'DELETE' ? {} : route.request().postDataJSON().values;
    await route.fulfill({ json: {} });
  });
  await page.goto('/app/sites/default/settings/integrations');
  await expect(async () => {
    await page.getByRole('button', { name: 'Add another tool' }).click({ timeout: 1000 });
    await expect(page.getByLabel('Description file')).toBeVisible({ timeout: 1000 });
  }).toPass({ timeout: 15_000 });
  const file = page.getByLabel('Description file');
  await file.fill('{');
  await page.getByRole('button', { name: 'Add tool' }).click();
  await expect(page.getByRole('alert')).toContainText('not valid JSON');
  await file.fill(JSON.stringify({ ...description, tag: { ...description.tag, html: '<script>{{other}}</script>' } }));
  await page.getByRole('button', { name: 'Add tool' }).click();
  await expect(page.getByRole('alert')).toContainText('{{other}}, which is not in connection');
  await file.fill(JSON.stringify(description));
  await page.getByRole('button', { name: 'Add tool' }).click();
  // The new tool opens, ready to be connected.
  await card(page, id).getByLabel('Site code').fill('abc');
  await card(page, id).getByRole('button', { name: 'Save' }).click();
  await expect(card(page, id).getByText('On pages', { exact: true })).toBeVisible();
  // No form uses it, so disconnecting asks nothing; removing it does.
  await card(page, id).getByRole('button', { name: 'Disconnect' }).click();
  await expect(card(page, id).getByText('On pages', { exact: true })).toBeHidden();
  await card(page, id).getByRole('button', { name: 'Remove tool' }).click();
  await answerConfirmation(page, /^Remove /);
  await expect(card(page, id)).toHaveCount(0);
});
