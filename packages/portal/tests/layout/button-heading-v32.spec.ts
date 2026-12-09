// Render version 32 (Ergonova EN-22): a Button no longer adds its 1rem margins
// in a column, whose gap already spaces the blocks. Version 31 keeps them. fonts.heading_wrap "wrap" (EN-21) wins
// over the balanced headings of the block defaults.
import { test, expect, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  buildCoreBlockRegistry, collectBlockAssets, contentWellCss, defaultSiteSettings, headingWrapCss, platformLayer,
  PLATFORM_LAYER_ORDER_CSS, renderBlocks, siteThemeCss, type Block,
} from '@typeroll/shared';

const registry = buildCoreBlockRegistry();
const styles = (name: string) => readFileSync(fileURLToPath(new URL(`../../../site-template/src/styles/${name}`, import.meta.url)), 'utf8');

function html(blocks: Block[], version: number, fonts: Record<string, unknown> = {}): string {
  const assets = collectBlockAssets(blocks, registry, { renderVersion: version });
  const settings = { ...defaultSiteSettings, render_version: version };
  return `<!doctype html><html><head><meta name="viewport" content="width=device-width"><style>${PLATFORM_LAYER_ORDER_CSS}\n${platformLayer('reset', styles('reset.css'), version)}\n${platformLayer('base', styles('global.css'), version)}</style>
<style>${platformLayer('tokens', siteThemeCss(settings), version)}\n${platformLayer('content', contentWellCss(version), version)}</style><style>${assets.css}</style>
<style>${platformLayer('styles', headingWrapCss(fonts, version), version)}</style></head>
<body><main class="page-content page-content--blocks">${renderBlocks(blocks, { registry, renderVersion: version, context: { site: { language: 'sv', name: 'Ergonova' }, page: { title: 'Om oss', path: '/' } } })}</main></body></html>`;
}

// A column of text with its button last, beside a column of text.
const columns = (): Block => ({ id: 'cols', type: 'core/columns', data: {}, slots: [
  [{ id: 'intro', type: 'core/text', data: { text: '<p>Boka en tid hos oss.</p>' } }, { id: 'action', type: 'core/button', data: { label: 'Boka', href: '/boka/' } }],
  [{ id: 'other', type: 'core/text', data: { text: '<p>Öppet vardagar.</p>' } }],
] } as Block);

async function gaps(page: Page) {
  return page.evaluate(() => {
    const button = document.querySelector<HTMLElement>('[data-block="button"]')!;
    const parent = button.parentElement!;
    const style = getComputedStyle(button);
    const below = parent.getBoundingClientRect().bottom - parseFloat(getComputedStyle(parent).paddingBottom) - button.getBoundingClientRect().bottom;
    return { top: style.marginTop, bottom: style.marginBottom, below: Math.round(below) };
  });
}

test('a button last in a column adds no 16px below it from version 32; version 31 keeps its margins', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 800 });
  await page.setContent(html([columns()], 32));
  expect(await gaps(page)).toEqual({ top: '0px', bottom: '0px', below: 0 });
  await page.setContent(html([columns()], 31));
  expect(await gaps(page)).toEqual({ top: '16px', bottom: '16px', below: 16 });
});

test('fonts.heading_wrap "wrap" fills heading lines; the default balances them', async ({ page }) => {
  const heading: Block = { id: 'h', type: 'core/heading', data: { text: 'Ergonomi som håller hela arbetsdagen och lite till', level: 'h2' } };
  const wrapStyle = () => page.locator('h2').evaluate(element => getComputedStyle(element).textWrapStyle);
  await page.setContent(html([heading], 32));
  expect(await wrapStyle()).toBe('balance');
  await page.setContent(html([heading], 32, { heading_wrap: 'wrap' }));
  expect(await wrapStyle()).toBe('auto');
});
