// Render version 40: a call to action in a card or narrow box has the shared
// card padding and keeps its roomy padding as a wide band, and a container's
// padding steps follow its own width, also when it is narrower than the box
// it sits in. Version 39 keeps the padding it had.
import { test, expect, type Page } from '@playwright/test';
import {
  buildCoreBlockRegistry, collectBlockAssets, contentWellCss, defaultSiteSettings, platformLayer,
  PLATFORM_LAYER_ORDER_CSS, renderBlocks, siteThemeCss, type Block,
} from '@typeroll/shared';

const registry = buildCoreBlockRegistry();

function html(blocks: Block[], version: number, siteCss = ''): string {
  return `<!doctype html><html><head><meta name="viewport" content="width=device-width"><style>${PLATFORM_LAYER_ORDER_CSS}\n${platformLayer('reset', '*{box-sizing:border-box;margin:0}', version)}
${platformLayer('tokens', siteThemeCss({ ...defaultSiteSettings, render_version: version }), version)}\n${platformLayer('content', contentWellCss(version), version)}</style>
<style>${collectBlockAssets(blocks, registry, { renderVersion: version }).css}</style><style>${siteCss}</style></head>
<body><main class="page-content page-content--blocks">${renderBlocks(blocks, { registry, renderVersion: version })}</main></body></html>`;
}

const cta = (id: string): Block => ({ id, type: 'core/cta', data: { heading: 'Book a visit', subheading: '<p>We answer within a day.</p>', primary_label: 'Contact us', primary_url: '/contact/' } });
const box = (id: string, data: Record<string, unknown> = {}): Block => ({
  id, type: 'core/container', data: { width: 'full', padding_x: 'lg', padding_y: 'md', css_class: id, ...data },
  children: [{ id: `${id}-text`, type: 'core/text', data: { text: '<p>Words in a card that wrap onto a few lines and fill its width.</p>' } }],
});
const section = (id: string, children: Block[], data: Record<string, unknown> = {}): Block => ({ id, type: 'core/section', data, children });
const grid = (id: string, cols: number, children: Block[]): Block => ({ id, type: 'core/grid', data: { cols }, children });

/** Width, top padding and side padding of each match, in whole pixels. */
const padding = (page: Page, selector: string) => page.locator(selector).evaluateAll(elements => elements.map(element => {
  const style = getComputedStyle(element);
  return { width: Math.round(element.getBoundingClientRect().width), top: Math.round(parseFloat(style.paddingTop)), side: Math.round(parseFloat(style.paddingLeft)) };
}));

test('a call to action is a card in a narrow box and a roomy band when wide', async ({ page }) => {
  const blocks = [
    cta('page'), section('plain', [cta('boxed')]),
    section('edge', [cta('edge-cta')], { padding_x: 'none', padding_y: 'none', width: 'full' }),
    section('cards', [grid('g', 4, ['a', 'b', 'c', 'd'].map(cta))], { width: 'wide' }),
  ];
  const measure = async (width: number, version: number) => {
    await page.setViewportSize({ width, height: 900 });
    await page.setContent(html(blocks, version));
    const [band, boxed, edge, card] = await padding(page, '[data-block="cta"]');
    return { band, boxed, edge, card };
  };
  for (const width of [320, 390, 768, 1024, 1440, 1920]) {
    const before = await measure(width, 39);
    const after = await measure(width, 40);
    // Bands are unchanged at every width, and so is a call to action that is wide by itself.
    expect(after.band, `band at ${width}`).toEqual(before.band);
    expect(after.edge, `edge to edge at ${width}`).toEqual(before.edge);
    if (before.boxed!.width >= 700) expect(after.boxed, `boxed at ${width}`).toEqual(before.boxed);
    // A card has the same padding on every side: 12px or more, never above 24px.
    expect(after.card!.top).toBe(after.card!.side);
    expect(after.card!.top).toBeGreaterThanOrEqual(12);
    expect(after.card!.top).toBeLessThanOrEqual(24);
    expect(before.card!.top).toBeGreaterThanOrEqual(32);
  }
});

test('container padding steps follow the container itself; pixels and site CSS win', async ({ page }) => {
  const blocks = [section('s', [
    box('fills'), box('limited', { max_width_px: 320 }), box('pixels', { padding_x_px: 40, padding_y_px: 7, max_width_px: 320 }), box('own-css', { max_width_px: 320 }),
    { id: 'row', type: 'core/container', data: { direction: 'row', wrap: 'nowrap', width: 'full' }, children: [box('beside'), box('beside-2')] },
    grid('g', 3, [box('cell'), box('cell-2'), box('cell-3')]),
  ])];
  const siteCss = '.own-css{padding:3px}';
  const measure = async (width: number, version: number) => {
    await page.setViewportSize({ width, height: 900 });
    await page.setContent(html(blocks, version, siteCss));
    return Object.fromEntries(await Promise.all(['fills', 'limited', 'pixels', 'own-css', 'beside', 'cell'].map(async name => [name, (await padding(page, `.${name}`))[0]!] as const)));
  };
  const before = await measure(1440, 39);
  const after = await measure(1440, 40);
  expect(after.fills).toEqual(before.fills);
  expect(after.cell).toEqual(before.cell);
  expect(before.limited).toEqual({ width: 320, top: 64, side: 32 });
  expect(after.limited).toEqual({ width: 320, top: 40, side: 24 });
  for (const values of [before, after]) {
    expect(values.pixels).toEqual({ width: 320, top: 7, side: 40 });
    expect(values['own-css']).toEqual({ width: 320, top: 3, side: 3 });
  }
  // Two cards on one line of a phone.
  const phoneBefore = await measure(390, 39);
  const phoneAfter = await measure(390, 40);
  expect(phoneBefore.beside!.side).toBeGreaterThanOrEqual(24);
  expect(phoneAfter.beside!.side).toBeLessThanOrEqual(18);
});
