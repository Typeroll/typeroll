import { test, expect } from '@playwright/test';
import { gotoReady, reloadReady } from './helpers/ready';
import { DEFAULT_MAIN, DEFAULT_SITE, e2eStore } from './helpers/store';
import { stubPublishingReady } from './helpers/publishing';

for (const [width, height] of [[320, 568], [390, 844], [844, 390]]) {
  test(`live links wait for deployed content and mobile deploy stays visible at ${width}x${height}`, async ({ page }, testInfo) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    const pageDoc = `${DEFAULT_MAIN}/pages/deploy-visibility`;
    const extraDocs = Array.from({ length: 24 }, (_, index) => `${DEFAULT_MAIN}/pages/menu-content-${index}`);
    const originalVersion = await e2eStore.get(DEFAULT_MAIN);
    const originalSite = await e2eStore.read(DEFAULT_SITE);
    const content = { id: 'deploy-visibility', title: 'Deploy visibility', slug: 'deploy-visibility', status: 'published',
      content_mode: 'blocks', date_updated: '2020-01-02T10:00:00.000Z', blocks: [] };
    const version = { id: 'main', name: 'Main', kind: 'main', created_at: '2020-01-01T00:00:00.000Z' };
    try {
      await e2eStore.setMany([
        [DEFAULT_SITE, { ...originalSite, domain: 'test-site.example.com' }],
        [DEFAULT_MAIN, version],
        [pageDoc, content],
        ...extraDocs.map((doc, index): [string, Record<string, unknown>] => [doc, { ...content,
          id: `menu-content-${index}`, slug: `menu-content-${index}`, title: `Example content ${index}: a descriptive page title that wraps across lines`,
          status: index % 2 === 0 ? 'published' : 'draft',
        }]),
      ]);
      await stubPublishingReady(page);
      await page.route('**/api/sites/default/changes-since-deploy?plan=1', async route => {
        const response = await route.fetch();
        const value = await response.json();
        await route.fulfill({ response, json: { ...value, impact: { ...value.impact, build_forecast: {
          mode: 'automatic', cache: 'not_checked', reasons: ['cache_receipt_available', 'route_dependencies_checked_during_build'], reuse_verified: false,
        } } } });
      });
      await page.setViewportSize({ width, height });
      await gotoReady(page, '/app/sites/default/pages/deploy-visibility');
      expect(pageErrors, 'The editor must hydrate without recovering from a rendering mismatch').toEqual([]);
      await page.getByRole('button', { name: 'Publish', exact: true }).click();
      await expect(page.getByRole('link', { name: 'Live URL' })).toHaveCount(0);
      const deploy = page.getByRole('button', { name: 'Publish the site', exact: true });
      await expect(deploy).toBeInViewport({ ratio: 1 });
      // The build forecast is engine detail: one plain sentence first, the forecast under Technical details.
      await expect(page.locator('.pmenu__summary')).toHaveText(/go into the first publication\.$/);
      const forecast = page.getByText('Build forecast: a compatible previous build is recorded. The build checks its cache file and each route before reusing HTML.', { exact: true });
      await expect(forecast).toBeHidden();
      await page.locator('[data-impact-details] summary').click();
      await expect(forecast).toBeVisible();
      await page.locator('[data-impact-details] summary').click();
      const status = page.getByRole('combobox', { name: 'Visibility' });
      await expect(status.locator('option:checked')).toHaveText('Visible');
      await status.scrollIntoViewIfNeeded();
      await page.screenshot({ path: testInfo.outputPath(`deploy-menu-${width}.png`) });
      const details = page.locator('.pmenu__change-details');
      const summary = details.locator('summary');
      await expect(summary).toContainText('Content for the first publication');
      await expect(details).not.toHaveAttribute('open', '');
      const buttonBox = await deploy.boundingBox();
      const summaryBox = await summary.boundingBox();
      expect(summaryBox!.y).toBeGreaterThanOrEqual(buttonBox!.y + buttonBox!.height);
      await summary.click();
      await expect(details.locator('li').filter({ hasText: 'Example content' })).toHaveCount(24);
      await expect(details).toContainText('Each item appears once');
      await expect(details).toContainText('Left out: draft');
      await expect(deploy).toBeInViewport({ ratio: 1 });
      await page.screenshot({ path: testInfo.outputPath(`deploy-changes-${width}.png`) });
      await details.locator('li').last().scrollIntoViewIfNeeded();
      await page.screenshot({ path: testInfo.outputPath(`deploy-changes-scrolled-${width}.png`) });
      await expect(deploy).toBeInViewport({ ratio: 1 });
      expect(await details.locator('.pmenu__change-list').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      await summary.click();
      // Exercise the actual UI request, but keep external hosting out of this local test.
      await page.route('**/api/sites/default/deploy', (route) => route.fulfill({ json: { jobId: 'visibility-test' } }));
      await page.route('**/api/sites/default/deploys/visibility-test', (route) => route.fulfill({ json: { status: 'failed', error: 'Test deployment stopped',
        render_report: { format: 1, mode: 'partial', rendered: 3, reused: 49, total: 52, removed: 0, reason: 'unchanged_routes_reused',
          cache: { read: 'hit', save: 'saved', storage: 'uploaded', encoding: 'gzip', retained_routes: 52, omitted_routes: 0 } } } }));
      const request = page.waitForRequest((request) => request.url().endsWith('/api/sites/default/deploy') && request.method() === 'POST');
      await deploy.click();
      // The in-page confirmation names the live domain; the Publish menu stays open behind it.
      const question = page.getByRole('dialog', { name: /^Publish to your live website / });
      await expect(question).toBeVisible();
      await page.screenshot({ path: testInfo.outputPath(`deploy-confirm-${width}.png`) });
      await question.getByRole('button', { name: /^Publish to / }).click();
      await expect(question).toHaveCount(0);
      // The fixture site has a verified domain, so the confirmed deploy names it.
      expect((await request).postDataJSON()).toEqual({ environment: 'production', confirm_live_domains: true });
      await expect(page.getByText('Test deployment stopped', { exact: true })).toBeVisible();
      const renderSummary = page.getByText('3 pages rebuilt · 49 reused', { exact: true });
      await expect(renderSummary).toBeVisible();
      await page.locator('[data-render-cache] summary').click();
      await expect(page.getByText('Render cache saved for 52 routes.', { exact: true })).toBeVisible();
      await renderSummary.scrollIntoViewIfNeeded();
      expect(await renderSummary.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
      await page.screenshot({ path: testInfo.outputPath(`partial-build-summary-${width}.png`) });
      await expect(page.getByRole('link', { name: 'Live URL' })).toHaveCount(0);

      // A successful live deployment makes this saved page eligible.
      await e2eStore.set(DEFAULT_MAIN, { ...version, last_deployed_at: '2020-01-02T12:00:00.000Z', last_deployed_content_at: '2020-01-02T11:00:00.000Z' });
      await reloadReady(page);
      await page.getByRole('button', { name: 'Publish', exact: true }).click();
      await expect(page.getByRole('link', { name: 'Live URL' })).toHaveAttribute('href', 'https://test-site.example.com/deploy-visibility');
      await expect(page.locator('.pmenu__change-details summary')).toContainText('Changes since the last publication');
      await page.goto('/app/sites/default/pages');
      await expect(page.getByRole('row').filter({ hasText: 'Deploy visibility' }).getByTitle('Open live URL')).toHaveCount(1);
      await gotoReady(page, '/app/sites/default/pages/deploy-visibility');
      await page.getByRole('button', { name: 'Publish', exact: true }).click();
      await page.locator('.pmenu__body select').first().selectOption('draft');
      await expect(page.locator('.pmenu__body select').first()).toBeEnabled();
      await page.locator('.pmenu__body select').first().selectOption('published');
      await expect(page.locator('.pmenu__body select').first()).toHaveValue('published');
      await expect(page.locator('.block-editor__status')).toContainText('Waits until the site is published');
      await expect(page.getByRole('link', { name: 'Live URL' })).toHaveCount(0);


      // Content changed while the build ran is not proven live by its completion time.
      await e2eStore.set(pageDoc, { ...content, date_updated: '2020-01-02T11:30:00.000Z' });
      await gotoReady(page, '/app/sites/default/pages/deploy-visibility');
      await page.getByRole('button', { name: 'Publish', exact: true }).click();
      await expect(page.getByRole('link', { name: 'Live URL' })).toHaveCount(0);
      await page.goto('/app/sites/default/pages');
      await expect(page.getByRole('row').filter({ hasText: 'Deploy visibility' }).getByTitle('Open live URL')).toHaveCount(0);
      expect(pageErrors).toEqual([]);
    } finally {
      await e2eStore.set(DEFAULT_SITE, originalSite);
      if (originalVersion) await e2eStore.set(DEFAULT_MAIN, originalVersion); else await e2eStore.delete(DEFAULT_MAIN);
      await e2eStore.deleteTree(pageDoc, ...extraDocs);
    }
  });
}
