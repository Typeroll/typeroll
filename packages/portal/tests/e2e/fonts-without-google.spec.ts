/** The portal and its font previews load fonts from Typeroll; the browser never contacts Google. */
import { test, expect } from '@playwright/test';
import { gotoReady } from './helpers/ready';

test('no portal page, font list or settings preview contacts Google', async ({ page }, info) => {
  const google: string[] = [];
  // Subdomains too: every font host of Google's.
  page.on('request', request => { if (/(^|\.)(googleapis|gstatic)\.com$/.test(new URL(request.url()).hostname)) google.push(request.url()); });

  await gotoReady(page, '/app/sites/default/settings?section=design');
  expect(await page.evaluate(() => document.fonts.check("16px 'Geist'"))).toBe(true);
  await expect(page.locator('iframe[title^="Typography at"]').first()).toHaveAttribute('srcdoc', /\/api\/preview-fonts\//);
  const picker = page.locator('.font-picker').first();
  await picker.getByRole('button', { name: /^Change / }).click();
  await picker.getByRole('combobox').fill('Lora');
  const option = picker.getByRole('option').filter({ hasText: 'Lora' }).first();
  await expect(option.locator('.fp-option__sample')).toHaveCSS('font-family', /Typeroll sample Lora/);
  // The bundled sample has loaded, with the sample's characters.
  await expect.poll(() => page.evaluate(() => [...document.fonts].filter(face => face.family.includes('Typeroll sample Lora')).map(face => face.status).join())).toBe('loaded');
  await page.screenshot({ path: info.outputPath('font-list.png') });
  await option.click();
  await expect.poll(() => page.locator('link[data-font-preview]').evaluateAll(links => links.map(link => new URL((link as HTMLLinkElement).href).pathname))).toContainEqual(expect.stringMatching(/^\/api\/preview-fonts\//));

  for (const path of ['', '/styles', '/fonts', '/pages/home']) await gotoReady(page, `/app/sites/default${path}`);
  expect(google).toEqual([]);
});
