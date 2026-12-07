// Render version 31 (UX audit F045, F060, I036): a Gallery or a Content type
// List with an Image shape crops its pictures evenly, so a row of portrait
// and landscape pictures lines up; Original keeps them as they are. The
// Starter header with three menu links keeps them in a row on an iPad in
// portrait instead of showing the menu button, and a long menu folds earlier.
// Version 30 keeps its geometry.
import { test, expect, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  buildCoreBlockRegistry, collectBlockAssets, contentWellCss, defaultSiteSettings, getPartialCompositionStarter, platformLayer,
  PLATFORM_LAYER_ORDER_CSS, renderBlocks, siteThemeCss, type Block, type Menu, type RenderBlocksOptions,
} from '@typeroll/shared';

const registry = buildCoreBlockRegistry();
const styles = (name: string) => readFileSync(fileURLToPath(new URL(`../../../site-template/src/styles/${name}`, import.meta.url)), 'utf8');
const reset = styles('reset.css');
const global = styles('global.css');

// The block runtime finds each scripted block by its type, as the site's runtime does.
const RUNTIME = `window.TyperollBlocks = { register(id, init) { document.querySelectorAll('[data-block-type="' + id + '"]').forEach(init); }, init() {} };`;

function html(blocks: Block[], version: number, options: Partial<RenderBlocksOptions> = {}): string {
  const assets = collectBlockAssets(blocks, registry, { renderVersion: version });
  const settings = { ...defaultSiteSettings, render_version: version };
  return `<!doctype html><html><head><meta name="viewport" content="width=device-width"><style>${PLATFORM_LAYER_ORDER_CSS}\n${platformLayer('reset', reset, version)}\n${platformLayer('base', global, version)}</style>
<style>${platformLayer('tokens', siteThemeCss(settings), version)}\n${platformLayer('content', contentWellCss(version), version)}</style><style>${assets.css}</style></head>
<body><main class="page-content page-content--blocks">${renderBlocks(blocks, { registry, renderVersion: version, context: { site: { language: 'sv', name: 'Ängsbacken' }, page: { title: 'Om oss', path: '/' } }, ...options })}</main>
<script>${RUNTIME}\n${assets.js}</script></body></html>`;
}

/** A picture of the given size, so the test needs no files or network. */
const picture = (width: number, height: number, color: string) =>
  `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="${width}" height="${height}" fill="${color}"/></svg>`)}`;
const PORTRAIT = picture(300, 420, '#c2410c');
const LANDSCAPE = picture(480, 300, '#0f766e');

const boxes = (page: Page, selector: string) => page.locator(selector).evaluateAll((elements) => elements.map((element) => {
  const rect = element.getBoundingClientRect();
  return { width: Math.round(rect.width), height: Math.round(rect.height), top: Math.round(rect.top) };
}));

async function load(page: Page, content: string) {
  await page.setContent(content);
  await page.waitForFunction(() => [...document.images].every((image) => image.complete && image.naturalWidth > 0), undefined, { timeout: 5_000 });
}

test.setTimeout(60_000);

const gallery = (data: Record<string, unknown>): Block => ({ id: 'gallery', type: 'core/gallery', data: {
  cols: 3, items: [PORTRAIT, LANDSCAPE, PORTRAIT].map((src, index) => ({ src, alt: `Bild ${index + 1}` })), ...data,
} });

test('a gallery with a shape crops its pictures evenly; Original and version 30 keep them as they are', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await load(page, html([gallery({ image_shape: 'square' })], 31));
  const square = await boxes(page, '[data-block="image"] img');
  expect(square).toHaveLength(3);
  for (const image of square) {
    expect(image.height).toBe(square[0]!.height);
    expect(Math.abs(image.width - image.height)).toBeLessThanOrEqual(1);
  }

  await load(page, html([gallery({ image_shape: 'wide' })], 31));
  const wide = await boxes(page, '[data-block="image"] img');
  for (const image of wide) expect(Math.abs(image.width / image.height - 16 / 9)).toBeLessThan(0.02);

  for (const [version, data] of [[31, { image_shape: 'original' }], [30, { image_shape: 'square' }]] as const) {
    await load(page, html([gallery(data)], version));
    const own = await boxes(page, '[data-block="image"] img');
    expect(own[0]!.height, `v${version} ${data.image_shape}`).toBeGreaterThan(own[1]!.height + 50);
  }
});

const covers = () => [
  { id: 'a', title: 'Höstmarknad', url: '/nyheter/a/', image: PORTRAIT },
  { id: 'b', title: 'Städdag', url: '/nyheter/b/', image: LANDSCAPE },
  { id: 'c', title: 'Årsmöte', url: '/nyheter/c/', image: LANDSCAPE },
];
const list = (data: Record<string, unknown>): Block => ({ id: 'news', type: 'core/page_list', data: { content_type: 'news', cols: 3, ...data } });

test('a list of cards with a shape gives every cover the same height, so the titles line up', async ({ page }) => {
  await page.setViewportSize({ width: 834, height: 1112 });
  await load(page, html([list({ image_shape: 'landscape' })], 31, { pageSource: covers }));
  const images = await boxes(page, '[data-block="post_card"] .block-postcard-image');
  expect(images).toHaveLength(3);
  for (const image of images) {
    expect(image.height).toBe(images[0]!.height);
    expect(Math.abs(image.width / image.height - 4 / 3)).toBeLessThan(0.02);
  }
  const titles = await boxes(page, '[data-block="post_card"] .block-postcard-title');
  for (const title of titles) expect(title.top).toBe(titles[0]!.top);

  await load(page, html([list({})], 31, { pageSource: covers }));
  const own = await boxes(page, '[data-block="post_card"] .block-postcard-image');
  expect(own[0]!.height).toBeGreaterThan(own[1]!.height + 50);
});

const menu = (labels: string[]): Menu => ({ id: 'main', name: 'Huvudmeny', locations: ['primary'], items: labels.map((label) => ({ id: label, type: 'url' as const, href: `/${label.toLowerCase()}/`, label })) });
const header = (version: number) => getPartialCompositionStarter('header', { links: [], renderVersion: version });
const opener = (page: Page) => page.locator('[data-block="navigation_menu"] > .block-menu-open');
const firstLink = (page: Page) => page.locator('[data-block="navigation_menu"] > .block-menu-content a').first();

test('the Starter header keeps three links in a row on an iPad in portrait and folds a long menu earlier', async ({ page }) => {
  const three = { menuSource: { menus: [menu(['Hem', 'Portfolio', 'Blogg'])], pages: () => [] } };
  await page.setViewportSize({ width: 834, height: 1112 });
  await load(page, html(header(31), 31, three));
  await expect(page.locator('[data-block="navigation_menu"]')).toHaveAttribute('data-enhanced', 'true');
  await expect(opener(page)).toBeHidden();
  await expect(firstLink(page)).toBeVisible();

  // A phone still gets the menu button.
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(opener(page)).toBeVisible();
  await expect(firstLink(page)).toBeHidden();

  // Version 30 folds below 1024px whatever the number of links.
  await page.setViewportSize({ width: 834, height: 1112 });
  await load(page, html(header(30), 30, three));
  await expect(opener(page)).toBeVisible();

  // Seven links fold below 1280px, where three stay in a row.
  const seven = { menuSource: { menus: [menu(['Hem', 'Verksamhet', 'Om föreningen', 'Kalender', 'Nyheter', 'Bli medlem', 'Kontakt'])], pages: () => [] } };
  await page.setViewportSize({ width: 1180, height: 820 });
  await load(page, html(header(31), 31, seven));
  await expect(opener(page)).toBeVisible();
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(opener(page)).toBeHidden();
  await expect(firstLink(page)).toBeVisible();
});
