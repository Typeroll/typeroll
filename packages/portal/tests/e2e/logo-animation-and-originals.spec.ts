/**
 * The Site logo's hover animation and a picture's original file in the portal,
 * on a phone and a desktop. The animation's file is read from storage that
 * this spec serves itself, as a file uploaded before the feature existed.
 */
import { createCipheriv, createHash, randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { test, expect } from '@playwright/test';
import { lampLogo } from '../../../shared/src/__tests__/animated-logo-fixture';
import { LOCAL_WORKER_VARS } from '../../playwright.config';
import { gotoReady } from './helpers/ready';
import { DEFAULT_MAIN, DEFAULT_SITE, e2eStore } from './helpers/store';

const account = 'a'.repeat(32), connection = 'organizations/default/publishing_connections/cloudflare';
const objects = new Map<string, string>([['lamp', lampLogo({ frames: 5, hidden: true, after: '<script>document.title="hostile"</script>' })], ['still', lampLogo({ frames: 1 })]]);
const seal = (value: unknown) => {
  const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', createHash('sha256').update(LOCAL_WORKER_VARS.INTEGRATIONS_SECRET_KEY!, 'utf8').digest(), iv);
  const text = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
  return ['v1', iv, cipher.getAuthTag(), text].map(part => typeof part === 'string' ? part : part.toString('base64url')).join('.');
};
const file = (id: string) => ({ id, filename: `${id}.svg`, cdn_url: `/api/sites/default/media/${id}/content`, mime_type: 'image/svg+xml', width: 160, height: 40, created_at: '2026-01-01T00:00:00Z',
  sha256: createHash('sha256').update(objects.get(id)!).digest('hex'), size_bytes: Buffer.byteLength(objects.get(id)!),
  storage: { provider: 'organization_r2', account_id: account, bucket: 'originals', key: `private/${id}.svg`, generation: 'g', state: 'ready', grant_expires_at: '' } });
const strip = { id: 'strip', filename: 'strip.png', cdn_url: '/api/sites/default/media/strip/content', mime_type: 'image/png', width: 1600, height: 100, size_bytes: 2048, created_at: '2026-01-02T00:00:00Z', sha256: 'b'.repeat(64),
  storage: { provider: 'organization_r2', account_id: account, bucket: 'originals', key: 'private/strip.png', generation: 'g', state: 'ready', grant_expires_at: '' } };
let storage: Server, before: Record<string, unknown> | null = null;

test.beforeAll(async () => {
  storage = createServer((request, response) => {
    const id = /private\/(\w+)\.svg/.exec(decodeURIComponent(request.url ?? ''))?.[1], body = id && objects.get(id);
    response.writeHead(body ? 200 : 404, { 'content-type': 'image/svg+xml', etag: '"e"' }).end(body || '<Error><Code>NoSuchKey</Code></Error>');
  });
  await new Promise<void>(resolve => storage.listen(4330, '127.0.0.1', resolve));
  before = await e2eStore.get(connection);
  await e2eStore.set(connection, { status: 'connected', media_ready: true, auth_method: 'api_token', cloudflare: { account_id: account, account_name: 'Lamp', bucket: 'originals', public_bucket: 'public' },
    encrypted_credentials: seal({ org_id: 'default', provider: 'cloudflare', hosting_group_id: 'default', credentials: { api_token: 'synthetic', access_key_id: 'synthetic', secret_access_key: 'synthetic' } }) });
  for (const item of [file('lamp'), file('still'), strip]) await e2eStore.set(`${DEFAULT_SITE}/media/${item.id}`, item);
});
test.afterAll(async () => {
  await new Promise(resolve => storage.close(resolve));
  if (before) await e2eStore.set(connection, before); else await e2eStore.delete(connection);
  for (const id of ['lamp', 'still', 'strip']) await e2eStore.delete(`${DEFAULT_SITE}/media/${id}`);
});

for (const width of [390, 1280]) {
  test(`an editor chooses a logo animation and sees it play at ${width}px`, async ({ page }, info) => {
    const id = `animated-${width}`, doc = `${DEFAULT_MAIN}/pages/${id}`;
    await e2eStore.set(doc, { id, title: 'Our lamp', slug: id, status: 'draft', content_mode: 'blocks', blocks: [{ id: 'logo', type: 'template/site_logo', data: { height_px: 40, hover_animation: file('still').cdn_url } }] });
    try {
      await page.setViewportSize({ width, height: 900 });
      await gotoReady(page, `/app/sites/default/pages/${id}`);
      const phone = width < 1000;
      if (!phone) await page.getByRole('button', { name: 'Structure', exact: true }).click();
      await page.getByRole('button', { name: /^Edit .*(logo|still)/i }).first().click();
      if (phone && await page.getByRole('button', { name: 'Edit block', exact: true }).isVisible()) await page.getByRole('button', { name: 'Edit block', exact: true }).click();
      await page.locator('summary').filter({ hasText: /^Appearance$/ }).first().click();
      const note = page.locator('.logo-animation-note');
      await expect(note).toContainText('This file does not play, so the ordinary logo is shown. The SVG has one frame.');
      await note.scrollIntoViewIfNeeded();
      await page.screenshot({ path: info.outputPath('refused.png') });

      await page.getByRole('button', { name: /^Animation on hover/ }).click();
      await page.getByRole('dialog').getByRole('option', { name: 'lamp.svg' }).click();
      await page.getByRole('dialog', { name: 'lamp.svg' }).getByRole('button', { name: 'Choose', exact: true }).click();
      await expect(note).toContainText('5 frames, 1 KB on every page with this logo.');
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await page.screenshot({ path: info.outputPath('chosen.png') });

      const preview = page.frameLocator('iframe[title="Preview"]');
      const logo = preview.locator('[data-block="site-logo"] svg.tr-logo-animation');
      await expect(logo).toHaveCount(1);
      await expect(preview.locator('script', { hasText: 'hostile' })).toHaveCount(0);
      if (!phone) {
        await expect(logo).toHaveCSS('height', '40px');
        await logo.hover();
        await expect.poll(() => logo.locator('.tr-logo-strip').evaluate(strip => new DOMMatrix(getComputedStyle(strip).transform).m41)).toBe(-4 * 160);
        await page.screenshot({ path: info.outputPath('playing.png') });
      }
    } finally { await e2eStore.deleteTree(doc).catch(() => {}); }
  });

  test(`a file's details keep the original and give its public address at ${width}px`, async ({ page }, info) => {
    await page.route('**/media/strip/content*', route => route.fulfill({ contentType: 'image/svg+xml', body: lampLogo() }));
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.setViewportSize({ width, height: 900 });
    const media = `${DEFAULT_SITE}/media/strip`;
    await e2eStore.set(media, strip);
    await gotoReady(page, '/app/sites/default/media');
    const open = (name: string) => page.locator('.media__item').filter({ hasText: name }).getByRole('button', { name: 'Edit', exact: true }).click();
    await open('strip.png');
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByText('The file is not published yet. It gets a public address when the site uses it and is published.', { exact: false })).toBeVisible();
    const original = dialog.getByRole('checkbox', { name: 'Always show the original file' });
    await original.scrollIntoViewIfNeeded();
    await original.check();
    await page.screenshot({ path: info.outputPath('details.png') });
    await dialog.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(dialog.getByText('Saved.', { exact: true })).toBeVisible();
    expect((await e2eStore.read(media)).use_original).toBe(true);
    await expect(original).toBeChecked();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await dialog.getByRole('button', { name: 'Close', exact: true }).click();

    await e2eStore.set(media, { ...strip, published_url: 'https://media.example.com/strip.png' });
    await gotoReady(page, '/app/sites/default/media');
    await open('strip.png');
    await expect(dialog.locator('code')).toHaveText('https://media.example.com/strip.png');
    await expect(dialog.getByText('This is the original file, open to anyone.', { exact: false })).toBeVisible();
    await dialog.getByRole('button', { name: 'Copy address', exact: true }).click();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('https://media.example.com/strip.png');
    await dialog.getByRole('button', { name: 'Close', exact: true }).click();

    await open('lamp.svg');
    await expect(dialog.getByText('5 frames. Choose it as the animation in the Site logo block.')).toBeVisible();
    await expect(dialog.getByRole('checkbox', { name: 'Always show the original file' })).toHaveCount(0);
    await page.screenshot({ path: info.outputPath('animated.png') });
  });
}
