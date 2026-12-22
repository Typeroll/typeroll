/**
 * What an editor is told about what visitors see: a match in a list that
 * updates without publishing is created, shown, changed and hidden, storage is
 * slow and then down, and an ordinary page still waits for the publication.
 * The live files are really written, to storage this spec serves itself.
 */
import { createCipheriv, createHash, randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { test, expect, type Page } from '@playwright/test';
import { CORE_BLOCK_TYPES } from '@typeroll/shared';
import { projectStaticPublication } from '../../../../scripts/lib/static-publication.mjs';
import { LOCAL_WORKER_VARS } from '../../playwright.config';
import { gotoReady } from './helpers/ready';
import { DEFAULT_MAIN, DEFAULT_SITE, e2eStore, PORTAL_ORIGIN } from './helpers/store';

const PUBLISHED = '2026-12-20T08:00:00.000Z', SAVED = '2026-12-19T08:00:00.000Z';
const list = (live: boolean, id = 'list') => ({ id, type: 'core/repeater', data: { source_type: 'pages', content_type: 'matches', ...(live ? { live_updates: true } : {}) },
  children: [{ id: 'title', type: 'core/heading', data: { text: '{{item.title}}', level: 'h3' } }] });
const matchType = { id: 'matches', name: 'matches', label_singular: 'Match', label_plural: 'Matches', route_template: '', created_at: SAVED, fields: [{ name: 'opponent', label: 'Opponent', type: 'text' }] };
const pages = [
  { id: 'fixtures', title: 'Fixtures', slug: 'fixtures', status: 'published', content_type: 'page', content_mode: 'blocks', blocks: [list(true)], date_updated: SAVED },
  { id: 'archive', title: 'Archive', slug: 'archive', status: 'published', content_type: 'page', content_mode: 'blocks', blocks: [list(false)], date_updated: SAVED },
  { id: 'match-first', title: 'First game', slug: 'match-first', status: 'published', content_type: 'matches', content_mode: 'blocks', blocks: [], fields: {}, date_updated: SAVED },
];

/** Object storage for the portal under test: answers, waits or fails, and keeps what was written. */
const storage = { objects: new Map<string, string>(), mode: 'up' as 'up' | 'down', held: [] as Array<() => void>, hold: false, server: undefined as Server | undefined };
const liveText = () => [...storage.objects].filter(([key]) => key.includes('_list-')).map(([, body]) => body).join('\n');
const seal = (value: unknown) => {
  const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', createHash('sha256').update(LOCAL_WORKER_VARS.INTEGRATIONS_SECRET_KEY!, 'utf8').digest(), iv);
  const text = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
  return ['v1', iv, cipher.getAuthTag(), text].map(part => typeof part === 'string' ? part : part.toString('base64url')).join('.');
};

const paths = { site: DEFAULT_SITE, version: DEFAULT_MAIN, target: `${DEFAULT_SITE}/publishing_targets/main`, domains: `${DEFAULT_SITE}/publishing/domains`, connection: 'organizations/default/publishing_connections/cloudflare' };
const before = new Map<string, Record<string, unknown> | null>();
const originalPages = new Set<string>();

test.beforeAll(async () => {
  storage.server = createServer((request, response) => {
    let body = '';
    request.on('data', chunk => { body += chunk; });
    request.on('end', () => {
      const answer = () => {
        if (storage.mode === 'down') { response.writeHead(403).end('<Error><Code>AccessDenied</Code></Error>'); return; }
        const key = decodeURIComponent(new URL(request.url!, 'http://storage').pathname);
        if (request.method === 'PUT') storage.objects.set(key, body); else if (request.method === 'DELETE') storage.objects.delete(key);
        response.writeHead(request.method === 'DELETE' ? 204 : 200).end();
      };
      if (storage.hold) storage.held.push(answer); else answer();
    });
  });
  await new Promise<void>(resolve => storage.server!.listen(4330, '127.0.0.1', resolve));

  for (const path of Object.values(paths)) before.set(path, await e2eStore.get(path));
  const site = before.get(paths.site)!;
  await e2eStore.set(`${DEFAULT_MAIN}/content_types/matches`, matchType);
  for (const page of pages) await e2eStore.set(`${DEFAULT_MAIN}/pages/${page.id}`, page);
  const settings = await e2eStore.get(`${DEFAULT_MAIN}/settings/default`);
  const saved = await e2eStore.list(`${DEFAULT_MAIN}/pages`);
  for (const page of saved) originalPages.add(page.id);
  await e2eStore.set(paths.site, { ...site, media_id: 'e2evisible1', publishing_mode: 'customer' });
  await e2eStore.set(paths.connection, { status: 'connected', media_ready: true, auth_method: 'api_token', cloudflare: { account_id: 'a'.repeat(32), account_name: 'Club', bucket: 'originals', public_bucket: 'public' },
    encrypted_credentials: seal({ org_id: 'default', provider: 'cloudflare', hosting_group_id: 'default', credentials: { api_token: 'synthetic', access_key_id: 'synthetic', secret_access_key: 'synthetic' } }) });
  const hosts = { website_host: 'www.club.example', media_host: 'media.club.example', media_path_prefix: '', redirect_hosts: [] };
  await e2eStore.set(paths.domains, { revision: 'e2e', desired: hosts, active: hosts, dns_mode: 'automatic' });
  // The last finished publication, as a publication freezes it.
  const frozen = JSON.stringify(projectStaticPublication({ site: { id: 'default', name: 'Club', domain: hosts.website_host }, settings: settings ?? {}, pages: saved.filter(page => pages.some(own => own.id === page.id)), partials: [], menus: [], media: [], blockTypes: [], pageTemplates: [], redirects: [],
    contentTypes: [matchType], forms: [], extensions: [], liveBaseUrl: 'https://media.club.example/live' } as never, { siteUrl: `https://${hosts.website_host}`, coreCommit: 'f'.repeat(40), publishedAt: PUBLISHED, noindex: false, coreBlockTypes: CORE_BLOCK_TYPES } as never));
  const digest = createHash('sha256').update(frozen).digest('hex'), chunks = frozen.match(/[\s\S]{1,120000}/g)!;
  for (const [index, data] of chunks.entries()) await e2eStore.set(`${DEFAULT_SITE}/deploys/visible/snapshot_versions/${digest}/chunks/${String(index).padStart(4, '0')}`, { data });
  await e2eStore.set(paths.target, { last_publication: { snapshot_job_id: 'visible', publication_id: 'visible', snapshot_format: 1, snapshot_digest: digest, snapshot_chunks: chunks.length } });
  await e2eStore.set(`${DEFAULT_SITE}/live_files/published-main`, { publication_id: 'visible', ids: saved.map(page => page.id) });
  await e2eStore.set(paths.version, { ...before.get(paths.version), last_deployed_at: PUBLISHED, last_deployed_content_at: PUBLISHED });
  // The site's bucket rule is in place, so no write asks Cloudflare about it.
  await e2eStore.set(`${DEFAULT_SITE}/live_files/cors`, { bucket: 'public', origins: [...new Set([`https://${hosts.website_host}`, ...[site.domain, site.staging_url].filter(Boolean).map(host => `https://${String(host).replace(/^https?:\/\//, '')}`)])].sort() });
  await e2eStore.set(`${DEFAULT_SITE}/live_files/lists`, { types: ['matches'], publication_id: 'visible' });
});

test.afterAll(async () => {
  storage.hold = false; for (const answer of storage.held.splice(0)) answer();
  await new Promise(resolve => storage.server!.close(resolve));
  for (const [path, doc] of before) { if (doc) await e2eStore.set(path, doc); else await e2eStore.delete(path); }
  for (const page of await e2eStore.list(`${DEFAULT_MAIN}/pages`)) if (page.content_type === 'matches' || pages.some(own => own.id === page.id)) await e2eStore.deleteTree(`${DEFAULT_MAIN}/pages/${page.id}`);
  for (const doc of ['lists', 'cors', 'files', 'published-main']) await e2eStore.delete(`${DEFAULT_SITE}/live_files/${doc}`);
  await e2eStore.deleteTree(`${DEFAULT_SITE}/deploys/visible`);
  await e2eStore.delete(`${DEFAULT_MAIN}/content_types/matches`);
});

const shot = async (page: Page, name: string) => {
  if (process.env.TYPEROLL_E2E_SCREENSHOTS) await page.screenshot({ path: `${process.env.TYPEROLL_E2E_SCREENSHOTS}/${name}-${page.viewportSize()!.width}.png` });
};
const fits = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);

for (const width of [390, 1280]) {
  test(`a match is drafted, shown, changed and hidden, and the editor says what visitors see (${width} px)`, async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width, height: 844 });
    storage.mode = 'up';
    await gotoReady(page, '/app/sites/default/pages?content_type=matches');
    await page.getByLabel('Content type for new page').selectOption('matches');
    await page.getByPlaceholder('Page title').fill(`Derby ${width}`);
    await page.getByRole('button', { name: '+ New page' }).click();
    await page.waitForURL(/\/pages\/matches-derby/);
    await gotoReady(page, page.url());
    const form = page.locator('.record-visibility'), now = form.getByRole('status'), choice = form.getByLabel('Visibility');
    const save = (name: string) => page.getByRole('button', { name, exact: true }).first();
    const title = page.locator('#block-page-title');

    // A draft.
    await expect(now).toHaveText('Draft. Visitors do not see it.');
    await expect(choice.locator('option:checked')).toHaveText('Draft');
    await title.fill(`Derby at home ${width}`);
    await expect(save('Save draft')).toBeEnabled();
    await shot(page, '1-draft-unsaved');
    await save('Save draft').click();
    await expect(save('Saved')).toBeDisabled();
    await expect(now).toHaveText('Draft. Visitors do not see it.');
    expect(liveText()).not.toContain('Derby at home');
    await shot(page, '2-draft-saved');

    // Shown. While the file is on its way, nothing says "Visible".
    storage.hold = true;
    await choice.selectOption('published');
    await expect(now).toContainText('It is being shown on the live site now');
    await expect(form).not.toContainText('Visible on the site');
    await expect(page.locator('.doc-status')).toHaveAttribute('data-visibility', 'updating');
    await shot(page, '3-being-shown');
    storage.hold = false; for (const answer of storage.held.splice(0)) answer();
    await expect(now).toContainText(/^Visible on the site since .+ in Fixtures\. Archive shows it when the site is published\.$/, { timeout: 20_000 });
    expect(liveText()).toContain(`Derby at home ${width}`);
    await expect(page.locator('.saved-notice')).toContainText('Visible on the site since');
    await fits(page);
    await shot(page, '4-visible');

    // Changed: the button says that saving is public.
    await title.fill(`Derby moved ${width}`);
    await expect(save('Save and show on the site')).toBeEnabled();
    await expect(now).toHaveText('Unsaved changes. Visitors see the earlier version.');
    // What the notice said about the save before is no longer the whole truth.
    await expect(page.getByRole('region', { name: 'Saved changes' })).toHaveCount(0);
    await fits(page);
    await shot(page, '5-visible-unsaved');
    const box = (await save('Save and show on the site').boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(width);

    // Storage is down: saved, but not shown, with another try.
    storage.mode = 'down';
    await save('Save and show on the site').click();
    await expect(now).toContainText('Saved, but not shown on the live site. Visitors see the earlier version.', { timeout: 20_000 });
    expect((await e2eStore.read(`${DEFAULT_MAIN}/pages/${page.url().split('/').pop()!}`)).title).toBe(`Derby moved ${width}`);
    expect(liveText()).not.toContain('Derby moved');
    await shot(page, '6-not-shown');
    storage.mode = 'up';
    await form.getByRole('button', { name: 'Try again' }).click();
    await expect(now).toContainText('Visible on the site since', { timeout: 20_000 });
    expect(liveText()).toContain(`Derby moved ${width}`);

    // The menu for the site: the match is not something that waits to be seen.
    await page.locator('.pmenu__trigger').click();
    await expect(page.locator('[data-visibility-now]')).toContainText('Visible on the site since');
    await page.locator('[data-visibility-now]').scrollIntoViewIfNeeded();
    await shot(page, '7-publish-menu');
    await page.keyboard.press('Escape');

    // Hidden again.
    await choice.selectOption('draft');
    await expect(now).toHaveText('Draft. Visitors do not see it.', { timeout: 20_000 });
    expect(liveText()).not.toContain('Derby moved');
    await shot(page, '8-hidden');
  });

  test(`a published match is deleted, and the Pages list and an ordinary page say what waits (${width} px)`, async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width, height: 844 });
    storage.mode = 'up';
    await e2eStore.set(`${DEFAULT_MAIN}/pages/match-first`, pages[2]!);
    await e2eStore.set(`${DEFAULT_MAIN}/pages/fixtures`, pages[0]!);

    // An ordinary page: saving waits for the publication.
    await gotoReady(page, '/app/sites/default/pages/fixtures');
    const line = page.locator('.doc-status');
    await expect(line).toHaveAttribute('data-visibility', 'visible');
    await expect(line.locator(':visible').filter({ hasText: 'Visible' }).first()).toBeVisible();
    await shot(page, '9-page-visible');
    if (width < 600) await page.getByRole('button', { name: 'Details', exact: true }).click();
    await page.getByLabel('Page title', { exact: true }).fill('Fixtures and results');
    await expect(line).toHaveAttribute('data-visibility', 'unsaved');
    if (width < 600) await page.getByRole('button', { name: 'More actions' }).click();
    const save = page.getByRole('button', { name: 'Save', exact: true }).locator('visible=true').first();
    await expect(save).toBeEnabled();
    await shot(page, '10-page-unsaved');
    await save.click();
    await expect(line).toHaveAttribute('data-visibility', 'waiting');
    await expect(line).toContainText('Saved. Waits until the site is published. Visitors see the earlier version until then.');
    await fits(page);
    await shot(page, '11-page-waiting');

    await gotoReady(page, '/app/sites/default/pages');
    const row = (title: string) => page.locator('tr.page-row').filter({ has: page.getByRole('link', { name: title, exact: true }) }).locator('.page-row__visibility');
    await expect(row('First game')).toContainText('Visible');
    await expect(row('Fixtures and results')).toContainText('Visible, earlier version');
    await expect(row('Archive')).toHaveAttribute('data-visibility', 'visible');
    await row('Fixtures and results').scrollIntoViewIfNeeded();
    await fits(page);
    // The row's buttons never lie over its date.
    if (width > 640) expect(await page.locator('tr.page-row').evaluateAll(rows => rows.every(row => row.querySelector('.page-row__action')!.getBoundingClientRect().left >= row.querySelector('[data-label="Updated"]')!.getBoundingClientRect().right))).toBe(true);
    await shot(page, '12-pages-list');

    // Deleted: it leaves the live list at once, and the published list later.
    await page.getByRole('button', { name: 'Delete First game' }).click();
    const question = page.getByRole('dialog');
    await expect(question).toContainText('Lists that update at once stop showing it within about a minute.');
    await shot(page, '13-delete-question');
    await question.getByRole('button', { name: 'Delete', exact: true }).click();
    await expect(page.locator('.saved-notice')).toContainText('Deleted.');
    await expect.poll(() => liveText()).not.toContain('First game');
    await shot(page, '14-deleted');
    await page.request.delete('/api/sites/default/working-copy/page/fixtures', { headers: { Origin: PORTAL_ORIGIN } });
  });
}
