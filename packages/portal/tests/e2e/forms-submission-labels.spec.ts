/**
 * P035 / P026: a submission names its answers by field label (the field name
 * stays beside it) and shows the consent wording the visitor agreed to; the
 * field builder names types in words; a new form asks for its name first and
 * suggests the ID from it.
 */
import { test, expect } from '@playwright/test';
import { gotoReady } from './helpers/ready';
import { DEFAULT_SITE, e2eStore } from './helpers/store';

test('submissions show labels and the consent wording; new forms start with the name', async ({ page }) => {
  const id = `e2elabels${Date.now()}`;
  const formDoc = `${DEFAULT_SITE}/forms/${id}`;
  await e2eStore.set(formDoc, {
    name: 'Anmälan', actions: [], created_at: new Date().toISOString(),
    steps: [{ id: 'main', blocks: [
      { id: 'n', type: 'form/text', data: { name: 'namn', label: 'Namn', required: true } },
      { id: 'c', type: 'form/consent', data: { name: 'samtycke', text: 'Jag godkänner att ni sparar <a href="/integritet/">mina uppgifter</a>.' } },
    ] }],
  });
  try {
    const tokenResponse = await page.request.get(`/api/sites/default/forms/${id}/token`);
    expect(tokenResponse.ok()).toBe(true);
    const { token } = await tokenResponse.json() as { token: string };
    const submitted = await page.request.post('/api/forms/submit', {
      data: { token, data: { namn: 'Eva', samtycke: 'yes', _protocol: '1', _hp: '' } },
    });
    await expect(submitted.json()).resolves.toMatchObject({ ok: true, done: true });

    await page.setViewportSize({ width: 390, height: 844 });
    await gotoReady(page, `/app/sites/default/forms/${id}`);
    // Field types read as words, with the wire value unchanged.
    const consentType = page.getByRole('combobox', { name: 'Type' }).nth(1);
    await expect(consentType).toHaveValue('gdpr_consent');
    await expect(consentType.locator('option:checked')).toHaveText('Consent checkbox');
    expect((await consentType.boundingBox())!.height).toBeGreaterThanOrEqual(40);

    const toggle = page.getByRole('button', { name: /Submission.*Eva/ });
    await expect(async () => {
      await page.getByRole('tab', { name: /^Submissions$/ }).click();
      await expect(toggle).toBeVisible({ timeout: 1000 });
    }).toPass({ timeout: 15_000 });
    await toggle.click();
    const name = page.locator('.submission-data__row[data-field="namn"]');
    await expect(name.locator('dt')).toHaveText('Namnnamn');
    await expect(name.locator('dt')).toHaveAttribute('title', 'Field name: namn');
    await expect(name.locator('dd')).toHaveText('Eva');
    const consent = page.locator('.submission-data__row[data-field="samtycke"]');
    await expect(consent.locator('dt')).toHaveText('Consentsamtycke');
    await expect(consent.locator('dd')).toHaveText('yesConsent text on the saved form: “Jag godkänner att ni sparar mina uppgifter.”');

    // The Forms list: words spaced around links, name before ID, ID from the name.
    await gotoReady(page, '/app/sites/default/forms?new=1');
    await expect(page.locator('.app-header p')).toContainText('Email actions need an email connector.');
    const labels = await page.locator('form.card .field > span:first-child').allTextContents();
    expect(labels.slice(0, 2)).toEqual(['Name', 'ID']);
    await page.getByPlaceholder('Contact form', { exact: true }).fill('Höstmöte 2027');
    await expect(page.getByPlaceholder('contact', { exact: true })).toHaveValue('hostmote-2027');
  } finally {
    const submissions = await e2eStore.list<{ form_id?: string }>(`${DEFAULT_SITE}/submissions`);
    await e2eStore.delete(...submissions.filter((doc) => doc.form_id === id).map((doc) => `${DEFAULT_SITE}/submissions/${doc.id}`));
    await e2eStore.deleteTree(formDoc);
  }
});
