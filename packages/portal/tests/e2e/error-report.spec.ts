import { expect, test, type Page } from '@playwright/test';
import { authenticatePersona } from './helpers/auth';
import { waitForHydration } from './helpers/ready';
import { PORTAL_ORIGIN as origin } from './helpers/store';

// Errors in the portal's own pages reach the error log (docs/error-logging.md).
function reports(page: Page) {
  const sent: Array<{ status: number; body: Record<string, unknown> }> = [];
  page.on('response', response => {
    if (new URL(response.url()).pathname === '/api/client-errors') sent.push({ status: response.status(), body: response.request().postDataJSON() });
  });
  return sent;
}

test('an error in a page is reported once, with its place and without its address', async ({ page }) => {
  await authenticatePersona(page, 'owner');
  const sent = reports(page);
  await page.goto(`${origin}/app/settings/ai-connections?private=value`);
  await waitForHydration(page);
  expect(sent).toEqual([]);
  await page.evaluate(() => {
    const fail = () => { throw new TypeError('synthetic page failure'); };
    setTimeout(fail, 0); setTimeout(fail, 0);
    void Promise.reject(new Error('synthetic rejection'));
    void Promise.reject(new DOMException('left the page', 'AbortError'));
  });
  await expect.poll(() => sent.length).toBe(2);
  expect(sent.map(report => report.status)).toEqual([204, 204]);
  expect(sent.map(report => report.body.kind).sort()).toEqual(['error', 'rejection']);
  expect(sent.find(report => report.body.kind === 'error')!.body).toMatchObject({ name: 'TypeError', route: '/app/settings/ai-connections' });
  expect(JSON.stringify(sent.map(({ body: { stack, ...rest } }) => rest))).not.toContain('private=value');
});

test('a page without sign-in reports a script that did not load', async ({ page }) => {
  const sent = reports(page);
  await page.goto(`${origin}/reset-password`);
  await page.evaluate(() => { const script = document.createElement('script'); script.src = '/_astro/missing-synthetic.js'; document.head.append(script); });
  await expect.poll(() => sent.length).toBe(1);
  expect(sent[0]).toMatchObject({ status: 204, body: { kind: 'resource', source: '/_astro/missing-synthetic.js', route: '/reset-password' } });
});
