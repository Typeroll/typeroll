// An image keeps its space before it loads, so the page does not jump (CLS).
//
// Production evidence (gifsundsvall.se, mobile): header logos in Image blocks
// with the auto aspect ratio were 88×0 and 60×0 until they loaded, then 88×24
// and 60×24, although each <img> had width and height attributes. A declared
// `aspect-ratio: auto` outranked the ratio those attributes give. The auto
// case now declares none. Every image is checked twice: while its request
// hangs, and after it loaded, where it must render as before.
import { test, expect, type Page } from '@playwright/test';
import {
  buildCoreBlockRegistry, collectBlockAssets, contentWellCss, defaultSiteSettings, LATEST_RENDER_VERSION, platformLayer,
  PLATFORM_LAYER_ORDER_CSS, renderBlocks, siteThemeCss, type Block,
} from '@typeroll/shared';

const registry = buildCoreBlockRegistry();
const MEDIA = 'https://media.invalid';

/** The publication's image transform adds width and height to every picture; this does the same for those the renderer leaves without. */
const withDimensions = (markup: string) => markup.replace(/<img (?![^>]*\bwidth=)([^>]*src="https:\/\/media\.invalid\/(\d+)x(\d+)\.svg")/g, '<img width="$2" height="$3" $1');

function html(blocks: Block[], version: number): string {
  const settings = { ...defaultSiteSettings, render_version: version };
  const assets = collectBlockAssets(blocks, registry, { renderVersion: version });
  return `<!doctype html><html><head><meta name="viewport" content="width=device-width"><style>${PLATFORM_LAYER_ORDER_CSS}</style>
<style>${platformLayer('tokens', siteThemeCss(settings), version)}\n${platformLayer('content', contentWellCss(version), version)}</style><style>${assets.css}</style></head>
<body><main class="page-content page-content--blocks">${withDimensions(renderBlocks(blocks, { registry, renderVersion: version }))}</main></body></html>`;
}

/** An SVG of `w`×`h`, from the address that names its size. */
const svg = (w: number, h: number) => `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="${w}" height="${h}" fill="#203040"/></svg>`;

/** Loads the page with every image request held (`loaded: false`) or answered, and returns each picture's box. */
async function boxes(page: Page, blocks: Block[], version: number, loaded: boolean, selector: string) {
  await page.unrouteAll();
  await page.route(`${MEDIA}/**`, async route => {
    if (!loaded) return; // Held: the picture never loads.
    const [, w, h] = /\/(\d+)x(\d+)\.svg$/.exec(route.request().url())!;
    await route.fulfill({ contentType: 'image/svg+xml', body: svg(Number(w), Number(h)) });
  });
  await page.setContent(html(blocks, version), { waitUntil: loaded ? 'load' : 'domcontentloaded' });
  if (loaded) await page.waitForFunction(sel => [...document.querySelectorAll<HTMLImageElement>(sel)].every(image => image.complete && image.naturalWidth > 0), selector);
  return page.$$eval(selector, images => images.map(image => {
    const box = image.getBoundingClientRect();
    return { width: Math.round(box.width * 10) / 10, height: Math.round(box.height * 10) / 10 };
  }));
}

const logo = (id: string, w: number, h: number, data: Record<string, unknown> = {}): Block => ({ id, type: 'core/image', data: {
  src: `${MEDIA}/${w}x${h}.svg`, alt: id, original_width: w, original_height: h, width: 'original', max_width: Math.round(w / 9), ...data } });
const photo = (id: string, data: Record<string, unknown>): Block => ({ id, type: 'core/image', data: { src: `${MEDIA}/1600x900.svg`, alt: id, original_width: 1600, original_height: 900, width: 'full', ...data } });

test.setTimeout(60_000);

for (const version of [1, 16, LATEST_RENDER_VERSION]) {
  test(`Image blocks keep their space before they load, and render as before after, at render version ${version}`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const blocks = [logo('ettan', 800, 222), logo('play', 359, 144), photo('auto', { aspect_ratio: 'auto' }), photo('wide', { aspect_ratio: '16:9' }), photo('square', { aspect_ratio: '1:1', fit: 'cover' })];
    const selector = '[data-block="image"] img';
    const before = await boxes(page, blocks, version, false, selector);
    const after = await boxes(page, blocks, version, true, selector);
    // Before the fix the auto pictures (the logos and `auto`) were 0 px tall here until they loaded.
    expect(before).toEqual(after);
    for (const index of [0, 2, 3, 4]) expect(before[index]!.height).toBeGreaterThan(0);
    // The ratio after loading is the picture's own for auto, otherwise the chosen one. (Render versions 1 and 16
    // lay out the 40 px logo at 0×0 even after it loaded, with or without this fix.)
    expect(after[0]!.height).toBeCloseTo(after[0]!.width * 222 / 800, 0);
    expect(after[1]!.height).toBeCloseTo(after[1]!.width * 144 / 359, 0);
    if (version === LATEST_RENDER_VERSION) expect(before[1]!.height).toBeGreaterThan(0);
    expect(after[2]!.height).toBeCloseTo(after[2]!.width * 900 / 1600, 0);
    expect(after[3]!.height).toBeCloseTo(after[3]!.width * 9 / 16, 0);
    expect(after[4]!.height).toBeCloseTo(after[4]!.width, 0);
  });
}

test('a ratio per screen width still applies at each width', async ({ page }) => {
  const block = photo('responsive', { aspect_ratio: { mobile: 'auto', desktop: '1:1' } });
  for (const [width, ratio] of [[390, 900 / 1600], [1440, 1]] as const) {
    await page.setViewportSize({ width, height: 900 });
    const [box] = await boxes(page, [block], LATEST_RENDER_VERSION, true, '[data-block="image"] img');
    expect(box!.height).toBeCloseTo(box!.width * ratio, 0);
  }
});

test('post card and team member pictures with the auto ratio keep their space before they load', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const blocks: Block[] = [
    { id: 'card', type: 'core/post_card', data: { title: 'News', url: '/news/', image: `${MEDIA}/1331x899.svg`, image_aspect: 'auto' } },
    { id: 'member', type: 'core/team_member', data: { name: 'Ada', photo: `${MEDIA}/600x800.svg`, photo_aspect: 'auto' } },
  ];
  const selector = '.block-postcard-image, .block-team-photo';
  const before = await boxes(page, blocks, LATEST_RENDER_VERSION, false, selector);
  const after = await boxes(page, blocks, LATEST_RENDER_VERSION, true, selector);
  for (const box of before) expect(box.height).toBeGreaterThan(0);
  expect(before).toEqual(after);
  expect(after[0]!.height).toBeCloseTo(after[0]!.width * 899 / 1331, 0);
});
