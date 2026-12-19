import { expect, test } from '@playwright/test';
import { authenticatePersona } from './helpers/auth';
import { waitForHydration } from './helpers/ready';
import { PORTAL_ORIGIN as origin } from './helpers/store';

// Forms are in the page before their script has started (public/form-guard.js).
test('a form sent before its script has started does not leave the page', async ({ page }) => {
  const address = `${origin}/app/settings/ai-connections`;
  await authenticatePersona(page, 'owner');
  let start = () => {};
  const started = new Promise<void>(resolve => { start = resolve; });
  await page.route('**/_astro/**/*.js', async route => { await started; await route.continue(); });
  await page.goto(address, { waitUntil: 'commit' });
  const form = page.locator('astro-island[ssr] form[aria-labelledby="api-token-heading"]');
  await form.getByLabel('Token name').fill('Too early');
  const navigations: string[] = [];
  page.on('request', request => { if (request.isNavigationRequest() && request.frame() === page.mainFrame()) navigations.push(request.url()); });
  // The guard has answered once the submit event has passed through the page.
  const prevented = await form.evaluate(element => new Promise<boolean>(resolve => {
    element.addEventListener('submit', event => resolve(event.defaultPrevented), { once: true });
    element.querySelector<HTMLButtonElement>('button[type="submit"], button:not([type])')!.click();
  }));
  expect(prevented).toBe(true);

  start();
  await waitForHydration(page);
  expect(navigations).toEqual([]);
  expect(page.url()).toBe(address);
});
