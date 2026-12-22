import { test, expect, type Page } from '@playwright/test';
import { gotoReady, openDetailsGroup, reloadReady } from './helpers/ready';
import { DEFAULT_MAIN, DEFAULT_SITE, e2eStore, PORTAL_ORIGIN } from './helpers/store';

// A page's sharing image (og_image) is chosen from the media library like a
// block image, shown as a thumbnail and removable. An external address that an
// existing page already has keeps working and stays editable as an address.
// The stored value is the image address, exactly as the old text field stored it.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=', 'base64');
const external = 'https://images.example.org/existing-share.png';

for (const mode of ['blocks', 'html'] as const) {
  for (const width of [390, 1440]) {
    test(`${mode} editor picks the sharing image from the library and keeps an external address at ${width}px`, async ({ page }, info) => {
      const id = `sharing-image-${mode}-${width}`;
      const mediaId = `sharing-image-fixture-${mode}-${width}`;
      const pageDoc = `${DEFAULT_MAIN}/pages/${id}`, mediaDoc = `${DEFAULT_SITE}/media/${mediaId}`;
      const wc = `/api/sites/default/working-copy/page/${id}`;
      const base = new URL(info.project.use.baseURL ?? PORTAL_ORIGIN).origin;
      const cdnUrl = `${base}/api/sites/default/media/${mediaId}/content`;
      await page.route(external, route => route.fulfill({ contentType: 'image/png', body: PNG }));
      await page.route(`${cdnUrl}*`, route => route.fulfill({ contentType: 'image/png', body: PNG }));
      await e2eStore.set(mediaDoc, { filename: `${mediaId}.png`, title: `Share card ${mode} ${width}`, mime_type: 'image/png', cdn_url: cdnUrl,
        width: 1200, height: 630, created_at: '2026-01-01T00:00:00Z', storage: { state: 'ready', provider: 'organization_r2' } });
      await e2eStore.set(pageDoc, { id, title: 'Sharing image', slug: id, path: `/${id}/`, status: 'draft', content_mode: mode, og_image: external,
        blocks: [{ id: 'intro', type: 'core/text', data: { html: '<p>Page content</p>' } }], html_content: '<p>Page content</p>' });
      const fieldId = mode === 'blocks' ? '#block-og-image' : '#html-og-image';
      const field = page.getByTestId('sharing-image-field');
      async function openSettings(target: Page) {
        if (mode === 'blocks') {
          // A phone's one-row top bar keeps Page settings under More actions.
          const more = target.getByRole('button', { name: 'More actions', exact: true });
          if (await more.isVisible()) await more.click();
          await target.getByRole('button', { name: 'Page settings', exact: true }).click();
          await openDetailsGroup(target, 'Search and sharing');
        }
        else {
          if (width < 768) await target.getByRole('navigation', { name: 'Editor panels' }).getByRole('button', { name: 'Edit', exact: true }).click();
          await target.getByRole('button', { name: 'SEO', exact: true }).click();
        }
      }
      async function save() {
        await page.getByRole('button', { name: 'Publish', exact: true }).click();
        await page.locator('.pmenu__panel').getByRole('button', { name: /^Save/ }).click();
        await expect(page.getByText('All changes saved', { exact: true })).toBeVisible();
      }
      try {
        await page.setViewportSize({ width, height: 900 });
        await gotoReady(page, `/app/sites/default/pages/${id}`);
        await openSettings(page);

        // Plain label and help; no "OG image (URL)" text field any more.
        await expect(field.locator(`label[for="${fieldId.slice(1)}"]`)).toHaveText('Sharing image');
        await expect(field).toContainText('Shown when the page is shared on social media and in link previews.');
        await expect(field).toContainText('default share image');
        await expect(page.getByText(/OG image/)).toHaveCount(0);

        // The existing external address: shown, and editable as an address.
        await field.scrollIntoViewIfNeeded();
        await expect(field.locator('.media-picker__chosen')).toHaveAttribute('src', external);
        await expect(page.locator(fieldId)).toHaveText('Change image');
        await field.getByText('Use a URL instead', { exact: true }).click();
        const address = field.getByRole('textbox', { name: 'Sharing image address' });
        await expect(address).toHaveValue(external);
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
        await page.screenshot({ path: info.outputPath('sharing-image-external.png') });

        // Choose a library image instead.
        await page.locator(fieldId).click();
        const picker = page.getByRole('dialog', { name: /from the media library/ });
        await picker.getByRole('searchbox', { name: 'Search the media library' }).fill(mediaId);
        await picker.locator('.tr-mp__tile', { hasText: `Share card ${mode} ${width}` }).click();
        await page.locator('dialog[open]').last().getByRole('button', { name: 'Choose', exact: true }).click();
        await expect(page.locator('dialog[open]')).toHaveCount(0);
        await expect(address).toHaveValue(cdnUrl);
        await expect(field.locator('.media-picker__chosen')).toBeVisible();
        if (mode === 'html') await expect(page.locator('.og__image img')).toHaveAttribute('src', cdnUrl);
        await page.screenshot({ path: info.outputPath('sharing-image-library.png') });
        await save();
        // Stored as the library address, the same value an image field stores.
        await expect.poll(async () => (await e2eStore.read(pageDoc)).og_image).toBe(cdnUrl);

        await reloadReady(page);
        await openSettings(page);
        await expect(field.locator('.media-picker__note').filter({ hasText: `${mediaId}.png` })).toBeVisible();

        // Remove clears the field; the site default applies again.
        await field.getByRole('button', { name: 'Remove', exact: true }).click();
        await expect(field.locator('.media-picker__chosen')).toHaveCount(0);
        await expect(page.locator(fieldId)).toHaveText('Choose image');
        await save();
        await expect.poll(async () => (await e2eStore.read(pageDoc)).og_image ?? '').toBe('');
      } finally {
        await page.goto('about:blank');
        await page.request.delete(wc, { headers: { Origin: PORTAL_ORIGIN } });
        await e2eStore.deleteTree(pageDoc);
        await e2eStore.deleteTree(mediaDoc);
      }
    });
  }
}
