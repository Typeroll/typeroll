import { test, expect, devices, type Page } from '@playwright/test';
import { gotoReady } from './helpers/ready';
import { DEFAULT_MAIN, DEFAULT_SITE, e2eStore } from './helpers/store';

// Files the library cannot take are refused before anything is sent, with a
// size in MB and what to do instead; refused files never reach the library,
// and the header count follows the files that do (UX audit P014, P015, I015).

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=', 'base64');
// A 13-byte text file named like a photo.
const BROKEN = { name: 'broken.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('not an image\n') };
// JPEG bytes, but over the 25 MB limit.
const huge = (name: string, mimeType: string) => {
  const buffer = Buffer.alloc(26 * 1024 * 1024);
  buffer.set([0xff, 0xd8, 0xff, 0xe0]);
  return { name, mimeType, buffer };
};

/** Answers the upload routes for the one file that is accepted; returns the files that asked to be sent. */
async function acceptOneUpload(page: Page, id: string) {
  const base = new URL(test.info().project.use.baseURL ?? 'http://127.0.0.1:4322').origin;
  const record = { id, filename: 'accepted.png', mime_type: 'image/png', size_bytes: PNG.length, sha256: 'b'.repeat(64),
    cdn_url: `${base}/api/sites/default/media/${id}/content`, created_at: '2026-01-01T00:00:00Z', storage: { state: 'ready', provider: 'organization_r2' } };
  const sent: string[] = [];
  await page.route('**/api/sites/default/media/upload-status', route => route.fulfill({ json: { enabled: true } }));
  await page.route('**/api/sites/default/media/preparation', route => route.fulfill({ json: { state: 'complete', completed: 0, total: 0 } }));
  await page.route('**/api/sites/default/media/upload-url', async route => {
    sent.push(JSON.parse(route.request().postData() ?? '{}').filename);
    await route.fulfill({ json: { uploadUrl: 'https://upload.example.test/file', mediaId: id, cdnUrl: record.cdn_url, finalizeUrl: `/api/sites/default/media/${id}/finalize` } });
  });
  await page.route('https://upload.example.test/file', route => route.fulfill({ status: 200, headers: { 'Access-Control-Allow-Origin': '*' } }));
  await page.route(`**/api/sites/default/media/${id}/finalize`, route => route.fulfill({ json: { ok: true, result: { sha256: record.sha256 } } }));
  await page.route(`**/api/sites/default/media/${id}`, route => route.fulfill({ json: record }));
  await page.route(`**/api/sites/default/media/${id}/content`, route => route.fulfill({ contentType: 'image/png', body: PNG }));
  return sent;
}

for (const name of ['iPhone 13', 'iPad Pro 11'] as const) {
  // The device's size, touch and user agent; the engine is the project's.
  const { defaultBrowserType: _engine, ...device } = devices[name];
  test.describe(name, () => {
    test.use(device);

    test('the media library refuses a renamed text file and a file over 25 MB before sending them, and counts what it adds', async ({ page }, info) => {
      const sent = await acceptOneUpload(page, `upload-refusal-${name.replace(/\W/g, '').toLowerCase()}`);
      await gotoReady(page, '/app/sites/default/media');
      const header = page.locator(`[data-media-count="default"]`);
      const before = Number((await header.textContent())!.match(/\d+/)![0]);
      const input = page.locator('.media__toolbar input[type=file]');

      // One file opens the upload form, which explains the refusal instead of offering Upload.
      const form = page.getByRole('dialog', { name: 'Upload to the media library' });
      await input.setInputFiles(BROKEN);
      await expect(form.getByRole('alert')).toContainText('broken.jpg is not a picture: its content is not image data');
      await expect(form.getByLabel('File name', { exact: true })).toBeHidden();
      await expect(form.getByRole('button', { name: 'Upload', exact: true })).toBeDisabled();
      await form.getByRole('button', { name: 'Cancel', exact: true }).click();
      await expect(form).toBeHidden();

      // A picture that lost its end on the way.
      await input.setInputFiles({ name: 'cut.png', mimeType: 'image/png', buffer: PNG.subarray(0, -12) });
      await expect(form.getByRole('alert')).toContainText('cut.png is damaged: the file ends before the picture does');
      await expect(form.getByRole('button', { name: 'Upload', exact: true })).toBeDisabled();
      if (process.env.TYPEROLL_E2E_SCREENSHOTS) await page.screenshot({ path: `${process.env.TYPEROLL_E2E_SCREENSHOTS}/16-damaged-upload-${page.viewportSize()!.width}.png` });
      await form.getByRole('button', { name: 'Cancel', exact: true }).click();

      await input.setInputFiles(huge('poster.jpg', 'image/jpeg'));
      await expect(form.getByRole('alert')).toHaveText('This file is 26 MB; the library takes files up to 25 MB.');
      await expect(form.getByRole('button', { name: 'Upload', exact: true })).toBeDisabled();
      await page.screenshot({ path: info.outputPath('library-too-large.png') });
      await form.getByRole('button', { name: 'Cancel', exact: true }).click();

      // Several files at once: each refusal on its own row, the good file added and counted.
      await input.setInputFiles([{ name: 'accepted.png', mimeType: 'image/png', buffer: PNG }, BROKEN, huge('showreel.mp4', 'video/mp4')]);
      const rows = page.locator('.media__upload');
      await expect(rows.filter({ hasText: 'broken.jpg' })).toContainText('Upload failed. broken.jpg is not a picture');
      await expect(rows.filter({ hasText: 'showreel.mp4' })).toContainText('This file is 26 MB; the library takes files up to 25 MB. Shorten the video');
      await expect(page.locator('.media__item').filter({ hasText: 'accepted.png' })).toBeVisible();
      await expect(header).toHaveText(`${before + 1} items`);
      await expect(page.getByText('bytes', { exact: false })).toHaveCount(0);
      expect(sent).toEqual(['accepted.png']);
      await page.screenshot({ path: info.outputPath('library-batch.png') });
    });

    test('an image field keeps its picture when an upload is refused, and says why only in the upload form', async ({ page }, info) => {
      const id = `upload-refusal-field-${name.replace(/\W/g, '').toLowerCase()}`;
      const mediaDoc = `${DEFAULT_SITE}/media/${id}`, pageDoc = `${DEFAULT_MAIN}/pages/${id}`;
      const base = new URL(info.project.use.baseURL ?? 'http://127.0.0.1:4322').origin;
      const src = `${base}/api/sites/default/media/${id}/content`;
      await page.route(src, route => route.fulfill({ contentType: 'image/png', body: PNG }));
      await page.route('**/api/sites/default/media/upload-status', route => route.fulfill({ json: { enabled: true } }));
      let sent = 0;
      await page.route('**/api/sites/default/media/upload-url', route => { sent++; return route.abort(); });
      await e2eStore.setMany([
        [mediaDoc, { filename: 'current.png', mime_type: 'image/png', cdn_url: src, created_at: '2026-01-01T00:00:00Z', storage: { state: 'ready', provider: 'organization_r2' } }],
        [pageDoc, { id, title: 'Upload refusal', slug: id, path: `/${id}/`, status: 'draft', content_mode: 'blocks',
          blocks: [{ id: 'picture', type: 'core/image', data: { src, alt: 'Current picture' } }] }],
      ]);
      try {
        await gotoReady(page, `/app/sites/default/pages/${id}`);
        const panels = page.getByRole('navigation', { name: 'Editor panels' });
        if (await panels.isVisible()) await panels.getByRole('button', { name: 'Content', exact: true }).click();
        await page.getByRole('button', { name: 'Structure', exact: true }).click();
        await page.locator('.block-editor__blocks').getByRole('button', { name: /^Edit / }).first().click();
        const upload = page.getByLabel('Upload image', { exact: true }).first();
        const field = page.locator('.media-picker').filter({ has: upload });
        await expect(field.getByText('current.png', { exact: true })).toBeVisible();

        for (const [file, reason] of [[huge('huge-30mb.jpg', 'image/jpeg'), 'This file is 26 MB; the library takes files up to 25 MB.'], [BROKEN, 'broken.jpg is not a picture']] as const) {
          await upload.setInputFiles(file);
          const form = page.getByRole('dialog', { name: 'Upload an image' });
          await expect(form.getByRole('alert')).toContainText(reason);
          await expect(form.getByRole('button', { name: 'Upload and choose', exact: true })).toBeDisabled();
          await page.screenshot({ path: info.outputPath(`field-${file.name}.png`) });
          await form.getByRole('button', { name: 'Close', exact: true }).click();
          await expect(form).toBeHidden();
          // The field still shows its own picture, with no error that seems to belong to it.
          await expect(field.getByText('current.png', { exact: true })).toBeVisible();
          await expect(field.getByRole('alert')).toHaveCount(0);
        }
        expect(sent).toBe(0);
      } finally {
        await page.goto('about:blank');
        await e2eStore.deleteTree(pageDoc);
        await e2eStore.delete(mediaDoc);
      }
    });
  });
}
