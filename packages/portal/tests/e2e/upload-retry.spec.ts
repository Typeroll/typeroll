import { test, expect, type Page } from '@playwright/test';
import { gotoReady } from './helpers/ready';
import { stubPublishingReady } from './helpers/publishing';
import { authenticatePersona } from './helpers/auth';

// A failed publication whose built site was kept (job.failure.retry, P37). The
// publication itself is stubbed; whether this person may publish (can_publish)
// comes from the real deploy route, so the persona's real capability decides.
// The personas' fixture site (config/e2e-personas.json): the owner may publish, the editor may not.
const SITE = 'e2e-core-site';
const failed = {
  id: 'upload-retry-test', status: 'failed', phase: 'failed', version_id: 'main',
  error: 'The build failed while uploading the built site: build storage did not accept the built site.',
  failure: { code: 'artifact_artifact_upload_failed', retry: { without_build: true, action: 'retry_publication_upload', rest: 'POST /api/v1/sites/{site_id}/deploy', body: { retry_upload_job_id: 'upload-retry-test' }, scope: 'upload' } },
};
const uploading = (uploaded_parts: number) => ({
  id: failed.id, status: 'running', phase: 'retrying the upload of the built site', version_id: 'main',
  build_progress: { status: 'running', attempt: 1, step: 'artifact', completed: 0, total: 0,
    upload_recovery: { kept: true, parts: 3, files: 2400, uploaded_parts, uploading_again: true, upload_retries: 0,
      message: 'The upload stopped, so the build engine uploads the same built site again without building it. Parts that already arrived are skipped. Keep waiting; the live site is unchanged.' } },
});

/** The real GET /deploy answer (with its can_publish) showing the stubbed failed publication. */
async function stubFailedPublication(page: Page, onPost: (body: unknown) => { status: number; json: unknown }) {
  await page.route(`**/api/sites/${SITE}/deploy`, async route => {
    if (route.request().method() === 'POST') { const answer = onPost(route.request().postDataJSON()); return route.fulfill({ status: answer.status, json: answer.json }); }
    const response = await route.fetch();
    return route.fulfill({ response, json: { ...await response.json(), active_job: null, latest_job: failed } });
  });
}

for (const width of [390, 1280]) test(`retries the upload of a failed publication without rebuilding at ${width}px`, async ({ page }, info) => {
  await authenticatePersona(page, 'owner');
  const bodies: unknown[] = [];
  let polls = 0;
  await stubFailedPublication(page, body => { bodies.push(body); return { status: 202, json: { job_id: failed.id, upload_only: true, parts: 3, uploaded_parts: 1 } }; });
  await page.route(`**/api/sites/${SITE}/deploys/${failed.id}`, route => { polls++; return route.fulfill({ json: uploading(Math.min(polls, 2)) }); });
  await stubPublishingReady(page, SITE);
  await page.setViewportSize({ width, height: 900 });
  await gotoReady(page, `/app/sites/${SITE}`);

  await expect(page.locator('.deploy-banner__text')).toHaveText('Publication needs attention — the site was built, but its upload stopped.');
  await expect(page.getByRole('alert')).toContainText('Retry the upload to send the same built site again, without rebuilding.');
  const retry = page.getByRole('button', { name: 'Retry upload', exact: true });
  await expect(retry).toBeVisible();
  await retry.scrollIntoViewIfNeeded();
  await expect(retry).toBeInViewport({ ratio: 1 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath(`upload-retry-offered-${width}.png`) });

  await retry.click();
  await expect.poll(() => bodies).toEqual([{ retry_upload_job_id: failed.id }]);
  await expect(retry).toHaveCount(0);
  await expect(page.locator('.deploy-banner__text')).toHaveText('Publication in progress — uploading the built site again.');
  await expect(page.getByRole('status').filter({ hasText: 'uploads the same built site again' })).toContainText(/of 3 parts uploaded\./);
  await expect(page.getByRole('button', { name: 'retrying the upload of the built site…', exact: true })).toBeDisabled();
  await page.screenshot({ path: info.outputPath(`upload-retry-progress-${width}.png`) });
});

test('says why a retry was refused and offers a normal publication', async ({ page }, info) => {
  await authenticatePersona(page, 'owner');
  await stubFailedPublication(page, () => ({ status: 409, json: { error: 'The build engine changed since this upload, so the kept site cannot be uploaded by it. Publish again.', code: 'upload_retry_engine_changed' } }));
  await stubPublishingReady(page, SITE);
  await page.setViewportSize({ width: 1280, height: 900 });
  await gotoReady(page, `/app/sites/${SITE}`);
  await page.getByRole('button', { name: 'Retry upload', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('The build engine changed since this upload, so the kept site cannot be uploaded by it. Publish again.');
  await expect(page.getByRole('button', { name: 'Retry upload', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Publish again', exact: true })).toBeVisible();
  await page.screenshot({ path: info.outputPath('upload-retry-refused-1280.png') });
});

test('does not offer the upload retry to a person who may not publish', async ({ page }, info) => {
  await authenticatePersona(page, 'editor');
  let posts = 0;
  await stubFailedPublication(page, () => { posts++; return { status: 202, json: { job_id: failed.id } }; });
  await stubPublishingReady(page, SITE);
  await page.setViewportSize({ width: 1280, height: 900 });
  await gotoReady(page, `/app/sites/${SITE}`);
  await expect(page.locator('.deploy-banner__text')).toHaveText('Publication needs attention — the site was built, but its upload stopped.');
  await expect(page.getByRole('button', { name: 'Retry upload', exact: true })).toHaveCount(0);
  await page.screenshot({ path: info.outputPath('upload-retry-no-publish-1280.png') });
  expect(posts).toBe(0);
});
