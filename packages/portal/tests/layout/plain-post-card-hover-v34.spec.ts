// Render version 34: a plain post card (no panel) whose title links no longer
// draws a tinted box with a frame that hugs its text and image on hover, tap
// or focus. Its title link is underlined and a focused link keeps its own
// focus ring. A card with a panel, or with its own hover colours, keeps the
// box, and version 33 keeps it on every card. Nothing moves.
import { test, expect, type Locator, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  buildCoreBlockRegistry, collectBlockAssets, contentWellCss, defaultSiteSettings, platformLayer,
  PLATFORM_LAYER_ORDER_CSS, renderBlocks, siteThemeCss, type Block,
} from '@typeroll/shared';

const registry = buildCoreBlockRegistry();
const styles = (name: string) => readFileSync(fileURLToPath(new URL(`../../../site-template/src/styles/${name}`, import.meta.url)), 'utf8');

function html(blocks: Block[], version: number): string {
  const settings = { ...defaultSiteSettings, render_version: version };
  const assets = collectBlockAssets(blocks, registry, { renderVersion: version });
  return `<!doctype html><html><head><meta name="viewport" content="width=device-width"><style>${PLATFORM_LAYER_ORDER_CSS}\n${platformLayer('reset', styles('reset.css'), version)}\n${platformLayer('base', styles('global.css'), version)}</style>
<style>${platformLayer('tokens', siteThemeCss(settings), version)}\n${platformLayer('content', contentWellCss(version), version)}</style><style>${assets.css}</style></head>
<body><main class="page-content page-content--blocks">${renderBlocks(blocks, { registry, renderVersion: version, context: { site: { language: 'sv', name: 'Demo AB' }, page: { title: 'Nyheter', path: '/nyheter/' } } })}</main></body></html>`;
}

const PHOTO = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="900"><rect width="1600" height="900" fill="#203040"/></svg>')}`;
const item = (n: number) => ({ title: `Nyhet ${n}`, excerpt: 'Kort sammanfattning av nyheten.', image: PHOTO, url: `/nyheter/${n}/` });
/** News cards in a three-column grid, as on the demo site where the box looked broken. */
const news = (overrides: Record<string, unknown> = {}): Block => ({ id: 'news', type: 'core/repeater', data: {
  item_block: 'core/post_card', layout: 'grid', cols: 3, items: [item(1), item(2), item(3)], item_overrides: overrides,
} });

const TRANSPARENT = 'rgba(0, 0, 0, 0)';
const look = (locator: Locator) => locator.evaluate(element => {
  const style = getComputedStyle(element);
  return { background: style.backgroundColor, outline: style.outlineStyle, outlineWidth: style.outlineWidth, outlineOffset: style.outlineOffset };
});
const underline = (card: Locator) => card.locator('.block-postcard-title > .block-postcard-link').evaluate(element => getComputedStyle(element).textDecorationLine);
const firstCard = (page: Page) => page.locator('[data-block="post_card"]').first();
/** Keyboard focus. Safari does not tab to links by default, so focus follows a key press instead of Tab. */
async function keyboardFocus(page: Page, link: Locator): Promise<void> {
  await page.keyboard.press('Shift');
  await link.focus();
}

test.setTimeout(60_000);

test('a plain card underlines its title instead of drawing a box on hover, without moving', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.setContent(html([news()], 34));
  const card = firstCard(page);
  const before = await card.boundingBox();
  const titleBefore = await card.locator('.block-postcard-title > a').boundingBox();
  expect(await underline(card)).toBe('none');

  await card.locator('.block-postcard-title > a').hover();
  expect(await look(card)).toMatchObject({ background: TRANSPARENT, outline: 'none' });
  expect(await underline(card)).toBe('underline');
  expect(await card.boundingBox()).toEqual(before);
  expect(await card.locator('.block-postcard-title > a').boundingBox()).toEqual(titleBefore);

  // The image links to the same page: hovering it underlines the title too.
  await page.mouse.move(0, 0);
  await card.locator('.block-postcard-media > a').hover();
  expect(await look(card)).toMatchObject({ background: TRANSPARENT, outline: 'none' });
  expect(await underline(card)).toBe('underline');

  // Text that is not a link gives no feedback that suggests it is one.
  await page.mouse.move(0, 0);
  await card.locator('.block-postcard-excerpt').hover();
  expect(await underline(card)).toBe('none');
});

test('a plain card keeps a visible focus ring on the focused link', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.setContent(html([news()], 34));
  const card = firstCard(page);
  await keyboardFocus(page, card.locator('.block-postcard-media > a'));
  expect(await look(card.locator('.block-postcard-media > a'))).toMatchObject({ outline: 'solid', outlineWidth: '2px', outlineOffset: '3px' });
  const title = card.locator('.block-postcard-title > a');
  await keyboardFocus(page, title);
  expect(await look(title)).toMatchObject({ outline: 'solid', outlineWidth: '2px', outlineOffset: '3px' });
  expect(await look(card)).toMatchObject({ background: TRANSPARENT, outline: 'none' });
  expect(await underline(card)).toBe('underline');
});

test('a whole-card link keeps the ring around the card outside its edge', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.setContent(html([news({ whole_card_link: true })], 34));
  const card = firstCard(page);
  await keyboardFocus(page, card.locator('.block-postcard-title > a'));
  expect(await look(card)).toMatchObject({ background: TRANSPARENT, outline: 'solid', outlineWidth: '2px', outlineOffset: '3px' });
});

test('a zooming image keeps its focus ring inside the clipped frame', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.setContent(html([news({ hover_zoom: 15 })], 34));
  const card = firstCard(page);
  expect(await card.getAttribute('data-hover-zoom')).not.toBeNull();
  await keyboardFocus(page, card.locator('.block-postcard-media > a'));
  expect(await look(card.locator('.block-postcard-media > a'))).toMatchObject({ outline: 'solid', outlineWidth: '2px', outlineOffset: '-2px' });
});

test('a card with a panel or its own hover colours keeps the box, and version 33 keeps it everywhere', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const boxed = async (blocks: Block[], version: number) => {
    await page.setContent(html(blocks, version));
    const card = firstCard(page);
    const before = await card.boundingBox();
    await card.locator('.block-postcard-title > a').hover();
    const result = await look(card);
    expect(await card.boundingBox()).toEqual(before);
    return result;
  };
  for (const [blocks, version] of [[[news({ appearance: 'card' })], 34], [[news({ hover_background: '#eef5fd' })], 34], [[news()], 33]] as const) {
    const result = await boxed([...blocks], version);
    expect(result.background).not.toBe(TRANSPARENT);
    expect(result).toMatchObject({ outline: 'solid', outlineWidth: '1px', outlineOffset: '-1px' });
  }
});
