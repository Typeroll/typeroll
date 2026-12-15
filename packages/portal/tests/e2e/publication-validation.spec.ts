import { test, expect } from '@playwright/test';
import { authenticatePersona } from './helpers/auth';
import { gotoReady } from './helpers/ready';

for (const width of [375, 1280]) test(`publication diagnostics remain actionable after reload at ${width}px`, async ({ page }, info) => {
  await authenticatePersona(page, 'owner');
  await page.setViewportSize({ width, height: 900 });
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/api/sites/e2e-core-site/deploy', route => route.fulfill({ json: { latest_job: {
    id: 'seo-local-proof', status: 'succeeded', seo_report: { checked_pages: 9, error_count: 0, warning_count: 1, errors: [], warnings: [{
      code: 'metadata_duplicate', url: 'https://example.test/companies/long-company-profile/',
      message: 'Description duplicates another profile.', remediation: 'Review the page metadata without inventing facts.',
      source: { file: 'companies/long-company-profile/index.html', line: 3, field: 'seo_description' },
    }] },
    link_warnings_total: 2, link_warnings: [
      { code: 'link_scheme_slashes', message: 'The link has missing or extra slashes.', href: 'https:/www.example.test/' + 'a-very-long-path-segment-without-breaks/'.repeat(6),
        from: 'page:home', page_id: 'home', page_title: 'A long company profile page title that wraps', path: '/companies/long-company-profile/', block_id: 'b1', block_type: 'Rich text', field: 'body' },
      { code: 'link_whitespace', message: 'The link contains a space.', href: '/contact us/', from: 'menu:main', page_id: null, page_title: null, path: null, block_id: null, block_type: null, field: null },
    ],
  } } }));
  await gotoReady(page, '/app/sites/e2e-core-site/pages/home');
  await page.getByRole('button', { name: 'Publish', exact: true }).click();
  const summary = page.getByText('Publication checks: 0 errors · 1 editorial warnings', { exact: true });
  await summary.click();
  const report = page.locator('.pmenu__validation:not([data-link-warnings])');
  await expect(report).toContainText('seo_description');
  await expect(report).toContainText('Review the page metadata without inventing facts.');
  expect(await report.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
  await page.getByText('Link warnings: 2 links to check', { exact: true }).click();
  const links = page.locator('[data-link-warnings]');
  await expect(links).toContainText('Rich text block · field body');
  await expect(links.getByRole('link', { name: 'A long company profile page title that wraps' })).toHaveAttribute('href', '/app/sites/e2e-core-site/pages/home?block=b1');
  expect(await links.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
  expect(await page.locator('.pmenu__panel').evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
  await links.scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath(`publication-link-warnings-${width}.png`) });
  await report.scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath(`publication-report-${width}.png`) });
  expect(errors).toEqual([]);
  await gotoReady(page, '/app/sites/e2e-core-site/settings?section=seo');
  await page.getByText('Editorial publication checks', { exact: true }).click();
  await expect(page.getByLabel('Internal phrases to flag (one per line)')).toBeVisible();
  await page.getByLabel('Internal phrases to flag (one per line)').fill('internal research note');
  await page.getByLabel('Editorial constraints for reviewers (one per line)').fill('Prefer supported facts.');
  await page.getByText('Editorial publication checks', { exact: true }).scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath(`publication-settings-${width}.png`) });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
});
