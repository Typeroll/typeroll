import { test, expect } from '@playwright/test';
import { gotoReady } from './helpers/ready';
import { stubPublishingReady } from './helpers/publishing';

for (const width of [390, 1280]) test(`retries the same failed verification twice at ${width}px`, async ({ page }, info) => {
  let attempts = 0, polls = 0, ready = false;
  const bodies: unknown[] = [];
  const failed = { id: 'retry-test', status: 'failed', phase: 'failed', error: 'Public verification timed out.', failure: { code: 'publication_observation_timeout' } };
  await page.route('**/api/sites/default/deploy', async route => {
    if (route.request().method() === 'POST') {
      bodies.push(route.request().postDataJSON()); attempts++;
      return route.fulfill({ json: { job_id: 'retry-test', verification_only: true } });
    }
    return route.fulfill({ json: { can_publish: true, latest_job: ready ? { ...failed, status: 'succeeded', failure: null } : failed } });
  });
  await page.route('**/api/sites/default/deploys/retry-test', route => {
    polls++;
    return route.fulfill({ json: attempts === 1 ? failed : { id: 'retry-test', status: ready ? 'succeeded' : 'running', phase: ready ? 'live' : 'retrying public verification' } });
  });
  await stubPublishingReady(page);
  await page.setViewportSize({ width, height: 900 });
  await gotoReady(page, '/app/sites/default');
  const retry = page.getByRole('button', { name: 'Retry verification', exact: true });
  await expect(retry).toBeVisible();
  await retry.scrollIntoViewIfNeeded();
  await expect(retry).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: info.outputPath(`retry-${width}.png`) });
  await retry.click();
  await expect.poll(() => polls).toBe(1);
  await expect(retry).toBeVisible();
  await retry.click();
  await expect.poll(() => polls).toBeGreaterThanOrEqual(2);
  await expect(page.getByRole('button', { name: 'retrying public verification…', exact: true })).toBeDisabled();
  expect(bodies).toEqual([{ retry_verification_job_id: 'retry-test' }, { retry_verification_job_id: 'retry-test' }]);
  ready = true;
  await expect(retry).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Published ✓', exact: true })).toBeVisible({ timeout: 6000 });
});

for (const width of [390, 1280]) test(`offers only a verification retry for a stale upstream cache at ${width}px`, async ({ page }, info) => {
  const bodies: unknown[] = [];
  const failed = { id: 'cache-test', status: 'failed', phase: 'failed', error: 'Cloudflare still serves the removed file https://www.example.com/media/old.svg from a cache above the example.com zone, while the same URL with a fresh cache key returns HTTP 404: the deployment is correct.', render_report: { rendered: 262, reused: 0 }, failure: { code: 'publication_cache_refresh_failed' }, cache_recovery: { state: 'failed', layer: 'upstream_cache', variant_status: 404, zone_id: 'zone', zone_name: 'example.com' } };
  await page.route('**/api/sites/default/deploy', route => {
    if (route.request().method() === 'POST') {
      bodies.push(route.request().postDataJSON());
      return route.fulfill({ json: { job_id: 'cache-test', verification_only: true } });
    }
    return route.fulfill({ json: { can_publish: true, latest_job: failed } });
  });
  await page.route('**/api/sites/default/deploys/cache-test', route => route.fulfill({ json: { id: 'cache-test', status: 'running', phase: 'retrying public verification' } }));
  await stubPublishingReady(page);
  await page.setViewportSize({ width, height: 900 });
  await gotoReady(page, '/app/sites/default');
  const retry = page.getByRole('button', { name: 'Retry verification', exact: true });
  await expect(retry).toBeVisible();
  await expect(page.getByRole('button', { name: 'Refresh domain cache…', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Rebuild…', exact: true })).toBeVisible();
  await retry.scrollIntoViewIfNeeded();
  await expect(retry).toBeInViewport({ ratio: 1 });
  await expect(page.locator('.deploy-banner__text')).toHaveText('Publication needs attention — final verification is incomplete.');
  await expect(page.getByRole('alert')).toContainText('Retry verification without rebuilding.');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath(`cache-recovery-${width}.png`) });
  await retry.click();
  await expect.poll(() => bodies.length).toBe(1);
  expect(bodies).toEqual([{ retry_verification_job_id: 'cache-test' }]);
  await expect(page.getByRole('button', { name: 'retrying public verification…', exact: true })).toBeDisabled();
});

for (const width of [390, 1280]) test(`reports live unverified output and resumes only verification at ${width}px`, async ({ page }, info) => {
  const bodies: unknown[] = [];
  const failed = { id: 'runner-start', status: 'failed', phase: 'failed', error: 'The verification runner could not start.', failure: { code: 'shared_runner_start_failed' },
    serving: { state: 'live_unverified', url: 'https://example.com', publication_id: 'a'.repeat(64), observed_publication: 'a'.repeat(64), checked_at: '2026-11-18T08:00:00Z' } };
  await page.route('**/api/sites/default/deploy', route => {
    if (route.request().method() === 'POST') { bodies.push(route.request().postDataJSON()); return route.fulfill({ json: { job_id: failed.id, verification_only: true } }); }
    return route.fulfill({ json: { can_publish: true, latest_job: failed } });
  });
  await page.route('**/api/sites/default/deploys/runner-start', route => route.fulfill({ json: { ...failed, status: 'running', phase: 'verifying static output' } }));
  await stubPublishingReady(page); await page.setViewportSize({ width, height: 900 });
  await gotoReady(page, '/app/sites/default');
  await expect(page.locator('.deploy-banner__text')).toHaveText('The new publication is live — final verification is incomplete.');
  const retry = page.getByRole('button', { name: 'Retry verification', exact: true });
  await expect(retry).toBeVisible();
  await expect(page.getByRole('alert')).toContainText('Retry verification without rebuilding.');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath(`live-unverified-${width}.png`) });
  await retry.click();
  expect(bodies).toEqual([{ retry_verification_job_id: failed.id }]);
  await expect(page.getByRole('button', { name: 'verifying static output…', exact: true })).toBeDisabled();
});
