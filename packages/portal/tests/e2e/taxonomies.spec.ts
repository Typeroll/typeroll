/**
 * Shared taxonomies on the default site (render version 37, dev session):
 *   - three content types (videos, articles, press releases) each have a
 *     multiselect "Topics" field; one is converted into the site taxonomy
 *     "Topics" in the content type editor (with its dry-run preview), the
 *     other two are linked to it (with the preview of matched and unmatched
 *     values)
 *   - on Categories and tags: edit a term's heading, intro and SEO texts,
 *     reorder, give it page content above and below the list, add and delete
 *     terms (a used one is refused), create and delete an empty taxonomy
 *   - a menu lists the terms; a list Page at /topics/ over all three types
 *     hosts the archive pages; an article's field list links its topics
 *   - the list Page's settings pick the category field and the other content
 *     types by name
 *   - the site preview of the list, a term's archive (heading, intro, own
 *     content, links, cards naming their type) and its second page, the empty
 *     term's message and an article, with the previewed address in the bar
 * Screenshots go to the test's output directory, or to
 * TYPEROLL_E2E_SHOTS_DIR when it is set.
 */
import { test, expect, type Locator, type Page } from '@playwright/test';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { gotoReady } from './helpers/ready';
import { DEFAULT_MAIN, PORTAL_ORIGIN, e2eStore } from './helpers/store';
import { localFixtureDocuments, writeFixtureTree } from './seed-store.mjs';
import { answerConfirmation } from './helpers/confirm';

const SITE = 'default';
const settingsFile = `${DEFAULT_MAIN}/settings/default`;
const headers = { Origin: PORTAL_ORIGIN };
const TYPES = ['tx-videos', 'tx-articles', 'tx-press'] as const;
const LIST_PAGE = 'tx-topics';
const template = fileURLToPath(new URL('../../../site-template/', import.meta.url));
const STATIC = 'https://taxonomies.test';
const run = promisify(execFile);

const choices = (values: string[], labels: string[]) => ({ name: 'topics', type: 'multiselect', label: 'Topics', options: values, option_labels: labels });
const contentTypes: Record<(typeof TYPES)[number], Record<string, unknown>> = {
  'tx-videos': { name: 'tx-videos', label_singular: 'Video', label_plural: 'Videos', route_template: '/videos/{slug}', sort_field: 'date_published', sort_dir: 'desc',
    fields: [choices(['sport', 'culture', 'science', 'travel'], ['Sport', 'Culture', 'Science', 'Travel'])] },
  // Values stored by label ("Sport"), by id ("culture") and one no term has ("Gossip").
  'tx-articles': { name: 'tx-articles', label_singular: 'Article', label_plural: 'Articles', route_template: '/articles/{slug}', sort_field: 'date_published', sort_dir: 'desc',
    fields: [choices(['Sport', 'culture', 'Science', 'Gossip'], ['Sport', 'Culture', 'Science', 'Gossip'])] },
  'tx-press': { name: 'tx-press', label_singular: 'Press release', label_plural: 'Press releases', route_template: '/press/{slug}', sort_field: 'date_published', sort_dir: 'desc',
    fields: [choices(['sport', 'Culture'], ['Sport', 'Culture'])] },
};

interface Item { id: string; type: (typeof TYPES)[number]; title: string; topics: string[]; day: number }
// Sport: 14 items over three types, so with six per page its archive has three pages.
const ITEMS: Item[] = [
  ...[1, 4, 7, 10, 13].map((day, i) => ({ id: `tx-video-${i + 1}`, type: 'tx-videos' as const, title: `Sport video ${i + 1}`, topics: ['sport'], day })),
  ...[2, 5, 8, 11, 14].map((day, i) => ({ id: `tx-article-${i + 1}`, type: 'tx-articles' as const, title: `Sport article ${i + 1}`, topics: i === 0 ? ['Sport', 'Science'] : ['Sport'], day })),
  ...[3, 6, 9, 12].map((day, i) => ({ id: `tx-press-${i + 1}`, type: 'tx-press' as const, title: `Sport press release ${i + 1}`, topics: ['sport'], day })),
  { id: 'tx-video-culture', type: 'tx-videos', title: 'Culture video', topics: ['culture'], day: 15 },
  { id: 'tx-article-culture', type: 'tx-articles', title: 'Culture article', topics: ['culture', 'Gossip'], day: 16 },
  { id: 'tx-press-culture', type: 'tx-press', title: 'Culture press release', topics: ['Culture'], day: 17 },
  { id: 'tx-video-science', type: 'tx-videos', title: 'Science video', topics: ['science'], day: 18 },
];
const route = (type: Item['type']) => ({ 'tx-videos': 'videos', 'tx-articles': 'articles', 'tx-press': 'press' })[type];
const pageDoc = (item: Item) => ({
  title: item.title, slug: item.id, path: `/${route(item.type)}/${item.id}`, content_type: item.type, status: 'published', content_mode: 'blocks',
  date_published: `2026-11-${String(item.day).padStart(2, '0')}`, fields: { topics: item.topics },
  blocks: [{ id: `${item.id}-text`, type: 'core/prose', data: { html: `<p>${item.title} body.</p>` } }],
});

test.use({ actionTimeout: 15_000 });

const shotsDir = (info: { outputPath: (...parts: string[]) => string }) => process.env.TYPEROLL_E2E_SHOTS_DIR ?? info.outputPath('shots');

test('categories and tags shared by three content types, with archive pages in the preview', async ({ page }, info) => {
  test.setTimeout(360_000);
  const dir = shotsDir(info);
  fs.mkdirSync(dir, { recursive: true });
  // Full-page shots of the portal repeat its sticky sidebar; long portal
  // screens are shot as the element that matters instead.
  const shot = async (name: string, options: { fullPage?: boolean; target?: Page; element?: Locator } = {}) => {
    const file = path.join(dir, `${name}.png`);
    if (options.element) return options.element.screenshot({ path: file });
    return (options.target ?? page).screenshot({ path: file, fullPage: options.fullPage ?? true });
  };
  const problems: string[] = [];
  page.on('pageerror', error => problems.push(`[pageerror] ${error.message}`));
  // Deleting a used term is refused with 409 on purpose; the browser logs that response.
  page.on('console', message => { if (message.type() === 'error' && !/status of 409/.test(message.text())) problems.push(`[console] ${message.text()}`); });

  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'tr-taxonomies-'));
  const fixtures = fs.mkdtempSync(path.join(os.tmpdir(), 'tr-taxonomies-fixtures-'));
  const originalSettings = await e2eStore.read(settingsFile);
  const redirectsBefore = new Set((await e2eStore.list(`${DEFAULT_MAIN}/redirects`)).map(entry => entry.id));
  const menusBefore = new Set((await e2eStore.list(`${DEFAULT_MAIN}/menus`)).map(entry => entry.id));
  const templatesBefore = new Set((await e2eStore.list(`${DEFAULT_MAIN}/page_templates`)).map(entry => entry.id));
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    const upgrade = await page.request.post(`/api/sites/${SITE}/render-version`, { headers, data: { render_version: 37 } });
    expect(upgrade.ok()).toBe(true);
    await e2eStore.setMany([
      ...TYPES.map(type => [`${DEFAULT_MAIN}/content_types/${type}`, { ...contentTypes[type], created_at: '2026-11-01T00:00:00Z' }] as [string, Record<string, unknown>]),
      ...ITEMS.map(item => [`${DEFAULT_MAIN}/pages/${item.id}`, pageDoc(item)] as [string, Record<string, unknown>]),
    ]);

    // ── Categories and tags, empty ───────────────────────────────────────
    await gotoReady(page, `/app/sites/${SITE}/taxonomies`);
    await expect(page.getByRole('heading', { name: 'Categories and tags', level: 1 })).toBeVisible();
    await expect(page.getByText('No categories or tags yet.')).toBeVisible();
    await shot('01-categories-screen-empty');

    // ── Convert the videos' Topics field, with the dry-run preview ───────
    await gotoReady(page, `/app/sites/${SITE}/content-types/tx-videos`);
    await page.getByRole('button', { name: 'Manage these choices as categories…' }).click();
    const convert = page.getByRole('group', { name: 'Manage “Topics” as categories' });
    await convert.getByLabel('Archive address of a category').fill('/topics/{term}/');
    await convert.getByRole('button', { name: 'Preview the categories' }).click();
    await expect(convert.getByText('4 categories:')).toBeVisible();
    await expect(convert.getByText('/topics/sport/ · 5 pages')).toBeVisible();
    await shot('02-content-type-convert-preview', { element: convert });
    await convert.getByRole('button', { name: 'Convert to categories' }).click();
    const linked = page.getByRole('group', { name: 'Topics categories' });
    await expect(linked.getByText(/Linked to/)).toContainText('Topics — 4 terms');
    await shot('03-content-type-linked', { element: page.locator('fieldset', { has: linked }) });

    // ── Link the other two fields, checking the preview first ────────────
    await gotoReady(page, `/app/sites/${SITE}/content-types/tx-articles`);
    await page.getByRole('button', { name: 'Link to an existing taxonomy…' }).click();
    const link = page.getByRole('group', { name: 'Link “Topics” to a taxonomy' });
    await link.getByLabel('Taxonomy').selectOption('topics');
    await link.getByRole('button', { name: 'Preview' }).click();
    const matches = link.getByRole('list', { name: 'Values and their terms' });
    await expect(matches.getByRole('listitem')).toHaveText([
      '“Sport” → Sport (same name · 5 pages)', '“culture” → Culture (same id · 1 page)', '“Science” → Science (same name · 1 page)',
    ]);
    await expect(link.getByRole('note')).toContainText('No term for: “Gossip” (1 page).');
    await expect(link.getByText('5 pages will be changed to store the term id.')).toBeVisible();
    await shot('04-content-type-link-preview', { element: link });
    await link.getByRole('button', { name: 'Link', exact: true }).click();
    await expect(page.getByRole('group', { name: 'Topics categories' }).getByText(/Linked to/)).toBeVisible();
    // Pages matched by name now store the term id; the unmatched value stays.
    expect((await e2eStore.read(`${DEFAULT_MAIN}/pages/tx-article-1`)).fields.topics).toEqual(['sport', 'science']);
    expect((await e2eStore.read(`${DEFAULT_MAIN}/pages/tx-article-culture`)).fields.topics).toEqual(['culture', 'Gossip']);

    await gotoReady(page, `/app/sites/${SITE}/content-types/tx-press`);
    await page.getByRole('button', { name: 'Link to an existing taxonomy…' }).click();
    await link.getByLabel('Taxonomy').selectOption('topics');
    await link.getByRole('button', { name: 'Preview' }).click();
    await expect(matches.getByRole('listitem')).toHaveText(['“sport” → Sport (same id · 4 pages)', '“Culture” → Culture (same name · 1 page)']);
    await expect(link.getByRole('note')).toHaveCount(0);
    await link.getByRole('button', { name: 'Link', exact: true }).click();
    await expect(page.getByRole('group', { name: 'Topics categories' }).getByText(/Linked to/)).toBeVisible();

    // ── Categories and tags: the taxonomy and its terms ──────────────────
    await gotoReady(page, `/app/sites/${SITE}/taxonomies`);
    await expect(page.getByRole('heading', { name: 'Categories and tags (1)' })).toBeVisible();
    await expect(page.getByText('/topics/{term}/ · 4 terms')).toBeVisible();
    await expect(page.getByText('Used by Articles › Topics, Press releases › Topics, Videos › Topics')).toBeVisible();
    await shot('05-categories-screen-list', { fullPage: false });
    await page.setViewportSize({ width: 390, height: 844 });
    await gotoReady(page, `/app/sites/${SITE}/taxonomies`);
    await shot('06-categories-screen-list-390');
    await page.setViewportSize({ width: 1440, height: 900 });
    await gotoReady(page, `/app/sites/${SITE}/taxonomies`);

    // A second, empty taxonomy: created and deleted again.
    await page.getByLabel('Name').fill('Series');
    await expect(page.getByText('Empty uses /series/{term}/.')).toBeVisible();
    await page.getByRole('button', { name: 'Create', exact: true }).click();
    const editor = page.locator('.taxonomy-editor');
    await expect(editor.getByRole('heading', { name: 'Series (0 terms)' })).toBeVisible();
    await expect(page).toHaveURL(/\?taxonomy=series$/);
    await shot('07-new-empty-taxonomy', { fullPage: false });
    await editor.getByRole('button', { name: 'Delete taxonomy' }).click();
    await answerConfirmation(page, /^Delete /);
    await expect(page.getByText('Deleted the taxonomy.')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Categories and tags (1)' })).toBeVisible();

    await page.getByRole('button', { name: 'Topics', exact: true }).click();
    await expect(editor.getByRole('heading', { name: 'Topics (4 terms)' })).toBeVisible();
    const terms = editor.getByRole('list', { name: 'Topics terms' });
    await expect(terms.getByRole('listitem').locator('strong')).toHaveText(['Sport', 'Culture', 'Science', 'Travel']);
    await shot('08-taxonomy-editor', { element: editor });

    // Heading, intro and SEO texts of Sport.
    await editor.getByRole('button', { name: 'Edit Sport' }).click();
    const form = editor.getByRole('form', { name: 'Edit Sport' });
    await form.getByLabel('Heading of the archive page (optional)').fill('All about sport');
    await form.getByLabel('Intro (optional)').fill('Matches, results and interviews.\n\nUpdated every week.');
    await form.getByLabel('SEO title (optional)').fill('Sport news and videos');
    await form.getByLabel('SEO description (optional)').fill('Every sport video, article and press release.');
    await shot('09-term-edit-form', { element: editor });
    await form.getByRole('button', { name: /^Save (tag|category)$/ }).click();
    await expect(editor.getByRole('status')).toHaveText('Saved “Sport”.');

    // Reorder: Science before Culture.
    await editor.getByRole('button', { name: 'Move Science up' }).click();
    await expect(editor.getByRole('status')).toHaveText('Moved “Science”.');
    await expect(terms.getByRole('listitem').locator('strong')).toHaveText(['Sport', 'Science', 'Culture', 'Travel']);

    // A used term cannot be deleted; the pages that use it are listed.
    await terms.getByRole('listitem').filter({ hasText: 'Sport' }).getByRole('button', { name: 'Delete' }).click();
    await answerConfirmation(page, /^Delete /);
    await expect(editor.getByRole('alert')).toBeVisible();
    await expect(editor.getByRole('list', { name: /Pages that use the/ }).getByRole('listitem')).toHaveCount(14);
    await shot('10-delete-used-term-refused', { element: editor });

    // An unused term is added and deleted.
    await editor.getByLabel(/^New (category|tag)$/).fill('Gardening');
    await editor.getByRole('button', { name: 'Add', exact: true }).click();
    await expect(editor.getByRole('status')).toHaveText('Added “Gardening” at /topics/gardening/.');
    await terms.getByRole('listitem').filter({ hasText: 'Gardening' }).getByRole('button', { name: 'Delete' }).click();
    await answerConfirmation(page, /^Delete /);
    await expect(editor.getByRole('status')).toContainText('Deleted “Gardening”.');
    await expect(terms.getByRole('listitem').locator('strong')).toHaveText(['Sport', 'Science', 'Culture', 'Travel']);

    // Sport's own page content: a heading and text above the list, a heading below.
    await editor.getByRole('button', { name: 'Edit the page content of Sport' }).click();
    const content = editor.getByRole('group', { name: 'Page content of Sport' });
    const addBlock = async (label: string) => {
      await content.getByRole('tab', { name: /Add/ }).click();
      await content.getByLabel('Search blocks').fill(label);
      await content.locator('.block-editor__library-card', { hasText: new RegExp(`^${label}$`) }).first().click();
    };
    await addBlock('Heading');
    await content.getByRole('region', { name: 'Selected block' }).getByLabel('Heading text').fill('Sport this season');
    await addBlock('Text');
    const inspector = content.getByRole('region', { name: 'Selected block' });
    await inspector.getByRole('textbox', { name: 'Content' }).click();
    await page.keyboard.type('The season so far, in videos, articles and press releases.');
    await shot('11-term-page-content-above', { element: content });
    await content.getByRole('tab', { name: /Content below the list/ }).click();
    await addBlock('Heading');
    await inspector.getByLabel('Heading text').fill('More from the sports desk');
    await shot('12-term-page-content-below', { element: content });
    await content.getByRole('button', { name: 'Save page content' }).click();
    await expect(editor.getByRole('status')).toHaveText('Saved the page content of “Sport”.');
    await expect(editor.getByRole('button', { name: 'Edit the page content of Sport' })).toHaveText('Page content (3)');
    await shot('13-taxonomy-editor-after-edits', { element: editor });
    await page.setViewportSize({ width: 390, height: 844 });
    await gotoReady(page, `/app/sites/${SITE}/taxonomies?taxonomy=topics`);
    await expect(editor.getByRole('heading', { name: 'Topics (4 terms)' })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await shot('13b-taxonomy-editor-390');
    await page.setViewportSize({ width: 1440, height: 900 });

    // ── A menu that lists the terms ──────────────────────────────────────
    await gotoReady(page, `/app/sites/${SITE}/menus`);
    await page.getByLabel('Menu name').fill('Topics menu');
    await page.getByRole('button', { name: '+ New menu' }).click();
    await expect(page.getByRole('heading', { name: 'Topics menu', level: 1 })).toBeVisible();
    const menuId = new URL(page.url()).pathname.split('/').pop()!;
    const addItems = page.locator('section', { has: page.getByRole('heading', { name: 'Add items' }) });
    await addItems.getByText('Categories', { exact: true }).click();
    await addItems.getByRole('button', { name: /^Topics/ }).click();
    await expect(page.getByRole('list', { name: 'Menu items' }).getByText('All Topics')).toBeVisible();
    await page.getByRole('button', { name: 'Save menu' }).click();
    await expect(page.getByText('All changes saved')).toBeVisible();
    await shot('14-menu-editor-terms', { fullPage: false });

    // ── The article template shows the topics ────────────────────────────
    await gotoReady(page, `/app/sites/${SITE}/content-types/tx-articles`);
    await page.getByRole('button', { name: 'Create a template that shows Topics' }).click();
    await expect.poll(async () => (await e2eStore.read(`${DEFAULT_MAIN}/content_types/tx-articles`)).template ?? '').not.toBe('');

    // ── The list Page at /topics/ hosts the archive pages ───────────────
    await e2eStore.set(`${DEFAULT_MAIN}/pages/${LIST_PAGE}`, { title: 'Topics', slug: 'topics', path: '/topics/', status: 'published', content_mode: 'blocks', blocks: [
      { id: 'tx-crumbs', type: 'template/page_breadcrumbs', data: {} },
      { id: 'tx-title', type: 'core/heading', data: { text: '{{page.title}}', level: 'h1' } },
      { id: 'tx-list', name: 'Topic list', type: 'core/page_list', data: { content_type: 'tx-videos', content_types: ['tx-articles', 'tx-press'], paginate: 6 } },
      { id: 'tx-menu', type: 'core/navigation_links', data: { source: 'menu', menu: menuId } },
    ] });
    await gotoReady(page, `/app/sites/${SITE}/pages/${LIST_PAGE}`);
    await page.getByRole('button', { name: 'Structure', exact: true }).click();
    await page.getByRole('button', { name: 'Edit Topic list', exact: true }).click();
    // Pickers: the list's fields by name, and the site's other content types as a checklist.
    const categoryField = page.getByLabel('Category pages for field');
    await expect(categoryField.locator('option', { hasText: 'Topics — Topics tags' })).toHaveCount(1);
    await categoryField.selectOption('topics');
    const alsoListed = page.getByRole('group', { name: 'Also list these content types' });
    await expect(alsoListed.getByRole('checkbox', { name: 'Articles' })).toBeChecked();
    await expect(alsoListed.getByRole('checkbox', { name: 'Press releases' })).toBeChecked();
    await expect(alsoListed.getByRole('checkbox', { name: 'Videos' })).toHaveCount(0);
    await expect(page.locator('text=/Unsaved changes/i').first()).toBeVisible({ timeout: 10_000 });
    const canvas = page.locator('iframe[title="Preview"]');
    await expect(canvas).toHaveAttribute('aria-busy', 'false', { timeout: 15_000 });
    await expect(page.frameLocator('iframe[title="Preview"]').locator('[data-block="post_card"]').first()).toBeVisible({ timeout: 15_000 });
    await shot('15-list-page-editor', { fullPage: false });
    await categoryField.scrollIntoViewIfNeeded();
    await shot('15b-list-settings-category-field', { fullPage: false });
    await alsoListed.evaluate(element => element.scrollIntoView({ block: 'center' }));
    await shot('15c-list-settings-content-types', { fullPage: false });
    await page.getByRole('button', { name: 'Publish', exact: true }).click();
    await page.locator('.pmenu__panel').getByRole('button', { name: /^Save/ }).click();
    await expect(page.locator('text=/All changes saved/i')).toBeVisible({ timeout: 10_000 });
    expect((await e2eStore.read(`${DEFAULT_MAIN}/pages/${LIST_PAGE}`)).blocks.find((block: { id: string }) => block.id === 'tx-list').data.category_field).toBe('topics');

    // ── The site preview ─────────────────────────────────────────────────
    // The preview shell shows the site in a frame; `consent=necessary` answers
    // the fixture site's cookie question.
    const site = page.frameLocator('iframe');
    const siteFrame = () => page.frames().find(frame => frame !== page.mainFrame())!;
    const preview = async (address: string) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      await gotoReady(page, `/api/sites/${SITE}/preview/browse${address}?consent=necessary`);
      await expect(site.locator('main')).toBeVisible();
    };
    // The whole page: the shell's frame grows to the site page's height.
    const previewShot = async (name: string, width = 1440) => {
      await page.setViewportSize({ width, height: 900 });
      const height = await siteFrame().evaluate(() => document.documentElement.scrollHeight);
      await page.setViewportSize({ width, height: Math.min(height + 80, 6000) });
      await shot(name, { fullPage: false });
    };
    const cards = site.locator('[data-block="post_card"]');
    const head = async () => siteFrame().evaluate(() => ({
      title: document.title,
      description: document.querySelector('meta[name="description"]')?.getAttribute('content') ?? null,
      robots: document.querySelector('meta[name="robots"]')?.getAttribute('content') ?? '',
      canonical: document.querySelector('link[rel="canonical"]')?.getAttribute('href') ?? '',
    }));
    const h1 = site.getByRole('heading', { level: 1 });

    const banner = site.locator('.tr-banner');
    const typeLabels = site.locator('[data-block="post_card"] .block-postcard-type');
    await preview('/topics/');
    await expect(banner).toContainText('/topics/ · published');
    await expect(h1).toHaveText('Topics');
    await expect(cards).toHaveCount(6);
    await expect(cards.first()).toContainText('Science video');
    await expect(typeLabels.first()).toHaveText('Video');
    await expect(site.locator('.tr-list-categories a')).toHaveText(['All', 'Sport', 'Science', 'Culture', 'Travel']);
    await expect(site.locator('main [data-block="navigation_links"] a')).toHaveText(['Sport', 'Science', 'Culture', 'Travel']);
    await previewShot('16-preview-topics');

    await preview('/topics/sport/');
    await expect(banner).toContainText('/topics/sport/ · published');
    await expect(h1).toHaveText('All about sport');
    const intro = site.locator('.tr-list-category-intro');
    await expect(intro.locator('p')).toHaveText(['Matches, results and interviews.', 'Updated every week.']);
    await expect(cards).toHaveCount(6);
    // Newest first across the three types, each card naming its type.
    for (const [index, title] of ['Sport article 5', 'Sport video 5', 'Sport press release 4', 'Sport article 4', 'Sport video 4', 'Sport press release 3'].entries())
      await expect(cards.nth(index)).toContainText(title);
    await expect(typeLabels).toHaveText(['Article', 'Video', 'Press release', 'Article', 'Video', 'Press release']);
    const above = site.getByRole('heading', { name: 'Sport this season' }), below = site.getByRole('heading', { name: 'More from the sports desk' });
    await expect(above).toBeVisible();
    await expect(site.getByText('The season so far, in videos, articles and press releases.')).toBeVisible();
    await expect(below).toBeVisible();
    // Heading, intro, the term's own content, the category links, the list, the content below.
    const top = async (locator: Locator) => (await locator.boundingBox())!.y;
    const order = [await top(h1), await top(intro), await top(above), await top(site.locator('.tr-list-categories')), await top(cards.first())];
    expect(order).toEqual([...order].sort((a, b) => a - b));
    // The intro keeps the page's block spacing from what follows it.
    expect(await top(above) - ((await intro.boundingBox())!.y + (await intro.boundingBox())!.height)).toBeGreaterThanOrEqual(16);
    expect((await below.boundingBox())!.y).toBeGreaterThan((await cards.last().boundingBox())!.y);
    const crumbs = site.getByRole('navigation', { name: 'Breadcrumb' });
    await expect(crumbs.getByRole('link', { name: 'Topics' })).toBeVisible();
    await expect(crumbs.getByRole('listitem').last()).toHaveText('Sport');
    const sport = await head();
    expect(sport.title).toMatch(/^Sport news and videos/);
    expect(sport.description).toBe('Every sport video, article and press release.');
    expect(sport.canonical).toMatch(/\/topics\/sport\/$/);
    expect(sport.robots).not.toContain('noindex');
    await previewShot('17-preview-term-sport');
    await previewShot('17b-preview-term-sport-390', 390);

    await preview('/topics/sport/page/2/');
    await expect(banner).toContainText('/topics/sport/page/2/ · published');
    await expect(h1).toHaveText('All about sport');
    await expect(cards).toHaveCount(6);
    await expect(site.locator('.tr-list-category-intro')).toHaveCount(0);
    await expect(above).toHaveCount(0);
    await expect(below).toHaveCount(0);
    const second = await head();
    expect(second.title).toMatch(/^Sport news and videos – Page 2/);
    expect(second.description).toBeNull();
    expect(second.canonical).toMatch(/\/topics\/sport\/page\/2\/$/);
    await previewShot('18-preview-term-sport-page-2');
    await previewShot('19-preview-term-sport-page-2-390', 390);
    await preview('/topics/sport/page/3/');
    await expect(cards).toHaveCount(2);

    await preview('/topics/travel/');
    await expect(h1).toHaveText('Travel');
    await expect(cards).toHaveCount(0);
    // The empty term says so in the site's language.
    await expect(site.locator('.tr-list-empty-term')).toHaveText('Nothing here yet.');
    expect((await head()).robots).toContain('noindex');
    await previewShot('20-preview-empty-term');
    await previewShot('20b-preview-empty-term-390', 390);

    await preview('/articles/tx-article-1/');
    // The generated template starts with the page title.
    await expect(h1).toHaveText('Sport article 1');
    const fieldLinks = site.locator('[data-block="field_list"] a');
    await expect(fieldLinks).toHaveText(['Sport', 'Science']);
    await expect(fieldLinks.first()).toHaveAttribute('href', /\/topics\/sport\/$/);
    await previewShot('21-preview-article-topic-links');

    // ── The static build of the same content ─────────────────────────────
    // The site template builds what the store now holds: the empty term's
    // archive page is noindex and left out of the sitemap.
    const documents = new Map(localFixtureDocuments());
    for (const collection of ['pages', 'content_types', 'page_templates', 'menus', 'redirects'])
      for (const { id, ...data } of await e2eStore.list(`${DEFAULT_MAIN}/${collection}`)) documents.set(`${DEFAULT_MAIN}/${collection}/${id}`, data);
    documents.set(settingsFile, await e2eStore.read(settingsFile));
    writeFixtureTree(fixtures, documents);
    await run(process.execPath, [path.join(template, '../../node_modules/astro/bin/astro.mjs'), 'build', '--outDir', out], {
      cwd: template, timeout: 150_000, maxBuffer: 64 * 1024 * 1024, env: { ...process.env, TYPEROLL_FIXTURES_DIR: fixtures,
        TYPEROLL_ORG_ID: 'default', TYPEROLL_SITE_ID: 'default', TYPEROLL_VERSION_ID: 'main', TYPEROLL_SITE_URL: STATIC },
    });
    const built = (route: string) => fs.readFileSync(path.join(out, route), 'utf8');
    const sitemap = fs.readdirSync(out).filter(file => /^sitemap.*\.xml$/.test(file)).map(built).join('\n');
    for (const address of ['/topics/', '/topics/sport/', '/topics/sport/page/2/', '/topics/sport/page/3/', '/topics/science/', '/topics/culture/'])
      expect(sitemap, address).toContain(`<loc>${STATIC}${address}</loc>`);
    expect(sitemap).not.toContain('/topics/travel/');
    expect(built('topics/travel/index.html')).toMatch(/<meta name="robots" content="[^"]*noindex/);
    const staticSecond = built('topics/sport/page/2/index.html');
    expect(staticSecond).toMatch(/<title>Sport news and videos – Page 2/);
    expect(staticSecond).not.toContain('<meta name="description"');
    expect(staticSecond).toContain(`<link rel="canonical" href="${STATIC}/topics/sport/page/2/"`);
    expect(built('topics/sport/index.html')).toContain('Sport this season');
    expect(staticSecond).not.toContain('Sport this season');

    expect(problems).toEqual([]);
  } finally {
    fs.rmSync(out, { recursive: true, force: true });
    fs.rmSync(fixtures, { recursive: true, force: true });
    await page.request.delete(`/api/sites/${SITE}/working-copy/page/${LIST_PAGE}`, { headers });
    const templates = (await e2eStore.list(`${DEFAULT_MAIN}/page_templates`)).filter(entry => !templatesBefore.has(entry.id));
    await e2eStore.set(settingsFile, originalSettings);
    await e2eStore.deleteTree(...TYPES.map(type => `${DEFAULT_MAIN}/content_types/${type}`), ...ITEMS.map(item => `${DEFAULT_MAIN}/pages/${item.id}`),
      `${DEFAULT_MAIN}/pages/${LIST_PAGE}`, ...templates.map(entry => `${DEFAULT_MAIN}/page_templates/${entry.id}`));
    const redirects = (await e2eStore.list(`${DEFAULT_MAIN}/redirects`)).filter(entry => !redirectsBefore.has(entry.id));
    const menus = (await e2eStore.list(`${DEFAULT_MAIN}/menus`)).filter(entry => !menusBefore.has(entry.id));
    await e2eStore.deleteTree(...redirects.map(entry => `${DEFAULT_MAIN}/redirects/${entry.id}`), ...menus.map(entry => `${DEFAULT_MAIN}/menus/${entry.id}`));
  }
});
