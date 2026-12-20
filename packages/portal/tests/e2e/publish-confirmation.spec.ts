/** Publishing asks in the page: where the site goes, what happens, and a way back. */
import { test, expect } from '@playwright/test';
import { gotoReady } from './helpers/ready';

const TEST_ADDRESS = 'https://site-1d26113688340fae.sites.example.com';
const queued = { id: 'queued', status: 'running', phase: 'waiting for 1 other build in this organization (queued 1 min)',
  build_progress: { status: 'queued', attempt: 1, step: 'build', completed: 0, total: 0,
    queue: { state: 'waiting_for_other_builds', message: 'waiting for 1 other build in this organization (queued 1 min)', queued_for_seconds: 75, provider: 'cloudflare', ahead: 1 } } };

for (const [width, height] of [[390, 844], [1024, 768], [1280, 900]]) test(`the Overview deploy names the test address and shows the queue at ${width}px`, async ({ page }, info) => {
  page.on('dialog', dialog => { throw new Error(`unexpected browser dialog: ${dialog.message()}`); });
  await page.route('**/api/sites/default/publishing*', route => route.fulfill({ json: { ready: true, mode: 'customer_git', required: [],
    publication: { production: false, live_domains: [], targets: [TEST_ADDRESS] } } }));
  const posts: unknown[] = [];
  await page.route('**/api/sites/default/deploy', route => {
    if (route.request().method() !== 'POST') return route.fulfill({ json: { latest_job: null, active_job: null } });
    posts.push(route.request().postDataJSON());
    return route.fulfill({ json: { jobId: 'queued' } });
  });
  await page.route('**/api/sites/default/deploys/queued', route => route.fulfill({ json: queued }));
  await page.setViewportSize({ width, height });
  await gotoReady(page, '/app/sites/default');

  const deploy = page.locator('.deploy-banner button').first();
  await expect(deploy).toBeEnabled();
  await deploy.click();
  const question = page.getByRole('dialog', { name: 'Publish the site?' });
  await expect(question).toBeVisible();
  await expect(question).toContainText('site-1d26113688340fae.sites.example.com');
  await expect(question).toContainText('not a live website yet');
  await expect(question).not.toContainText('production');
  await page.screenshot({ path: info.outputPath(`confirm-${width}.png`) });
  for (const button of await question.getByRole('button').all()) {
    const box = (await button.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(width);
  }

  await question.getByRole('button', { name: 'Cancel' }).click();
  await expect(question).toHaveCount(0);
  expect(posts).toEqual([]);
  await expect(deploy).toBeFocused();

  await deploy.click();
  await page.getByRole('dialog', { name: 'Publish the site?' }).getByRole('button', { name: 'Publish', exact: true }).click();
  await expect(page.locator('.deploy-banner')).toContainText('1 other build is ahead of this one');
  await expect(deploy).toHaveText('Waiting for 1 other build…');
  expect(posts).toEqual([{ environment: 'production' }]);
  // The label fits its button: nothing is cut off.
  expect(await deploy.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.locator('.deploy-banner').screenshot({ path: info.outputPath(`queued-${width}.png`) });
});

test('Escape closes the question without publishing', async ({ page }) => {
  await page.route('**/api/sites/default/publishing*', route => route.fulfill({ json: { ready: true, mode: 'customer_git', required: [], publication: { production: false, live_domains: [], targets: [TEST_ADDRESS] } } }));
  const posts: unknown[] = [];
  await page.route('**/api/sites/default/deploy', route => {
    if (route.request().method() === 'POST') posts.push(route.request().postDataJSON());
    return route.fulfill({ json: { latest_job: null, active_job: null } });
  });
  await gotoReady(page, '/app/sites/default');
  await page.locator('.deploy-banner button').first().click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(posts).toEqual([]);
});

for (const width of [390, 1280]) test(`a running publication lets one more wait, at ${width}px`, async ({ page }, info) => {
  await page.route('**/api/sites/default/publishing*', route => route.fulfill({ json: { ready: true, mode: 'customer_git', required: [],
    publication: { production: false, live_domains: [], targets: [TEST_ADDRESS] } } }));
  const running = { id: 'first', status: 'running', phase: 'building' };
  let posts = 0;
  await page.route('**/api/sites/default/deploy', route => {
    if (route.request().method() !== 'POST') return route.fulfill({ json: { latest_job: running, active_job: running } });
    posts++;
    return route.fulfill({ json: { ok: true, jobId: 'next', joined: false, waiting_for_job_id: 'first' } });
  });
  await page.route('**/api/sites/default/deploys/first', route => route.fulfill({ json: running }));
  await page.route('**/api/sites/default/deploys/next', route => route.fulfill({ json: { id: 'next', status: 'queued', phase: 'waiting for the previous publication', waiting_for_job_id: 'first' } }));
  await page.setViewportSize({ width, height: 844 });
  await gotoReady(page, '/app/sites/default');

  const banner = page.locator('.deploy-banner'), next = banner.getByRole('button', { name: 'Publish later changes too' });
  await expect(next).toBeVisible();
  const box = (await next.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(width);
  await banner.screenshot({ path: info.outputPath(`running-${width}.png`) });

  await next.click();
  await page.getByRole('dialog').getByRole('button', { name: 'Publish', exact: true }).click();
  await expect(banner).toContainText('starts when the one before it has finished');
  await expect(next).toHaveCount(0);
  expect(posts).toBe(1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await banner.screenshot({ path: info.outputPath(`waiting-${width}.png`) });
});
