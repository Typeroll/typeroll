import { test, expect } from '@playwright/test';
import { DEFAULT_MAIN, DEFAULT_SITE, e2eStore, PORTAL_ORIGIN } from './helpers/store';
import { gotoReady } from './helpers/ready';

test('isolated origin keeps the actual editor and shared preview working without portal authority', async ({ page }) => {
  test.skip(process.env.TYPEROLL_E2E_ISOLATED_PREVIEW !== 'true', 'Run with TYPEROLL_E2E_ISOLATED_PREVIEW=true');
  const id = 'isolated-preview', doc = `${DEFAULT_MAIN}/pages/${id}`;
  const mediaDoc = `${DEFAULT_SITE}/media/isolated-preview-pdf`;
  const pdfUrl = `${PORTAL_ORIGIN}/api/sites/default/media/isolated-preview-pdf/content`;
  await e2eStore.set(mediaDoc, { mime_type: 'application/pdf', cdn_url: pdfUrl, filename: 'preview.pdf' });
  let asset: string | undefined;
  page.on('response', response => { const url = new URL(response.url()); if (!asset && url.origin === PORTAL_ORIGIN && url.pathname.startsWith('/_astro/')) asset = url.pathname; });
  await page.route('https://www.youtube.com/embed/isolated-preview-test', route => route.fulfill({ contentType: 'text/html', headers: { 'Content-Security-Policy': 'frame-ancestors *' }, body: '<label>Name <input></label><button>Continue</button>' }));
  await e2eStore.set(doc, { title: 'Isolated preview', slug: id, path: `/${id}/`, content_mode: 'blocks', status: 'draft', blocks: [
    { id: 'heading', type: 'core/heading', data: { text: 'Original heading', level: 'h2' } },
    { id: 'file', type: 'core/prose', data: { html: `<p><a href="${pdfUrl}#page=2">Preview PDF</a></p>` } },
    { id: 'partner', type: 'core/embed', data: { html: '<iframe title="Partner form" src="https://www.youtube.com/embed/isolated-preview-test" style="width:100%;height:140px"></iframe>' } },
  ] });
  try {
    await gotoReady(page, `/app/sites/default/pages/${id}`);
    const iframe = page.locator('iframe[title="Preview"]');
    await expect(iframe).toBeVisible();
    const preview = iframe.contentFrame();
    await expect(preview.getByRole('heading', { name: 'Original heading' })).toBeVisible();
    await expect(preview.frameLocator('iframe[title="Partner form"]').getByRole('button', { name: 'Continue' })).toBeVisible();
    // The embed note is a closed icon over the embed, outside the page flow.
    const note = preview.locator('[data-preview-embed-help]');
    await expect(note.locator('summary')).toHaveAttribute('title', 'External content in preview · www.youtube.com');
    await expect(note.locator('details')).not.toHaveAttribute('open', '');
    await note.locator('summary').click();
    await expect(preview.getByText(/Typeroll cannot confirm/)).toBeVisible();
    const file = preview.getByRole('link', { name: 'Preview PDF', exact: true });
    await expect(file).toHaveAttribute('data-preview-file-link', '1');
    await expect(file).toHaveAttribute('target', '_blank');
    await expect(file).toHaveAttribute('href', /\/preview\/default\/media\/isolated-preview-pdf\?token=[^#]+#page=2$/);
    const frame = await iframe.elementHandle().then(handle => handle!.contentFrame());
    const origin = new URL(frame!.url()).origin;
    expect(origin).not.toBe(PORTAL_ORIGIN);
    expect(new URL(origin).hostname).toMatch(/^[a-f0-9]{32}\.localhost$/);
    expect(await frame!.evaluate(() => { try { return parent.document.title; } catch { return 'isolated'; } })).toBe('isolated');
    await preview.getByRole('heading', { name: 'Original heading' }).click();
    // A canvas click must reach the parent through the exact-origin bridge.
    await expect(page.getByRole('heading', { name: 'Heading', level: 3, exact: true })).toBeVisible();
    const heading = preview.locator('[data-edit="heading:text"]');
    await heading.dblclick();
    await heading.fill('Edited isolated heading');
    await heading.press('Enter');
    await expect.poll(async () => JSON.stringify((await (await page.request.get(`/api/sites/default/working-copy/page/${id}`)).json()).working_copy)).toContain('Edited isolated heading');
    expect(asset).toBeTruthy();
    // Control: the same address answers on the portal host, so the 404s below come from the preview host.
    expect((await page.request.get(new URL(asset!, PORTAL_ORIGIN).href)).status()).toBe(200);
    for (const path of ['/api/auth/get-session', '/api/v1/sites', '/app', ...(asset ? [new URL(asset, PORTAL_ORIGIN).pathname] : [])]) {
      // Browsers resolve *.localhost themselves; Node asks the machine's DNS, which may not know it.
      const response = await page.request.get(new URL(path, PORTAL_ORIGIN).href, { headers: { Host: new URL(origin).host } });
      expect(response.status()).toBe(404);
      expect(response.headers()['set-cookie']).toBeUndefined();
    }
    const minted = await page.request.post('/api/sites/default/preview-link', { headers: { Origin: PORTAL_ORIGIN }, data: { path: id } });
    expect(minted.status()).toBe(200);
    const link = await minted.json();
    // Shared links run site scripts, so they never share the editor canvas origin.
    const viewOrigin = new URL(link.url).origin;
    expect(viewOrigin).not.toBe(origin);
    expect(new URL(viewOrigin).hostname).toMatch(/^[a-f0-9]{32}\.localhost$/);
    await page.goto(link.url + '&consent=necessary');
    await expect(page.frameLocator('#preview').getByRole('heading', { name: 'Original heading' })).toBeVisible();
    await page.screenshot({ path: '/tmp/typeroll-isolated-portal-preview.png', fullPage: true });
  } finally { await page.goto('about:blank'); await page.request.delete(`/api/sites/default/working-copy/page/${id}`, { headers: { Origin: PORTAL_ORIGIN } }); await e2eStore.deleteTree(doc); await e2eStore.deleteTree(mediaDoc); }
});
