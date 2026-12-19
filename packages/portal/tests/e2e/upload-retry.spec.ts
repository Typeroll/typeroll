import { test, expect, type Page } from '@playwright/test';
import { gotoReady } from './helpers/ready';
import { stubPublishingReady } from './helpers/publishing';
import { authenticatePersona } from './helpers/auth';

// Retrying a failed publication without building it (P37) from the site
// overview, Recent deploys and the editor's Publish menu. The publications are
// stubbed; whether this person may publish (can_publish) comes from the real
// deploy route, so the persona's real capability decides.
// The personas' fixture site (config/e2e-personas.json): the owner may publish, the editor may not.
const SITE = 'e2e-core-site';
const SCREENSHOTS = '/Volumes/DevData/Repos/temp/upload-retry-screenshots';
const recovery = (uploaded_parts: number, uploading_again: boolean) => ({ kept: true, parts: 3, files: 2400, uploaded_parts, uploading_again, upload_retries: 0,
  message: uploading_again ? 'The upload stopped, so the build engine uploads the same built site again without building it. Parts that already arrived are skipped. Keep waiting; the live site is unchanged.'
    : 'The built site is kept until its upload succeeds, so a stopped upload is retried without building.' });
const failed = {
  id: 'upload-retry-test', status: 'failed', phase: 'failed', version_id: 'main', started_at: '2026-12-16T08:00:00Z', finished_at: '2026-12-16T08:20:00Z',
  error: 'The build failed while uploading the built site: build storage did not accept the built site.',
  failure: { code: 'artifact_artifact_upload_failed', retry: { without_build: true, action: 'retry_publication_upload', rest: 'POST /api/v1/sites/{site_id}/deploy', body: { retry_upload_job_id: 'upload-retry-test' }, scope: 'upload' } },
  // The job list carries the kept site's part count (GET /deploy), so it shows before any poll.
  upload_recovery: recovery(1, false),
};
const verificationFailed = { id: 'verification-retry-test', status: 'failed', phase: 'failed', version_id: 'main', started_at: '2026-12-16T08:00:00Z',
  error: 'Public verification timed out.', failure: { code: 'publication_observation_timeout' } };
const uploading = (uploaded_parts: number) => ({
  id: failed.id, status: 'running', phase: 'retrying the upload of the built site', version_id: 'main',
  build_progress: { status: 'running', attempt: 1, step: 'artifact', completed: 0, total: 0, upload_recovery: recovery(uploaded_parts, true) },
});

/** The real GET /deploy answer (with its can_publish) showing the stubbed failed publication, also in Recent deploys. */
async function stubFailedPublication(page: Page, job: object, onPost: (body: unknown) => { status: number; json: unknown }) {
  await page.route(`**/api/sites/${SITE}/deploy`, async route => {
    if (route.request().method() === 'POST') { const answer = onPost(route.request().postDataJSON()); return route.fulfill({ status: answer.status, json: answer.json }); }
    // Recent deploys reloads in the background; a request still open when the test ends is dropped.
    try {
      const response = await route.fetch();
      await route.fulfill({ response, json: { ...await response.json(), jobs: [job], active_job: null, latest_job: job } });
    } catch { /* The page closed. */ }
  });
}
const shot = (page: Page, name: string) => page.screenshot({ path: `${SCREENSHOTS}/${name}.png` });

for (const width of [390, 1280]) test(`retries the upload of a failed publication without rebuilding at ${width}px`, async ({ page }) => {
  await authenticatePersona(page, 'owner');
  const bodies: unknown[] = [];
  let polls = 0;
  await stubFailedPublication(page, failed, body => { bodies.push(body); return { status: 202, json: { job_id: failed.id, upload_only: true, parts: 3, uploaded_parts: 1 } }; });
  await page.route(`**/api/sites/${SITE}/deploys/${failed.id}`, route => { polls++; return route.fulfill({ json: uploading(Math.min(polls + 1, 2)) }); });
  await stubPublishingReady(page, SITE);
  await page.setViewportSize({ width, height: 900 });
  await gotoReady(page, `/app/sites/${SITE}`);

  const banner = page.locator('.deploy-banner');
  await expect(banner.locator('.deploy-banner__text')).toHaveText('Publication needs attention — the site was built, but its upload stopped.');
  await expect(banner.getByRole('alert')).toContainText('Retry the upload to send the same built site again, without rebuilding.');
  await expect(banner.getByRole('alert')).toContainText('1 of 3 parts already arrived; the retry skips them.');
  const retry = banner.getByRole('button', { name: 'Retry upload', exact: true });
  await expect(retry).toBeVisible();
  await retry.scrollIntoViewIfNeeded();
  await expect(retry).toBeInViewport({ ratio: 1 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await shot(page, `upload-retry-offered-${width}`);

  await retry.click();
  await expect.poll(() => bodies).toEqual([{ retry_upload_job_id: failed.id }]);
  await expect(retry).toHaveCount(0);
  await expect(banner.locator('.deploy-banner__text')).toHaveText('Publication in progress — uploading the built site again.');
  await expect(banner.getByRole('status').filter({ hasText: 'uploads the same built site again' })).toContainText(/of 3 parts uploaded\./);
  await expect(banner.getByRole('button', { name: 'retrying the upload of the built site…', exact: true })).toBeDisabled();
  await shot(page, `upload-retry-progress-${width}`);
});

test('says why a retry was refused and leaves one action: publish again', async ({ page }) => {
  await authenticatePersona(page, 'owner');
  await stubFailedPublication(page, failed, () => ({ status: 409, json: { error: 'The build engine changed since this upload, so the kept site cannot be uploaded by it. Publish again.', code: 'upload_retry_engine_changed' } }));
  await stubPublishingReady(page, SITE);
  await page.setViewportSize({ width: 1280, height: 900 });
  await gotoReady(page, `/app/sites/${SITE}`);
  const banner = page.locator('.deploy-banner');
  await banner.getByRole('button', { name: 'Retry upload', exact: true }).click();
  await expect(banner.getByRole('alert')).toContainText('The build engine changed since this upload, so the kept site cannot be uploaded by it. Publish again.');
  await expect(banner.getByRole('button')).toHaveText(['Publish again']);
  await shot(page, 'upload-retry-refused-1280');
});

for (const width of [390, 1280]) test(`Recent deploys retries the latest failed publication at ${width}px`, async ({ page }) => {
  await authenticatePersona(page, 'owner');
  const bodies: unknown[] = [];
  await stubFailedPublication(page, failed, body => { bodies.push(body); return { status: 202, json: { job_id: failed.id, upload_only: true } }; });
  await page.route(`**/api/sites/${SITE}/deploys/${failed.id}`, route => route.fulfill({ json: uploading(2) }));
  await stubPublishingReady(page, SITE);
  await page.setViewportSize({ width, height: 900 });
  await gotoReady(page, `/app/sites/${SITE}`);
  const row = page.locator('.dh__row').filter({ hasText: 'build storage did not accept the built site' });
  await expect(row).toContainText('1 of 3 parts already arrived; the retry skips them.');
  const retry = row.getByRole('button', { name: 'Retry upload', exact: true });
  await retry.scrollIntoViewIfNeeded();
  await expect(retry).toBeInViewport({ ratio: 1 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await shot(page, `recent-deploys-retry-${width}`);
  await retry.click();
  await expect.poll(() => bodies).toEqual([{ retry_upload_job_id: failed.id }]);
  // The deploy button follows the retried job.
  await expect(page.locator('.deploy-banner__text')).toHaveText('Publication in progress — uploading the built site again.');
  await expect(page.locator('.deploy-banner').getByRole('status').filter({ hasText: 'uploads the same built site again' })).toContainText('2 of 3 parts uploaded.');
});

test('Recent deploys offers Retry verification for a verification failure', async ({ page }) => {
  await authenticatePersona(page, 'owner');
  const bodies: unknown[] = [];
  await stubFailedPublication(page, verificationFailed, body => { bodies.push(body); return { status: 202, json: { job_id: verificationFailed.id, verification_only: true } }; });
  await page.route(`**/api/sites/${SITE}/deploys/${verificationFailed.id}`, route => route.fulfill({ json: { ...verificationFailed, status: 'running', phase: 'retrying public verification' } }));
  await stubPublishingReady(page, SITE);
  await page.setViewportSize({ width: 1280, height: 900 });
  await gotoReady(page, `/app/sites/${SITE}`);
  const row = page.locator('.dh__row').filter({ hasText: 'Public verification timed out.' });
  await row.getByRole('button', { name: 'Retry verification', exact: true }).click();
  await expect.poll(() => bodies).toEqual([{ retry_verification_job_id: verificationFailed.id }]);
  await expect(page.locator('.deploy-banner').getByRole('button', { name: 'retrying public verification…', exact: true })).toBeDisabled();
});

for (const width of [390, 1280]) test(`the editor Publish menu offers Retry verification at ${width}px`, async ({ page }) => {
  await authenticatePersona(page, 'owner');
  const bodies: unknown[] = [];
  await stubFailedPublication(page, verificationFailed, body => { bodies.push(body); return { status: 202, json: { job_id: verificationFailed.id, verification_only: true } }; });
  await page.route(`**/api/sites/${SITE}/deploys/${verificationFailed.id}`, route => route.fulfill({ json: { ...verificationFailed, status: 'running', phase: 'retrying public verification' } }));
  await stubPublishingReady(page, SITE);
  await page.setViewportSize({ width, height: 900 });
  await gotoReady(page, `/app/sites/${SITE}/pages/home`);
  await page.getByRole('button', { name: 'Publish', exact: true }).click();
  const footer = page.locator('.pmenu__deploy-footer');
  await expect(footer).toContainText('The files have been published, but the final checks have not passed. Retry verification without rebuilding.');
  const retry = footer.getByRole('button', { name: 'Retry verification', exact: true });
  // The fixture site's real publication plan (not stubbed) fills the menu; the footer stays on screen without scrolling.
  await expect(retry).toBeInViewport({ ratio: 1 });
  await shot(page, `publish-menu-retry-verification-${width}`);
  await retry.click();
  await expect.poll(() => bodies).toEqual([{ retry_verification_job_id: verificationFailed.id }]);
});

// The fixture site's real publication plan lists many warnings (not stubbed). Above 1000 px the
// Publish menu caps its height to the space below the trigger and scrolls inside, so the deploy
// buttons stay reachable; the panel never runs past the bottom of the window.
for (const height of [900, 640]) test(`the Publish menu keeps its deploy buttons on screen with a long warnings list at 1280x${height}`, async ({ page }) => {
  await authenticatePersona(page, 'owner');
  await stubPublishingReady(page, SITE);
  await page.setViewportSize({ width: 1280, height });
  const plan = page.waitForResponse(response => response.url().includes(`/api/sites/${SITE}/changes-since-deploy?plan=1`) && response.ok());
  await gotoReady(page, `/app/sites/${SITE}/pages/home`);
  await page.getByRole('button', { name: 'Publish', exact: true }).click();
  await plan;
  const panel = page.locator('.pmenu__panel');
  const body = panel.locator('.pmenu__body');
  // The warnings are long enough to need scrolling: the body scrolls inside the panel.
  await expect.poll(() => body.evaluate(element => element.scrollHeight > element.clientHeight + 40)).toBe(true);
  const box = await panel.boundingBox();
  expect(box && box.y + box.height).toBeLessThanOrEqual(height);
  const deploy = panel.locator('.pmenu__deploy-footer .pmenu__btn--primary');
  await expect(deploy).toBeInViewport({ ratio: 1 });
  await shot(page, `publish-menu-long-warnings-1280x${height}`);
  // The list itself still reads to its end inside the panel.
  await body.evaluate(element => { element.scrollTop = element.scrollHeight; });
  await expect(deploy).toBeInViewport({ ratio: 1 });
});

test('offers no publishing to a person who may not publish', async ({ page }) => {
  await authenticatePersona(page, 'editor');
  let posts = 0;
  await stubFailedPublication(page, failed, () => { posts++; return { status: 202, json: { job_id: failed.id } }; });
  await stubPublishingReady(page, SITE);
  await page.setViewportSize({ width: 1280, height: 900 });
  await gotoReady(page, `/app/sites/${SITE}`);
  const banner = page.locator('.deploy-banner');
  await expect(banner.locator('.deploy-banner__text')).toHaveText('Publication needs attention — the site was built, but its upload stopped.');
  await expect(banner).toContainText('Publishing this site needs the publish permission. Ask someone who can publish it.');
  await expect(banner.getByRole('button')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Retry upload', exact: true })).toHaveCount(0);
  await shot(page, 'no-publish-overview-1280');

  await gotoReady(page, `/app/sites/${SITE}/pages/home`);
  await page.getByRole('button', { name: 'Publish', exact: true }).click();
  const footer = page.locator('.pmenu__deploy-footer');
  await expect(footer).toContainText('Publishing this site needs the publish permission.');
  await expect(footer.locator('.pmenu__btn--primary')).toHaveCount(0);
  await shot(page, 'no-publish-publish-menu-1280');

  // Rebuild & deploy publishes too: not offered, and its start page leads back to the list.
  await gotoReady(page, `/app/sites/${SITE}/workflows`);
  await expect(page.getByRole('heading', { name: 'Rebuild & deploy', exact: true })).toHaveCount(0);
  await expect(page.locator('main a.card').first()).toBeVisible();
  await page.goto(`/app/sites/${SITE}/workflows/new?type=rebuild_deploy`);
  await expect(page).toHaveURL(new RegExp(`/app/sites/${SITE}/workflows$`));
  expect(posts).toBe(0);
});

test('the owner is offered Rebuild & deploy', async ({ page }) => {
  await authenticatePersona(page, 'owner');
  await gotoReady(page, `/app/sites/${SITE}/workflows`);
  await expect(page.getByRole('heading', { name: 'Rebuild & deploy', exact: true })).toBeVisible();
});
