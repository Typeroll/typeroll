// Render version 31 geometry (UX audit F059, F060, F057, P034): blocks placed
// directly in the page line up with each other (a call to action, like a
// section, still lines up its content rather than its background), an empty
// half of Two columns leaves no gap, a template's button lines up with its
// title, and a form's consent checkbox and invalid fields are easy to use on a
// phone. Version 30 keeps its geometry.
import { test, expect, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  buildCoreBlockRegistry, collectBlockAssets, composePageWithTemplate, contentWellCss, defaultSiteSettings, formShellCss, platformLayer,
  PLATFORM_LAYER_ORDER_CSS, renderBlocks, siteThemeCss, type Block,
} from '@typeroll/shared';

const registry = buildCoreBlockRegistry();
const styles = (name: string) => readFileSync(fileURLToPath(new URL(`../../../site-template/src/styles/${name}`, import.meta.url)), 'utf8');
const reset = styles('reset.css');
const global = styles('global.css');

function html(blocks: Block[], version: number, extraCss = ''): string {
  const assets = collectBlockAssets(blocks, registry, { renderVersion: version });
  const settings = { ...defaultSiteSettings, render_version: version };
  return `<!doctype html><html><head><meta name="viewport" content="width=device-width"><style>${PLATFORM_LAYER_ORDER_CSS}\n${platformLayer('reset', reset, version)}\n${platformLayer('base', global, version)}</style>
<style>${platformLayer('tokens', siteThemeCss(settings), version)}\n${platformLayer('content', contentWellCss(version), version)}</style><style>${assets.css}</style>
<style>${platformLayer('blocks', formShellCss(version), version)}</style><style>${extraCss}</style></head>
<body><main class="page-content page-content--blocks">${renderBlocks(blocks, { registry, renderVersion: version, context: { site: { language: 'sv' }, page: { title: 'Julkampanj' } } })}</main></body></html>`;
}

const box = (page: Page, selector: string, index = 0) => page.locator(selector).nth(index).evaluate((element) => {
  const rect = element.getBoundingClientRect();
  return { left: Math.round(rect.left), right: Math.round(rect.right), width: Math.round(rect.width), height: Math.round(rect.height), top: Math.round(rect.top) };
}, undefined, { timeout: 5_000 });

test.setTimeout(60_000);

const pageBlocks: Block[] = [
  { id: 'stats', type: 'core/stats', data: { items: [{ value: '15', label: 'år' }, { value: '2 400', label: 'bullar' }] } },
  { id: 'audio', type: 'core/audio', data: { src: '/media/podd.mp3', title: 'Podd' } },
  { id: 'accordion', type: 'core/accordion', data: { items: [{ title: 'Har ni glutenfritt?', content: '<p>Ja.</p>' }] } },
  { id: 'cta', type: 'core/cta', data: { heading: 'Boka ditt bord' } },
];

for (const width of [1440, 390]) {
  test(`blocks placed directly in the page share their edges at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.setContent(html(pageBlocks, 31));
    const stats = await box(page, '[data-block="stats"]');
    for (const selector of ['[data-block="audio"]', '[data-block="accordion"]']) {
      const own = await box(page, selector);
      expect(own.left, selector).toBe(stats.left);
      expect(own.right, selector).toBe(stats.right);
    }
    // The page gutter stays outside the boxes.
    expect(stats.left).toBe(width === 1440 ? 200 : 20);
    // A call to action is a band of the page, like a section: its background reaches into
    // the gutter and its content starts where the other blocks start (the layout contract).
    const cta = await page.locator('[data-block="cta"]').evaluate((element) => {
      const rect = element.getBoundingClientRect();
      return { left: Math.round(rect.left), content: Math.round(rect.left + parseFloat(getComputedStyle(element).paddingLeft)) };
    }, undefined, { timeout: 5_000 });
    expect(cta.content).toBe(stats.left);
    expect(cta.left).toBeLessThan(stats.left);
    // The audio card keeps its own padding inside its box.
    const player = await box(page, '[data-block="audio"] .block-audio-body');
    expect(player.left - stats.left).toBeGreaterThanOrEqual(16);

    await page.setContent(html(pageBlocks, 30));
    const old = await box(page, '[data-block="audio"]');
    const oldStats = await box(page, '[data-block="stats"]');
    expect(old.left).toBe(oldStats.left);
    expect(old.left).toBe(width === 1440 ? 172 : 0);
  });
}

test('an empty half of Two columns leaves no gap', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const columns: Block[] = [
    { id: 'left-only', type: 'core/columns', data: {}, slots: [[{ id: 'l', type: 'core/prose', data: { html: '<p>Vänster</p>' } }], []] },
    { id: 'right-only', type: 'core/columns', data: { ratio: '1-2' }, slots: [[], [{ id: 'r', type: 'core/prose', data: { html: '<p>Höger</p>' } }]] },
    { id: 'empty', type: 'core/columns', data: {}, slots: [[], []] },
  ];
  await page.setContent(html(columns, 31));
  const band = await box(page, '[data-block="columns"]', 0);
  expect((await box(page, '[data-block="columns"] > .block-columns-col', 0))).toMatchObject({ left: band.left, right: band.right });
  expect((await box(page, '[data-block="columns"] > .block-columns-col', 3))).toMatchObject({ left: band.left, right: band.right });
  expect(await page.locator('[data-block="columns"]').nth(2).isVisible()).toBe(false);

  await page.setContent(html(columns, 30));
  const half = await box(page, '[data-block="columns"] > .block-columns-col', 0);
  expect(half.width).toBeLessThan(band.width / 2 + 1);
});

test('a button added after a Page template\'s frame lines up with the template title', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const template: Block[] = [
    { id: 'starter_frame', type: 'core/section', data: { width: 'narrow' }, children: [
      { id: 'starter_title', type: 'template/page_title', data: { level: 'h1' } },
      { id: 'starter_body', type: 'template_content_slot', data: { rhythm: 'article' } },
    ] },
    { id: 'button', type: 'core/button', data: { label: 'Boka bord', href: '/boka-bord/' } },
  ];
  const blocks = composePageWithTemplate(template, [{ id: 'body', type: 'core/prose', data: { html: '<p>Boka julbord.</p>' } }]);
  const render = (version: number) => html(blocks, version);
  await page.setContent(render(31));
  const title = await box(page, 'h1');
  expect((await box(page, '[data-block="button"] a')).left).toBe(title.left);

  await page.setContent(render(30));
  expect((await box(page, '[data-block="button"] a')).left).toBeLessThan((await box(page, 'h1')).left);
});

test('a form\'s consent checkbox is a real touch target and validation keeps a label in view', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 664 });
  const form: Block[] = [
    { id: 'name', type: 'form/text', data: { name: 'namn', label: 'Namn', required: true } },
    { id: 'consent', type: 'form/consent', data: { name: 'consent', text: '<p>Jag godkänner att ni sparar mina uppgifter.</p>' } },
  ];
  // The field sits above the window, as the first invalid field does after the visitor scrolled down to Send.
  const tall = 'body { padding-block: 1600px; }';
  const focusFromBelow = async (scrollPaddingTop = '') => {
    await page.evaluate((padding) => { (document.activeElement as HTMLElement | null)?.blur(); document.documentElement.style.scrollPaddingTop = padding; window.scrollTo(0, document.documentElement.scrollHeight); }, scrollPaddingTop);
    // Safari scrolls the invalid field to the top edge; scrollIntoView({ block: 'start' }) does the same in every engine.
    await page.locator('#ff-namn').evaluate((input) => input.scrollIntoView({ block: 'start' }));
    return (await box(page, 'label[for="ff-namn"]')).top;
  };
  await page.setContent(html(form, 31, tall));
  const mark = await box(page, '[data-block="form_consent"] input');
  expect(mark.width).toBe(24);
  expect(mark.height).toBe(24);
  expect((await box(page, '[data-block="form_consent"] .form-choice')).height).toBeGreaterThanOrEqual(44);

  // Scrolling to the field (as validation does) keeps its label below the top edge,
  // and below a sticky header, which sets scroll-padding-top.
  expect(await focusFromBelow()).toBeGreaterThanOrEqual(0);
  expect(await focusFromBelow('80px')).toBeGreaterThanOrEqual(80);

  await page.setContent(html(form, 30, tall));
  expect((await box(page, '[data-block="form_consent"] input')).width).toBeLessThan(20);
  expect(await focusFromBelow()).toBeLessThan(0);
});
