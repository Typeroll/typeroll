import { test, expect, type Page } from '@playwright/test';
import { gotoReady } from './helpers/ready';

// A HEIC photo is converted to JPEG before upload where the browser can
// decode it (Safari). Chromium cannot, so here the fallback is checked: the
// photo is uploaded as it is, under its own name and type, with the HEIC
// warning before and after sending. The conversion itself is unit-tested with
// stubs (heic-conversion.test.ts, media-picker-dialog.test.ts) and needs a
// manual check in real Safari on an iPhone, iPad or Mac.

// The first 40 bytes of an iPhone HEIC photo (IMG_2043.HEIC): enough for the byte check, not a decodable picture.
const HEIC = Buffer.from('00000024667479706865696300000000' + '6d6966314d6950726d6961664d694842' + '686569630000' + '0c236d657461', 'hex');
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=', 'base64');

/** Answers the upload routes; returns what each upload asked to send (file name and type). */
async function acceptUploads(page: Page) {
  const base = new URL(test.info().project.use.baseURL ?? 'http://127.0.0.1:4322').origin;
  const sent: Array<{ filename: string; contentType: string }> = [];
  const records = new Map<string, Record<string, unknown>>();
  await page.route('**/api/sites/default/media/upload-status', route => route.fulfill({ json: { enabled: true } }));
  await page.route('**/api/sites/default/media/preparation', route => route.fulfill({ json: { state: 'complete', completed: 0, total: 0 } }));
  await page.route('**/api/sites/default/media/upload-url', async route => {
    const body = JSON.parse(route.request().postData() ?? '{}');
    sent.push({ filename: body.filename, contentType: body.contentType });
    const id = `heic-upload-${sent.length}`;
    records.set(id, { id, filename: body.filename, mime_type: body.contentType, size_bytes: body.size, sha256: 'c'.repeat(64),
      cdn_url: `${base}/api/sites/default/media/${id}/content`, created_at: '2026-01-01T00:00:00Z', storage: { state: 'ready', provider: 'organization_r2' } });
    await route.fulfill({ json: { uploadUrl: `https://upload.example.test/${id}`, mediaId: id, finalizeUrl: `/api/sites/default/media/${id}/finalize` } });
  });
  await page.route('https://upload.example.test/**', route => route.fulfill({ status: 200, headers: { 'Access-Control-Allow-Origin': '*' } }));
  await page.route(/\/api\/sites\/default\/media\/heic-upload-\d+(\/finalize|\/content)?$/, async route => {
    const url = new URL(route.request().url());
    const [, id, rest] = url.pathname.match(/\/media\/(heic-upload-\d+)(\/finalize|\/content)?$/)!;
    if (rest === '/finalize') return route.fulfill({ json: { ok: true, result: { sha256: 'c'.repeat(64) } } });
    if (rest === '/content') return route.fulfill({ contentType: 'image/png', body: PNG });
    return route.fulfill({ json: records.get(id!) });
  });
  return sent;
}

test('a HEIC photo this browser cannot decode is uploaded as it is, with the HEIC warning', async ({ page }) => {
  const sent = await acceptUploads(page);
  await gotoReady(page, '/app/sites/default/media');
  const input = page.locator('.media__toolbar input[type=file]');

  // One file: the upload form warns before sending and keeps the HEIC name.
  await input.setInputFiles({ name: 'IMG_2043.HEIC', mimeType: 'image/heic', buffer: HEIC });
  const form = page.getByRole('dialog', { name: 'Upload to the media library' });
  await expect(form.getByRole('note')).toContainText('HEIC pictures don’t show in most browsers');
  await expect(form.getByText('Converted from HEIC to JPEG.')).toHaveCount(0);
  await expect(form.locator('.tr-mp__ext')).toHaveText('.heic');
  await form.getByLabel('File name', { exact: true }).fill('Garden party');
  await form.getByRole('button', { name: 'Upload', exact: true }).click();
  await expect(form).toBeHidden();
  expect(sent).toEqual([{ filename: 'Garden party.heic', contentType: 'image/heic' }]);

  // Several files: the HEIC row keeps its warning; the PNG beside it uploads as usual.
  await input.setInputFiles([{ name: 'IMG_2044.HEIC', mimeType: 'image/heic', buffer: HEIC }, { name: 'logo.png', mimeType: 'image/png', buffer: PNG }]);
  const row = page.locator('.media__upload').filter({ hasText: 'IMG_2044.HEIC' });
  await expect(row).toContainText('Uploaded with a warning. HEIC pictures don’t show in most browsers');
  await expect(row).not.toContainText('Converted from HEIC to JPEG.');
  await expect.poll(() => sent.slice(1).sort((a, b) => a.filename.localeCompare(b.filename))).toEqual([
    { filename: 'IMG_2044.HEIC', contentType: 'image/heic' }, { filename: 'logo.png', contentType: 'image/png' },
  ]);
});
