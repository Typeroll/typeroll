// Blocks that a script enhances have their enhanced size before the script runs (CLS).
//
// Production evidence (gifsundsvall.se, 412 px, slow 3G and a slow CPU, 3 of 8
// runs): the browser painted the parsed page before the block scripts at the
// end of <body> ran. The header's Block menu showed its links unfolded (its
// fallback without JavaScript, 705 px) and then folded into its 44 px button;
// the logo moved from y 691 to y 118 and the first section by 186 px. Pages
// with block scripts now set a flag in <head> and lay such blocks out as
// enhanced from the first paint (block-enhancement.ts).
//
// The page here is parsed up to a block script that is held, so Chromium has
// the state a visitor sees before the scripts run. Then the script is
// released and every block must keep its size.
import { test, expect, type Page, type Route } from '@playwright/test';
import {
  BLOCK_SCRIPTS_FLAG_JS, buildCoreBlockRegistry, collectBlockAssets, contentWellCss, defaultSiteSettings, LATEST_RENDER_VERSION,
  platformLayer, PLATFORM_LAYER_ORDER_CSS, renderBlocks, siteThemeCss, type Block,
} from '@typeroll/shared';

const registry = buildCoreBlockRegistry();
const SITE = 'https://site.invalid';

const links = (id: string, labels: string[], direction = 'row'): Block => ({ id, type: 'core/navigation_links', data: { direction, links: labels.map(label => ({ label, href: `/${label.toLowerCase()}/` })) } });
const prose = (id: string, paragraphs: number): Block => ({ id, type: 'core/prose', data: { html: `<p>${id}: some text that fills a line or two of the panel.</p>`.repeat(paragraphs) } });
const panels = () => [[prose('one', 4)], [prose('two', 9)], [prose('three', 2)]];
const tabLabels = [{ label: 'One' }, { label: 'Two' }, { label: 'Three' }];

const BLOCKS: Block[] = [
  // As on gifsundsvall.se: shared links, an own tree for phones, folded below 1024 px.
  { id: 'header', type: 'core/navigation_menu', data: { collapse_below: '1024' }, slots: [
    [links('desktop', ['Home', 'Teams', 'Matches', 'News', 'Partners', 'Club', 'Shop', 'Contact'])],
    [links('mobile', ['Home', 'Teams', 'Matches', 'News', 'Contact'], 'column')],
  ] },
  // Folded by its number of links (render version 31 and later).
  { id: 'auto', type: 'core/navigation_menu', data: {}, slots: [[links('six', ['Home', 'Work', 'Team', 'News', 'Jobs', 'Contact'])], []] },
  { id: 'legacy', type: 'core/navigation', data: { links: ['Home', 'Work', 'Team', 'News', 'Jobs', 'Contact'].map(label => ({ label, href: `/${label.toLowerCase()}/` })) } },
  { id: 'tabs', type: 'core/tabs', data: { default_open: 1, labels: tabLabels }, slots: panels() },
  { id: 'folded-tabs', type: 'core/tabs', data: { collapse_below: '768', labels: tabLabels }, slots: panels() },
  { id: 'panel-tabs', type: 'core/tabs', data: { collapse_below: '768', collapse_mode: 'panels', labels: tabLabels }, slots: panels() },
  { id: 'search', type: 'core/search', data: {} },
];

/** Pagefind's own UI files, as a deploy writes them next to a page with a search block. */
let pagefindFiles: Map<string, Buffer> | null = null;
async function pagefind(): Promise<Map<string, Buffer>> {
  if (pagefindFiles) return pagefindFiles;
  const pagefind = await import('pagefind');
  const { index } = await pagefind.createIndex({});
  try {
    await index!.addHTMLFile({ url: '/', content: '<html lang="en"><body data-pagefind-body><h1>Home</h1><p>Text.</p></body></html>' });
    const { files } = await index!.getFiles();
    pagefindFiles = new Map(files.map(file => [file.path, Buffer.from(file.content)]));
  } finally {
    await pagefind.close().catch(() => {});
  }
  return pagefindFiles;
}

function documentHtml(version: number, flag: boolean, scripts: boolean): { html: string; js: string } {
  const settings = { ...defaultSiteSettings, render_version: version };
  const assets = collectBlockAssets(BLOCKS, registry, { renderVersion: version });
  // The page's block runtime, as BaseLayout inlines it at the end of <body>.
  const js = `(function(){var registry={};window.TyperollBlocks={register:function(id,init){registry[id]=init;},init:function(){Object.keys(registry).forEach(function(id){document.querySelectorAll('[data-block-type="'+id+'"]').forEach(function(el){try{registry[id](el,JSON.parse(el.getAttribute('data-block-data')||'{}'));}catch(e){console.error('[block init]',id,e);}});});}};${assets.js};window.TyperollBlocks.init();})();`;
  const html = `<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width">${flag ? `<script>${BLOCK_SCRIPTS_FLAG_JS}</script>` : ''}
<style>${PLATFORM_LAYER_ORDER_CSS}</style><style>${platformLayer('tokens', siteThemeCss(settings), version)}\n${platformLayer('content', contentWellCss(version), version)}</style><style>${assets.css}</style></head>
<body><main class="page-content page-content--blocks">${renderBlocks(BLOCKS, { registry, renderVersion: version })}<p id="below">The page below the blocks.</p></main>${scripts ? `<script src="${SITE}/blocks.js"></script>` : ''}</body></html>`;
  return { html, js };
}

type Boxes = Record<string, number>;

/** The height of every block, and where the page below them starts. */
async function measure(page: Page): Promise<Boxes> {
  return page.evaluate(ids => {
    const boxes: Record<string, number> = {};
    const blocks = [...document.querySelectorAll<HTMLElement>('main > :not(#below)')];
    if (blocks.length !== ids.length) throw new Error(`expected ${ids.length} blocks, found ${blocks.length}`);
    blocks.forEach((el, index) => { boxes[ids[index]!] = Math.round(el.getBoundingClientRect().height * 10) / 10; });
    boxes.below_y = Math.round(document.getElementById('below')!.getBoundingClientRect().top * 10) / 10;
    return boxes;
  }, BLOCKS.map(block => block.id));
}

interface Load { flag?: boolean; scripts?: 'none' | 'held' | 'run' | 'fail' }

/** Opens the page. With `held` it returns while the parser waits for the block script, and `release` runs it. */
async function open(page: Page, version: number, { flag = true, scripts = 'run' }: Load) {
  const { html, js } = documentHtml(version, flag, scripts !== 'none');
  const files = await pagefind();
  let held: Route | null = null;
  let arrived: () => void = () => {};
  const waiting = new Promise<void>(resolve => { arrived = resolve; });
  await page.unrouteAll();
  await page.route(`${SITE}/**`, async route => {
    const { pathname } = new URL(route.request().url());
    if (pathname === '/') return route.fulfill({ contentType: 'text/html', body: html });
    if (pathname === '/blocks.js') {
      if (scripts === 'fail') return route.abort();
      if (scripts === 'held') { held = route; arrived(); return; }
      return route.fulfill({ contentType: 'text/javascript', body: js });
    }
    const file = files.get(pathname.replace(/^\/pagefind\//, ''));
    return file ? route.fulfill({ body: file, contentType: pathname.endsWith('.css') ? 'text/css' : pathname.endsWith('.js') ? 'text/javascript' : 'application/octet-stream' }) : route.fulfill({ status: 404 });
  });
  if (scripts === 'held') {
    await page.goto(`${SITE}/`, { waitUntil: 'commit' });
    await waiting;
    await page.waitForSelector('#below', { state: 'attached' });
    return {
      release: async () => {
        await held!.fulfill({ contentType: 'text/javascript', body: js });
        await page.waitForLoadState('load');
        await settle(page);
      },
    };
  }
  await page.goto(`${SITE}/`, { waitUntil: 'load' });
  if (scripts === 'run') await settle(page);
  return { release: async () => {} };
}

/** Waits until every script has done what it does on load, including Pagefind's field. */
async function settle(page: Page) {
  await page.waitForFunction(() => {
    const search = document.querySelector('[data-block="search"] .block-search-mount');
    return [...document.querySelectorAll('[data-block="tabs"]')].every(el => el.hasAttribute('data-ready'))
      && !!search?.querySelector('.pagefind-ui__search-input') && getComputedStyle(search.querySelector('.pagefind-ui__search-input')!).height !== 'auto';
  });
  // Pagefind's stylesheet is added by the search script; wait until it applies.
  await page.waitForFunction(() => document.querySelector<HTMLElement>('.pagefind-ui__search-input')!.getBoundingClientRect().height > 40);
}

test.setTimeout(120_000);

for (const version of [1, 16, LATEST_RENDER_VERSION]) {
  test(`blocks keep their enhanced size before their scripts run at 412 px, render version ${version}`, async ({ page }) => {
    await page.setViewportSize({ width: 412, height: 823 });
    const { release } = await open(page, version, { scripts: 'held' });
    const before = await measure(page);
    expect(await page.evaluate(() => document.querySelector('[data-block="navigation_menu"]')!.hasAttribute('data-enhanced'))).toBe(false);
    await release();
    const enhanced = await measure(page);
    expect(await page.evaluate(() => document.querySelector('[data-block="navigation_menu"]')!.getAttribute('data-enhanced'))).toBe('true');
    // The menu's height before its script equals its enhanced height, and so does every other block's.
    expect(before).toEqual(enhanced);
    expect(enhanced.header).toBeLessThan(60);
    if (version >= 31) expect(enhanced.auto).toBeLessThan(60);

    // Without JavaScript nothing changes: menus stay unfolded, tabs show every panel.
    await open(page, version, { flag: false, scripts: 'none' });
    const noScript = await measure(page);
    expect(noScript.header).toBeGreaterThan(enhanced.header! + 100);
    expect(noScript.tabs).toBeGreaterThan(enhanced.tabs! + 100);
  });
}

test('blocks keep their size before their scripts run on a wide screen', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const { release } = await open(page, LATEST_RENDER_VERSION, { scripts: 'held' });
  const before = await measure(page);
  await release();
  const enhanced = await measure(page);
  expect(before).toEqual(enhanced);
  // Unfolded at this width: the menu shows its links.
  expect(enhanced.header).toBeGreaterThan(0);
  await expect(page.locator('main > :first-child .block-menu-content a').first()).toBeVisible();
});

test('a block script that cannot load leaves every block as without JavaScript', async ({ page }) => {
  await page.setViewportSize({ width: 412, height: 823 });
  await open(page, LATEST_RENDER_VERSION, { flag: false, scripts: 'none' });
  const noScript = await measure(page);
  await open(page, LATEST_RENDER_VERSION, { scripts: 'fail' });
  expect(await measure(page)).toEqual(noScript);
  await expect(page.locator('main > :first-child .block-menu-mobile a').first()).toBeVisible();
});

test('a Block menu whose browser has no modal dialog keeps its links in the page', async ({ page }) => {
  await page.setViewportSize({ width: 412, height: 823 });
  await open(page, LATEST_RENDER_VERSION, { flag: false, scripts: 'none' });
  const noScript = await measure(page);
  await page.addInitScript(() => { delete (HTMLDialogElement.prototype as { showModal?: unknown }).showModal; });
  await open(page, LATEST_RENDER_VERSION, { scripts: 'run' });
  const gaveUp = await measure(page);
  expect(await page.evaluate(() => [...document.querySelectorAll('[data-block="navigation_menu"]')].map(el => el.getAttribute('data-enhanced')))).toEqual(['false', 'false']);
  expect(gaveUp.header).toBe(noScript.header);
  expect(gaveUp.auto).toBe(noScript.auto);
  await expect(page.locator('main > :first-child .block-menu-mobile a').first()).toBeVisible();
});
