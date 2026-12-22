/**
 * Secrets that never pass through a conversation: an email account prepared
 * over the API waits for its key on the portal page, and a link opens the form
 * for a new API key in the right organization.
 */
import { test, expect } from '@playwright/test';
import { authenticatePersona } from './helpers/auth';

const EMAIL = '/api/sites/default/integrations/email';

test('a person finishes an email account that was prepared without its key', async ({ page, request }) => {
  const headers = { Origin: new URL(test.info().project.use.baseURL!).origin };
  const created = await page.request.post('/api/sites/default/api-keys', { headers, data: { name: 'e2e prepared email' } });
  const { token } = await created.json();
  const prepared = await request.put('/api/v1/sites/default/integrations/email', { headers: { Authorization: `Bearer ${token}` },
    data: { type: 'postmark', from: 'Acme <hello@acme.test>', reply_to: 'support@acme.test', config: { message_stream: 'forms' }, enter_secrets_in_portal: true } });
  expect(prepared.status(), await prepared.text()).toBe(200);
  const { enter_secrets_url } = (await prepared.json()).prepared_email;
  try {
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(new URL(enter_secrets_url).pathname);
      const notice = page.getByRole('region', { name: 'Prepared settings are waiting for you' });
      await expect(notice).toContainText('without its server token. Check the provider and the sender');
      await expect(page.getByLabel('From')).toHaveValue('Acme <hello@acme.test>');
      await expect(page.getByLabel(/Server token/i)).toHaveValue('');
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/email-${width}.png`, fullPage: true });
    }
    // Saving without the key is refused, and the prepared settings stay.
    await page.getByRole('button', { name: 'Save connector' }).click();
    await expect(page.getByRole('alert')).toContainText(/server token is required/i);
    await page.getByLabel(/Server token/i).fill('synthetic-token');
    await page.getByRole('button', { name: 'Save connector' }).click();
    await expect(page.getByRole('status')).toHaveText('Saved.');
    await expect(page.getByRole('heading', { name: 'Prepared settings are waiting for you' })).toHaveCount(0);
    await page.reload();
    await expect(page.getByText('An outgoing email account is connected.')).toBeVisible();
    expect(await (await page.request.get(EMAIL)).json()).not.toHaveProperty('prepared_email');
  } finally {
    await page.request.delete(EMAIL, { headers });
    await page.request.delete(`/api/sites/default/api-keys/${token.split('_')[2]}`, { headers });
  }
});

test('a link opens the form for a new organization key, and only in its own organization', async ({ page }) => {
  await authenticatePersona(page, 'owner');
  await page.goto('/app/settings/api-keys?new=1&org=e2e-core&name=Website%20mail');
  await expect(page.getByPlaceholder(/Key name/)).toHaveValue('Website mail');
  await expect(page.getByRole('button', { name: 'Create', exact: true })).toBeVisible();
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/key.png` });
  await page.goto('/app/settings/api-keys?new=1&org=someone-else&name=Website%20mail');
  await expect(page.getByRole('alert')).toContainText('another organization');
  await expect(page.getByPlaceholder(/Key name/)).toHaveCount(0);
});
