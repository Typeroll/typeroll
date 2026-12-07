import { test, expect } from '@playwright/test';
import { gotoReady } from './helpers/ready';
import { stubPublishingReady } from './helpers/publishing';

const failed = { id: 'validation-failed', status: 'failed', phase: 'failed', failure: { code: 'rendering_publication_validation_failed', stage: 'building' },
  error: 'Publication validation failed: Broken internal target: /kontakt/ (https://site-1d26113688340fae.sites.example.com/). Fix the link or create the intended route. Build log: Error: publication_validation_failed',
  seo_report: { checked_pages: 3, error_count: 2, warning_count: 0, warnings: [], errors: ['home', 'meny'].map(page_id => ({ code: 'internal_target_missing',
    url: `https://site-1d26113688340fae.sites.example.com/${page_id === 'home' ? '' : `${page_id}/`}`, source: { file: 'index.html', line: 4, page_id },
    message: 'Broken internal target: /kontakt/', remediation: 'Fix the link or create the intended route.' })) } };

for (const width of [390, 1280]) test(`a failed validation names the pages below the deploy controls at ${width}px`, async ({ page }, info) => {
  await page.route('**/api/sites/default/deploy', route => route.fulfill({ json: { latest_job: failed, active_job: null } }));
  await stubPublishingReady(page);
  await page.setViewportSize({ width, height: 900 });
  await gotoReady(page, '/app/sites/default');
  const headline = page.locator('.deploy-banner__text');
  await expect(headline).toHaveText('The latest publication failed.');
  const alert = page.locator('.deploy-banner [role="alert"]');
  await expect(alert).toContainText('The site was not published: one problem needs fixing first.');
  await expect(alert).toContainText('A link points to /kontakt/, but no published page has that address.');
  await expect(alert.getByRole('link', { name: '/meny/' })).toHaveAttribute('href', '/app/sites/default/pages/meny');
  await expect(alert.locator('details')).not.toHaveAttribute('open', '');
  // The error is a row of its own under the headline and button, not a second column.
  const [text, error] = [await headline.boundingBox(), await alert.boundingBox()];
  expect(error!.y).toBeGreaterThanOrEqual(text!.y + text!.height);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.locator('.deploy-banner').screenshot({ path: info.outputPath(`validation-failure-${width}.png`) });
});

test('an assigned address being activated shows one sentence on the Overview and Pages list', async ({ page }, info) => {
  const host = 'site-1d26113688340fae.sites.example.com';
  const job = { id: 'activating', status: 'running', phase: `waiting for Cloudflare Pages to validate ${host}`, git_publication: { project: 'typeroll-1d26113688340fae', website_host: host },
    verification_message: `The Cloudflare Pages custom domain ${host} is pending, not active. Pages does not serve the host until the domain is active. Make sure no other provider still claims ${host}: remove it from the previous host's dashboard (for example MyKinsta → Domains), because its Cloudflare for SaaS hostname outranks your own DNS and blocks validation. Keep the proxied CNAME ${host} → typeroll-1d26113688340fae.pages.dev. Then retry validation (guide_publishing_domain_change with action retry_validation, or Retry validation in Publishing); Typeroll also retries automatically on its follow-up checks. Public verification will retry automatically.` };
  await page.route('**/api/sites/default/deploy', route => route.fulfill({ json: { latest_job: job, active_job: job } }));
  await page.route('**/api/sites/default/deploys/activating', route => route.fulfill({ json: job }));
  await stubPublishingReady(page);
  await page.setViewportSize({ width: 1280, height: 900 });
  await gotoReady(page, '/app/sites/default');
  const sentence = `Your site address ${host} is being activated. This usually takes a few minutes; the publication finishes on its own.`;
  await expect(page.locator('.deploy-banner').getByText(sentence, { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Activating your address…', exact: true })).toBeDisabled();
  await expect(page.locator('.deploy-banner')).not.toContainText('guide_publishing_domain_change');
  await expect(page.locator('.deploy-banner')).not.toContainText('MyKinsta');
  await page.locator('.deploy-banner').screenshot({ path: info.outputPath('activating-overview.png') });
  await gotoReady(page, '/app/sites/default/pages');
  await expect(page.getByText(sentence, { exact: true })).toBeVisible();
  await expect(page.locator('body')).not.toContainText('MyKinsta');
});
