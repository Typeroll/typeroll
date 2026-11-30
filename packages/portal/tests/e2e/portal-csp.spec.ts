import { test, expect } from '@playwright/test';
import { waitForHydration } from './helpers/ready';

// Portal pages carry Astro's Content Security Policy (astro.config.mjs), sent
// as a response header on on-demand pages:
// script-src allows the portal's own bundles and Astro's hashed inline
// scripts, never 'unsafe-inline'. Every page below must load, hydrate and run
// without a single policy violation, and every response is served nosniff.

const PAGES = [
  '/login',
  '/app',
  '/app/settings',
  '/app/sites/default',
  '/app/sites/default/pages',
  '/app/sites/default/pages/home',
  '/app/sites/default/settings?section=design',
  '/app/sites/default/settings/extensions',
  '/app/sites/default/blocks',
  '/app/sites/default/templates',
  '/app/sites/default/partials',
  '/app/sites/default/menus',
  '/app/sites/default/snippets',
  '/app/sites/default/forms',
  '/app/sites/default/ai',
];

test('portal pages run under a strict script policy without violations', async ({ page }) => {
  await page.addInitScript(() => {
    const seen: string[] = [];
    (window as unknown as { __cspViolations: string[] }).__cspViolations = seen;
    document.addEventListener('securitypolicyviolation', (event) => {
      seen.push(`${event.effectiveDirective} ${event.blockedURI || 'inline'} ${event.sourceFile}:${event.lineNumber}`);
    });
  });
  const consoleViolations: string[] = [];
  page.on('console', (message) => {
    if (/Content Security Policy/i.test(message.text())) consoleViolations.push(`${page.url()} ${message.text()}`);
  });

  for (const path of PAGES) {
    const response = await page.goto(path);
    expect(response?.status(), path).toBe(200);
    expect(response?.headers()['x-content-type-options'], path).toBe('nosniff');
    // On-demand pages carry the policy as a header (prerendered ones as a <meta>).
    const policy = response?.headers()['content-security-policy'] ?? '';
    const scriptSrc = policy.split(/[;,]/).map((part) => part.trim()).find((part) => part.startsWith('script-src')) ?? '';
    expect(scriptSrc, path).toContain("'self'");
    expect(scriptSrc, path).not.toContain("'unsafe-inline'");
    await waitForHydration(page);
    // Let deferred islands and their fetches settle.
    await page.waitForTimeout(1_000);
    const violations = await page.evaluate(() => (window as unknown as { __cspViolations: string[] }).__cspViolations);
    expect(violations, path).toEqual([]);
  }
  expect(consoleViolations).toEqual([]);
});
